/*!
 * Timaeus - editor virtual selection & smart clipboard engine
 */
(function (global) {
  'use strict';

  var MF = global.MF;
  var Editor = MF && MF.Editor;
  if (!Editor) return;
  var H = Editor._internal;
  var STRUCTURAL_HISTORY = H.STRUCTURAL_HISTORY;
  var RICH_FIXED_CONTENT = H.RICH_FIXED_CONTENT;
  var sanitizeFootnoteId = H.sanitizeFootnoteId;
  var fragmentVisibleText = H.fragmentVisibleText;
  var RICH_BLOCK_TAG_RE = H.RICH_BLOCK_TAG_RE;
  var isMeaningfulInlineNode = H.isMeaningfulInlineNode;
  var restoreSelectionPoints = H.restoreSelectionPoints;
  var wrapInlineRunsInParagraphs = H.wrapInlineRunsInParagraphs;
  var cleanBoundary = H.cleanBoundary;
  var isShiftSelection = H.isShiftSelection;
  var visibleTextLength = H.visibleTextLength;

  /* ====================================================================== *
   * Smart Paste (URL over selection, Images -> .assets/, Clean HTML/MD,
   * Language-aware boundary spacing: Western words spaced, CJK exempted)
   * ====================================================================== */
  var WESTERN_WORD_CHAR = /[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u1E00-\u1EFF]/;
  var CJK_CHAR = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

  function isWesternWordChar(ch) { return !!ch && WESTERN_WORD_CHAR.test(ch); }
  function isCjkChar(ch) { return !!ch && CJK_CHAR.test(ch); }

  function computePasteSpaces(prevChar, text, nextChar) {
    var cleanText = String(text || '').replace(/\u200b/g, '');
    if (!cleanText) return { before: '', after: '' };
    var first = cleanText.charAt(0);
    var last = cleanText.charAt(cleanText.length - 1);
    var lead = (!/^\s/.test(cleanText) && !isCjkChar(prevChar) && !isCjkChar(first) &&
                isWesternWordChar(prevChar) && isWesternWordChar(first)) ? ' ' : '';
    var trail = (!/\s$/.test(cleanText) && !isCjkChar(last) && !isCjkChar(nextChar) &&
                 isWesternWordChar(last) && isWesternWordChar(nextChar)) ? ' ' : '';
    return { before: lead, after: trail };
  }

  function extractHtmlFragment(html) {
    var src = String(html || '');
    var startTag = '<!--StartFragment-->';
    var endTag = '<!--EndFragment-->';
    var s = src.indexOf(startTag);
    var e = src.lastIndexOf(endTag);
    if (s >= 0 && e > s) return src.slice(s + startTag.length, e);
    return src;
  }



  Editor.prototype.adjacentChars = function (view, range) {
    if (!view || !range) return { prev: '', next: '', hasInlineText: false, inCode: false };
    var startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    var inCode = !!(startEl && startEl.closest && startEl.closest('code,pre'));
    var host = (startEl && startEl.closest && startEl.closest('p,h1,h2,h3,h4,h5,h6,li,td,th')) || view;
    if (!view.contains(host)) host = view;
    var beforeText = '', afterText = '';
    try {
      var rBefore = document.createRange();
      rBefore.selectNodeContents(host);
      rBefore.setEnd(range.startContainer, range.startOffset);
      beforeText = fragmentVisibleText(rBefore.cloneContents());
    } catch (_) {}
    try {
      var rAfter = document.createRange();
      rAfter.selectNodeContents(host);
      rAfter.setStart(range.endContainer, range.endOffset);
      afterText = fragmentVisibleText(rAfter.cloneContents());
    } catch (_) {}
    return {
      prev: beforeText ? beforeText.charAt(beforeText.length - 1) : '',
      next: afterText ? afterText.charAt(0) : '',
      hasInlineText: !!(beforeText.trim() || afterText.trim()),
      inCode: inCode
    };
  };

  Editor.prototype.insertSmartPlainText = function (view, text) {
    var normalized = String(text || '').replace(/\r\n?/g, '\n');
    if (!normalized) return;
    this.syncRichHistoryCaret(view);
    var sel = global.getSelection();
    var range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    var adj = this.adjacentChars(view, range);
    var pad = (!adj.inCode && normalized.indexOf('\n') < 0)
      ? computePasteSpaces(adj.prev, normalized, adj.next)
      : { before: '', after: '' };
    this.exec('insertText', pad.before + normalized + pad.after);
    this.finishRichInput(view, STRUCTURAL_HISTORY, false);
  };

  Editor.prototype.onPaste = function (e) {
    var cd = e.clipboardData;
    if (!cd) return;
    var replacingDocSelection = this.editing < 0 && this.activeDocSelectionBounds();
    if (this.editing < 0 && !replacingDocSelection) return;

    // 1. Clipboard image paste -> save to .assets/ beside the document
    var items = cd.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file' && /^image\//i.test(items[i].type)) {
        var file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          var imageView = this.rich && this.activeView();
          if (imageView) this.syncRichHistoryCaret(imageView);
          this.pasteImageFile(file, replacingDocSelection);
          return;
        }
      }
    }

    if (replacingDocSelection && !this.deleteContentSelection()) return;
    if (this.editing < 0) return;
    var view = this.rich && this.activeView();
    if (view) this.syncRichHistoryCaret(view);

    var mfMd = cd.getData(TIMAEUS_MARKDOWN) || '';
    var plain = (cd.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    if (!this.rich) {
      if (replacingDocSelection) {
        var el = this.viewport.getMountedElement(this.editing);
        var ta = el && (el.querySelector('.mf-code-area, .mf-math-area') || el.querySelector('.mf-src'));
        if (ta) {
          e.preventDefault();
          this.replaceRawSelection(ta, mfMd || plain, ta.selectionStart, ta.selectionEnd);
        }
      }
      return;
    }
    if (mfMd) {
      e.preventDefault();
      this.pasteMarkdownBlocks(mfMd);
      return;
    }
    var html = cd.getData('text/html') || '';
    if (!view) return;
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) return;
    var range = sel.getRangeAt(0);

    // 2. Pasting a URL while text is selected -> turn selection into [text](url)!
    if (!range.collapsed && /^https?:\/\/\S+$/i.test(plain.trim())) {
      e.preventDefault();
      var url = plain.trim();
      var a = this.insertInline(range, 'a', 'mf-link', false);
      this.setLinkUrl(a, url);
      this.markChanged();
      return;
    }

    // 3. Multi-line Markdown block paste in a paragraph (fences, headings, tables, lists)
    if (!html && (/\n[ \t]*\n/.test(plain) ||
        (/\n/.test(plain) && /(?:^|\n)(?:#{1,6} |\x60{3}|[-*+] |\d+\. |> |\|.+\|)/.test(plain)))) {
      e.preventDefault();
      this.pasteMarkdownBlocks(plain);
      return;
    }

    var adj = this.adjacentChars(view, range);

    // 4. Sanitize rich HTML paste so external font/background styles and CF_HTML wrapper newlines never pollute prose
    if (html) {
      e.preventDefault();
      var largeBlockHtml = html.length > 65536 && /<(?:p|div|h[1-6]|ul|ol|blockquote|table|pre|hr)\b/i.test(html);
      var cleanFrag = this.cleanPastedHtml(html, plain, !largeBlockHtml && adj.hasInlineText);
      if (largeBlockHtml) {
        var blocks = document.createElement('div');
        blocks.innerHTML = cleanFrag;
        this.pasteMarkdownBlocks(MF.viewToMarkdown(blocks, Object.assign(this.ui.getRenderOpts(), { hadNewline: false })) || plain);
        return;
      }
      if (cleanFrag) {
        if (!/<[a-z!/]/i.test(cleanFrag)) {
          // Pure text after stripping <span>/styles -> insert via insertText to avoid Blink HTML SmartReplace quirks
          var probePlain = document.createElement('div');
          probePlain.innerHTML = cleanFrag;
          this.insertSmartPlainText(view, probePlain.textContent || plain);
          return;
        }
        var isBlockHtml = /<(?:p|div|h[1-6]|ul|ol|li|blockquote|table|pre|hr)\b/i.test(cleanFrag);
        var pad = { before: '', after: '' };
        if (!adj.inCode && !isBlockHtml) {
          var probe = document.createElement('div');
          probe.innerHTML = cleanFrag;
          pad = computePasteSpaces(adj.prev, probe.textContent || '', adj.next);
        }
        this.exec('insertHTML', (pad.before ? '&nbsp;' : '') + cleanFrag + (pad.after ? '&nbsp;' : ''));
        this.normalizeRichView(view);
        this.prepareQuoteMarkers(view);
        if (view.querySelector('table')) this.prepareTableTools(view);
        this.markChanged();
      }
      return;
    }

    // 5. Plain-text paste: bypass Chromium SmartReplace so CJK never gets stray spaces while Western words keep clean spacing
    if (plain) {
      e.preventDefault();
      this.insertSmartPlainText(view, plain);
    }
  };

  var EDITOR_CHROME_CLASSES = ['mf-delimiter', 'mf-quote-marker', 'mf-table-tools', 'mf-code-bar', 'mf-fn-label', 'mf-fn-back', 'mf-hash', 'mf-src-gutter'];
  var EDITOR_CHROME_SELECTOR = '.' + EDITOR_CHROME_CLASSES.join(', .');
  var DOC_SELECTION_SKIP = EDITOR_CHROME_SELECTOR + ', .mf-frontmatter > summary, .mf-refdef > summary, .mf-refdef-edit, script, style';
  var SELECTION_ATOM = '.mf-math-block, .mf-math-inline, .katex, img, hr, br';
  var SELECTION_BLOCK_PREFIX = /\n|^(?:[-*+] |\d+[.)] |> |\x60{3}|\$\$|\|)/;
  var TIMAEUS_MARKDOWN = 'application/x-timaeus-markdown';

  function isEditorChromeElement(el) {
    if (!el || el.nodeType !== 1 || !el.classList) return false;
    for (var i = 0; i < EDITOR_CHROME_CLASSES.length; i++) {
      if (el.classList.contains(EDITOR_CHROME_CLASSES[i])) return true;
    }
    return false;
  }


  function extractMathTex(node) {
    var tex = node.getAttribute('data-mf-tex');
    if (tex !== null) return tex;
    var ann = node.querySelector && node.querySelector('annotation[encoding="application/x-tex"]');
    return ann ? (ann.textContent || '') : (node.textContent || '');
  }


  function fragmentToPlainText(root) {
    var INLINE_ONLY = { STRONG: 1, B: 1, EM: 1, I: 1, U: 1, DEL: 1, S: 1, STRIKE: 1, MARK: 1, CODE: 1, A: 1, SUP: 1, SUB: 1, KBD: 1, SPAN: 1, FONT: 1, SMALL: 1, ABBR: 1, CITE: 1, Q: 1 };
    function walkInline(node) {
      if (node.nodeType === 3) return (node.nodeValue || '').replace(/\u200b/g, '');
      if (node.nodeType !== 1 || isEditorChromeElement(node)) return '';
      var tag = node.tagName;
      if (tag === 'BR') return '\n';
      if (tag === 'IMG') return node.getAttribute('alt') || '';
      if (node.classList && (node.classList.contains('katex') || node.classList.contains('mf-math-inline') || node.classList.contains('mf-math'))) {
        return extractMathTex(node);
      }
      var out = '';
      for (var i = 0; i < node.childNodes.length; i++) out += walkInline(node.childNodes[i]);
      return out;
    }
    function walkBlock(node) {
      if (node.nodeType === 3) return (node.nodeValue || '').replace(/\u200b/g, '');
      if (node.nodeType !== 1 || isEditorChromeElement(node)) return '';
      var tag = node.tagName;
      if (tag === 'BR') return '\n';
      if (tag === 'HR') return '---';
      if (tag === 'PRE') return (node.textContent || '').replace(/\u200b/g, '');
      if (node.classList && node.classList.contains('mf-math-block')) return extractMathTex(node);
      if (tag === 'TABLE') {
        var rows = [];
        for (var r = 0; r < node.rows.length; r++) {
          var cells = [];
          for (var c = 0; c < node.rows[r].cells.length; c++) cells.push(walkInline(node.rows[r].cells[c]).trim());
          rows.push(cells.join('\t'));
        }
        return rows.join('\n');
      }
      if (tag === 'UL' || tag === 'OL') {
        var items = [];
        for (var li = 0; li < node.children.length; li++) {
          if (node.children[li].tagName === 'LI') items.push(walkBlock(node.children[li]));
        }
        return items.join('\n');
      }
      if (INLINE_ONLY[tag] || tag === 'IMG') return walkInline(node);
      var parts = [], inlineBuf = '', hasBlock = false;
      for (var k = 0; k < node.childNodes.length; k++) {
        var ch = node.childNodes[k];
        if (ch.nodeType === 3 || (ch.nodeType === 1 && (INLINE_ONLY[ch.tagName] || ch.tagName === 'BR' || ch.tagName === 'IMG'))) {
          inlineBuf += walkInline(ch);
        } else if (ch.nodeType === 1 && !isEditorChromeElement(ch)) {
          hasBlock = true;
          if (inlineBuf.trim()) parts.push(inlineBuf);
          inlineBuf = '';
          var sub = walkBlock(ch);
          if (sub) parts.push(sub);
        }
      }
      if (inlineBuf && (!hasBlock || inlineBuf.trim())) parts.push(inlineBuf);
      return parts.join(tag === 'LI' ? '\n' : '\n\n');
    }
    return walkBlock(root);
  }

  Editor.prototype.isSelectionInsideSingleMarker = function (range) {
    if (!range) return false;
    var sEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    var eEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    var sMarker = sEl && sEl.closest ? sEl.closest('.mf-delimiter, .mf-quote-marker') : null;
    var eMarker = eEl && eEl.closest ? eEl.closest('.mf-delimiter, .mf-quote-marker') : null;
    return !!(sMarker && sMarker === eMarker);
  };

  Editor.prototype.cloneRangeWithInlineAncestors = function (range, stopContainer) {
    var frag = range.cloneContents();
    var cur = range.commonAncestorContainer;
    if (cur && cur.nodeType === 3) cur = cur.parentElement;
    var wrappers = [];
    while (cur && cur !== stopContainer && !RICH_BLOCK_TAG_RE.test(cur.tagName)) {
      if (cur.classList && (cur.classList.contains('mf-view') || cur.classList.contains('mf-block'))) break;
      if (isEditorChromeElement(cur)) break;
      var t = cur.tagName;
      if (/^(STRONG|B|EM|I|U|DEL|S|STRIKE|MARK|CODE|A|SUP|SUB|KBD)$/.test(t)) {
        if (!(t === 'CODE' && cur.parentElement && cur.parentElement.tagName === 'PRE')) wrappers.push(cur);
      }
      cur = cur.parentElement;
    }
    var out = frag;
    for (var w = 0; w < wrappers.length; w++) {
      var clone = wrappers[w].cloneNode(false);
      clone.appendChild(out);
      out = clone;
    }
    return out;
  };

  Editor.prototype.extractCleanSelection = function (range, withHtml) {
    var div = document.createElement('div');
    var stop = this.viewport.getContent();
    div.appendChild(this.cloneRangeWithInlineAncestors(range, stop));

    var drop = div.querySelectorAll(DOC_SELECTION_SKIP + ', .mf-block-blank, .mf-refdef');
    for (var i = 0; i < drop.length; i++) drop[i].remove();

    var wrappers = div.querySelectorAll('.mf-block, .mf-view');
    for (var w = wrappers.length - 1; w >= 0; w--) {
      var wrap = wrappers[w], parent = wrap.parentNode;
      if (!parent) continue;
      while (wrap.firstChild) parent.insertBefore(wrap.firstChild, wrap);
      wrap.remove();
    }

    var walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT, null);
    var tNode;
    while ((tNode = walker.nextNode())) {
      if (tNode.nodeValue && tNode.nodeValue.indexOf('\u200b') >= 0) {
        tNode.nodeValue = tNode.nodeValue.replace(/\u200b/g, '');
      }
    }

    var stripAttrs = ['data-mf-inline-id', 'data-mf-open', 'data-mf-close', 'data-mf-sep', 'data-mf-ref', 'data-mf-ref-style',
      'data-mf-fn-source', 'data-mf-fn-part', 'data-mf-fn-initial', 'data-task-at', 'data-mf-autolink', 'data-mf-url-text', 'data-mf-html-source', 'contenteditable', 'spellcheck'];
    var els = div.querySelectorAll('*');
    for (var e = 0; e < els.length; e++) {
      var el = els[e];
      for (var a = 0; a < stripAttrs.length; a++) el.removeAttribute(stripAttrs[a]);
      if (el.tagName === 'A' && el.hasAttribute('data-mf-url')) {
        var customHref = el.getAttribute('data-mf-url');
        if (customHref !== null) el.setAttribute('href', customHref);
      }
      if (el.classList) {
        el.classList.remove('mf-has-markers', 'mf-inline-context');
        if (el.hasAttribute('class') && !el.getAttribute('class').trim()) el.removeAttribute('class');
      }
      var cellAlign = (el.tagName === 'TH' || el.tagName === 'TD') && el.style ? el.style.textAlign : '';
      el.removeAttribute('style');
      if (cellAlign) el.style.textAlign = cellAlign;
    }

    return { html: withHtml === false ? '' : div.innerHTML, text: fragmentToPlainText(div) };
  };

  Editor.prototype.activeClipboardRange = function () {
    if (this.ui.getMode() === 'source' || this.ui.isModalOpen()) return null;
    var active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return null;
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    var range = sel.getRangeAt(0);
    if (!this.viewport.getContent() || !this.viewport.getContent().contains(range.commonAncestorContainer)) return null;
    if (this.isSelectionInsideSingleMarker(range)) return null;
    return range;
  };

  Editor.prototype.writeCleanClipboard = function (e, range) {
    if (!e.clipboardData) return false;
    var payload = this.extractCleanSelection(range);
    if (!payload.text && !payload.html) return false;
    e.clipboardData.setData('text/plain', payload.text);
    if (payload.html) e.clipboardData.setData('text/html', payload.html);
    e.preventDefault();
    return true;
  };

  Editor.prototype.docBlockRoot = function (idx, opts) {
    var el = this.viewport.getMountedElement(idx);
    if (el) return this.blockSelectionRoot(el);
    var root = document.createElement('div');
    root.innerHTML = MF.renderBlock(this.doc.getLi(), this.doc.getBlock(idx), opts, 0);
    return root;
  };

  Editor.prototype.docBlockRange = function (root, start, end) {
    var range = document.createRange();
    range.selectNodeContents(root);
    if (start > 0) {
      var a = this.pointAtCharOffset(root, start);
      range.setStart(a.node, a.offset);
    }
    if (end !== Infinity) {
      var f = this.pointAtCharOffset(root, end);
      range.setEnd(f.node, f.offset);
    }
    return range;
  };

  Editor.prototype.markdownFromSelectionRange = function (range, opts) {
    if (range.collapsed) return '';
    var root = document.createElement('div');
    root.appendChild(this.cloneRangeWithInlineAncestors(range, this.viewport.getContent()));
    root.querySelectorAll(DOC_SELECTION_SKIP).forEach(function (el) { el.remove(); });
    if (!root.textContent.replace(/\u200b/g, '') && !root.querySelector('img,hr,.mf-math-block')) return '';
    // A partial range contains only the selected fragment of a note.
    root.querySelectorAll('[data-mf-fn-source]').forEach(function (el) { el.removeAttribute('data-mf-fn-source'); });
    return MF.viewToMarkdown(root, opts);
  };

  function sourceSliceOffset(raw, offset) {
    if (offset === Infinity) return raw.length;
    // DOM text uses LF even for a block read from a CRLF document.
    for (var i = raw.indexOf('\r\n'); i >= 0 && i < offset; i = raw.indexOf('\r\n', i + 2)) offset++;
    return Math.min(offset, raw.length);
  }

  Editor.prototype.extractDocSelectionPayload = function (bounds, markdownOnly) {
    bounds = bounds || this.getDocSelectionBounds();
    if (!bounds) return null;
    var blocks = this.doc.getBlocks(), li = this.doc.getLi();
    var first = bounds.start.blockIdx, last = bounds.end.blockIdx;
    var md = [], text = [], html = [];
    if (this.ui.getMode() === 'source') {
      for (var i = first; i <= last; i++) {
        var raw = MF.blockText(li, blocks[i]);
        md.push(raw.slice(i === first ? sourceSliceOffset(raw, bounds.start.charOffset) : 0,
          i === last ? sourceSliceOffset(raw, bounds.end.charOffset) : raw.length));
      }
      var source = md.join('');
      return { text: source, html: '', markdown: source };
    }

    var total = 0;
    for (var j = first; !markdownOnly && j <= last && total <= 4 * 1024 * 1024; j++) total += MF.blockCharLen(li, blocks[j]);
    var withHtml = !markdownOnly && total <= 4 * 1024 * 1024;
    var opts = this.ui.getRenderOpts();
    var textOpts = Object.assign({}, opts, { katex: false });
    var clipOpts = Object.assign({}, opts, { forClipboard: true, katex: last - first < 100 && opts.katex });
    var sliceOpts = Object.assign({}, opts, { hadNewline: false });
    for (var idx = first; idx <= last; idx++) {
      var b = blocks[idx];
      var bRaw = MF.blockText(li, b);
      var start = idx === first ? bounds.start.charOffset : 0;
      var end = idx === last ? bounds.end.charOffset : Infinity;
      // A rendered definition is a single source block. Its preview has no
      // character offsets that can be mapped back to the original Markdown.
      if (b.type === 'refdef') {
        if (end > start) md.push(bRaw);
        continue;
      }
      var root = null;
      if ((start > 0 || (end !== Infinity && end > 0)) && b.type !== 'blank') {
        root = this.docBlockRoot(idx, opts);
        var length = this.charOffsetAtPoint(root, root, root.childNodes.length);
        if (end >= length) end = Infinity;
        if (start > 0 && start >= length) start = Infinity;
      }
      if (start === 0 && end === Infinity) {
        md.push(bRaw);
        if (!markdownOnly && b.type !== 'blank' && !b.empty) {
          text.push(MF.blockToPlainText(li, b, textOpts));
          if (withHtml) html.push(MF.renderBlock(li, b, clipOpts, 0));
        }
      } else if (b.type !== 'blank' && end > 0 && start !== Infinity) {
        root = root || this.docBlockRoot(idx, opts);
        var range = this.docBlockRange(root, start, end);
        md.push(this.markdownFromSelectionRange(range, sliceOpts));
        if (!markdownOnly && !range.collapsed) {
          var payload = this.extractCleanSelection(range, withHtml);
          if (payload.text || payload.html) text.push(payload.text);
          if (withHtml && payload.html) html.push(payload.html);
        }
        if (idx < last && /\n$/.test(bRaw)) md.push(/\r\n$/.test(bRaw) ? '\r\n' : '\n');
      } else if (idx < last && /\n$/.test(bRaw)) {
        md.push(/\r\n$/.test(bRaw) ? '\r\n' : '\n');
      }
    }
    return { text: text.join('\n\n'), html: html.join('\n'), markdown: md.join('') };
  };

  Editor.prototype.writeDocClipboard = function (e, bounds, markdownOnly) {
    if (!e.clipboardData || !bounds) return false;
    var payload = this.extractDocSelectionPayload(bounds, markdownOnly);
    e.clipboardData.setData('text/plain', markdownOnly ? payload.markdown : payload.text);
    if (payload.html) e.clipboardData.setData('text/html', payload.html);
    if (!markdownOnly && payload.markdown && bounds.start.blockIdx !== bounds.end.blockIdx) {
      e.clipboardData.setData(TIMAEUS_MARKDOWN, payload.markdown);
    }
    e.preventDefault();
    return true;
  };

  Editor.prototype.copyDocSelectionDirect = function (cut, markdownOnly) {
    var bounds = this.activeDocSelectionBounds();
    if (!bounds) return false;
    var self = this;
    var sel = global.getSelection();
    var probe = null;
    // Chromium may skip native Copy when the visible part of the range is
    // empty. Dispatch a real clipboard event with a temporary selection.
    if (sel.isCollapsed) {
      probe = document.createElement('span');
      probe.textContent = ' ';
      probe.style.cssText = 'position:fixed;left:-10000px;white-space:pre;user-select:text';
      document.body.appendChild(probe);
      sel.selectAllChildren(probe);
    }
    var copied = false;
    function copy(e) {
      copied = self.writeDocClipboard(e, bounds, markdownOnly);
      if (copied) e.stopImmediatePropagation();
    }
    document.addEventListener('copy', copy, true);
    try {
      document.execCommand('copy');
    } finally {
      document.removeEventListener('copy', copy, true);
      if (probe) {
        probe.remove();
        this.syncDocSelectionVisual();
      }
    }
    return copied && (!cut || this.deleteContentSelection());
  };

  Editor.prototype.onCopy = function (e) {
    if (this.writeDocClipboard(e, this.activeDocSelectionBounds())) return;
    var range = this.activeClipboardRange();
    if (range) this.writeCleanClipboard(e, range);
  };

  Editor.prototype.onCut = function (e) {
    if (this.writeDocClipboard(e, this.activeDocSelectionBounds())) {
      this.deleteContentSelection();
      return;
    }
    var range = this.activeClipboardRange();
    if (!range) return;
    this.writeCleanClipboard(e, range);

    if (this.editing < 0) {
      if (this.contentSelectionBlocks(range).length) this.deleteContentSelection();
      return;
    }

    if (this.rich) {
      var view = this.activeView();
      if (!view || !view.contains(range.commonAncestorContainer)) return;
      var delRange = range.cloneRange();
      function expandBoundary(isStart) {
        var c = isStart ? delRange.startContainer : delRange.endContainer;
        var el = c.nodeType === 1 ? c : c.parentElement;
        var delim = el && el.closest ? el.closest('.mf-delimiter') : null;
        if (!delim || !view.contains(delim)) return;
        var ownerId = delim.getAttribute('data-mf-for');
        var owner = ownerId ? view.querySelector('[data-mf-inline-id="' + ownerId + '"]') : null;
        if (!owner) return;
        var isOpen = delim.getAttribute('data-mf-role') === 'open';
        if (isStart) { if (isOpen) delRange.setStartBefore(owner); else delRange.setStartAfter(owner); }
        else { if (isOpen) delRange.setEndBefore(owner); else delRange.setEndAfter(owner); }
      }
      expandBoundary(true);
      expandBoundary(false);
      this.deleteRangeInRichView(view, delRange);
      this.reconcileInlineMarkers(view);
      this.updateContext();
    }
  };

  Editor.prototype.cleanPastedHtml = function (html, fallbackPlain, inlineContext) {
    try {
      var fragment = extractHtmlFragment(html);
      var doc = new DOMParser().parseFromString(MF.sanitizeFragment(fragment), 'text/html');
      var allowed = { P: 1, BR: 1, STRONG: 1, B: 1, EM: 1, I: 1, U: 1, DEL: 1, S: 1, MARK: 1, CODE: 1, PRE: 1, A: 1, IMG: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, UL: 1, OL: 1, LI: 1, BLOCKQUOTE: 1, TABLE: 1, THEAD: 1, TBODY: 1, TR: 1, TH: 1, TD: 1, HR: 1, SUP: 1, SUB: 1, KBD: 1 };
      var dedupTags = { strong: 1, em: 1, u: 1, del: 1, mark: 1, code: 1 };
      function scrub(root, active) {
        var out = '';
        for (var i = 0; i < root.childNodes.length; i++) {
          var n = root.childNodes[i];
          if (n.nodeType === 3) { out += MF.escapeHtml(n.nodeValue.replace(/\u200b/g, '')); continue; }
          if (n.nodeType !== 1) continue;
          var tag = n.tagName;
          if (/^(SCRIPT|STYLE|META|LINK|HEAD|SVG)$/.test(tag)) continue;
          if (isEditorChromeElement(n)) continue;
          if (tag === 'SUP' && n.classList && n.classList.contains('mf-fnref')) {
            var fnId = sanitizeFootnoteId(n.textContent || n.getAttribute('data-fn-id') || '');
            if (fnId) {
              var escId = MF.escapeHtml(fnId);
              out += '<sup class="mf-fnref" id="fnref-' + escId + '" data-fn-id="' + escId + '"><a href="#fn-' + escId + '" draggable="false" title="单击编辑脚注引用 · Ctrl+点击跳转到脚注">' + escId + '</a></sup>';
            }
            continue;
          }
          var low = tag.toLowerCase();
          if (tag === 'B') low = 'strong';
          if (tag === 'I') low = 'em';
          if (tag === 'S') low = 'del';
          if (tag === 'BR' || tag === 'HR') { out += '<' + low + '>'; continue; }
          if (tag === 'IMG') {
            var src = MF.inline.safeUrl(n.getAttribute('src') || '');
            var alt = n.getAttribute('alt') || '';
            if (src && src !== '#') out += '<img class="mf-img" src="' + MF.escapeHtml(src) + '" alt="' + MF.escapeHtml(alt) + '">';
            continue;
          }
          var nextActive = active;
          if (allowed[tag] && dedupTags[low] && !active[low]) {
            nextActive = Object.assign({}, active);
            nextActive[low] = true;
          }
          var inner = scrub(n, nextActive);
          if (!allowed[tag]) { out += inner; continue; }
          if (dedupTags[low] && active[low]) { out += inner; continue; }
          if (tag === 'A') {
            var href = MF.inline.safeUrl(n.getAttribute('href') || '');
            out += '<a class="mf-link" href="' + MF.escapeHtml(href) + '" data-mf-url="' + MF.escapeHtml(href) + '">' + inner + '</a>';
            continue;
          }
          out += '<' + low + '>' + inner + '</' + low + '>';
        }
        return out;
      }
      var res = scrub(doc.body, {}).replace(/^[\r\n]+|[\r\n]+$/g, '');
      if (inlineContext) {
        var singleP = /^<p>([\s\S]*)<\/p>$/i.exec(res);
        if (singleP && !/<p\b|<\/p>/i.test(singleP[1])) res = singleP[1];
      }
      var plainStr = String(fallbackPlain || '').replace(/\u200b/g, '');
      if (!/^[ \t\u00a0]/.test(plainStr)) res = res.replace(/^(?:[ \t\u00a0]|&nbsp;)+/, '');
      if (!/[ \t\u00a0]$/.test(plainStr)) res = res.replace(/(?:[ \t\u00a0]|&nbsp;)+$/, '');
      return res || MF.escapeHtml(plainStr);
    } catch (e) {
      return MF.escapeHtml(fallbackPlain);
    }
  };

  Editor.prototype.pasteMarkdownBlocks = function (mdText) {
    var idx = this.editing;
    if (idx < 0) return;
    var view = this.activeView();
    if (!view) return;
    var sel = global.getSelection();
    this.syncMarkerState();
    var opts = Object.assign(this.ui.getRenderOpts(), { hadNewline: false });
    var range = sel && sel.rangeCount && sel.getRangeAt(0);
    var before = '', after = '';
    if (range && view.contains(range.commonAncestorContainer)) {
      var left = document.createRange(), right = document.createRange();
      left.selectNodeContents(view);
      right.selectNodeContents(view);
      left.setEnd(range.startContainer, range.startOffset);
      right.setStart(range.endContainer, range.endOffset);
      before = this.markdownFromSelectionRange(left, opts);
      after = this.markdownFromSelectionRange(right, opts);
    } else {
      before = MF.viewToMarkdown(view, opts);
    }
    var combined = mdText;
    if (before) combined = before.replace(/\n+$/, '') + '\n\n' + combined.replace(/^\n+/, '');
    if (after) combined = combined.replace(/\n+$/, '') + '\n\n' + after.replace(/^\n+/, '');
    if (combined && !/\n$/.test(combined) && (after || idx + 1 < this.doc.blockCount())) combined += '\n';
    if (combined === this.doc.getBlockText(idx)) {
      this.commit(true);
      return;
    }
    this.clearDocSelection(false);
    this.endEditSession();
    var el = this.viewport.getMountedElement(idx);
    this.cleanupWidgets(el);
    this.doc.applyEdit(idx, combined);
  };

  Editor.prototype.pasteImageFile = async function (file, bounds) {
    var editor = this;
    var block = editor.doc.getBlock(editor.editing);
    if (!bounds && !block) return false;
    var docId = editor.doc.getDocId(), filePath = editor.window.getFilePath(), rich = editor.rich;
    var session = editor._editSession;
    var mode = bounds && editor.ui.getMode();
    var selection = bounds && editor._docSel;
    // The editor adapter exposes the line index and blocks. Model edits replace
    // block objects, and loading or changing syntax can replace the line index.
    var lineIndex = bounds && editor.doc.getLi();
    var blocks = bounds && editor.doc.getBlocks().slice();

    function samePoint(a, b) {
      return a.blockId === b.blockId && a.blockIdx === b.blockIdx && a.charOffset === b.charOffset;
    }

    function isCurrent() {
      if (editor.doc.getDocId() !== docId || editor.window.getFilePath() !== filePath ||
          !editor.window.isCurrentEditor(editor) || session !== editor._editSession) return false;
      if (bounds) {
        if (editor.editing >= 0 || editor.ui.getMode() !== mode ||
            editor._docSel !== selection || editor.doc.getLi() !== lineIndex) return false;
        var current = editor.activeDocSelectionBounds();
        if (!current || current.reversed !== bounds.reversed ||
            !samePoint(current.start, bounds.start) || !samePoint(current.end, bounds.end)) return false;
        var liveBlocks = editor.doc.getBlocks();
        return liveBlocks.length === blocks.length &&
          blocks.every(function (b, i) { return b === liveBlocks[i]; });
      }
      var activeBlock = editor.doc.getBlock(editor.editing);
      return editor.rich === rich && activeBlock && activeBlock.id === block.id;
    }

    var saved;
    try {
      var dataUrl = await new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || '')); };
        reader.onerror = function () { reject(reader.error); };
        reader.onabort = function () { resolve(''); };
        reader.readAsDataURL(file);
      });
      var comma = dataUrl.indexOf(',');
      var base64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
      if (!base64 || !isCurrent()) return false;
      var ext = (file.type && file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      saved = await global.PF.saveImage(filePath, base64, ext);
    } catch (err) {
      if (isCurrent()) editor.ui.toast('保存图片失败：' + (err && err.message || err), 'error');
      return false;
    }
    if (!isCurrent()) {
      if (bounds && saved && !saved.error && saved.src && editor.window.isCurrentEditor(editor)) {
        editor.toastUnusedPastedImage(saved);
      }
      return false;
    }
    if (!saved || saved.error || (bounds && (typeof saved.src !== 'string' || !saved.src))) {
      editor.ui.toast('保存图片失败：' + (saved && saved.error || ''), 'error');
      return false;
    }

    if (bounds) return editor.replaceDocSelectionWithImage(bounds, saved);

    if (rich) {
      var view = editor.activeView();
      if (!view) return false;
      view.focus({ preventScroll: true });
      editor.ensureViewSelection(view);
      editor.syncRichHistoryCaret(view);
      var resolved = MF.inline.resolveUrl(saved.src, editor.ui.getRenderOpts());
      editor.exec('insertHTML', '<img class="mf-img" src="' + MF.escapeHtml(resolved) + '" alt="图片">');
      editor.markChanged();
      editor.ui.toast('已插入图片 ' + saved.src);
      return true;
    }
    var el = editor.viewport.getMountedElement(editor.editing);
    var ta = el && el.querySelector('.mf-src');
    if (!ta) return false;
    editor.replaceRawSelection(ta, '![](' + saved.src + ')', ta.selectionStart, ta.selectionEnd);
    return true;
  };

  Editor.prototype.toastUnusedPastedImage = function (saved) {
    var location = saved.path || (!/^data:/i.test(saved.src) && saved.src);
    if (location) this.ui.toast('图片已保存，未插入：' + location);
    else this.ui.toast('选区已变化，请重新粘贴图片。');
  };


  Editor.prototype.richBoundary = function (view, up) {
    var sel = global.getSelection();
    if (!sel || !sel.isCollapsed || !view.contains(sel.anchorNode)) return false;
    var test = document.createRange();
    test.selectNodeContents(view);
    if (up) test.setEnd(sel.anchorNode, sel.anchorOffset);
    else test.setStart(sel.anchorNode, sel.anchorOffset);
    var frag = test.cloneContents();
    var ignore = frag.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
    for (var i = 0; i < ignore.length; i++) ignore[i].remove();
    if (frag.querySelector('img')) return false;
    return cleanBoundary(frag.textContent).length === 0;
  };

  Editor.prototype.caretRangeAtPoint = function (x, y) {
    if (document.caretRangeFromPoint) {
      try { return document.caretRangeFromPoint(x, y); } catch (_) { return null; }
    }
    if (document.caretPositionFromPoint) {
      try {
        var pos = document.caretPositionFromPoint(x, y);
        if (pos && pos.offsetNode) {
          var r = document.createRange();
          r.setStart(pos.offsetNode, pos.offset);
          r.collapse(true);
          return r;
        }
      } catch (_) {}
    }
    return null;
  };



  Editor.prototype.isScrollbarEvent = function (e) {
    var scroller = this.viewport.getScroller();
    if (e.target !== scroller) return false;
    var rect = scroller.getBoundingClientRect();
    return e.clientX >= rect.left + scroller.clientWidth || e.clientY >= rect.top + scroller.clientHeight;
  };

  Editor.prototype.blockSelectionRoot = function (el) {
    return el.querySelector('.mf-view') || el.querySelector('.mf-source') || el;
  };

  function atomText(node) {
    if (node.tagName === 'IMG') return node.getAttribute('alt') || '';
    if (node.tagName === 'HR') return '---';
    if (node.tagName === 'BR') return '\n';
    return extractMathTex(node);
  }



  // Walk both directions over the same units. Math and images have visible
  // text but can only be addressed before or after the element by a DOM Range.
  function walkSelectionText(parent, visit) {
    for (var node = parent.firstChild, i = 0; node; node = node.nextSibling, i++) {
      if (node.nodeType === 3) {
        if (visit(node, node.nodeValue, i, false)) return true;
      } else if (node.nodeType === 1 && !node.matches(DOC_SELECTION_SKIP)) {
        if (node.matches(SELECTION_ATOM)) {
          if (visit(node, atomText(node), i, true)) return true;
        } else if (walkSelectionText(node, visit)) return true;
      }
    }
    return false;
  }

  Editor.prototype.charOffsetAtPoint = function (view, node, offset) {
    if (!view || !node || !view.contains(node)) return 0;
    var prefix = document.createRange();
    prefix.setStart(view, 0);
    prefix.setEnd(node, offset);
    var length = 0;
    walkSelectionText(view, function (leaf, value, index, atom) {
      if (!atom && leaf === node) {
        length += visibleTextLength(value.slice(0, offset));
        return true;
      }
      if (atom && leaf.contains(node)) {
        if (offset > 0) length += Math.max(1, visibleTextLength(value));
        return true;
      }
      var end = atom ? prefix.comparePoint(leaf.parentNode, index + 1) : prefix.comparePoint(leaf, value.length);
      if (end > 0) return true;
      length += atom ? Math.max(1, visibleTextLength(value)) : visibleTextLength(value);
      return false;
    });
    return length;
  };

  Editor.prototype.pointAtCharOffset = function (view, targetOffset) {
    if (!view) return null;
    if (targetOffset === Infinity) return { node: view, offset: view.childNodes.length };
    var remaining = Math.max(0, targetOffset);
    var point = { node: view, offset: 0 };
    walkSelectionText(view, function (leaf, value, index, atom) {
      var length = visibleTextLength(value);
      if (atom) {
        length = Math.max(1, length);
        point = { node: leaf.parentNode, offset: index + (remaining > length / 2 ? 1 : 0) };
      } else {
        var offset = Math.min(remaining, length);
        if (value.length !== length) {
          offset = 0;
          var count = 0;
          while (offset < value.length && count < remaining) {
            if (value.charCodeAt(offset++) !== 0x200b) count++;
          }
        }
        point = { node: leaf, offset: offset };
      }
      if (remaining <= length) return true;
      remaining -= length;
      return false;
    });
    return point;
  };

  Editor.prototype.edgeTextPoint = function (view, atStart) {
    return this.pointAtCharOffset(view, atStart ? 0 : Infinity);
  };

  Editor.prototype.docPointFromDom = function (node, offset) {
    var idx = this.blockIndexFrom(node && (node.nodeType === 1 ? node : node.parentElement));
    var el = this.viewport.getMountedElement(idx);
    var b = this.doc.getBlock(idx);
    if (!el || !b) return null;
    var root = this.blockSelectionRoot(el);
    if (!root.contains(node)) return null;
    return { blockIdx: idx, blockId: b.id, charOffset: this.charOffsetAtPoint(root, node, offset) };
  };

  Editor.prototype.resolveDocPoint = function (x, y) {
    var pt = this.resolveSelectionPoint(x, y);
    return pt && this.docPointFromDom(pt.node, pt.offset);
  };

  Editor.prototype.resolveBlockIdx = function (pt) {
    var idx = pt.blockId == null ? -1 : this.doc.indexOfId(pt.blockId);
    return idx >= 0 ? idx : Math.min(this.doc.blockCount() - 1, Math.max(0, pt.blockIdx));
  };

  Editor.prototype.getDocSelectionBounds = function () {
    if (!this._docSel || !this.doc.blockCount()) return null;
    var anchor = Object.assign({}, this._docSel.anchor, { blockIdx: this.resolveBlockIdx(this._docSel.anchor) });
    var focus = Object.assign({}, this._docSel.focus, { blockIdx: this.resolveBlockIdx(this._docSel.focus) });
    if (anchor.blockIdx === focus.blockIdx && anchor.charOffset === focus.charOffset) return null;
    var reversed = anchor.blockIdx > focus.blockIdx ||
      (anchor.blockIdx === focus.blockIdx && anchor.charOffset > focus.charOffset);
    return { start: reversed ? focus : anchor, end: reversed ? anchor : focus, reversed: reversed };
  };

  Editor.prototype.hasDocSelection = function () {
    return !!this.getDocSelectionBounds();
  };

  Editor.prototype.hasMultiBlockDocSelection = function () {
    var bounds = this.getDocSelectionBounds();
    return !!(bounds && bounds.start.blockIdx !== bounds.end.blockIdx);
  };

  Editor.prototype.clearDocSelection = function (keepAnchor) {
    if (this._docSel) global.getSelection().removeAllRanges();
    this._docSel = null;
    if (!keepAnchor) this._selAnchor = null;
  };

  Editor.prototype.canUseDocSelection = function () {
    var active = document.activeElement;
    return !!(this.ui.getMode() && !this.ui.isModalOpen() && this.ui.isDocumentOpen() &&
      !(active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)));
  };

  Editor.prototype.activeDocSelectionBounds = function () {
    return this._docSel && this.canUseDocSelection() ? this.getDocSelectionBounds() : null;
  };

  Editor.prototype.selectDocument = function () {
    var blocks = this.doc.getBlocks();
    var first = 0, last = blocks.length - 1;
    while (first <= last && (blocks[first].type === 'blank' || blocks[first].empty)) first++;
    while (first <= last && (blocks[last].type === 'blank' || blocks[last].empty)) last--;
    if (first > last) return false;
    this._selAnchor = { blockIdx: first, blockId: blocks[first].id, charOffset: 0 };
    this._docSel = { anchor: this._selAnchor, focus: { blockIdx: last, blockId: blocks[last].id, charOffset: Infinity } };
    this.syncDocSelectionVisual();
    return true;
  };

  Editor.prototype.closeSelectionEditor = function () {
    var el = this.viewport.getMountedElement(this.editing);
    var view = this.rich && el && el.querySelector('.mf-view');
    if (!view || this.changed) return this.commit(false);
    this.exitRichInPlace(el, view);
    return true;
  };

  Editor.prototype.startShiftSelection = function (e) {
    var sel = global.getSelection();
    var view = this.rich && this.activeView();
    var nativeAnchor = sel && this.docPointFromDom(sel.anchorNode, sel.anchorOffset);
    var anchor = (view && view.contains(sel.anchorNode) && nativeAnchor) ||
      (this._docSel && this._docSel.anchor) || nativeAnchor || this._selAnchor;
    var focus = this.resolveDocPoint(e.clientX, e.clientY);
    if (!anchor || !focus) return;

    var sameEditingBlock = view && this.editing === this.resolveBlockIdx(anchor) &&
      this.editing === this.resolveBlockIdx(focus);
    e.preventDefault();
    if (!sameEditingBlock && this.editing >= 0 && !this.closeSelectionEditor()) return;
    this._shiftClicked = true;
    this._selAnchor = anchor;
    var idx = this.resolveBlockIdx(anchor);
    if (idx === this.resolveBlockIdx(focus)) {
      this.clearDocSelection(true);
      var el = this.viewport.getMountedElement(idx);
      if (el) {
        var root = this.blockSelectionRoot(el);
        var a = this.pointAtCharOffset(root, anchor.charOffset);
        var f = this.pointAtCharOffset(root, focus.charOffset);
        restoreSelectionPoints(sel, a.node, a.offset, f.node, f.offset);
      }
      this.scheduleContext();
      return;
    }

    this._shiftSelecting = true;
    this._docSel = { anchor: anchor, focus: focus };
    this.syncDocSelectionVisual();
  };

  Editor.prototype.syncDocSelectionVisual = function () {
    if (!this._docSel || this._syncingDocSel) return;
    var bounds = this.getDocSelectionBounds();
    var first = null, last = null, firstIdx = Infinity, lastIdx = -1;
    if (bounds) {
      this.viewport.forEachMounted(function (el, idx) {
        if (idx < bounds.start.blockIdx || idx > bounds.end.blockIdx || el.classList.contains('mf-block-blank')) return;
        if (idx < firstIdx) { first = el; firstIdx = idx; }
        if (idx > lastIdx) { last = el; lastIdx = idx; }
      });
    }
    var sel = global.getSelection();
    this._syncingDocSel = true;
    try {
      if (!first || !last) {
        if (sel.rangeCount) sel.removeAllRanges();
      } else {
        var firstRoot = this.blockSelectionRoot(first);
        var lastRoot = this.blockSelectionRoot(last);
        var start = this.pointAtCharOffset(firstRoot, firstIdx === bounds.start.blockIdx ? bounds.start.charOffset : 0);
        var end = this.pointAtCharOffset(lastRoot, lastIdx === bounds.end.blockIdx ? bounds.end.charOffset : Infinity);
        var a = bounds.reversed ? end : start;
        var f = bounds.reversed ? start : end;
        if (sel.anchorNode !== a.node || sel.anchorOffset !== a.offset || sel.focusNode !== f.node || sel.focusOffset !== f.offset) {
          restoreSelectionPoints(sel, a.node, a.offset, f.node, f.offset);
        }
      }
    } finally {
      this._syncingDocSel = false;
    }
    this.scheduleContext();
  };

  Editor.prototype.exitRichInPlace = function (el, view) {
    if (!el || !view) return;
    var idx = this.editing;
    var hadTableTools = !!view.querySelector('.mf-table-tools');
    this.updateInlineMarkers(null, []);
    var qMarkers = view.querySelectorAll('.mf-quote-marker');
    for (var q = 0; q < qMarkers.length; q++) qMarkers[q].remove();
    this.removeTableTools(view);
    view.removeAttribute('contenteditable');
    var editableChildren = view.querySelectorAll(RICH_FIXED_CONTENT + ', .mf-fnref');
    for (var i = 0; i < editableChildren.length; i++) editableChildren[i].removeAttribute('contenteditable');
    this.endEditSession();
    this.cleanupWidgets(el);
    if (document.activeElement && el.contains(document.activeElement) && document.activeElement.blur) {
      document.activeElement.blur();
    }
    if (hadTableTools && idx >= 0) this.viewport.invalidate(idx);
    this.ui.updateChrome();
    this.scheduleContext();
  };

  Editor.prototype.beginCrossBlockDrag = function (origin) {
    if (!this.closeSelectionEditor()) return false;
    origin.idx = this.resolveBlockIdx(origin.anchorDocPoint);
    return true;
  };

  Editor.prototype.resolveSelectionPoint = function (clientX, clientY) {
    var content = this.viewport.getContent();
    var scroller = this.viewport.getScroller();
    if (!content || !scroller) return null;
    var sRect = scroller.getBoundingClientRect();
    var cx = Math.max(sRect.left + 2, Math.min(sRect.left + scroller.clientWidth - 2, clientX));
    var cy = Math.max(sRect.top + 2, Math.min(sRect.top + scroller.clientHeight - 2, clientY));

    var hit = document.elementFromPoint(cx, cy);
    var hitBlock = hit && hit.closest('.mf-block:not(.mf-block-blank)');
    var atom = hitBlock && hit.closest(SELECTION_ATOM);
    if (atom && content.contains(atom)) {
      atom = atom.closest('.mf-math-block') || atom;
      var rect = atom.getBoundingClientRect();
      var index = Array.prototype.indexOf.call(atom.parentNode.childNodes, atom);
      return { node: atom.parentNode, offset: index + (cx >= rect.left + rect.width / 2 ? 1 : 0) };
    }

    var r = this.caretRangeAtPoint(cx, cy);
    if (r && r.startContainer && content.contains(r.startContainer) && r.startContainer !== content) {
      var el = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
      var blk = el && el.closest ? el.closest('.mf-block') : null;
      if (blk && (!hitBlock || blk === hitBlock) && !blk.classList.contains('mf-block-blank') &&
          this.blockSelectionRoot(blk).contains(r.startContainer)) {
        return { node: r.startContainer, offset: r.startOffset };
      }
    }

    var blocks = content.querySelectorAll('.mf-block:not(.mf-block-blank)');
    if (!blocks.length) return null;
    var targetBlock = null, position = 'inside', bestDist = Infinity;
    for (var i = 0; i < blocks.length; i++) {
      var br = blocks[i].getBoundingClientRect();
      if (br.height <= 0) continue;
      if (cy >= br.top && cy <= br.bottom) {
        targetBlock = blocks[i];
        position = 'inside';
        break;
      }
      var d = cy < br.top ? (br.top - cy) : (cy - br.bottom);
      if (d < bestDist) {
        bestDist = d;
        targetBlock = blocks[i];
        position = cy < br.top ? 'above' : 'below';
      }
    }
    if (!targetBlock) return null;
    var view = this.blockSelectionRoot(targetBlock);
    var vr = view.getBoundingClientRect();
    if (position === 'inside' && vr.width > 0) {
      var clampedX = Math.max(vr.left + 2, Math.min(vr.right - 2, cx));
      var r2 = this.caretRangeAtPoint(clampedX, cy);
      if (r2 && view.contains(r2.startContainer)) {
        return { node: r2.startContainer, offset: r2.startOffset };
      }
      return this.edgeTextPoint(view, cx <= vr.left);
    }
    return this.edgeTextPoint(view, position === 'above');
  };

  Editor.prototype.updateDragSelection = function (x, y) {
    var origin = this._dragOrigin;
    if (!this._shiftSelecting && !origin) return false;
    var focus = this.resolveDocPoint(x, y);
    if (!focus) return false;
    if (this._shiftSelecting && this._docSel) {
      this._docSel.focus = focus;
    } else if (origin) {
      if (!origin.crossed && origin.idx !== focus.blockIdx) {
        if (origin.fromEditing && this.editing >= 0 && !this.beginCrossBlockDrag(origin)) return false;
        origin.crossed = true;
        this.dragged = true;
      }
      if (!origin.crossed && !(origin.fromLink && this.dragged)) return false;
      this._docSel = { anchor: origin.anchorDocPoint, focus: focus };
      this._selAnchor = origin.anchorDocPoint;
    }
    this.syncDocSelectionVisual();
    return true;
  };

  Editor.prototype.syncSelectionAfterRender = function (first, last) {
    var scrollTop = this.viewport.getScrollTop();
    if (this.mouseSelecting && this._dragLastPoint && scrollTop !== this._dragScrollTop) {
      this._dragScrollTop = scrollTop;
      if (this.updateDragSelection(this._dragLastPoint.x, this._dragLastPoint.y)) return;
    }
    // A clean caret can be remembered after its editing block leaves the
    // overscan window. Keep nearby edits and unsaved changes mounted.
    if (!this.mouseSelecting && this.rich && !this.changed && !this.composing && this._selAnchor &&
        (this.editing < first - 80 || this.editing > last + 80)) {
      var idx = this.editing;
      var el = this.viewport.getMountedElement(idx);
      var view = el && el.querySelector('.mf-view');
      if (view && global.getSelection().isCollapsed) {
        this.exitRichInPlace(el, view);
        this.viewport.invalidate(idx);
      }
    }
    this.syncDocSelectionVisual();
  };

  Editor.prototype.stopDragScroll = function () {
    if (this._dragScrollRaf) {
      cancelAnimationFrame(this._dragScrollRaf);
      this._dragScrollRaf = 0;
    }
  };

  Editor.prototype.updateDragScroll = function () {
    var self = this;
    var scroller = this.viewport.getScroller();
    if (!scroller || !(this._shiftSelecting || (this._dragOrigin && this._dragOrigin.crossed)) || !this._dragLastPoint) {
      this.stopDragScroll();
      return;
    }
    var sRect = scroller.getBoundingClientRect();
    var y = this._dragLastPoint.y;
    var edge = 36;
    var delta = 0;
    if (y < sRect.top + edge) delta = -Math.max(4, Math.round((sRect.top + edge - y) * 0.45));
    else if (y > sRect.bottom - edge) delta = Math.max(4, Math.round((y - (sRect.bottom - edge)) * 0.45));
    if (!delta) { this.stopDragScroll(); return; }
    if (this._dragScrollRaf) return;
    this._dragScrollRaf = requestAnimationFrame(function () {
      self._dragScrollRaf = 0;
      if (!self.mouseSelecting || !(self._shiftSelecting || (self._dragOrigin && self._dragOrigin.crossed)) || !self._dragLastPoint) return;
      if (self.viewport.scrollBy(delta)) {
        self.viewport.render(false);
      }
      self.updateDragScroll();
    });
  };

  Editor.prototype.isViewVisuallyEmpty = function (view) {
    if (!view) return true;
    if (view.querySelector('h1,h2,h3,h4,h5,h6,ul,ol,blockquote,table,pre,hr,img,.katex,.mf-math-block,.mf-fnref,.mf-code-wrap,.mf-mermaid,.mf-html,.mf-frontmatter,.mf-refdef')) {
      return false;
    }
    return (view.textContent || '').replace(/\u200b/g, '').length === 0;
  };

  Editor.prototype.syncEmptyBlockState = function (idx, view) {
    if (idx == null || idx < 0) return;
    var el = this.viewport.getMountedElement(idx);
    if (!el) return;
    var v = view || el.querySelector('.mf-view');
    if (!v) return;
    var emptyNow = !this.composing && this.isViewVisuallyEmpty(v);
    el.classList.toggle('mf-empty-block', emptyNow);
  };

  Editor.prototype.ensureRichViewContainer = function (view) {
    if (!view) return;
    var hasBlockChild = false;
    for (var i = 0; i < view.children.length; i++) {
      if (view.children[i].tagName !== 'BR') { hasBlockChild = true; break; }
    }
    if (!hasBlockChild && (view.textContent || '').replace(/\u200b/g, '').length === 0) {
      view.innerHTML = '<p class="mf-p"><br></p>';
      this.placeCaret(view, true);
    }
  };

  Editor.prototype.isFullViewSelection = function (view, range) {
    if (!view || !range || range.collapsed) return false;
    if (!view.contains(range.startContainer) || !view.contains(range.endContainer)) return false;
    try {
      var before = document.createRange();
      before.selectNodeContents(view);
      before.setEnd(range.startContainer, range.startOffset);
      var bFrag = before.cloneContents();
      var bIg = bFrag.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
      for (var i = 0; i < bIg.length; i++) bIg[i].remove();
      if (bFrag.querySelector('img, .katex, .mf-fnref')) return false;
      if ((bFrag.textContent || '').replace(/\u200b/g, '').length > 0) return false;

      var after = document.createRange();
      after.selectNodeContents(view);
      after.setStart(range.endContainer, range.endOffset);
      var aFrag = after.cloneContents();
      var aIg = aFrag.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
      for (var j = 0; j < aIg.length; j++) aIg[j].remove();
      if (aFrag.querySelector('img, .katex, .mf-fnref')) return false;
      if ((aFrag.textContent || '').replace(/\u200b/g, '').length > 0) return false;
      return true;
    } catch (_) {
      return false;
    }
  };

  Editor.prototype.clearRichView = function (view, range) {
    if (!view) return;
    this.syncRichHistoryCaret(view);
    var sel = global.getSelection();
    if (range && sel) { sel.removeAllRanges(); sel.addRange(range); }
    var first = view.children.length === 1 ? view.firstElementChild : null;
    var keepHeadingTag = first && /^H[1-6]$/.test(first.tagName) ? first.tagName.toLowerCase() : null;
    this.updateInlineMarkers(null, []);
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      this.exec('delete');
    }
    if (keepHeadingTag) {
      var curH = view.querySelector(keepHeadingTag);
      var curText = (view.textContent || '').replace(/\u200b/g, '');
      if (!curH || curText.length > 0 || view.querySelector('img,.katex,.mf-fnref')) {
        view.innerHTML = '<' + keepHeadingTag + ' class="mf-h mf-' + keepHeadingTag + '"><br></' + keepHeadingTag + '>';
      } else {
        curH.innerHTML = '<br>';
      }
      this.placeCaret(view, true);
    } else {
      if (!this.isViewVisuallyEmpty(view) || !view.querySelector('p')) {
        view.innerHTML = '<p class="mf-p"><br></p>';
      }
      this.ensureRichViewContainer(view);
      this.placeCaret(view, true);
    }
    this.syncEmptyBlockState(this.editing, view);
    this.markChanged();
  };

  Editor.prototype.deleteRangeInRichView = function (view, range) {
    if (!view || !range || range.collapsed) return false;
    if (this.isFullViewSelection(view, range)) {
      this.clearRichView(view, range);
      return true;
    }
    var sel = global.getSelection();
    this.syncRichHistoryCaret(view);
    if (sel) { sel.removeAllRanges(); sel.addRange(range); }
    this.updateInlineMarkers(null, []);
    this.exec('delete');
    this.ensureRichViewContainer(view);
    this.normalizeRichView(view);
    this.syncEmptyBlockState(this.editing, view);
    this.markChanged();
    return true;
  };

  Editor.prototype.contentSelectionBlocks = function (range) {
    if (!range || range.collapsed || !this.viewport.getContent()) return [];
    var all = this.viewport.getContent().querySelectorAll('.mf-block:not(.mf-block-blank)');
    var hits = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!range.intersectsNode(el)) continue;
      var view = el.querySelector('.mf-view') || el;
      var sub = document.createRange();
      sub.selectNodeContents(view);
      try {
        if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) {
          sub.setStart(range.startContainer, range.startOffset);
        }
        if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) {
          sub.setEnd(range.endContainer, range.endOffset);
        }
      } catch (_) { continue; }
      if (sub.collapsed) continue;
      var idx = parseInt(el.getAttribute('data-idx'), 10);
      if (!isNaN(idx) && idx >= 0) hits.push({ idx: idx, el: el, view: view, range: sub });
    }
    return hits;
  };

  Editor.prototype.deleteContentSelection = function () {
    var bounds = this.getDocSelectionBounds();
    if (bounds) return this.deleteDocSelection(bounds);
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
    var range = sel.getRangeAt(0);
    var hits = this.contentSelectionBlocks(range);
    if (!hits.length) return false;

    if (hits.length === 1) {
      var h = hits[0];
      var b = this.doc.getBlock(h.idx);
      if (!b) return false;
      if (this.isRichBlock(b)) {
        var subRange = h.range.cloneRange();
        this.enter(h.idx, { range: subRange });
        var view = this.activeView();
        if (!view) return false;
        return this.deleteRangeInRichView(view, subRange);
      }
      this.doc.convertBlockToEmptyParagraph(h.idx);
      this.enter(h.idx, { atStart: true });
      return true;
    }

    var first = hits[0];
    var last = hits[hits.length - 1];
    var startIdx = first.idx;
    var endIdx = last.idx;
    var opts = Object.assign(this.ui.getRenderOpts(), { hadNewline: false });

    var prefixMd = '', seamOffset = 0;
    if (this.isRichBlock(this.doc.getBlock(startIdx)) && first.view && first.view.contains(first.range.startContainer)) {
      try {
        var preR = document.createRange();
        preR.selectNodeContents(first.view);
        preR.setEnd(first.range.startContainer, first.range.startOffset);
        var preDiv = document.createElement('div');
        preDiv.appendChild(preR.cloneContents());
        var preIg = preDiv.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
        for (var p = 0; p < preIg.length; p++) preIg[p].remove();
        seamOffset = (preDiv.textContent || '').replace(/\u200b/g, '').length;
        prefixMd = MF.viewToMarkdown(preDiv, opts).replace(/\n+$/, '');
      } catch (_) {}
    }

    var suffixMd = '';
    if (this.isRichBlock(this.doc.getBlock(endIdx)) && last.view && last.view.contains(last.range.endContainer)) {
      try {
        var sufR = document.createRange();
        sufR.selectNodeContents(last.view);
        sufR.setStart(last.range.endContainer, last.range.endOffset);
        var sufDiv = document.createElement('div');
        sufDiv.appendChild(sufR.cloneContents());
        var sufIg = sufDiv.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
        for (var q = 0; q < sufIg.length; q++) sufIg[q].remove();
        suffixMd = MF.viewToMarkdown(sufDiv, opts).replace(/^\n+|\n+$/g, '');
        if (prefixMd && this.doc.getBlock(endIdx) && this.doc.getBlock(endIdx).type === 'heading') {
          suffixMd = suffixMd.replace(/^#{1,6}[ \t]+/, '');
        }
      } catch (_) {}
    }

    return this.mergeSelectionBlocks(startIdx, endIdx, prefixMd, suffixMd, seamOffset);
  };

  Editor.prototype.planDocSelectionReplacement = function (bounds) {
    var start = bounds.start, end = bounds.end;
    var i = start.blockIdx, j = end.blockIdx;
    var first = this.doc.getBlock(i), last = this.doc.getBlock(j);
    if (this.ui.getMode() === 'source') {
      var rawFirst = this.doc.getBlockText(first), rawLast = this.doc.getBlockText(last);
      var prefix = rawFirst.slice(0, sourceSliceOffset(rawFirst, start.charOffset));
      var suffix = rawLast.slice(sourceSliceOffset(rawLast, end.charOffset));
      return { prefix: prefix, suffix: suffix, seamOffset: prefix.replace(/\r\n/g, '\n').length, source: true };
    }

    var opts = Object.assign(this.ui.getRenderOpts(), { hadNewline: false });
    var prefixMd = '', suffixMd = '', seamOffset = start.charOffset;
    if (start.charOffset > 0) {
      var firstRoot = this.docBlockRoot(i, opts);
      seamOffset = Math.min(start.charOffset, this.charOffsetAtPoint(firstRoot, firstRoot, firstRoot.childNodes.length));
      prefixMd = this.markdownFromSelectionRange(this.docBlockRange(firstRoot, 0, seamOffset), opts);
    }
    if (end.charOffset === 0) {
      suffixMd = this.doc.getBlockText(last).replace(/\r?\n$/, '');
    } else if (end.charOffset !== Infinity) {
      var lastRoot = i === j && firstRoot ? firstRoot : this.docBlockRoot(j, opts);
      if (end.charOffset < this.charOffsetAtPoint(lastRoot, lastRoot, lastRoot.childNodes.length)) {
        suffixMd = this.markdownFromSelectionRange(this.docBlockRange(lastRoot, end.charOffset, Infinity), opts);
      }
    }
    if (prefixMd && last.type === 'heading') suffixMd = suffixMd.replace(/^#{1,6}[ \t]+/, '');
    return { prefix: prefixMd, suffix: suffixMd, seamOffset: seamOffset, source: false };
  };

  Editor.prototype.deleteDocSelection = function (bounds) {
    var start = bounds.start.blockIdx, end = bounds.end.blockIdx;
    var plan = this.planDocSelectionReplacement(bounds);
    if (plan.source) return this.applySelectionDeletion(start, end, plan.prefix + plan.suffix, plan.seamOffset);
    return this.mergeSelectionBlocks(start, end, plan.prefix, plan.suffix, plan.seamOffset);
  };

  Editor.prototype.replaceDocSelectionWithImage = function (bounds, saved) {
    var start = bounds.start.blockIdx, end = bounds.end.blockIdx;
    var plan = this.planDocSelectionReplacement(bounds);
    var first = this.doc.getBlock(start), last = this.doc.getBlock(end);
    var prefix = plan.prefix, suffix = plan.suffix;
    var alt = plan.source ? '' : '图片';
    // The Markdown image parser treats whitespace and parentheses as delimiters.
    var src = saved.src.replace(/[\s<>]/g, encodeURIComponent).replace(/\(/g, '%28').replace(/\)/g, '%29');
    var marker = '![' + alt + '](' + src + ')';
    var separatePrefix = !plan.source && prefix &&
      (!this.isRichBlock(first) || first.type === 'table' || first.type === 'hr');
    if (separatePrefix) prefix = prefix.replace(/\n+$/, '') + '\n\n';

    if (!plan.source && suffix) {
      if (!prefix && last.type === 'heading') {
        var heading = /^#{1,6}[ \t]+/.exec(suffix);
        if (heading) {
          prefix = heading[0];
          suffix = suffix.slice(prefix.length);
        }
      } else if (SELECTION_BLOCK_PREFIX.test(plan.prefix) ||
                 (!this.isRichBlock(last) || last.type === 'table' || last.type === 'hr')) {
        suffix = '\n\n' + suffix;
      }
    }
    var raw = prefix + marker + suffix;
    var terminal = /\r?\n$/.exec(this.doc.getBlockText(last));
    if (!/\n$/.test(raw) && (terminal || end + 1 < this.doc.blockCount())) raw += terminal ? terminal[0] : '\n';
    var target = this.doc.mergeBlocks(start, end, raw);
    if (target < 0) {
      this.toastUnusedPastedImage(saved);
      return false;
    }
    this.clearDocSelection(false);
    this.endEditSession();
    if (separatePrefix) {
      // The inserted paragraph starts after the retained structural prefix.
      for (var left = prefix.length; left > 0 && target + 1 < this.doc.blockCount(); target++) {
        left -= this.doc.getBlockText(target).length;
      }
    }
    this.viewport.scrollToIndex(target, 'nearest');
    this.enter(target, plan.source ? { caretOffset: plan.seamOffset + marker.length } : { atStart: true });
    var view = this.rich && this.activeView();
    if (view) {
      var point = this.pointAtCharOffset(view, (separatePrefix ? 0 : plan.seamOffset) + alt.length);
      global.getSelection().collapse(point.node, point.offset);
      this.syncRichHistoryCaret(view);
    }
    this.keepTypewriterScroll();
    if (!plan.source) this.ui.toast('已插入图片 ' + saved.src);
    return true;
  };

  Editor.prototype.mergeSelectionBlocks = function (startIdx, endIdx, prefixMd, suffixMd, seamOffset) {
    var mergedRaw = '';
    if (prefixMd || suffixMd) {
      if (prefixMd && suffixMd && SELECTION_BLOCK_PREFIX.test(prefixMd)) {
        mergedRaw = prefixMd + '\n\n' + suffixMd + '\n';
      } else {
        mergedRaw = (prefixMd + suffixMd) + '\n';
      }
    }

    return this.applySelectionDeletion(startIdx, endIdx, mergedRaw, seamOffset);
  };

  Editor.prototype.applySelectionDeletion = function (startIdx, endIdx, mergedRaw, seamOffset) {
    this.clearDocSelection(false);
    var targetIdx = this.doc.mergeBlocks(startIdx, endIdx, mergedRaw);
    if (targetIdx >= 0) {
      this.endEditSession();
      this.viewport.scrollToIndex(targetIdx, 'nearest');
      this.enter(targetIdx, mergedRaw ? { caretOffset: seamOffset } : { atStart: true });
      this.keepTypewriterScroll();
      return true;
    }
    return false;
  };

  Editor.prototype.finishMouseSelection = function (fromBlur) {
    var wasDragged = this.dragged;
    this.mouseSelecting = false;
    this._shiftSelecting = false;
    if (this._shiftClicked) {
      var self = this;
      setTimeout(function () { self._shiftClicked = false; }, 0);
    }
    this.suppressMarkers = false;
    this._dragOrigin = null;
    this._dragLastPoint = null;
    this.stopDragScroll();
    if (this._deferFocusOutCommit) {
      this._deferFocusOutCommit = false;
      if (this.editing >= 0) {
        var curEl = this.viewport.getMountedElement(this.editing);
        var actEl = document.activeElement;
        if (curEl && !(actEl && (curEl.contains(actEl) || (actEl.closest && actEl.closest('#toolbar,.dropdown,#ctx-menu,#findbar,#modal,#table-tools-float'))))) {
          if (this.rich && !this.changed) {
            var curView = curEl.querySelector('.mf-view');
            if (curView) this.exitRichInPlace(curEl, curView);
            else this.commit(false);
          } else {
            this.commit(false);
          }
        }
      }
    }
    if (!fromBlur && wasDragged && !this.hasDocSelection() && this.editing < 0 && this.ui.getMode() !== 'source' && this.ui.getSettings().clickMode === 'single') {
      var sel = global.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) {
        var hits = this.contentSelectionBlocks(sel.getRangeAt(0));
        if (hits.length === 1 && this.isRichBlock(this.doc.getBlock(hits[0].idx))) {
          var hit = hits[0];
          var aNode = sel.anchorNode, aOff = sel.anchorOffset, fNode = sel.focusNode, fOff = sel.focusOffset;
          var savedR = hit.range.cloneRange();
          this.suppressMarkers = true;
          this.enter(hit.idx, { range: savedR });
          var liveView = this.activeView();
          if (liveView && sel.setBaseAndExtent && aNode && fNode && liveView.contains(aNode) && liveView.contains(fNode)) {
            try { sel.setBaseAndExtent(aNode, aOff, fNode, fOff); } catch (_) {}
          }
          this.suppressMarkers = false;
        }
      }
    }
    this.scheduleContext();
  };

  Editor.prototype.textOffsetInView = function (view) {
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) return 0;
    return this.charOffsetAtPoint(view, sel.anchorNode, sel.anchorOffset);
  };

  Editor.prototype.placeCaretAtTextOffset = function (view, targetOffset) {
    var walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
    var remaining = Math.max(0, targetOffset);
    var node, lastNode = null;
    while ((node = walker.nextNode())) {
      var p = node.parentElement;
      if (p && p.closest('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .katex, .mf-fn-label, .mf-fn-back')) continue;
      lastNode = node;
      var rawVal = node.nodeValue;
      var count = 0;
      for (var i = 0; i < rawVal.length; i++) {
        if (rawVal.charCodeAt(i) === 0x200b) continue;
        if (count === remaining) {
          var r = document.createRange();
          r.setStart(node, i); r.collapse(true);
          var s = global.getSelection(); s.removeAllRanges(); s.addRange(r);
          return true;
        }
        count++;
      }
      remaining -= count;
    }
    if (lastNode && remaining === 0) {
      var r2 = document.createRange();
      r2.setStart(lastNode, lastNode.nodeValue.length); r2.collapse(true);
      var s2 = global.getSelection(); s2.removeAllRanges(); s2.addRange(r2);
      return true;
    }
    this.placeCaret(view, targetOffset <= 0);
    return true;
  };


  Editor.isWesternWordChar = isWesternWordChar;
  Editor.isCjkChar = isCjkChar;
  Editor.computePasteSpaces = computePasteSpaces;
  Editor.extractHtmlFragment = extractHtmlFragment;
})(typeof window !== 'undefined' ? window : globalThis);
