/*!
 * MarkFlow - Typora-grade WYSIWYG & Interactive Block Editor
 * ---------------------------------------------------------------------------
 * - Seamless in-place prose editing with zero layout shift and no focus box.
 * - Live Markdown triggers (headings, lists, tasks, quotes, fences, math, hr,
 *   tables, and inline **bold**, *em*, `code`, ~~del~~, ==mark==, $math$, links).
 * - Natural Enter block splitting, Backspace/Delete cross-block merging,
 *   interactive Table toolbar & Tab navigation, live-highlighted Code editor
 *   with language selector, and live-preview Math / Mermaid editors.
 * - Only edited blocks materialize raw Markdown, keeping 10MB+ files instant.
 */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});
  var RAW_TYPES = { code: 1, math: 1, frontmatter: 1, html: 1, refdef: 1 };
  var FORMAT_ACTION = /^(paragraph|bold|italic|underline|strike|code|link|footnote|mark|h[1-6]|list|olist|tasklist|quote|table|codeblock|image|hr|mathblock)$/;
  var STRUCTURAL_HISTORY = { kind: 'structural', forceNew: true };
  var RICH_HISTORY_LIMIT = 200;
  var RICH_HISTORY_SKIP = '.mf-delimiter, .mf-table-tools';
  var RICH_FIXED_CONTENT = '.katex, .mf-math-inline, .mf-math-block, .mf-fn-label, .mf-fn-back';
  var CODE_LANGS = [
    'javascript', 'typescript', 'python', 'rust', 'go', 'c', 'cpp', 'csharp', 'java',
    'kotlin', 'swift', 'bash', 'shell', 'powershell', 'json', 'yaml', 'toml', 'html',
    'css', 'scss', 'sql', 'markdown', 'xml', 'dockerfile', 'diff', 'lua', 'ruby',
    'php', 'r', 'mermaid', 'plaintext'
  ];

  function Editor(host) {
    this.doc = host.doc;
    this.viewport = host.viewport;
    this.ui = host.ui;
    this.window = host.window;
    this.editing = -1;
    this.lastIndex = -1;
    this.rich = false;
    this.changed = false;
    this.composing = false;
    this._richHistory = null;
    this._applyingRichHistory = false;
    this._pendingInputType = null;
    this._executingRichCommand = false;
    this._rawHistoryStart = null;
    this.downX = 0;
    this.downY = 0;
    this.dragged = false;
    this.mouseSelecting = false;
    this.suppressMarkers = false;
    this._activeCell = null;
    this._floatingTableBar = null;
    this._floatingTableWrap = null;
    this._mermaidTimer = null;
    this._mermaidRequest = 0;
    this._editSession = 0;
    this._selAnchor = null;
    this._docSel = null;
    this._syncingDocSel = false;
    this._shiftClicked = false;
    this._shiftSelecting = false;
    this._dragOrigin = null;
    this._dragLastPoint = null;
    this._dragScrollRaf = 0;
    this._deferFocusOutCommit = false;
    this.bind();
  }

  Editor.prototype.bind = function () {
    var self = this;
    var c = this.viewport.getContent();
    var scroller = this.viewport.getScroller();

    scroller.addEventListener('mousedown', function (e) {
      if (self.isScrollbarEvent(e) || e.button !== 0) return;
      self.downX = e.clientX; self.downY = e.clientY; self.dragged = false;
      self.suppressMarkers = false;
      self._dragOrigin = null;
      self._dragLastPoint = null;
      self._deferFocusOutCommit = false;
      self.stopDragScroll();
      var target = e.target;
      if (target.closest('.mf-table-tools')) { e.preventDefault(); return; }
      if (target.closest('[data-copy], [data-refdef-edit], .mf-refdef > summary, .mf-frontmatter > summary, .mf-task, .mf-fn-back, button, input, textarea, select')) return;
      self.ui.hideFloatingBar();

      self.mouseSelecting = true;
      self._dragScrollTop = self.viewport.getScrollTop();
      self._dragLastPoint = { x: e.clientX, y: e.clientY };
      if (isShiftSelection(e)) {
        self.startShiftSelection(e);
        return;
      }
      if (e.shiftKey) return;

      var anchor = e.detail === 1 ? self.resolveDocPoint(e.clientX, e.clientY) : null;
      var editView = self.rich && self.activeView();
      var fromEditing = !!(editView && editView.contains(target));
      if (self.editing >= 0 && !fromEditing && (editView || self.blockIndexFrom(target) !== self.editing) &&
          !self.closeSelectionEditor()) return;
      self.clearDocSelection(false);
      if (!anchor) return;

      var fromLink = !!target.closest('.mf-view a, .mf-fnref');
      if (fromLink && !fromEditing) e.preventDefault();
      self._selAnchor = anchor;
      self._dragOrigin = {
        anchorDocPoint: anchor,
        idx: self.resolveBlockIdx(anchor),
        blockId: anchor.blockId,
        x: e.clientX,
        y: e.clientY,
        fromEditing: fromEditing,
        fromLink: fromLink && !fromEditing,
        crossed: false
      };
    });
    c.addEventListener('dragstart', function (e) {
      var el = e.target && (e.target.nodeType === 1 ? e.target : e.target.parentElement);
      if (self._shiftSelecting || (self._dragOrigin && self._dragOrigin.crossed) ||
          (el && el.closest && el.closest('.mf-view a, .mf-fnref'))) {
        e.preventDefault();
      }
    });
    document.addEventListener('mousemove', function (e) {
      if (!self.mouseSelecting) return;
      if (!(e.buttons & 1)) { self.finishMouseSelection(); return; }
      if (Math.abs(e.clientX - self.downX) > 4 || Math.abs(e.clientY - self.downY) > 4) self.dragged = true;
      self._dragLastPoint = { x: e.clientX, y: e.clientY };
      if (self.updateDragSelection(e.clientX, e.clientY)) {
        e.preventDefault();
        self.updateDragScroll();
      }
    });
    c.addEventListener('click', function (e) { self.onClick(e); });
    c.addEventListener('dblclick', function (e) {
      if (isShiftSelection(e) || self._shiftClicked) return;
      if (e.target.closest('.mf-frontmatter > summary, .mf-refdef-data, .mf-refdef-url')) return;
      var mathInline = e.target && e.target.closest ? e.target.closest('.mf-view .katex, .mf-view .mf-math-inline') : null;
      if (mathInline && !e.target.closest('.mf-math-block')) {
        e.preventDefault();
        self.editInlineMath(mathInline);
        return;
      }
      if (self.ui.getSettings().clickMode === 'double') {
        var i = self.blockIndexFrom(e.target);
        if (i >= 0) { e.preventDefault(); self.enter(i, { range: self.currentRange() }); }
      }
    });

    // Clicking empty area below the last block in #scroller / #write
    scroller.addEventListener('click', function (e) {
      if (self.dragged || isShiftSelection(e) || self._shiftClicked || self.isScrollbarEvent(e)) return;
      if (e.target === scroller || e.target === c) {
        self.clickPaperBottom(e);
      }
    });

    c.addEventListener('compositionstart', function () {
      if (self.editing >= 0 && self.rich) {
        self.syncRichHistoryCaret(self.activeView());
        var compEl = self.viewport.getMountedElement(self.editing);
        if (compEl) compEl.classList.remove('mf-empty-block');
      }
      self.composing = true;
    });
    c.addEventListener('compositionend', function (e) {
      self.composing = false;
      self._pendingInputType = null;
      var view = self.rich && self.activeView();
      if (view && view.contains(e.target)) self.finishRichInput(view, STRUCTURAL_HISTORY);
      else if (self.changed) self.window.scheduleAutoSave();
    });

    c.addEventListener('beforeinput', function (e) {
      if (self.editing < 0 || !self.rich || self._executingRichCommand) return;
      var view = self.activeView();
      if (!view || !view.contains(e.target)) return;
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        e.preventDefault();
        if (e.inputType === 'historyUndo') self.doc.undo();
        else self.doc.redo();
        return;
      }
      self._pendingInputType = e.inputType;
      if (!self.composing) self.syncRichHistoryCaret(view);
    });

    c.addEventListener('input', function (e) {
      var t = e.target;
      if (!t) return;
      if (t.classList.contains('mf-src')) {
        self.onRawSrcInput(t);
      } else if (t.classList.contains('mf-code-area') || t.classList.contains('mf-lang-input')) {
        self.onCodeWidgetInput(t);
      } else if (t.classList.contains('mf-math-area')) {
        self.onMathWidgetInput(t);
      } else if (self.rich && !self._executingRichCommand && !t.classList.contains('mf-task')) {
        var view = self.activeView();
        if (!view || !view.contains(t)) return;
        var inputType = e.inputType || self._pendingInputType;
        self._pendingInputType = null;
        if (self.composing) self.markChanged();
        else self.finishRichInput(view, richInputHistory(inputType));
      }
    });

    c.addEventListener('keydown', function (e) { self.onKey(e); });
    document.addEventListener('paste', function (e) {
      if (c.contains(e.target) || self.activeDocSelectionBounds()) self.onPaste(e);
    });

    c.addEventListener('focusin', function (e) {
      var t = e.target;
      if (t && (t.classList.contains('mf-src') || t.classList.contains('mf-code-area') || t.classList.contains('mf-math-area'))) {
        var i = self.blockIndexFrom(t);
        if (i >= 0 && i !== self.editing) self.enter(i);
      }
      if (t && t.closest) {
        var cell = t.closest('td,th');
        if (cell) self._activeCell = cell;
      }
    });

    this._floatingTableBar = document.getElementById('table-tools-float');
    if (this._floatingTableBar) {
      this._floatingTableBar.addEventListener('mousedown', function (e) { e.preventDefault(); });
      this._floatingTableBar.addEventListener('click', function (e) {
        var tblBtn = e.target.closest('[data-tbl-act]');
        if (!tblBtn) return;
        e.preventDefault(); e.stopPropagation();
        self.handleTableAction(tblBtn.getAttribute('data-tbl-act'), self._floatingTableWrap);
      });
    }
    var editorWrap = document.getElementById('editor-wrap');
    if (editorWrap && global.ResizeObserver) {
      this._tblRo = new ResizeObserver(function () { self.updateFloatingTableTools(); });
      this._tblRo.observe(editorWrap);
    }

    c.addEventListener('focusout', function (e) {
      var closedIdx = self.editing;
      var closedTarget = e.target;
      var blockEl = closedIdx >= 0 ? self.viewport.getMountedElement(closedIdx) : null;
      if (!blockEl || !closedTarget || !blockEl.contains(closedTarget)) return;
      setTimeout(function () {
        if (self.editing < 0 || self.editing !== closedIdx) return;
        if (!closedTarget.isConnected) return;
        var currentBlockEl = self.viewport.getMountedElement(self.editing);
        var active = document.activeElement;
        if (!currentBlockEl) return;
        if (active && (currentBlockEl.contains(active) || (active.closest && active.closest('#toolbar,.dropdown,#ctx-menu,#findbar,#modal,#table-tools-float')))) return;
        if (self.mouseSelecting) { self._deferFocusOutCommit = true; return; }
        self.commit(false);
      }, 0);
    });

    document.addEventListener('selectionchange', function () {
      self.scheduleContext();
      if (self._syncingDocSel || self.viewport.isRendering()) return;
      var sel = global.getSelection();
      if (!self._docSel && sel && sel.anchorNode && c.contains(sel.anchorNode)) {
        var anchor = self.docPointFromDom(sel.anchorNode, sel.anchorOffset);
        if (anchor) self._selAnchor = anchor;
      }
      if (sel && sel.anchorNode) {
        var el = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
        var cell = el && el.closest ? el.closest('td,th') : null;
        if (cell && c.contains(cell)) {
          self._activeCell = cell;
          var wrap = cell.closest('.mf-table-wrap');
          if (wrap) self.syncTableToolState(wrap);
        }
      }
      self.updateFloatingTableTools();
    });
    document.addEventListener('mouseup', function (e) {
      if (e.button !== 0 || !self.mouseSelecting) return;
      self.finishMouseSelection(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Control' || e.key === 'Meta') document.body.classList.add('mf-mod-key');
      if (e.defaultPrevented || e.isComposing || self.composing) return;
      if (self.editing >= 0 || !self.canUseDocSelection()) return;
      var active = document.activeElement;
      if (active && active.isContentEditable) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        var key = (e.key || '').toLowerCase();
        if (key === 'a' && self.selectDocument()) e.preventDefault();
        if ((key === 'c' || key === 'x') && self.hasDocSelection() && global.getSelection().isCollapsed) {
          e.preventDefault();
          self.copyDocSelectionDirect(key === 'x');
        }
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'Backspace' || e.key === 'Delete') {
          if ((self.ui.getMode() !== 'source' || self.hasDocSelection()) && self.deleteContentSelection()) e.preventDefault();
        } else if (self.ui.getMode() !== 'source' && e.key && e.key.length === 1) {
          if (self.deleteContentSelection()) {
            e.preventDefault();
            self.exec('insertText', e.key);
            var activeView = self.activeView();
            if (activeView && self.rich) self.finishRichInput(activeView, { kind: 'insert' });
          }
        }
      }
    });
    document.addEventListener('copy', function (e) {
      self.onCopy(e);
    });
    document.addEventListener('cut', function (e) {
      self.onCut(e);
    });
    document.addEventListener('keyup', function (e) {
      if (!e.ctrlKey && !e.metaKey) document.body.classList.remove('mf-mod-key');
    });
    global.addEventListener('blur', function () {
      document.body.classList.remove('mf-mod-key');
      self.finishMouseSelection(true);
    });
    this._marked = [];
    this._inlineMarkerGroups = [];
    this._inlineMarkerId = 1;
    this._contextScheduled = false;

    document.addEventListener('load', function (e) {
      var t = e.target;
      if (t && t.tagName === 'IMG') {
        var i = self.blockIndexFrom(t);
        if (i >= 0) self.viewport.invalidate(i);
      }
    }, true);

    global.addEventListener('resize', function () { self.viewport.invalidateAll(); self.updateFloatingTableTools(); });
    this.ensureLangDatalist();
  };

  Editor.prototype.ensureLangDatalist = function () {
    if (document.getElementById('mf-lang-datalist')) return;
    var dl = document.createElement('datalist');
    dl.id = 'mf-lang-datalist';
    for (var i = 0; i < CODE_LANGS.length; i++) {
      var opt = document.createElement('option');
      opt.value = CODE_LANGS[i];
      dl.appendChild(opt);
    }
    document.body.appendChild(dl);
  };

  Editor.prototype.clickPaperBottom = function (e) {
    if (!this.doc.blockCount() || !this.ui.isDocumentOpen()) return;
    var firstIdx = 0;
    while (firstIdx < this.doc.blockCount() - 1 && this.doc.getBlock(firstIdx).type === 'blank') firstIdx++;
    var firstEl = this.viewport.getMountedElement(firstIdx);
    if (firstEl) {
      var firstRect = firstEl.getBoundingClientRect();
      if (e.clientY < firstRect.top) {
        this.enter(firstIdx, { atStart: true });
        return;
      }
    }
    var lastIdx = this.doc.blockCount() - 1;
    while (lastIdx > 0 && this.doc.getBlock(lastIdx).type === 'blank') lastIdx--;
    var b = this.doc.getBlock(lastIdx);
    if (!b) return;
    if (firstIdx === lastIdx && b.empty) {
      this.enter(firstIdx, { atStart: true });
      return;
    }
    var lastEl = this.viewport.getMountedElement(lastIdx);
    if (lastEl) {
      var rect = lastEl.getBoundingClientRect();
      if (e.clientY < rect.bottom + 8) return;
    }
    if (this.ui.getMode() === 'source' || b.type === 'paragraph') {
      this.enter(lastIdx, { atStart: false });
      return;
    }
    // Last block is heading, code, table, math, hr, list, or quote -> append an empty paragraph below!
    if (this.isEditing() && !this.commit(false)) return;
    var newIdx = this.doc.appendEmptyParagraphAfter(lastIdx, true);
    if (newIdx >= 0) {
      this.viewport.scrollToIndex(newIdx, 'nearest');
      this.enter(newIdx, { atStart: true });
    }
  };

  Editor.prototype.keepTypewriterScroll = function () {
    if (!this.ui.getSettings().typewriter) return;
    var sel = global.getSelection();
    var rect = null;
    if (sel && sel.rangeCount) {
      var r = sel.getRangeAt(0);
      var rects = r.getClientRects();
      rect = rects.length ? rects[0] : r.getBoundingClientRect();
    }
    if (!rect || (!rect.top && !rect.bottom)) {
      var active = document.activeElement;
      if (active && this.viewport.getContent().contains(active)) rect = active.getBoundingClientRect();
    }
    if (!rect || (!rect.top && !rect.bottom)) return;
    var scroller = this.viewport.getScroller();
    var sRect = scroller.getBoundingClientRect();
    var targetCenter = sRect.top + sRect.height * 0.45;
    var delta = (rect.top + rect.height / 2) - targetCenter;
    if (Math.abs(delta) > 18) {
      this.viewport.scrollBy(delta);
    }
  };

  Editor.prototype.blockIndexFrom = function (node) {
    var el = node && node.closest ? node.closest('.mf-block') : null;
    if (!el) return -1;
    var i = parseInt(el.getAttribute('data-idx'), 10);
    return isNaN(i) ? -1 : i;
  };

  Editor.prototype.currentRange = function () {
    var sel = global.getSelection();
    return sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  };

  Editor.prototype.scheduleContext = function () {
    if (this._contextScheduled) return;
    this._contextScheduled = true;
    var self = this;
    requestAnimationFrame(function () { self._contextScheduled = false; self.updateContext(); });
  };

  Editor.prototype.linkUrl = function (anchor) {
    var custom = anchor.getAttribute('data-mf-url');
    if (custom !== null) return custom;
    var href = anchor.getAttribute('href') || '';
    var base = this.ui.getBaseUrl() || '';
    return base && href.indexOf(base) === 0 ? href.slice(base.length) : href;
  };

  function cleanDelimiterVal(str) {
    return String(str == null ? '' : str).replace(/[\u200b\r\n]/g, '');
  }

  function isPairedInlineOwner(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.classList && el.classList.contains('mf-fnref')) return false;
    var tag = el.tagName;
    if (tag === 'CODE' && el.parentElement && el.parentElement.tagName === 'PRE') return false;
    return /^(STRONG|B|EM|I|U|DEL|S|STRIKE|MARK|CODE)$/.test(tag);
  }

  function inlineDefaultDelimiters(owner) {
    var tag = owner.tagName;
    if (owner.classList && owner.classList.contains('mf-fnref')) return { open: '[^', close: ']' };
    if (tag === 'STRONG' || tag === 'B') return { open: '**', close: '**' };
    if (tag === 'EM' || tag === 'I') return { open: '*', close: '*' };
    if (tag === 'U') return { open: '<u>', close: '</u>' };
    if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') return { open: '~~', close: '~~' };
    if (tag === 'MARK') return { open: '==', close: '==' };
    if (tag === 'CODE') return { open: '`', close: '`' };
    return { open: '$', close: '$' };
  }

  function classifyPairedDelimiters(owner, openTxt, closeTxt) {
    var tag = owner.tagName;
    if (tag === 'STRONG' || tag === 'B') {
      if ((openTxt === '**' && closeTxt === '**') || (openTxt === '__' && closeTxt === '__')) return { valid: true };
      if ((openTxt === '*' && closeTxt === '*') || (openTxt === '_' && closeTxt === '_')) return { convert: 'EM' };
      return { unwrap: true };
    }
    if (tag === 'EM' || tag === 'I') {
      if ((openTxt === '*' && closeTxt === '*') || (openTxt === '_' && closeTxt === '_')) return { valid: true };
      if ((openTxt === '**' && closeTxt === '**') || (openTxt === '__' && closeTxt === '__')) return { convert: 'STRONG' };
      return { unwrap: true };
    }
    if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
      return (openTxt === closeTxt && /^~{1,2}$/.test(openTxt)) ? { valid: true } : { unwrap: true };
    }
    if (tag === 'MARK') {
      return (openTxt === '==' && closeTxt === '==') ? { valid: true } : { unwrap: true };
    }
    if (tag === 'U') {
      return (openTxt === '<u>' && closeTxt === '</u>') ? { valid: true } : { unwrap: true };
    }
    if (tag === 'CODE') {
      return (openTxt.length >= 1 && openTxt === closeTxt && /^`+$/.test(openTxt)) ? { valid: true } : { unwrap: true };
    }
    return { valid: true };
  }

  Editor.prototype.inlineMarkerGroupFor = function (owner) {
    if (!owner) return null;
    var groups = this._inlineMarkerGroups || [];
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].owner === owner) return groups[i];
    }
    return null;
  };

  Editor.prototype.syncMarkerState = function () {
    var groups = this._inlineMarkerGroups || [];
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i], owner = group.owner;
      if (!owner.isConnected) continue;
      var roles = ['open', 'sep', 'url', 'close'];
      for (var j = 0; j < roles.length; j++) {
        var role = roles[j], span = group.spans[role];
        if (!span) continue;
        var attr = 'data-mf-' + role;
        var value = span.isConnected ? cleanDelimiterVal(span.textContent) : '';
        if (owner.hasAttribute(attr) || value !== group.defaults[role]) owner.setAttribute(attr, value);
      }
    }
  };

  Editor.prototype.unwrapInlineOwner = function (owner, caretSpec, opts) {
    if (!owner || !owner.parentNode) return false;
    opts = opts || {};
    var view = owner.closest ? owner.closest('.mf-view') : null;
    if (!opts.quiet) this.syncRichHistoryCaret(view);
    var group = this.inlineMarkerGroupFor(owner);
    var defaults = inlineDefaultDelimiters(owner);
    var openTxt = opts.openTxt !== undefined
      ? cleanDelimiterVal(opts.openTxt)
      : (group && group.spans.open
        ? (group.spans.open.isConnected ? cleanDelimiterVal(group.spans.open.textContent) : '')
        : (owner.getAttribute('data-mf-open') !== null ? cleanDelimiterVal(owner.getAttribute('data-mf-open')) : defaults.open));
    var closeTxt = opts.closeTxt !== undefined
      ? cleanDelimiterVal(opts.closeTxt)
      : (group && group.spans.close
        ? (group.spans.close.isConnected ? cleanDelimiterVal(group.spans.close.textContent) : '')
        : (owner.getAttribute('data-mf-close') !== null ? cleanDelimiterVal(owner.getAttribute('data-mf-close')) : defaults.close));

    var sel = global.getSelection();
    if (!caretSpec && !opts.noCaret && sel && sel.rangeCount) {
      var anc = sel.anchorNode, aOff = sel.anchorOffset;
      if (group && group.spans.open && group.spans.open.isConnected && group.spans.open.contains(anc)) {
        var rO = document.createRange();
        rO.selectNodeContents(group.spans.open);
        rO.setEnd(anc, aOff);
        caretSpec = { region: 'open', offset: cleanDelimiterVal(rO.toString()).length };
      } else if (group && group.spans.close && group.spans.close.isConnected && group.spans.close.contains(anc)) {
        var rC = document.createRange();
        rC.selectNodeContents(group.spans.close);
        rC.setEnd(anc, aOff);
        caretSpec = { region: 'close', offset: cleanDelimiterVal(rC.toString()).length };
      } else {
        caretSpec = { region: 'preserve', node: anc, offset: aOff };
      }
    }

    // Remove this group's marker spans and any descendant marker spans inside owner
    var remainingGroups = [];
    var allGroups = this._inlineMarkerGroups || [];
    for (var g = 0; g < allGroups.length; g++) {
      var grp = allGroups[g];
      if (grp.owner === owner || owner.contains(grp.owner)) {
        var gRoles = Object.keys(grp.spans);
        for (var r = 0; r < gRoles.length; r++) grp.spans[gRoles[r]].remove();
        grp.owner.classList.remove('mf-has-markers', 'mf-inline-context');
      } else {
        remainingGroups.push(grp);
      }
    }
    this._inlineMarkerGroups = remainingGroups;
    owner.classList.remove('mf-has-markers', 'mf-inline-context');

    var parent = owner.parentNode;
    var hasElemChild = false;
    for (var ch = owner.firstChild; ch; ch = ch.nextSibling) {
      if (ch.nodeType === 1) { hasElemChild = true; break; }
    }

    var targetNode = null, targetOffset = 0;

    if (!hasElemChild) {
      var innerTxt = (owner.textContent || '').replace(/\u200b/g, '');
      var innerCaretOff = innerTxt.length;
      if (caretSpec && caretSpec.region === 'preserve' && caretSpec.node && owner.contains(caretSpec.node)) {
        try {
          var rIn = document.createRange();
          rIn.selectNodeContents(owner);
          rIn.setEnd(caretSpec.node, caretSpec.offset);
          innerCaretOff = rIn.toString().replace(/\u200b/g, '').length;
        } catch (_) {}
      }

      var prevNodes = [], nextNodes = [];
      var curPrev = owner.previousSibling;
      while (curPrev && curPrev.nodeType === 3) { prevNodes.unshift(curPrev); curPrev = curPrev.previousSibling; }
      var curNext = owner.nextSibling;
      while (curNext && curNext.nodeType === 3) { nextNodes.push(curNext); curNext = curNext.nextSibling; }

      var prevTxt = '', prevCaretOff = -1;
      for (var pi = 0; pi < prevNodes.length; pi++) {
        var pn = prevNodes[pi];
        if (caretSpec && caretSpec.region === 'preserve' && caretSpec.node === pn) {
          prevCaretOff = prevTxt.length + pn.nodeValue.slice(0, caretSpec.offset).replace(/\u200b/g, '').length;
        }
        prevTxt += pn.nodeValue.replace(/\u200b/g, '');
      }
      var nextTxt = '', nextCaretOff = -1;
      for (var ni = 0; ni < nextNodes.length; ni++) {
        var nn = nextNodes[ni];
        if (caretSpec && caretSpec.region === 'preserve' && caretSpec.node === nn) {
          nextCaretOff = nextTxt.length + nn.nodeValue.slice(0, caretSpec.offset).replace(/\u200b/g, '').length;
        }
        nextTxt += nn.nodeValue.replace(/\u200b/g, '');
      }

      var combined = prevTxt + openTxt + innerTxt + closeTxt + nextTxt;
      var mergedNode = null;
      if (prevNodes.length) {
        mergedNode = prevNodes[0];
        for (var pi2 = 1; pi2 < prevNodes.length; pi2++) prevNodes[pi2].remove();
        for (var ni2 = 0; ni2 < nextNodes.length; ni2++) nextNodes[ni2].remove();
        owner.remove();
        mergedNode.nodeValue = combined;
      } else if (nextNodes.length) {
        mergedNode = nextNodes[0];
        for (var ni3 = 1; ni3 < nextNodes.length; ni3++) nextNodes[ni3].remove();
        owner.remove();
        mergedNode.nodeValue = combined;
      } else {
        mergedNode = document.createTextNode(combined);
        parent.replaceChild(mergedNode, owner);
      }

      if (!combined) {
        if (!parent.textContent && !parent.querySelector('img,input,svg,math,br')) {
          mergedNode.nodeValue = '\u200b';
          targetNode = mergedNode;
          targetOffset = 0;
        } else {
          var fallbackPrev = mergedNode.previousSibling;
          var fallbackNext = mergedNode.nextSibling;
          mergedNode.remove();
          if (fallbackPrev && fallbackPrev.nodeType === 3) { targetNode = fallbackPrev; targetOffset = fallbackPrev.nodeValue.length; }
          else if (fallbackNext && fallbackNext.nodeType === 3) { targetNode = fallbackNext; targetOffset = 0; }
          else { targetNode = parent; targetOffset = 0; }
        }
      } else if (caretSpec) {
        targetNode = mergedNode;
        if (caretSpec.region === 'open') {
          targetOffset = prevTxt.length + Math.max(0, Math.min(caretSpec.offset, openTxt.length));
        } else if (caretSpec.region === 'contentStart') {
          targetOffset = prevTxt.length + openTxt.length;
        } else if (caretSpec.region === 'contentEnd') {
          targetOffset = prevTxt.length + openTxt.length + innerTxt.length;
        } else if (caretSpec.region === 'close') {
          targetOffset = prevTxt.length + openTxt.length + innerTxt.length + Math.max(0, Math.min(caretSpec.offset, closeTxt.length));
        } else if (caretSpec.region === 'preserve') {
          if (caretSpec.node && (caretSpec.node === owner || owner.contains(caretSpec.node))) {
            targetOffset = prevTxt.length + openTxt.length + innerCaretOff;
          } else if (prevCaretOff >= 0) {
            targetOffset = prevCaretOff;
          } else if (nextCaretOff >= 0) {
            targetOffset = prevTxt.length + openTxt.length + innerTxt.length + closeTxt.length + nextCaretOff;
          } else if (caretSpec.node && caretSpec.node.isConnected) {
            targetNode = caretSpec.node;
            targetOffset = caretSpec.offset;
          } else {
            targetOffset = prevTxt.length + openTxt.length + innerTxt.length + closeTxt.length;
          }
        }
      }
    } else {
      // Owner has element children (e.g. <strong>a <em>b</em> c</strong>) -> preserve all children
      var prevT = owner.previousSibling && owner.previousSibling.nodeType === 3 ? owner.previousSibling : null;
      var nextT = owner.nextSibling && owner.nextSibling.nodeType === 3 ? owner.nextSibling : null;
      var openNode = null, openBase = 0;
      if (openTxt) {
        if (prevT) {
          prevT.nodeValue = prevT.nodeValue.replace(/\u200b/g, '');
          openBase = prevT.nodeValue.length;
          prevT.nodeValue += openTxt;
          openNode = prevT;
        } else {
          openNode = document.createTextNode(openTxt);
          parent.insertBefore(openNode, owner);
        }
      }
      var firstMoved = owner.firstChild;
      var lastMoved = owner.lastChild;
      while (owner.firstChild) parent.insertBefore(owner.firstChild, owner);
      // Merge leading text child with openNode/prevT if both are text nodes
      var leftT = openNode || prevT;
      if (leftT && firstMoved && firstMoved.nodeType === 3 && leftT.nextSibling === firstMoved) {
        var movedVal = firstMoved.nodeValue.replace(/\u200b/g, '');
        var leftLen = leftT.nodeValue.length;
        if (caretSpec && caretSpec.region === 'preserve' && caretSpec.node === firstMoved) {
          caretSpec = { region: 'preserve', node: leftT, offset: leftLen + firstMoved.nodeValue.slice(0, caretSpec.offset).replace(/\u200b/g, '').length };
        }
        leftT.nodeValue += movedVal;
        if (lastMoved === firstMoved) lastMoved = leftT;
        firstMoved.remove();
        firstMoved = leftT;
      }
      var closeNode = null, closeBase = 0;
      if (closeTxt) {
        if (lastMoved && lastMoved.nodeType === 3) {
          lastMoved.nodeValue = lastMoved.nodeValue.replace(/\u200b/g, '');
          closeBase = lastMoved.nodeValue.length;
          lastMoved.nodeValue += closeTxt;
          closeNode = lastMoved;
        } else {
          closeNode = document.createTextNode(closeTxt);
          parent.insertBefore(closeNode, owner);
        }
      }
      if (nextT) {
        var rightT = closeNode || (lastMoved && lastMoved.nodeType === 3 ? lastMoved : null);
        if (rightT && rightT.nextSibling === owner && owner.nextSibling === nextT) {
          var rLen = rightT.nodeValue.length;
          var nClean = nextT.nodeValue.replace(/\u200b/g, '');
          if (caretSpec && caretSpec.region === 'preserve' && caretSpec.node === nextT) {
            caretSpec = { region: 'preserve', node: rightT, offset: rLen + nextT.nodeValue.slice(0, caretSpec.offset).replace(/\u200b/g, '').length };
          }
          rightT.nodeValue += nClean;
          nextT.remove();
        }
      }
      owner.remove();

      if (caretSpec) {
        if (caretSpec.region === 'open') {
          if (openNode) { targetNode = openNode; targetOffset = openBase + Math.max(0, Math.min(caretSpec.offset, openTxt.length)); }
          else if (firstMoved && firstMoved.nodeType === 3) { targetNode = firstMoved; targetOffset = 0; }
          else if (firstMoved) { targetNode = parent; targetOffset = Array.prototype.indexOf.call(parent.childNodes, firstMoved); }
        } else if (caretSpec.region === 'close') {
          if (closeNode) { targetNode = closeNode; targetOffset = closeBase + Math.max(0, Math.min(caretSpec.offset, closeTxt.length)); }
          else if (lastMoved && lastMoved.nodeType === 3) { targetNode = lastMoved; targetOffset = lastMoved.nodeValue.length; }
          else if (lastMoved) { targetNode = parent; targetOffset = Array.prototype.indexOf.call(parent.childNodes, lastMoved) + 1; }
        } else if (caretSpec.region === 'contentStart') {
          if (openNode) { targetNode = openNode; targetOffset = openBase + openTxt.length; }
          else if (firstMoved && firstMoved.nodeType === 3) { targetNode = firstMoved; targetOffset = 0; }
          else if (firstMoved) { targetNode = parent; targetOffset = Array.prototype.indexOf.call(parent.childNodes, firstMoved); }
        } else if (caretSpec.region === 'contentEnd') {
          if (closeNode) { targetNode = closeNode; targetOffset = closeBase; }
          else if (lastMoved && lastMoved.nodeType === 3) { targetNode = lastMoved; targetOffset = lastMoved.nodeValue.length; }
          else if (lastMoved) { targetNode = parent; targetOffset = Array.prototype.indexOf.call(parent.childNodes, lastMoved) + 1; }
        } else if (caretSpec.region === 'preserve' && caretSpec.node && caretSpec.node.isConnected) {
          targetNode = caretSpec.node;
          targetOffset = caretSpec.offset;
        }
      }
    }

    if (!opts.noCaret && targetNode && sel) {
      try {
        var rFin = document.createRange();
        var maxOff = targetNode.nodeType === 3 ? targetNode.nodeValue.length : targetNode.childNodes.length;
        rFin.setStart(targetNode, Math.max(0, Math.min(targetOffset, maxOff)));
        rFin.collapse(true);
        sel.removeAllRanges();
        sel.addRange(rFin);
      } catch (_) {}
    }
    if (!opts.quiet) {
      this.markChanged();
      if (view && !opts.skipContext) this.updateContext();
    }
    return true;
  };

  Editor.prototype.convertInlineOwner = function (owner, newTag, openTxt, closeTxt) {
    if (!owner || !owner.parentNode) return false;
    this.syncRichHistoryCaret(owner.closest('.mf-view'));
    var group = this.inlineMarkerGroupFor(owner);
    var sel = global.getSelection();
    var savedNode = sel && sel.rangeCount ? sel.anchorNode : null;
    var savedOff = sel && sel.rangeCount ? sel.anchorOffset : 0;
    var newEl = document.createElement(newTag.toLowerCase());
    var inlineId = owner.getAttribute('data-mf-inline-id');
    if (inlineId) newEl.setAttribute('data-mf-inline-id', inlineId);
    newEl.setAttribute('data-mf-open', openTxt);
    newEl.setAttribute('data-mf-close', closeTxt);
    if (owner.classList.contains('mf-has-markers')) newEl.classList.add('mf-has-markers');
    if (owner.classList.contains('mf-inline-context')) newEl.classList.add('mf-inline-context');
    while (owner.firstChild) newEl.appendChild(owner.firstChild);
    owner.parentNode.replaceChild(newEl, owner);
    if (group) group.owner = newEl;
    if (this._marked) {
      var mIdx = this._marked.indexOf(owner);
      if (mIdx >= 0) this._marked[mIdx] = newEl;
    }
    if (sel && savedNode) {
      var restoreNode = savedNode === owner ? newEl : savedNode;
      if (restoreNode.isConnected) {
        try {
          var rr = document.createRange();
          rr.setStart(restoreNode, savedOff);
          rr.collapse(true);
          sel.removeAllRanges();
          sel.addRange(rr);
        } catch (_) {}
      }
    }
    this.markChanged();
    this.updateContext();
    return newEl;
  };

  Editor.prototype.unwrapRawInlineOwner = function (owner, text, caretOffset) {
    if (!owner || !owner.parentNode) return false;
    var view = owner.closest ? owner.closest('.mf-view') : null;
    this.syncRichHistoryCaret(view);
    var group = this.inlineMarkerGroupFor(owner);
    if (group) {
      var roles = Object.keys(group.spans);
      for (var r = 0; r < roles.length; r++) group.spans[roles[r]].remove();
      this._inlineMarkerGroups = this._inlineMarkerGroups.filter(function (g) { return g !== group; });
    }
    var txtNode = document.createTextNode(text);
    owner.parentNode.replaceChild(txtNode, owner);
    var sel = global.getSelection();
    if (sel) {
      try {
        var r1 = document.createRange();
        var off = caretOffset == null ? text.length : Math.max(0, Math.min(caretOffset, text.length));
        r1.setStart(txtNode, off);
        r1.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r1);
      } catch (_) {}
    }
    this.markChanged();
    if (view) this.updateContext();
    return true;
  };

  function pairedSyntaxCharRe(delim) {
    if (!delim) return null;
    if (delim.indexOf('*') >= 0) return /\*/;
    if (delim.indexOf('_') >= 0) return /_/;
    if (delim.indexOf('~') >= 0) return /~/;
    if (delim.indexOf('=') >= 0) return /=/;
    if (delim.indexOf('`') >= 0) return /`/;
    if (delim.indexOf('<') >= 0 || delim.indexOf('>') >= 0) return /[<>\/]/;
    return null;
  }

  Editor.prototype.trySpillPairedDelimiter = function (owner, group, openTxt, closeTxt) {
    if (!owner || !group) return false;
    var defaults = inlineDefaultDelimiters(owner);
    var expOpen = owner.tagName === 'STRONG' || owner.tagName === 'B'
      ? (closeTxt === '__' ? '__' : '**')
      : (owner.tagName === 'EM' || owner.tagName === 'I'
        ? (closeTxt === '_' ? '_' : '*')
        : defaults.open);
    var expClose = owner.tagName === 'STRONG' || owner.tagName === 'B'
      ? (openTxt === '__' ? '__' : '**')
      : (owner.tagName === 'EM' || owner.tagName === 'I'
        ? (openTxt === '_' ? '_' : '*')
        : defaults.close);
    var sel = global.getSelection();
    var parent = owner.parentNode;
    if (!parent) return false;

    function placeTextCaret(node, offset) {
      if (!sel) return;
      try {
        var r = document.createRange();
        r.setStart(node, Math.max(0, Math.min(offset, node.nodeValue.length)));
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      } catch (_) {}
    }

    // Spillover on open delimiter while close delimiter is intact
    if (closeTxt === expClose && openTxt.length > expOpen.length && group.spans.open && group.spans.open.isConnected) {
      var reO = pairedSyntaxCharRe(expOpen);
      if (openTxt.indexOf(expOpen) === 0) {
        var intoStart = openTxt.slice(expOpen.length);
        if (intoStart && (!reO || !reO.test(intoStart))) {
          group.spans.open.textContent = expOpen;
          owner.setAttribute('data-mf-open', expOpen);
          var firstCh = owner.firstChild;
          if (firstCh && firstCh.nodeType === 3) {
            firstCh.nodeValue = intoStart + firstCh.nodeValue.replace(/^\u200b+/, '');
            placeTextCaret(firstCh, intoStart.length);
          } else {
            var tnIn = document.createTextNode(intoStart);
            owner.insertBefore(tnIn, firstCh);
            placeTextCaret(tnIn, intoStart.length);
          }
          this.markChanged();
          this.updateContext();
          return true;
        }
      } else if (openTxt.lastIndexOf(expOpen) === openTxt.length - expOpen.length) {
        var beforeOpen = openTxt.slice(0, openTxt.length - expOpen.length);
        if (beforeOpen && (!reO || !reO.test(beforeOpen))) {
          group.spans.open.textContent = expOpen;
          owner.setAttribute('data-mf-open', expOpen);
          var prevT = group.spans.open.previousSibling;
          if (prevT && prevT.nodeType === 3) {
            prevT.nodeValue = prevT.nodeValue.replace(/\u200b+$/, '') + beforeOpen;
            placeTextCaret(prevT, prevT.nodeValue.length);
          } else {
            var tnBefore = document.createTextNode(beforeOpen);
            parent.insertBefore(tnBefore, group.spans.open);
            placeTextCaret(tnBefore, beforeOpen.length);
          }
          this.markChanged();
          this.updateContext();
          return true;
        }
      }
    }

    // Spillover on close delimiter while open delimiter is intact
    if (openTxt === expOpen && closeTxt.length > expClose.length && group.spans.close && group.spans.close.isConnected) {
      var reC = pairedSyntaxCharRe(expClose);
      if (closeTxt.indexOf(expClose) === 0) {
        var afterClose = closeTxt.slice(expClose.length);
        if (afterClose && (!reC || !reC.test(afterClose))) {
          group.spans.close.textContent = expClose;
          owner.setAttribute('data-mf-close', expClose);
          var nextT = group.spans.close.nextSibling;
          if (nextT && nextT.nodeType === 3) {
            nextT.nodeValue = afterClose + nextT.nodeValue.replace(/^\u200b+/, '');
            placeTextCaret(nextT, afterClose.length);
          } else {
            var tnAfter = document.createTextNode(afterClose);
            parent.insertBefore(tnAfter, group.spans.close.nextSibling);
            placeTextCaret(tnAfter, afterClose.length);
          }
          this.markChanged();
          this.updateContext();
          return true;
        }
      } else if (closeTxt.lastIndexOf(expClose) === closeTxt.length - expClose.length) {
        var intoEnd = closeTxt.slice(0, closeTxt.length - expClose.length);
        if (intoEnd && (!reC || !reC.test(intoEnd))) {
          group.spans.close.textContent = expClose;
          owner.setAttribute('data-mf-close', expClose);
          var lastCh = owner.lastChild;
          if (lastCh && lastCh.nodeType === 3) {
            lastCh.nodeValue = lastCh.nodeValue.replace(/\u200b+$/, '') + intoEnd;
            placeTextCaret(lastCh, lastCh.nodeValue.length);
          } else {
            var tnEnd = document.createTextNode(intoEnd);
            owner.appendChild(tnEnd);
            placeTextCaret(tnEnd, intoEnd.length);
          }
          this.markChanged();
          this.updateContext();
          return true;
        }
      }
    }

    return false;
  };

  Editor.prototype.reconcileInlineMarkers = function (view) {
    if (!view || view.contentEditable !== 'true') return false;
    var groups = (this._inlineMarkerGroups || []).slice();
    var mutated = false;
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i], owner = group.owner;
      if (!owner.isConnected || !view.contains(owner)) {
        var dRoles = Object.keys(group.spans);
        for (var d = 0; d < dRoles.length; d++) group.spans[dRoles[d]].remove();
        this._inlineMarkerGroups = (this._inlineMarkerGroups || []).filter(function (g) { return g !== group; });
        mutated = true;
        continue;
      }
      if (owner.classList.contains('mf-fnref')) continue;
      if (isPairedInlineOwner(owner)) {
        var openTxt = group.spans.open && group.spans.open.isConnected ? cleanDelimiterVal(group.spans.open.textContent) : '';
        var closeTxt = group.spans.close && group.spans.close.isConnected ? cleanDelimiterVal(group.spans.close.textContent) : '';
        var decision = classifyPairedDelimiters(owner, openTxt, closeTxt);
        if (decision.unwrap) {
          if (this.trySpillPairedDelimiter(owner, group, openTxt, closeTxt)) {
            mutated = true;
            continue;
          }
          this.unwrapInlineOwner(owner, null);
          mutated = true;
        } else if (decision.convert) {
          this.convertInlineOwner(owner, decision.convert, openTxt, closeTxt);
          mutated = true;
        }
      } else if (owner.tagName === 'A') {
        var aOpen = group.spans.open && group.spans.open.isConnected ? cleanDelimiterVal(group.spans.open.textContent) : '';
        var aSep = group.spans.sep && group.spans.sep.isConnected ? cleanDelimiterVal(group.spans.sep.textContent) : '';
        var aClose = group.spans.close && group.spans.close.isConnected ? cleanDelimiterVal(group.spans.close.textContent) : '';
        var aUrl = group.spans.url && group.spans.url.isConnected ? cleanDelimiterVal(group.spans.url.textContent) : '';
        if (aUrl !== this.linkUrl(owner)) owner.setAttribute('data-mf-url', aUrl);
        if (aOpen === '' || aSep === '' || aClose === '') {
          var aText = (owner.textContent || '').replace(/\u200b/g, '');
          this.unwrapRawInlineOwner(owner, aOpen + aText + aSep + aUrl + aClose, (aOpen + aText).length);
          mutated = true;
        }
      } else if (owner.classList.contains('katex') || owner.classList.contains('mf-math') || owner.classList.contains('mf-math-inline')) {
        var mOpen = group.spans.open && group.spans.open.isConnected ? cleanDelimiterVal(group.spans.open.textContent) : '';
        var mClose = group.spans.close && group.spans.close.isConnected ? cleanDelimiterVal(group.spans.close.textContent) : '';
        if (mOpen !== '$' || mClose !== '$') {
          var ann = owner.querySelector && owner.querySelector('annotation[encoding="application/x-tex"]');
          var tex = owner.getAttribute('data-mf-tex') || (ann ? ann.textContent : owner.textContent) || '';
          this.unwrapRawInlineOwner(owner, mOpen + tex + mClose, (mOpen + tex + mClose).length);
          mutated = true;
        }
      }
    }
    return mutated;
  };

  Editor.prototype.makeDelimiter = function (owner, role, text) {
    var span = document.createElement('span');
    span.className = 'mf-delimiter mf-delimiter-' + role;
    span.contentEditable = 'true';
    span.spellcheck = false;
    span.setAttribute('data-mf-for', owner.getAttribute('data-mf-inline-id'));
    span.setAttribute('data-mf-role', role);
    span.textContent = text;
    return span;
  };

  Editor.prototype.createInlineMarkers = function (owner) {
    if (!owner.getAttribute('data-mf-inline-id')) owner.setAttribute('data-mf-inline-id', String(this._inlineMarkerId++));
    var tag = owner.tagName;
    var defaults = { open: '**', close: '**' };
    if (owner.classList && owner.classList.contains('mf-fnref')) defaults = { open: '[^', close: ']' };
    else if (tag === 'STRONG' || tag === 'B') defaults = { open: '**', close: '**' };
    else if (tag === 'EM' || tag === 'I') defaults = { open: '*', close: '*' };
    else if (tag === 'U') defaults = { open: '<u>', close: '</u>' };
    else if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') defaults = { open: '~~', close: '~~' };
    else if (tag === 'MARK') defaults = { open: '==', close: '==' };
    else if (tag === 'CODE') defaults = { open: '`', close: '`' };
    else if (tag === 'A') defaults = { open: '[', sep: '](', url: this.linkUrl(owner), close: ')' };
    else defaults = { open: '$', close: '$' };
    function value(name) { var current = owner.getAttribute('data-mf-' + name); return current === null ? defaults[name] : current; }
    var group = { owner: owner, spans: {}, defaults: defaults };
    var parent = owner.parentNode;
    group.spans.open = this.makeDelimiter(owner, 'open', value('open'));
    parent.insertBefore(group.spans.open, owner);
    if (tag === 'A') {
      group.spans.sep = this.makeDelimiter(owner, 'sep', value('sep'));
      group.spans.url = this.makeDelimiter(owner, 'url', value('url'));
      group.spans.close = this.makeDelimiter(owner, 'close', value('close'));
      parent.insertBefore(group.spans.sep, owner.nextSibling);
      parent.insertBefore(group.spans.url, group.spans.sep.nextSibling);
      parent.insertBefore(group.spans.close, group.spans.url.nextSibling);
    } else {
      group.spans.close = this.makeDelimiter(owner, 'close', value('close'));
      parent.insertBefore(group.spans.close, owner.nextSibling);
    }
    owner.classList.add('mf-has-markers');
    this._inlineMarkerGroups.push(group);
    this.syncMarkerState();
  };

  Editor.prototype.updateInlineMarkers = function (view, marked) {
    var groups = this._inlineMarkerGroups || [];
    this.syncMarkerState();
    var keep = [];
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i];
      var retain = view && view.contentEditable === 'true' && marked.indexOf(group.owner) >= 0;
      if (retain) { keep.push(group); continue; }
      var roles = Object.keys(group.spans);
      for (var j = 0; j < roles.length; j++) group.spans[roles[j]].remove();
      group.owner.classList.remove('mf-has-markers');
      if (!this.mouseSelecting && group.owner.isConnected && group.owner.classList.contains('mf-fnref')) {
        var curOpen = group.owner.getAttribute('data-mf-open');
        var curClose = group.owner.getAttribute('data-mf-close');
        var openVal = curOpen === null ? '[^' : curOpen;
        var closeVal = curClose === null ? ']' : curClose;
        var curBody = (group.owner.textContent || '').replace(/\u200b/g, '');
        if (openVal !== '[^' || closeVal !== ']' || !curBody || /[\s\]]/.test(curBody)) {
          group.owner.replaceWith(document.createTextNode(openVal + curBody + closeVal));
        } else {
          this.syncFootnoteRef(group.owner);
          group.owner.removeAttribute('data-mf-open');
          group.owner.removeAttribute('data-mf-close');
        }
      } else if (!this.mouseSelecting && group.owner.isConnected && isPairedInlineOwner(group.owner)) {
        var pDef = inlineDefaultDelimiters(group.owner);
        var pOpenAttr = group.owner.getAttribute('data-mf-open');
        var pCloseAttr = group.owner.getAttribute('data-mf-close');
        var pOpen = pOpenAttr === null ? pDef.open : cleanDelimiterVal(pOpenAttr);
        var pClose = pCloseAttr === null ? pDef.close : cleanDelimiterVal(pCloseAttr);
        var pDecision = classifyPairedDelimiters(group.owner, pOpen, pClose);
        if (pDecision.unwrap) {
          this.unwrapInlineOwner(group.owner, null, { noCaret: true, quiet: true, openTxt: pOpen, closeTxt: pClose });
        } else if (pDecision.convert) {
          this.convertInlineOwner(group.owner, pDecision.convert, pOpen, pClose);
        } else if (pOpen === pDef.open && pClose === pDef.close) {
          group.owner.removeAttribute('data-mf-open');
          group.owner.removeAttribute('data-mf-close');
        }
      }
    }
    this._inlineMarkerGroups = keep;
    if (!view || view.contentEditable !== 'true') return;
    for (var k = 0; k < marked.length; k++) {
      var owner = marked[k];
      var exists = keep.some(function (group) { return group.owner === owner; });
      if (!exists) this.createInlineMarkers(owner);
    }
  };

  Editor.prototype.updateContext = function () {
    var formats = {};
    var previousIdx = this._marked && this._marked.length ? this.blockIndexFrom(this._marked[0]) : -1;
    if (this._marked) {
      for (var m = 0; m < this._marked.length; m++) this._marked[m].classList.remove('mf-inline-context');
    }
    if (previousIdx >= 0) this.viewport.invalidate(previousIdx);
    this._marked = [];
    if (this.editing >= 0 && !this.rich) {
      var rawBlock = this.doc.getBlock(this.editing);
      if (rawBlock && rawBlock.type === 'code') formats.codeblock = true;
      if (rawBlock && rawBlock.type === 'math') formats.mathblock = true;
      this.updateInlineMarkers(null, []);
      this.ui.updateFormatButtons(formats);
      return;
    }
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) { this.updateInlineMarkers(null, []); this.ui.updateFormatButtons(formats); return; }
    var node = sel.anchorNode;
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    var view = el && el.closest ? el.closest('.mf-view') : null;
    if (!view || !this.viewport.getContent().contains(view)) { this.updateInlineMarkers(null, []); this.ui.updateFormatButtons(formats); return; }

    var marked = this._marked;
    function walk(start) {
      var current = start;
      while (current && current !== view) {
        var tag = current.tagName;
        if (!tag) break;
        var inline = false;
        if (current.classList.contains('mf-fnref')) { formats.footnote = true; inline = true; }
        else if (tag === 'STRONG' || tag === 'B') { formats.bold = true; inline = true; }
        else if (tag === 'EM' || tag === 'I') { formats.italic = true; inline = true; }
        else if (tag === 'U') { formats.underline = true; inline = true; }
        else if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') { formats.strike = true; inline = true; }
        else if (tag === 'MARK') { formats.mark = true; inline = true; }
        else if (tag === 'CODE' && !(current.parentElement && current.parentElement.tagName === 'PRE')) { formats.code = true; inline = true; }
        else if (tag === 'A' && !current.closest('.mf-fnref')) {
          formats.link = true;
          inline = !current.hasAttribute('data-mf-ref');
        }
        else if (current.classList.contains('katex') || current.classList.contains('mf-math') || current.classList.contains('mf-math-inline')) { formats.mathblock = true; inline = true; }
        if (/^H[1-6]$/.test(tag)) formats[tag.toLowerCase()] = true;
        else if (tag === 'P') formats.paragraph = true;
        else if (tag === 'LI' && current.classList.contains('mf-li-task')) formats.tasklist = true;
        else if (tag === 'UL') formats.list = true;
        else if (tag === 'OL') formats.olist = true;
        else if (tag === 'BLOCKQUOTE') formats.quote = true;
        else if (tag === 'PRE') formats.codeblock = true;
        else if (tag === 'TABLE') formats.table = true;
        else if (tag === 'IMG') formats.image = true;
        if (inline && marked.indexOf(current) < 0) marked.push(current);
        current = current.parentElement;
      }
    }
    walk(el);
    var delimiter = el && el.closest ? el.closest('.mf-delimiter') : null;
    if (delimiter) {
      var owner = view.querySelector('[data-mf-inline-id="' + delimiter.getAttribute('data-mf-for') + '"]');
      if (owner) walk(owner);
    }
    if (node && node.nodeType === 1 && (el === view || /^(P|DIV|H[1-6]|LI|TD|TH|BLOCKQUOTE)$/.test(el.tagName))) {
      var children = el.childNodes;
      var left = children[sel.anchorOffset - 1];
      var right = children[sel.anchorOffset];
      if (left && left.nodeType === 1 && /^(STRONG|B|EM|I|U|DEL|S|STRIKE|MARK|CODE|A|SPAN|IMG|SUP)$/.test(left.tagName)) walk(left);
      if (right && right.nodeType === 1 && /^(STRONG|B|EM|I|U|DEL|S|STRIKE|MARK|CODE|A|SPAN|IMG|SUP)$/.test(right.tagName)) walk(right);
    }
    function walkBoundarySibling(sibling) {
      if (!sibling || sibling.nodeType !== 1) return;
      if (sibling.classList.contains('mf-delimiter')) {
        var owner2 = view.querySelector('[data-mf-inline-id="' + sibling.getAttribute('data-mf-for') + '"]');
        if (owner2) walk(owner2);
      } else if (/^(STRONG|B|EM|I|U|DEL|S|STRIKE|MARK|CODE|A|SPAN|IMG|SUP)$/.test(sibling.tagName)) walk(sibling);
    }
    if (node && node.nodeType === 3) {
      if (node.nodeValue.slice(0, sel.anchorOffset).replace(/\u200b/g, '') === '') walkBoundarySibling(node.previousSibling);
      if (node.nodeValue.slice(sel.anchorOffset).replace(/\u200b/g, '') === '') walkBoundarySibling(node.nextSibling);
    }
    if (this.mouseSelecting && !sel.isCollapsed) this.suppressMarkers = true;
    this.updateInlineMarkers(this.suppressMarkers ? null : view, marked);
    for (var i = 0; i < marked.length; i++) marked[i].classList.add('mf-inline-context');
    var contextIdx = this.blockIndexFrom(view);
    if (contextIdx >= 0) this.viewport.invalidate(contextIdx);
    this.ui.updateFormatButtons(formats);
    this.ui.updateFloatingBar(sel, view, formats);
  };

  /* ====================================================================== *
   * Clicks, Footnote jumps, Task checkboxes, Table toolbar actions
   * ====================================================================== */
  Editor.prototype.onClick = function (e) {
    var refEdit = e.target.closest('[data-refdef-edit]');
    if (refEdit) {
      var refIdx = this.blockIndexFrom(refEdit);
      if (refIdx >= 0) this.enter(refIdx, { atStart: true });
      return;
    }

    var summary = e.target.closest('.mf-frontmatter > summary, .mf-refdef > summary');
    if (summary) {
      var fIdx = this.blockIndexFrom(summary);
      if (fIdx >= 0) {
        var self = this;
        setTimeout(function () {
          if (summary.isConnected) self.viewport.invalidate(self.blockIndexFrom(summary));
        }, 20);
      }
      return;
    }
    if (e.target.closest('.mf-refdef-data')) return;
    if (e.target.closest('.mf-refdef-url')) { e.preventDefault(); return; }

    var copy = e.target.closest('[data-copy]');
    if (copy) {
      var wrap = copy.closest('.mf-code-wrap,.mf-code-editor');
      var code = wrap && (wrap.querySelector('.mf-code-area') || wrap.querySelector('pre code'));
      if (code) {
        var txt = code.value !== undefined ? code.value : code.textContent;
        var done = function () { copy.textContent = '已复制'; setTimeout(function () { copy.textContent = '复制'; }, 1200); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, done);
        else {
          var ta = document.createElement('textarea');
          ta.value = txt; document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); } catch (err) {}
          ta.remove(); done();
        }
      }
      e.preventDefault(); e.stopPropagation();
      return;
    }

    var tblBtn = e.target.closest('[data-tbl-act]');
    if (tblBtn) {
      e.preventDefault(); e.stopPropagation();
      this.handleTableAction(tblBtn.getAttribute('data-tbl-act'), tblBtn.closest('.mf-table-wrap'));
      return;
    }

    if (isShiftSelection(e) || this._shiftClicked) {
      if (e.target.closest('a')) e.preventDefault();
      return;
    }

    var fnBack = e.target.closest('a.mf-fn-back');
    if (fnBack) {
      var backHash = fnBack.getAttribute('href') || '';
      if (backHash.charAt(0) === '#') {
        e.preventDefault(); e.stopPropagation();
        this.viewport.scrollToAnchor(backHash.slice(1));
        return;
      }
    }

    var fnRef = e.target.closest('.mf-fnref');
    if (fnRef) {
      e.preventDefault(); e.stopPropagation();
      if (this.dragged) return;
      if (e.ctrlKey || e.metaKey) {
        var targetFnId = this.getFootnoteId(fnRef);
        if (!targetFnId) return;
        if (this.isEditing() && !this.commit(false)) return;
        if (!this.viewport.scrollToAnchor('fn-' + targetFnId)) {
          this.ui.toast('未找到对应的脚注定义 [^' + targetFnId + ']');
        }
        return;
      }
      var fnBlockIdx = this.blockIndexFrom(fnRef);
      if (fnBlockIdx < 0) return;
      this.lastIndex = fnBlockIdx;
      var fnBlockEl = this.viewport.getMountedElement(fnBlockIdx);
      var fnOrdinal = fnBlockEl ? Array.prototype.indexOf.call(fnBlockEl.querySelectorAll('.mf-fnref'), fnRef) : -1;
      var alreadyEditing = fnBlockIdx === this.editing;
      if (!alreadyEditing) {
        this.enter(fnBlockIdx, { focus: false });
      }
      if (this.editing < 0 || !this.rich) return;
      var activeFnView = this.activeView();
      if (!activeFnView) return;
      var liveFnRef = fnRef.isConnected && activeFnView.contains(fnRef)
        ? fnRef
        : (fnOrdinal >= 0 ? activeFnView.querySelectorAll('.mf-fnref')[fnOrdinal] : null);
      if (!liveFnRef) return;
      var curSel = global.getSelection();
      var alreadyInside = !!(alreadyEditing && curSel && curSel.rangeCount && curSel.isCollapsed &&
        liveFnRef.contains(curSel.anchorNode) && liveFnRef.classList.contains('mf-has-markers'));
      if (alreadyInside) {
        try { activeFnView.focus({ preventScroll: true }); } catch (_) { activeFnView.focus(); }
        this.updateContext();
      } else {
        this.focusFootnoteRef(liveFnRef, { x: e.clientX, y: e.clientY });
      }
      return;
    }

    var task = e.target.closest('.mf-task');
    if (task) {
      var ti = this.blockIndexFrom(task);
      if (ti >= 0) this.toggleTask(ti, task);
      e.preventDefault();
      return;
    }

    var idx = this.blockIndexFrom(e.target);
    if (idx < 0) return;
    this.lastIndex = idx;
    if (this.dragged || this.hasDocSelection()) return;

    var specialRange = null;
    var math = e.target.closest('.mf-view .katex, .mf-view .mf-math');
    if (math && !e.target.closest('.mf-math-block')) {
      e.preventDefault();
      specialRange = document.createRange();
      specialRange.selectNodeContents(math);
      var mathSel = global.getSelection(); mathSel.removeAllRanges(); mathSel.addRange(specialRange);
    }
    var link = e.target.closest('a');
    if (link && (e.ctrlKey || e.metaKey)) { e.preventDefault(); return; }
    if (link) e.preventDefault();

    if (this.ui.getSettings().clickMode === 'single') {
      if (idx === this.editing) return;
      var range = specialRange;
      if (!range && document.caretRangeFromPoint) range = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!range) range = this.currentRange();
      this.enter(idx, { range: range });
    }
    var sel = global.getSelection();
    if (sel && sel.anchorNode) {
      var anchor = this.docPointFromDom(sel.anchorNode, sel.anchorOffset);
      if (anchor && anchor.blockIdx === idx) this._selAnchor = anchor;
    }
  };

  Editor.prototype.editInlineMath = async function (mathEl) {
    var idx = this.blockIndexFrom(mathEl);
    if (idx < 0) return;
    if (idx !== this.editing) this.enter(idx);
    var ann = mathEl.querySelector && mathEl.querySelector('annotation[encoding="application/x-tex"]');
    var currentTex = mathEl.getAttribute('data-mf-tex') || (ann ? ann.textContent : mathEl.textContent) || '';
    var nextTex = await this.ui.promptInput({
      title: '编辑行内公式',
      message: '输入 LaTeX 公式（无需输入外侧 $）：',
      value: currentTex.trim(),
      placeholder: '例如 E = mc^2'
    });
    if (nextTex === null) return;
    var trimmed = nextTex.trim();
    var view = this.activeView();
    this.syncRichHistoryCaret(view);
    if (!trimmed) {
      mathEl.remove();
    } else if (global.katex && this.ui.getSettings().math !== false) {
      var temp = document.createElement('span');
      temp.innerHTML = global.katex.renderToString(trimmed, { throwOnError: false, displayMode: false });
      var rendered = temp.firstElementChild || temp;
      rendered.contentEditable = 'false';
      rendered.setAttribute('data-mf-tex', trimmed);
      mathEl.replaceWith(rendered);
    } else {
      mathEl.textContent = trimmed;
      mathEl.setAttribute('data-mf-tex', trimmed);
    }
    if (view) { this.markChanged(); view.focus({ preventScroll: true }); }
  };

  Editor.prototype.toggleTask = function (idx, checkbox) {
    var block = this.doc.getBlock(idx);
    if (!block) return;
    var checked = checkbox.checked;
    if (idx === this.editing && this.rich && (this.changed || !checkbox.hasAttribute('data-task-at'))) {
      // Serialize the checkbox in the draft DOM, where its item may have moved
      // or may have been inserted since the source offsets were assigned.
      this.markChanged();
      this.commit(false);
      return;
    }
    var marker = checkbox.getAttribute('data-task-at');
    if (marker === null) return;
    var at = Number(marker);
    var raw = this.doc.getBlockText(block);
    if (this.editing >= 0) {
      if (!this.commit(false)) return;
      idx = this.doc.indexOfId(block.id);
      var target = this.doc.getBlock(idx);
      if (!target || this.doc.getBlockText(target) !== raw) return;
    }
    if (!/^\[[ xX]\][ \t]/.test(raw.slice(at - 1, at + 3))) return;
    this.doc.applyEdit(idx, raw.slice(0, at) + (checked ? 'x' : ' ') + raw.slice(at + 1));
  };

  Editor.prototype.isRichBlock = function (b) {
    return this.ui.getMode() !== 'source' && b && !RAW_TYPES[b.type] && b.type !== 'blank';
  };

  Editor.prototype.restoreRange = function (view, range) {
    if (!range || !view.contains(range.commonAncestorContainer)) return false;
    if (range.collapsed && range.startContainer.nodeType === 1 && range.startContainer.tagName === 'P' && range.startOffset === 0) {
      var qMarker = range.startContainer.querySelector(':scope > .mf-quote-marker');
      if (qMarker && range.startContainer.firstChild === qMarker) {
        this.placeCaretInQuoteParagraph(range.startContainer, true);
        return true;
      }
    }
    var sel = global.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    return true;
  };

  Editor.prototype.placeCaret = function (view, atStart) {
    var target = view;
    if (view.children.length) {
      target = atStart ? view.firstElementChild : view.lastElementChild;
      if (target.classList.contains('mf-footnote-def')) {
        var noteBody = target.querySelector(':scope > .mf-fn-body');
        if (noteBody && noteBody.children.length) target = atStart ? noteBody.firstElementChild : noteBody.lastElementChild;
      }
      if (target.classList.contains('mf-table-wrap')) {
        var cells = target.querySelectorAll('th,td');
        if (cells.length) target = atStart ? cells[0] : cells[cells.length - 1];
      } else if (target.tagName === 'UL' || target.tagName === 'OL') {
        var items = target.querySelectorAll(':scope > li');
        if (items.length) {
          target = atStart ? items[0] : items[items.length - 1];
          var innerP = target.querySelector(':scope > p');
          if (innerP) target = innerP;
        }
      } else if (target.tagName === 'BLOCKQUOTE' && target.children.length) {
        while (target.tagName === 'BLOCKQUOTE' && target.children.length) {
          target = atStart ? target.firstElementChild : target.lastElementChild;
        }
      }
    }
    if (target.tagName === 'HR') {
      var afterP = document.createElement('p');
      afterP.className = 'mf-p';
      view.appendChild(afterP);
      target = afterP;
    }
    // For empty targets (e.g. <p class="mf-p"><br></p>), always place the caret BEFORE
    // the placeholder <br> so navigating via ArrowUp never turns a single empty line
    // into a two-line <p><br>\u200b</p> trap.
    var probeTarget = target.cloneNode(true);
    var probeIgnore = probeTarget.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
    for (var pi = 0; pi < probeIgnore.length; pi++) probeIgnore[pi].remove();
    var isEmptyTarget = !probeTarget.querySelector('img,input,svg,math,.katex,.mf-fnref') &&
      cleanBoundary(probeTarget.textContent).length === 0;
    if (isEmptyTarget) {
      var trailingBr = null;
      var child = target.firstChild;
      while (child) {
        var nextChild = child.nextSibling;
        if (child.nodeType === 3 && child.nodeValue.replace(/\u200b/g, '') === '') {
          child.remove();
        } else if (child.nodeType === 1 && child.tagName === 'BR') {
          if (!trailingBr) trailingBr = child;
          else child.remove();
        }
        child = nextChild;
      }
      if (!trailingBr) {
        trailingBr = document.createElement('br');
        target.appendChild(trailingBr);
      }
      var emptyMarker = document.createTextNode('\u200b');
      target.insertBefore(emptyMarker, trailingBr);
      var emptyRange = document.createRange();
      emptyRange.setStart(emptyMarker, 0);
      emptyRange.collapse(true);
      var emptySel = global.getSelection();
      emptySel.removeAllRanges(); emptySel.addRange(emptyRange);
      return;
    }
    var insertBeforeNode = atStart ? target.firstChild : null;
    if (atStart && insertBeforeNode && insertBeforeNode.nodeType === 1 &&
        (insertBeforeNode.classList.contains('mf-quote-marker') || insertBeforeNode.classList.contains('mf-task') || insertBeforeNode.classList.contains('mf-fn-label'))) {
      insertBeforeNode = insertBeforeNode.nextSibling;
    }
    if (!atStart && target.lastChild && target.lastChild.nodeType === 1 && target.lastChild.tagName === 'BR') {
      insertBeforeNode = target.lastChild;
    }
    var marker = document.createTextNode('\u200b');
    target.insertBefore(marker, insertBeforeNode);
    var range = document.createRange();
    range.setStart(marker, atStart ? 0 : 1);
    range.collapse(true);
    var sel = global.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
  };

  var EMBEDDED_CONTENT_SELECTOR = 'img,input,svg,math,.katex,.mf-fnref';

  function isQuoteParagraphEmpty(p) {
    var probe = p.cloneNode(true);
    var mNodes = probe.querySelectorAll('.mf-quote-marker, .mf-delimiter');
    for (var i = 0; i < mNodes.length; i++) mNodes[i].remove();
    return cleanBoundary(probe.textContent).length === 0 && !probe.querySelector(EMBEDDED_CONTENT_SELECTOR);
  }

  function createQuoteMarker(text) {
    var marker = document.createElement('span');
    marker.className = 'mf-quote-marker';
    marker.contentEditable = 'true';
    marker.spellcheck = false;
    marker.textContent = text;
    return marker;
  }

  Editor.prototype.placeCaretInQuoteParagraph = function (p, atStart) {
    if (!p) return;
    var marker = p.querySelector(':scope > .mf-quote-marker');
    var sel = global.getSelection();
    if (isQuoteParagraphEmpty(p)) {
      var br = null;
      var cur = p.firstChild;
      while (cur) {
        var next = cur.nextSibling;
        if (cur !== marker) {
          if (cur.nodeType === 3 && cur.nodeValue.replace(/\u200b/g, '') === '') cur.remove();
          else if (cur.nodeType === 1 && cur.tagName === 'BR') { if (!br) br = cur; else cur.remove(); }
        }
        cur = next;
      }
      if (!br) { br = document.createElement('br'); p.appendChild(br); }
      var zw = document.createTextNode('\u200b');
      p.insertBefore(zw, br);
      var r0 = document.createRange();
      r0.setStart(zw, 1);
      r0.collapse(true);
      if (sel) { sel.removeAllRanges(); sel.addRange(r0); }
      return;
    }
    var ref = marker ? marker.nextSibling : p.firstChild;
    var r = document.createRange();
    if (atStart) {
      if (ref && ref.nodeType === 3) {
        r.setStart(ref, 0);
      } else {
        var leadZw = document.createTextNode('\u200b');
        p.insertBefore(leadZw, ref);
        r.setStart(leadZw, 1);
      }
    } else {
      var tail = p.lastChild;
      if (tail && tail.nodeType === 3) {
        r.setStart(tail, tail.nodeValue.length);
      } else {
        var endZw = document.createTextNode('\u200b');
        p.insertBefore(endZw, (tail && tail.nodeType === 1 && tail.tagName === 'BR') ? tail : null);
        r.setStart(endZw, 1);
      }
    }
    r.collapse(true);
    if (sel) { sel.removeAllRanges(); sel.addRange(r); }
  };

  Editor.prototype.prepareQuoteMarkers = function (view) {
    var paragraphs = view.querySelectorAll('blockquote p');
    for (var i = 0; i < paragraphs.length; i++) {
      var p = paragraphs[i];
      var marker = p.querySelector(':scope > .mf-quote-marker');
      if (marker) { marker.contentEditable = 'true'; continue; }
      var depth = 0, parent = p.parentElement;
      while (parent && parent !== view) { if (parent.tagName === 'BLOCKQUOTE') depth++; parent = parent.parentElement; }
      p.insertBefore(createQuoteMarker(new Array(depth + 1).join('> ')), p.firstChild);
    }
  };


  /* ====================================================================== *
   * Shared Internal Helpers (exposed to editor-* submodules via _internal)
   * ====================================================================== */
  function sanitizeFootnoteId(text) {
    return String(text || '').replace(/[\u200b\u00a0\s\]]+/g, '');
  }

  function rawBody(raw) {
    return raw.replace(/(?:\r\n|\r|\n)$/, '').replace(/\r\n?/g, '\n');
  }

  function restoreRawSeparators(raw, value) {
    var originalBody = rawBody(raw);
    if (value === originalBody) return raw;
    var terminal = (raw.match(/(?:\r\n|\r|\n)$/) || [''])[0];
    var separators = raw.slice(0, raw.length - terminal.length).match(/\r\n|\r|\n/g) || [];
    var fallback = separators[0] || terminal || '\n';
    if (separators.every(function (s) { return s === fallback; })) {
      return value.replace(/\n/g, fallback) + terminal;
    }

    // Keep separators with matching lines even when a draft inserts or removes lines.
    var before = originalBody.split('\n'), after = value.split('\n');
    var endings = new Array(after.length - 1).fill(fallback);
    var first = 0, oldEnd = before.length, newEnd = after.length;
    function keepEnding(oldLine, newLine) {
      if (newLine < endings.length && oldLine < separators.length) endings[newLine] = separators[oldLine];
    }
    while (first < oldEnd && first < newEnd && before[first] === after[first]) {
      keepEnding(first, first);
      first++;
    }
    while (oldEnd > first && newEnd > first && before[oldEnd - 1] === after[newEnd - 1]) {
      keepEnding(--oldEnd, --newEnd);
    }
    var positions = new Map();
    for (var i = oldEnd - 1; i >= first; i--) {
      var lines = positions.get(before[i]);
      if (!lines) positions.set(before[i], lines = []);
      lines.push(i);
    }
    var oldStart = first, newStart = first;
    function keepChangedEndings(nextOld, nextNew) {
      // Align changed runs at their end so a split keeps the old line's following separator.
      while (nextOld > oldStart && nextNew > newStart) keepEnding(--nextOld, --nextNew);
    }
    for (var j = first; j < newEnd; j++) {
      var matches = positions.get(after[j]);
      if (!matches) continue;
      while (matches.length && matches[matches.length - 1] < oldStart) matches.pop();
      if (!matches.length) continue;
      var oldLine = matches.pop();
      keepChangedEndings(oldLine, j);
      keepEnding(oldLine, j);
      oldStart = oldLine + 1;
      newStart = j + 1;
    }
    keepChangedEndings(oldEnd, newEnd);
    return after.map(function (line, idx) { return line + (endings[idx] || ''); }).join('') + terminal;
  }

  function richInputHistory(type) {
    if (type === 'insertText') return { kind: 'insert' };
    if (type === 'deleteContentBackward' || type === 'deleteContentForward') return { kind: 'delete' };
    return STRUCTURAL_HISTORY;
  }

  function fragmentVisibleText(frag) {
    var ignore = frag.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
    for (var i = 0; i < ignore.length; i++) ignore[i].remove();
    return (frag.textContent || '').replace(/\u200b/g, '');
  }

  var RICH_BLOCK_TAG_RE = /^(P|DIV|H[1-6]|BLOCKQUOTE|UL|OL|PRE|TABLE|HR|DETAILS)$/;
  function isMeaningfulInlineNode(node) {
    return node.nodeType === 1 || (node.nodeType === 3 && node.nodeValue.replace(/\u200b/g, '').trim() !== '');
  }

  function restoreSelectionPoints(sel, aNode, aOff, fNode, fOff) {
    if (sel.setBaseAndExtent) {
      sel.setBaseAndExtent(aNode, aOff, fNode, fOff);
      return;
    }
    var r = document.createRange();
    r.setStart(aNode, aOff);
    r.setEnd(fNode, fOff);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function wrapInlineRunsInParagraphs(container) {
    if (!container || !container.childNodes || !container.childNodes.length) return false;
    var nodes = Array.prototype.slice.call(container.childNodes);
    var hasBlock = false, hasInline = false;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.nodeType === 1 && RICH_BLOCK_TAG_RE.test(n.tagName)) hasBlock = true;
      else if (isMeaningfulInlineNode(n)) hasInline = true;
    }
    if (!hasInline) return false;

    var sel = global.getSelection ? global.getSelection() : null;
    var saved = (sel && sel.rangeCount && container.contains(sel.anchorNode) && container.contains(sel.focusNode))
      ? { aNode: sel.anchorNode, aOff: sel.anchorOffset, fNode: sel.focusNode, fOff: sel.focusOffset }
      : null;

    var run = [], runStart = 0;
    function flushRun() {
      if (!run.length) return;
      var meaningful = !hasBlock || run.some(isMeaningfulInlineNode);
      if (meaningful) {
        var p = document.createElement('p');
        p.className = 'mf-p';
        container.insertBefore(p, run[0]);
        if (saved) {
          if (saved.aNode === container && saved.aOff >= runStart && saved.aOff <= runStart + run.length) {
            saved.aNode = p; saved.aOff -= runStart;
          }
          if (saved.fNode === container && saved.fOff >= runStart && saved.fOff <= runStart + run.length) {
            saved.fNode = p; saved.fOff -= runStart;
          }
        }
        for (var k = 0; k < run.length; k++) p.appendChild(run[k]);
      }
      run = [];
    }

    for (var j = 0; j < nodes.length; j++) {
      var ch = nodes[j];
      if (ch.nodeType === 1 && RICH_BLOCK_TAG_RE.test(ch.tagName)) {
        flushRun();
      } else {
        if (!run.length) runStart = j;
        run.push(ch);
      }
    }
    flushRun();

    if (saved && sel && container.contains(saved.aNode) && container.contains(saved.fNode)) {
      try { restoreSelectionPoints(sel, saved.aNode, saved.aOff, saved.fNode, saved.fOff); } catch (_) {}
    }
    return true;
  }

  var LIST_MARKER = /^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+|$)/;
  function cleanBoundary(text) { return String(text || '').replace(/[\s\u200b]/g, ''); }
  function isShiftSelection(e) {
    return e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
  }
  function visibleTextLength(text) {
    return text.indexOf('\u200b') < 0 ? text.length : text.replace(/\u200b/g, '').length;
  }

  /* ====================================================================== *
   * Enter & Commit Block Lifecycle
   * ====================================================================== */
  Editor.prototype.enter = function (idx, opts) {
    opts = opts || {};
    if (idx === this.editing) {
      this.clearDocSelection(false);
      if (opts.range && this.rich) {
        var current = this.viewport.getMountedElement(idx);
        var currentView = current && current.querySelector('.mf-view');
        if (currentView) this.restoreRange(currentView, opts.range);
      }
      return;
    }
    var range = opts.range || (!this._docSel && this.currentRange());
    var targetId = this.doc.getBlock(idx) ? this.doc.getBlock(idx).id : null;
    var currentEl = this.viewport.getMountedElement(this.editing);
    var focused = document.activeElement;
    if (!this.commit(false)) {
      var draft = currentEl && (currentEl.contains(focused) ? focused :
        (this.rich ? currentEl.querySelector('.mf-view') : this.rawHistoryInput(currentEl)));
      if (draft) draft.focus({ preventScroll: true });
      return;
    }
    this.clearDocSelection(false);
    if (targetId !== null) idx = this.doc.indexOfId(targetId);
    var el = this.viewport.getMountedElement(idx);
    var b = this.doc.getBlock(idx);
    if (!el || !b) return;

    this.editing = idx;
    this._editSession++;
    this.lastIndex = idx;
    this.rich = this.isRichBlock(b);

    if (this.rich) {
      var view = el.querySelector('.mf-view');
      if (!view) { this.endEditSession(); return; }
      el.classList.add('mf-editing', 'mf-rich-editing');
      view.contentEditable = 'true';
      view.spellcheck = false;
      var fixed = view.querySelectorAll(RICH_FIXED_CONTENT);
      for (var i = 0; i < fixed.length; i++) fixed[i].contentEditable = 'false';
      this.prepareFootnoteRefs(view);
      this.prepareQuoteMarkers(view);
      if (view.querySelector('table')) this.prepareTableTools(view);
      MF.snapshotReferences(view, this.ui.getRenderOpts());
      if (b.type === 'table') MF.snapshotTable(view.querySelector('table'), MF.blockLinesT(this.doc.getLi(), b), this.ui.getRenderOpts());
      MF.snapshotFootnotes(view, this.ui.getRenderOpts());
      if (opts.focus !== false) {
        try { view.focus({ preventScroll: true }); } catch (e) { view.focus(); }
        if (opts.caretOffset != null) {
          this.placeCaretAtTextOffset(view, opts.caretOffset);
        } else if (!this.restoreRange(view, range)) {
          this.placeCaret(view, !!opts.atStart);
        }
      }
      this.syncEmptyBlockState(idx, view);
      this._richHistory = { idx: idx, entries: [this.captureRichSnapshot(view)], pos: 0, lastAt: 0, lastKind: null, syncedLiveHtml: view.innerHTML };
    } else {
      var raw = this.doc.getBlockText(b);
      var ta = el.querySelector('.mf-src');
      if (!ta) {
        ta = document.createElement('textarea');
        ta.className = 'mf-src';
        ta.setAttribute('spellcheck', 'false');
        ta.setAttribute('wrap', 'soft');
        el.appendChild(ta);
      }
      ta.value = rawBody(raw);
      el.classList.add('mf-editing', 'mf-raw-editing');

      if (this.ui.getMode() !== 'source' && b.type === 'code') {
        this.mountCodeWidget(el, b, raw, opts);
      } else if (this.ui.getMode() !== 'source' && b.type === 'math') {
        this.mountMathWidget(el, b, raw, opts);
      } else {
        this.autoGrow(ta);
        try {
          if (opts.focus !== false) ta.focus({ preventScroll: true });
          var caret = opts.caretOffset != null ? opts.caretOffset : (opts.atStart ? 0 : ta.value.length);
          ta.setSelectionRange(caret, caret);
        } catch (e2) { if (opts.focus !== false) ta.focus(); }
      }
      var input = this.rawHistoryInput(el);
      var language = el.querySelector('.mf-lang-input');
      this._rawHistoryStart = { value: input.value, source: ta.value, language: language && language.value };
    }
    this.viewport.invalidate(idx);
    this.ui.updateChrome();
    this.updateContext();
    this.updateFloatingTableTools();
  };

  Editor.prototype.autoGrow = function (ta) {
    var bounded = ta.value.length > 4000 || !!ta.closest('.mf-block-refdef');
    ta.style.height = 'auto';
    var height = Math.max(36, ta.scrollHeight + 2);
    ta.style.height = (bounded ? Math.min(260, height) : height) + 'px';
    ta.style.overflowY = bounded && height > 260 ? 'auto' : '';
  };

  // HTML serialization joins adjacent text nodes and drops empty ones. Use the
  // same logical children for caret paths, even when a live marker splits text.

  Editor.prototype.markChanged = function (historyOpts) {
    if (this.editing < 0) return;
    if (this._applyingRichHistory) return;
    var view = this.rich && this.activeView();
    var hist = this._richHistory;
    if (view && !this.composing) this.recordRichHistory(historyOpts);
    var changed = view && hist && !this.composing ? hist.pos !== 0 : true;
    if (changed !== this.changed) {
      this.changed = changed;
      this.window.onDirtyChange();
    } else {
      this.ui.updateChrome();
    }
    if (view) this.syncEmptyBlockState(this.editing, view);
    this.window.scheduleAutoSave();
    this.viewport.invalidate(this.editing);
    this.scheduleContext();
  };

  Editor.prototype.endEditSession = function (deferNotification) {
    var wasChanged = this.changed;
    this.editing = -1;
    this.rich = false;
    this.changed = false;
    this.composing = false;
    this._richHistory = null;
    this._pendingInputType = null;
    this._rawHistoryStart = null;
    clearTimeout(this._mermaidTimer);
    if (!deferNotification) {
      if (wasChanged) this.window.onDirtyChange();
      this.window.resumeAutoSave();
    }
  };

  Editor.prototype.cleanupWidgets = function (el) {
    if (!el) return;
    el.classList.remove('mf-editing', 'mf-rich-editing', 'mf-raw-editing', 'mf-code-widget-editing', 'mf-math-widget-editing', 'mf-mermaid-editing');
    var codeEd = el.querySelector('.mf-code-editor');
    if (codeEd) codeEd.remove();
    var mathEd = el.querySelector('.mf-math-editor');
    if (mathEd) mathEd.remove();
  };

  Editor.prototype.readEdit = function (idx, b, view, ta, cancel, snapshot) {
    var wasRich = this.rich;
    var emptyRich, oldRaw = this.doc.getBlockText(b);
    var newRaw = oldRaw;
    if (!cancel && this.changed && (wasRich ? !view : !ta)) return false;
    if (!cancel && wasRich && this.changed) {
      if (!snapshot) this.syncMarkerState();
      var hadNl = !!b.hadNl || /\n$/.test(oldRaw) || (idx + 1 < this.doc.blockCount());
      var opts = Object.assign(this.ui.getRenderOpts(), { hadNewline: hadNl });
      newRaw = MF.viewToMarkdown(view, opts);
      if (/\r\n/.test(oldRaw)) newRaw = restoreRawSeparators(oldRaw, rawBody(newRaw));
      if (newRaw !== oldRaw && (newRaw === '' || newRaw === '\n')) {
        emptyRich = b.empty;
        newRaw = '';
      }
    } else if (!cancel && ta) {
      newRaw = restoreRawSeparators(oldRaw, ta.value);
      if (!oldRaw && newRaw && b.empty && b.hadNl && idx + 1 < this.doc.blockCount()) {
        // An empty paragraph between blocks still occupies a source line.
        var nextRaw = this.doc.getBlockText(idx + 1);
        newRaw += (nextRaw.match(/\r\n|\r|\n/) || ['\n'])[0];
      }
    }
    return { oldRaw: oldRaw, newRaw: newRaw, emptyRich: emptyRich };
  };

  Editor.prototype.snapshotEdit = function () {
    var idx = this.editing;
    if (this.composing) return null;
    var el = this.viewport.getMountedElement(idx), b = this.doc.getBlock(idx);
    if (!el || !b || el.getAttribute('data-id') !== String(b.id)) return null;
    var edit = this.readEdit(idx, b, el.querySelector('.mf-view'), this.rich ? null : el.querySelector('.mf-src'), false, true);
    return edit ? { idx: idx, text: edit.emptyRich ? edit.oldRaw : edit.newRaw } : null;
  };

  Editor.prototype.commit = function (cancel) {
    var idx = this.editing;
    if (idx < 0) return true;
    if (!cancel && this.composing) return false;
    var el = this.viewport.getMountedElement(idx);
    var b = this.doc.getBlock(idx);
    if (!el || !b || el.getAttribute('data-id') !== String(b.id)) return false;

    var wasRich = this.rich;
    var view = el.querySelector('.mf-view');
    var ta = wasRich ? null : el.querySelector('.mf-src');
    var oldRaw, applied, emptyRich;
    try {
      var edit = this.readEdit(idx, b, view, ta, cancel, false);
      if (!edit) return false;
      oldRaw = edit.oldRaw;
      var newRaw = edit.newRaw;
      emptyRich = edit.emptyRich;
      if (newRaw !== oldRaw && !emptyRich) {
        var docSel = this._docSel, selAnchor = this._selAnchor;
        try {
          applied = this.doc.applyEdit(idx, newRaw);
        } finally {
          // A host can clear the document selection before attempting a model write.
          if (!applied && docSel && !this._docSel) {
            this._docSel = docSel;
            this._selAnchor = selAnchor;
            this.syncDocSelectionVisual();
          }
        }
        if (!applied) return false;
      }
    } catch (e) {
      this.ui.toast('暂时无法回写此区块，请继续编辑或使用源码模式。');
      return false;
    }

    // The model may refresh and recycle the mounted node before returning.
    this.endEditSession(true);
    try {
      this.clearDocSelection(true);
      this.scheduleContext();
      if (applied && (this.viewport.getMountedElement(idx) !== el || !el.classList.contains('mf-editing'))) return true;
      this.cleanupWidgets(el);
      if (wasRich) {
        if (!view) return true;
        this.removeTableTools(view);
        view.removeAttribute('contenteditable');
        if (!applied) {
          view.innerHTML = b.empty ? '<p class="mf-p"><br></p>' : MF.renderBlock(this.doc.getLi(), b, this.ui.getRenderOpts(), 0);
          if (emptyRich) el.classList.add('mf-empty-block');
        }
      } else if (ta && !applied) {
        if (cancel) ta.value = rawBody(oldRaw);
        if (view) {
          view.innerHTML = MF.renderBlock(this.doc.getLi(), b, this.ui.getRenderOpts(), 0);
          if (b.type === 'code' && b.lang === 'mermaid') this.viewport.renderMermaid(el, b, idx);
        }
      }
      if (!applied) this.viewport.invalidate(idx);
      return true;
    } finally {
      this.window.onDirtyChange();
      this.window.resumeAutoSave();
    }
  };

  /* ====================================================================== *
   * Live Markdown Input Triggers (Typora Instant Rendering)
   * ====================================================================== */
  Editor.prototype.finishRichInput = function (view, historyOpts, recordLiteral) {
    var triggered = this.handleLiveTriggers(view, recordLiteral === false ? null : historyOpts);
    this.syncMarkerState();
    var reconciled = this.reconcileInlineMarkers(view);
    var sel = global.getSelection();
    var node = sel && sel.anchorNode;
    var anchor = node && (node.nodeType === 1 ? node : node.parentElement);
    var fnref = anchor && anchor.closest('.mf-fnref');
    if (fnref) this.syncFootnoteRef(fnref, true);
    this.ensureRichViewContainer(view);
    if (triggered || reconciled || historyOpts === STRUCTURAL_HISTORY) {
      this.normalizeRichView(view);
      this.prepareQuoteMarkers(view);
      historyOpts = STRUCTURAL_HISTORY;
    }
    this.markChanged(historyOpts);
    this.keepTypewriterScroll();
  };

  Editor.prototype.handleLiveTriggers = function (view, inputHistory) {
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    var node = sel.anchorNode;
    var offset = sel.anchorOffset;
    if (!node || !view.contains(node)) return false;
    var parentEl = node.nodeType === 1 ? node : node.parentElement;
    if (!parentEl || parentEl.closest('.mf-delimiter, .mf-quote-marker, .mf-fnref, code, pre, .katex, .mf-table-tools')) return false;

    // 1. Block-level space triggers at start of <p>, <h1-h6>, or <li>
    if (node.nodeType === 3) {
      var blockHost = parentEl.closest('p,h1,h2,h3,h4,h5,h6,li');
      if (blockHost && view.contains(blockHost) && this.isFirstEditableTextNode(blockHost, node)) {
        var rawLead = node.nodeValue.slice(0, offset).replace(/\u200b/g, '');
        if (this.tryBlockPrefixTrigger(view, blockHost, node, offset, rawLead, inputHistory)) return true;
      }
      // 2. Inline delimiter triggers right before caret
      if (this.tryInlineTrigger(view, node, offset, inputHistory)) return true;
    }
    return false;
  };

  Editor.prototype.isFirstEditableTextNode = function (host, targetNode) {
    var cur = host.firstChild;
    while (cur) {
      if (cur === targetNode) return true;
      if (cur.nodeType === 3 && cur.nodeValue.replace(/\u200b/g, '').length > 0) return false;
      if (cur.nodeType === 1 && !cur.classList.contains('mf-quote-marker') && !cur.classList.contains('mf-task') && !cur.classList.contains('mf-delimiter')) {
        if (cur.contains(targetNode)) return this.isFirstEditableTextNode(cur, targetNode);
        return false;
      }
      cur = cur.nextSibling;
    }
    return false;
  };

  Editor.prototype.tryBlockPrefixTrigger = function (view, host, textNode, offset, lead, inputHistory) {
    var tag = host.tagName;

    // Inside <li>: typing "[ ] " or "[x] " turns bullet item into a task item!
    var firstItem = tag === 'LI' ? host : tag === 'P' && host.parentElement.tagName === 'LI' &&
      host.parentElement.firstElementChild === host ? host.parentElement : null;
    if (firstItem && !firstItem.classList.contains('mf-li-task') && this.ui.getSettings().tasks !== false) {
      var taskInLi = /^\[([ xX])\][ \u00a0]$/.exec(lead);
      if (taskInLi) {
        if (inputHistory) this.recordRichHistory(inputHistory);
        textNode.nodeValue = textNode.nodeValue.slice(offset) || '\u200b';
        firstItem.classList.add('mf-li-task');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'mf-task';
        cb.setAttribute('data-task', '1');
        cb.checked = taskInLi[1].toLowerCase() === 'x';
        firstItem.insertBefore(cb, firstItem.firstChild);
        var r0 = document.createRange();
        r0.setStart(textNode, 0); r0.collapse(true);
        var s0 = global.getSelection(); s0.removeAllRanges(); s0.addRange(r0);
        this.normalizeRichView(view);
        return true;
      }
      return false;
    }

    if (!/^(P|H[1-6])$/.test(tag) || host.closest('blockquote,li,td,th')) return false;

    // Heading: "# " .. "###### "
    var hm = /^(#{1,6})[ \u00a0]$/.exec(lead);
    if (hm) {
      if (inputHistory) this.recordRichHistory(inputHistory);
      var lvl = hm[1].length;
      textNode.nodeValue = textNode.nodeValue.slice(offset) || '\u200b';
      var hEl = document.createElement('h' + lvl);
      hEl.className = 'mf-h mf-h' + lvl;
      while (host.firstChild) hEl.appendChild(host.firstChild);
      host.replaceWith(hEl);
      var rh = document.createRange();
      rh.setStart(textNode, 0); rh.collapse(true);
      var sh = global.getSelection(); sh.removeAllRanges(); sh.addRange(rh);
      return true;
    }

    if (tag !== 'P') return false;

    // Task list directly from paragraph: "- [ ] " or "- [x] "
    if (this.ui.getSettings().tasks !== false) {
      var tm = /^[-*+][ \u00a0]\[([ xX])\][ \u00a0]$/.exec(lead);
      if (tm) {
        if (inputHistory) this.recordRichHistory(inputHistory);
        textNode.nodeValue = textNode.nodeValue.slice(offset) || '\u200b';
        var ulT = document.createElement('ul'); ulT.className = 'mf-list mf-tight';
        var liT = document.createElement('li'); liT.className = 'mf-li mf-li-task';
        var box = document.createElement('input'); box.type = 'checkbox'; box.className = 'mf-task'; box.setAttribute('data-task', '1');
        box.checked = tm[1].toLowerCase() === 'x';
        var innerP = document.createElement('p'); innerP.className = 'mf-p';
        while (host.firstChild) innerP.appendChild(host.firstChild);
        liT.appendChild(box); liT.appendChild(innerP); ulT.appendChild(liT);
        host.replaceWith(ulT);
        var rt = document.createRange(); rt.setStart(textNode, 0); rt.collapse(true);
        var st = global.getSelection(); st.removeAllRanges(); st.addRange(rt);
        return true;
      }
    }

    // Bullet list: "- " / "* " / "+ "
    if (/^[-*+][ \u00a0]$/.test(lead)) {
      if (inputHistory) this.recordRichHistory(inputHistory);
      textNode.nodeValue = textNode.nodeValue.slice(offset) || '\u200b';
      var ul = document.createElement('ul'); ul.className = 'mf-list mf-tight';
      var li = document.createElement('li'); li.className = 'mf-li';
      while (host.firstChild) li.appendChild(host.firstChild);
      ul.appendChild(li);
      host.replaceWith(ul);
      var rl = document.createRange(); rl.setStart(textNode, 0); rl.collapse(true);
      var sl = global.getSelection(); sl.removeAllRanges(); sl.addRange(rl);
      return true;
    }

    // Ordered list: "1. " / "2) "
    var om = /^(\d{1,9})[.)][ \u00a0]$/.exec(lead);
    if (om) {
      if (inputHistory) this.recordRichHistory(inputHistory);
      textNode.nodeValue = textNode.nodeValue.slice(offset) || '\u200b';
      var ol = document.createElement('ol'); ol.className = 'mf-list mf-tight';
      var startN = parseInt(om[1], 10);
      if (startN !== 1) ol.setAttribute('start', String(startN));
      var oli = document.createElement('li'); oli.className = 'mf-li';
      while (host.firstChild) oli.appendChild(host.firstChild);
      ol.appendChild(oli);
      host.replaceWith(ol);
      var ro = document.createRange(); ro.setStart(textNode, 0); ro.collapse(true);
      var so = global.getSelection(); so.removeAllRanges(); so.addRange(ro);
      return true;
    }

    // Blockquote: "> "
    if (/^>[ \u00a0]$/.test(lead)) {
      if (inputHistory) this.recordRichHistory(inputHistory);
      textNode.nodeValue = textNode.nodeValue.slice(offset) || '\u200b';
      var bq = document.createElement('blockquote'); bq.className = 'mf-quote';
      var qp = document.createElement('p'); qp.className = 'mf-p';
      while (host.firstChild) qp.appendChild(host.firstChild);
      bq.appendChild(qp);
      host.replaceWith(bq);
      this.prepareQuoteMarkers(view);
      var rq = document.createRange(); rq.setStart(textNode, 0); rq.collapse(true);
      var sq = global.getSelection(); sq.removeAllRanges(); sq.addRange(rq);
      return true;
    }

    return false;
  };

  Editor.prototype.tryInlineTrigger = function (view, node, offset, inputHistory) {
    var full = node.nodeValue;
    var sub = full.slice(0, offset);
    if (!/[*_~=`$)\]]/.test(sub)) return false;

    var s = this.ui.getSettings();
    var patterns = [
      ['img', /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/],
      ['link', /(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/],
      s.footnotes !== false ? ['fnref', /(?<![\\!])\[\^([^\]\s]+)\](?!:)/] : null,
      ['code', /(?<!`)`([^`\n\u200b]+)`(?!`)/],
      s.math !== false ? ['math', /(?<![\\$])\$(?!\s)([^$\n\u200b]+?\S)\$(?!\$)/] : null,
      ['boldItalic', /(\*\*\*|___)(?=\S)([^*\n\u200b]+?\S)\1/],
      ['bold', /(?<!\*)\*\*(?=\S)([^*\n\u200b]+?\S)\*\*(?!\*)/],
      ['boldU', /(?<!\w)__(?=\S)([^_\n\u200b]+?\S)__(?!\w)/],
      s.mark !== false ? ['mark', /(?<!=)==(?=\S)([^=\n\u200b]+?\S)==(?!=)/] : null,
      ['italic', /(?<!\*)\*(?=\S)([^*\n\u200b]+?\S)\*(?!\*)/]
    ];

    var match = null, kind = null;
    for (var p = 0; p < patterns.length; p++) {
      if (!patterns[p]) continue;
      var m = patterns[p][1].exec(sub);
      if (m && (m.index === 0 || sub.charAt(m.index - 1) !== '\\')) {
        if (patterns[p][0] === 'fnref' && ((sub.slice(0, m.index).match(/`/g) || []).length % 2 === 1)) continue;
        if (!match || m.index < match.index) {
          match = m;
          kind = patterns[p][0];
        }
      }
    }
    if (s.strike !== false && sub.endsWith('~') && full.charAt(offset) !== '~') {
      MF.inline.strikeRanges(sub).forEach(function (pair) {
        if (pair.end !== offset || (match && match.index < pair.start)) return;
        var delimiter = '~'.repeat(pair.size);
        match = [sub.slice(pair.start), sub.slice(pair.start + pair.size, pair.end - pair.size), delimiter];
        match.index = pair.start;
        kind = 'strike';
      });
    }
    if (!match) return false;

    var startIdx = match.index;
    var endIdx = startIdx + match[0].length;
    var prefixText = full.slice(0, startIdx);
    var midAfter = full.slice(endIdx, offset);
    var suffixText = full.slice(offset);
    var el = null;

    if (kind === 'img') {
      el = document.createElement('img');
      el.className = 'mf-img';
      el.src = MF.inline.resolveUrl(match[2], this.ui.getRenderOpts());
      el.alt = match[1] || '';
      if (match[3]) el.title = match[3];
    } else if (kind === 'link') {
      el = document.createElement('a');
      el.className = 'mf-link';
      el.textContent = match[1];
      this.setLinkUrl(el, match[2]);
      if (match[3]) el.title = match[3];
    } else if (kind === 'fnref') {
      el = this.createFootnoteRefEl(match[1]);
    } else if (kind === 'code') {
      el = document.createElement('code');
      el.className = 'mf-code';
      el.textContent = match[1];
    } else if (kind === 'math') {
      if (global.katex) {
        var wrap = document.createElement('span');
        wrap.innerHTML = global.katex.renderToString(match[1], { throwOnError: false, displayMode: false });
        el = wrap.firstElementChild || wrap;
      } else {
        el = document.createElement('span');
        el.className = 'mf-math mf-math-inline';
        el.textContent = match[1];
      }
      el.contentEditable = 'false';
      el.setAttribute('data-mf-tex', match[1]);
    } else if (kind === 'boldItalic') {
      el = document.createElement('strong');
      var innerEm = document.createElement('em');
      innerEm.textContent = match[2];
      el.appendChild(innerEm);
    } else if (kind === 'bold' || kind === 'boldU') {
      el = document.createElement('strong');
      el.textContent = match[1];
      if (kind === 'boldU') { el.setAttribute('data-mf-open', '__'); el.setAttribute('data-mf-close', '__'); }
    } else if (kind === 'strike') {
      el = document.createElement('del');
      el.innerHTML = MF.renderInline(match[1], this.ui.getRenderOpts());
      if (match[2] === '~') {
        el.setAttribute('data-mf-open', '~');
        el.setAttribute('data-mf-close', '~');
      }
    } else if (kind === 'mark') {
      el = document.createElement('mark');
      el.textContent = match[1];
    } else if (kind === 'italic') {
      el = document.createElement('em');
      el.textContent = match[1];
    }

    if (!el) return false;
    if (inputHistory) this.recordRichHistory(inputHistory);
    var parent = node.parentNode;
    if (prefixText) parent.insertBefore(document.createTextNode(prefixText), node);
    parent.insertBefore(el, node);
    var tailStr = midAfter + suffixText;
    var afterNode = document.createTextNode(tailStr ? tailStr : '\u200b');
    parent.replaceChild(afterNode, node);

    var caretPos = tailStr ? midAfter.length : 1;
    var r = document.createRange();
    r.setStart(afterNode, caretPos);
    r.collapse(true);
    var sel = global.getSelection();
    sel.removeAllRanges(); sel.addRange(r);
    // Recursively convert any further inline constructs in midAfter!
    if (midAfter && /[*_~=`$)\]]/.test(midAfter)) {
      this.tryInlineTrigger(view, afterNode, caretPos);
    }
    return true;
  };


  /* ====================================================================== *
   * Selection & Formatting Toolbar Actions
   * ====================================================================== */
  Editor.prototype.selectionIndex = function () {
    if (this.hasMultiBlockDocSelection()) return -2;
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) return -1;
    var anchor = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    var focus = sel.focusNode && (sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement);
    var a = anchor && anchor.closest('.mf-view');
    var f = focus && focus.closest('.mf-view');
    if (!a || !f) return -1;
    if (a !== f) return -2;
    return this.blockIndexFrom(a);
  };

  Editor.prototype.activeView = function () {
    var el = this.viewport.getMountedElement(this.editing);
    return el && el.querySelector('.mf-view');
  };

  Editor.prototype.ensureViewSelection = function (view) {
    var idx = this.selectionIndex();
    if (idx !== this.editing) this.placeCaret(view, false);
    var sel = global.getSelection();
    return sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  };

  Editor.prototype.exec = function (command, value) {
    // Structural callers record the finished operation after any synchronous
    // input event from execCommand and the caller's follow-up DOM changes.
    var wasExecuting = this._executingRichCommand;
    this._executingRichCommand = this.rich;
    try {
      document.execCommand('styleWithCSS', false, false);
      return document.execCommand(command, false, value);
    } finally {
      this._executingRichCommand = wasExecuting;
    }
  };

  Editor.prototype.insertInline = function (range, tag, className, plainText) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    var collapsed = range.collapsed;
    if (collapsed) {
      el.textContent = '\u200b';
      range.insertNode(el);
      range = document.createRange();
      range.setStart(el.firstChild, 1); range.collapse(true);
    } else {
      var text = range.toString();
      var contents = range.extractContents();
      if (plainText) el.textContent = text;
      else el.appendChild(contents);
      range.insertNode(el);
      range = document.createRange();
      range.selectNodeContents(el);
    }
    var sel = global.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    return el;
  };

  Editor.prototype.tableHtml = function (text) {
    var lines = text.replace(/\r/g, '').split('\n').filter(function (l) { return l.trim(); });
    var rows = [];
    if (lines.length > 1 && /[|\t,]/.test(text)) {
      for (var i = 0; i < lines.length; i++) rows.push(lines[i].split(/\||\t|,/).map(function (c) { return c.trim(); }));
    } else {
      rows = [[text.trim() || '列 1', '列 2'], ['', '']];
    }
    var cols = 1;
    for (var r = 0; r < rows.length; r++) cols = Math.max(cols, rows[r].length);
    var html = '<div class="mf-table-wrap"><table class="mf-table"><thead><tr>';
    for (var c = 0; c < cols; c++) html += '<th>' + MF.escapeHtml(rows[0][c] || '') + '</th>';
    html += '</tr></thead><tbody>';
    if (rows.length === 1) rows.push(new Array(cols + 1).join(',').split(',').map(function () { return ''; }));
    for (var r2 = 1; r2 < rows.length; r2++) {
      html += '<tr>';
      for (var c2 = 0; c2 < cols; c2++) html += '<td>' + MF.escapeHtml(rows[r2][c2] || '') + '</td>';
      html += '</tr>';
    }
    return html + '</tbody></table></div><p><br></p>';
  };

  Editor.prototype.listSelection = function (view, range, ordered, asTask) {
    var anchor = range.commonAncestorContainer;
    var anchorEl = anchor.nodeType === 1 ? anchor : anchor.parentElement;
    var existingLi = anchorEl && anchorEl.closest('li');
    if (existingLi && asTask) {
      var existCb = existingLi.querySelector(':scope > .mf-task');
      if (existCb) { existCb.remove(); existingLi.classList.remove('mf-li-task'); }
      else {
        existingLi.classList.add('mf-li-task');
        var ncb = document.createElement('input');
        ncb.type = 'checkbox'; ncb.className = 'mf-task'; ncb.setAttribute('data-task', '1');
        existingLi.insertBefore(ncb, existingLi.firstChild);
      }
      return;
    }
    if (existingLi) {
      this.exec(ordered ? 'insertOrderedList' : 'insertUnorderedList');
      return;
    }
    var blocks = Array.prototype.filter.call(view.children, function (el) {
      return /^(P|DIV|H[1-6]|BLOCKQUOTE|PRE)$/.test(el.tagName) && range.intersectsNode(el);
    });
    if (!blocks.length) {
      var block = anchorEl && anchorEl.closest('p,h1,h2,h3,h4,h5,h6,div,blockquote,pre');
      if (block && block !== view) blocks = [block];
    }
    if (!blocks.length) return;
    var list = document.createElement(ordered ? 'ol' : 'ul');
    blocks[0].parentNode.insertBefore(list, blocks[0]);
    for (var i = 0; i < blocks.length; i++) {
      var item = document.createElement('li');
      if (asTask) {
        item.className = 'mf-li mf-li-task';
        var cb = document.createElement('input');
        cb.type = 'checkbox'; cb.className = 'mf-task'; cb.setAttribute('data-task', '1');
        item.appendChild(cb);
      }
      while (blocks[i].firstChild) item.appendChild(blocks[i].firstChild);
      list.appendChild(item);
      blocks[i].remove();
    }
    this.placeCaret(view, false);
  };

  Editor.prototype.normalizeRichView = function (view) {
    var i;
    var headings = view.querySelectorAll('h1,h2,h3,h4,h5,h6');
    for (i = 0; i < headings.length; i++) headings[i].className = 'mf-h mf-h' + headings[i].tagName.slice(1);
    var paragraphs = view.querySelectorAll('p');
    for (i = 0; i < paragraphs.length; i++) paragraphs[i].classList.add('mf-p');
    var lists = view.querySelectorAll('ul,ol');
    for (i = 0; i < lists.length; i++) lists[i].classList.add('mf-list');
    var items = view.querySelectorAll('li');
    for (i = 0; i < items.length; i++) {
      items[i].classList.add('mf-li');
      if (items[i].querySelector(':scope > .mf-task')) items[i].classList.add('mf-li-task');
    }
    var quotes = view.querySelectorAll('blockquote');
    for (i = 0; i < quotes.length; i++) {
      quotes[i].classList.add('mf-quote');
      wrapInlineRunsInParagraphs(quotes[i]);
    }
    var pres = view.querySelectorAll('pre');
    for (i = 0; i < pres.length; i++) pres[i].classList.add('mf-pre');
    var links = view.querySelectorAll('a[href]');
    for (i = 0; i < links.length; i++) if (!links[i].classList.contains('mf-fn-back') && !links[i].closest('.mf-fnref')) links[i].classList.add('mf-link');
    if (view.contentEditable === 'true') this.prepareFootnoteRefs(view);
    var tables = view.querySelectorAll('table');
    for (i = 0; i < tables.length; i++) {
      tables[i].classList.add('mf-table');
      if (!tables[i].parentElement.classList.contains('mf-table-wrap')) {
        var wrap = document.createElement('div');
        wrap.className = 'mf-table-wrap';
        tables[i].parentElement.replaceChild(wrap, tables[i]);
        wrap.appendChild(tables[i]);
      }
    }
    if (tables.length) this.prepareTableTools(view);
  };

  Editor.prototype.setLinkUrl = function (anchor, url) {
    if (anchor.hasAttribute('data-mf-ref') && url === this.linkUrl(anchor)) return;
    anchor.removeAttribute('data-mf-ref');
    anchor.removeAttribute('data-mf-ref-style');
    anchor.removeAttribute('data-mf-ref-original');
    anchor.href = url;
    anchor.setAttribute('data-mf-url', url);
    var id = anchor.getAttribute('data-mf-inline-id');
    if (id) {
      var view = anchor.closest('.mf-view');
      var target = view && view.querySelector('.mf-delimiter-url[data-mf-for="' + id + '"]');
      if (target) target.textContent = url;
    }
  };

  Editor.prototype.applyFormat = function (kind) {
    if (!FORMAT_ACTION.test(kind)) return false;
    var selectionIdx = this.selectionIndex();
    if (selectionIdx === -2) { this.ui.toast('跨区块选择时，请分别设置各区块的格式。'); return true; }
    var range = selectionIdx >= 0 ? this.currentRange() : null;
    var idx = selectionIdx >= 0 ? selectionIdx : this.editing;
    if (idx < 0 && this.lastIndex >= 0 && this.doc.getBlock(this.lastIndex)) idx = this.lastIndex;
    if (idx < 0) return false;
    if (idx !== this.editing) this.enter(idx, { range: range });
    if (this.editing < 0) return false;
    if (!this.rich) return this.applyRawFormat(kind);

    var view = this.activeView();
    if (!view) return false;
    range = this.ensureViewSelection(view);
    if (!range) return false;
    this.syncRichHistoryCaret(view);
    var selected = range.toString();
    var collapsed = range.collapsed;
    var blockChange = true;

    switch (kind) {
      case 'bold': this.exec('bold'); blockChange = !collapsed; break;
      case 'italic': this.exec('italic'); blockChange = !collapsed; break;
      case 'underline': if (collapsed) { this.exec('underline'); blockChange = false; } else this.insertInline(range, 'u', '', false); break;
      case 'strike': this.exec('strikeThrough'); blockChange = !collapsed; break;
      case 'code': {
        var codeHost = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement);
        var existingCode = codeHost && codeHost.closest ? codeHost.closest('code.mf-code') : null;
        if (existingCode) {
          var txtNode = document.createTextNode(existingCode.textContent);
          existingCode.replaceWith(txtNode);
          var cr = document.createRange(); cr.selectNodeContents(txtNode);
          var cs = global.getSelection(); cs.removeAllRanges(); cs.addRange(cr);
        } else {
          this.insertInline(range, 'code', 'mf-code', true);
        }
        break;
      }
      case 'mark': {
        var markHost = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement);
        var existingMark = markHost && markHost.closest ? markHost.closest('mark') : null;
        if (existingMark) {
          var frag = document.createDocumentFragment();
          while (existingMark.firstChild) frag.appendChild(existingMark.firstChild);
          existingMark.replaceWith(frag);
        } else {
          this.insertInline(range, 'mark', '', false);
        }
        break;
      }
      case 'link': {
        var anchorNode = range.commonAncestorContainer;
        var anchorEl = anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement;
        var existing = anchorEl && anchorEl.closest ? anchorEl.closest('a') : null;
        var savedRange = range.cloneRange();
        var self = this;
        var applyLinkUrl = function (url) {
          if (url === null || !view.isConnected) return;
          if (self.editing < 0) self.enter(idx);
          view.focus({ preventScroll: true });
          self.restoreRange(view, savedRange);
          self.syncRichHistoryCaret(view);
          if (existing && existing.isConnected) {
            self.setLinkUrl(existing, url);
            var linkRange = document.createRange(); linkRange.selectNodeContents(existing);
            var linkSel = global.getSelection(); linkSel.removeAllRanges(); linkSel.addRange(linkRange);
          } else if (collapsed) {
            var a = self.insertInline(savedRange, 'a', 'mf-link', true);
            self.setLinkUrl(a, url); a.textContent = url;
            var afterLink = document.createRange(); afterLink.setStartAfter(a); afterLink.collapse(true);
            var linkSelection = global.getSelection(); linkSelection.removeAllRanges(); linkSelection.addRange(afterLink);
          } else {
            self.exec('createLink', url);
          }
          self.normalizeRichView(view);
          self.markChanged();
        };
        var linkRes = this.ui.promptInput({
          title: existing ? '编辑超链接' : '插入超链接',
          message: '请输入链接地址（支持 https://、mailto: 或本地相对路径）：',
          value: existing ? this.linkUrl(existing) : 'https://',
          placeholder: 'https://example.com'
        });
        if (linkRes && typeof linkRes.then === 'function') linkRes.then(applyLinkUrl);
        else applyLinkUrl(linkRes);
        return true;
      }
      case 'footnote': {
        var fnHost = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement);
        var existingFn = fnHost && fnHost.closest ? fnHost.closest('.mf-fnref') : null;
        if (existingFn && view.contains(existingFn)) {
          this.focusFootnoteRef(existingFn, { selectAll: true });
          return true;
        }
        var initialFnId = '';
        if (!collapsed) {
          initialFnId = selected.trim().replace(/^\[\^?/, '').replace(/\]$/, '').replace(/[\s\]]+/g, '');
          range.deleteContents();
        }
        var newFn = this.createFootnoteRefEl(initialFnId);
        range.insertNode(newFn);
        if (!newFn.nextSibling || newFn.nextSibling.nodeType !== 3 || !newFn.nextSibling.nodeValue) {
          newFn.parentNode.insertBefore(document.createTextNode('\u200b'), newFn.nextSibling);
        }
        this.normalizeRichView(view);
        this.markChanged();
        this.focusFootnoteRef(newFn, { atEnd: true });
        return true;
      }
      case 'paragraph': this.exec('formatBlock', '<p>'); break;
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        var hCur = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement);
        var sameH = hCur && hCur.closest ? hCur.closest(kind) : null;
        this.exec('formatBlock', sameH ? '<p>' : '<' + kind + '>');
        break;
      }
      case 'list': this.listSelection(view, range, false, false); break;
      case 'olist': this.listSelection(view, range, true, false); break;
      case 'tasklist': this.listSelection(view, range, false, true); break;
      case 'quote': {
        var qHost = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement);
        var inQuote = qHost && qHost.closest ? qHost.closest('blockquote') : null;
        var qSel = global.getSelection();
        var qAnc = qSel && qSel.rangeCount ? qSel.anchorNode : null;
        var qAncOff = qSel && qSel.rangeCount ? qSel.anchorOffset : 0;
        var qFoc = qSel && qSel.rangeCount ? qSel.focusNode : null;
        var qFocOff = qSel && qSel.rangeCount ? qSel.focusOffset : 0;
        var hadMarkerAnc = !!(qAnc && qAnc.nodeType === 1 && qAnc.tagName === 'P' && qAnc.querySelector(':scope > .mf-quote-marker'));
        var hadMarkerFoc = !!(qFoc && qFoc.nodeType === 1 && qFoc.tagName === 'P' && qFoc.querySelector(':scope > .mf-quote-marker'));
        if (inQuote && view.contains(inQuote)) {
          var qMarkers = inQuote.querySelectorAll('.mf-quote-marker');
          for (var qm = 0; qm < qMarkers.length; qm++) {
            if (qAnc && qMarkers[qm].contains(qAnc)) qAnc = null;
            if (qFoc && qMarkers[qm].contains(qFoc)) qFoc = null;
            qMarkers[qm].remove();
          }
          wrapInlineRunsInParagraphs(inQuote);
          var qFrag = document.createDocumentFragment();
          while (inQuote.firstChild) qFrag.appendChild(inQuote.firstChild);
          inQuote.replaceWith(qFrag);
        } else {
          var qBlocks = Array.prototype.filter.call(view.children, function (el) {
            return RICH_BLOCK_TAG_RE.test(el.tagName) && range.intersectsNode(el);
          });
          if (!qBlocks.length) {
            var qBlock = qHost && qHost.closest ? qHost.closest('p,h1,h2,h3,h4,h5,h6,div,ul,ol,pre,table') : null;
            if (qBlock && qBlock !== view && view.contains(qBlock)) qBlocks = [qBlock];
          }
          var bq = document.createElement('blockquote');
          bq.className = 'mf-quote';
          if (qBlocks.length) {
            qBlocks[0].parentNode.insertBefore(bq, qBlocks[0]);
            for (var qb = 0; qb < qBlocks.length; qb++) bq.appendChild(qBlocks[qb]);
          } else {
            var qWrapP = document.createElement('p');
            qWrapP.className = 'mf-p';
            while (view.firstChild) qWrapP.appendChild(view.firstChild);
            bq.appendChild(qWrapP);
            view.appendChild(bq);
          }
          wrapInlineRunsInParagraphs(bq);
        }
        this.normalizeRichView(view);
        this.prepareQuoteMarkers(view);
        if (qSel && qAnc && qFoc && view.contains(qAnc) && view.contains(qFoc)) {
          var hasMarkerAnc = !!(qAnc.nodeType === 1 && qAnc.tagName === 'P' && qAnc.querySelector(':scope > .mf-quote-marker'));
          var hasMarkerFoc = !!(qFoc.nodeType === 1 && qFoc.tagName === 'P' && qFoc.querySelector(':scope > .mf-quote-marker'));
          if (hasMarkerAnc !== hadMarkerAnc) qAncOff = Math.max(0, Math.min(qAnc.childNodes.length, qAncOff + (hasMarkerAnc ? 1 : -1)));
          if (hasMarkerFoc !== hadMarkerFoc) qFocOff = Math.max(0, Math.min(qFoc.childNodes.length, qFocOff + (hasMarkerFoc ? 1 : -1)));
          try { restoreSelectionPoints(qSel, qAnc, qAncOff, qFoc, qFocOff); }
          catch (_) { this.placeCaret(view, false); }
        } else if (view.querySelector('blockquote p')) {
          this.placeCaretInQuoteParagraph(view.querySelector('blockquote p'), true);
        } else {
          this.placeCaret(view, false);
        }
        break;
      }
      case 'codeblock': this.exec('formatBlock', '<pre>'); break;
      case 'table': this.exec('insertHTML', this.tableHtml(selected)); break;
      case 'mathblock': this.exec('insertHTML', '<div class="mf-math-block mf-math-raw" data-mf-math="1" data-mf-tex="' + MF.escapeHtml(selected || '公式') + '">' + MF.escapeHtml(selected || '公式') + '</div><p><br></p>'); break;
      case 'image': {
        var savedImgRange = range.cloneRange();
        var selfImg = this;
        var applyImgSrc = function (src) {
          if (src === null || !view.isConnected) return;
          if (selfImg.editing < 0) selfImg.enter(idx);
          view.focus({ preventScroll: true });
          selfImg.restoreRange(view, savedImgRange);
          selfImg.syncRichHistoryCaret(view);
          var resolvedImg = MF.inline.resolveUrl(src, selfImg.ui.getRenderOpts());
          selfImg.exec('insertHTML', '<img class="mf-img" src="' + MF.escapeHtml(resolvedImg) + '" alt="' + MF.escapeHtml(selected || '图片') + '">');
          selfImg.normalizeRichView(view);
          selfImg.markChanged();
        };
        var imgRes = this.ui.promptInput({
          title: '插入图片',
          message: '图片地址（支持本地相对路径或 https://；也可使用右键菜单选择本地图片）：',
          value: 'https://',
          placeholder: 'https://example.com/image.png'
        });
        if (imgRes && typeof imgRes.then === 'function') imgRes.then(applyImgSrc);
        else applyImgSrc(imgRes);
        return true;
      }
      case 'hr': {
        range.collapse(false);
        var sel = global.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        this.exec('insertHTML', '<hr>');
        break;
      }
      default: return false;
    }
    this.normalizeRichView(view);
    this.prepareQuoteMarkers(view);
    if (blockChange) this.markChanged();
    view.focus();
    return true;
  };

  Editor.prototype.replaceRawSelection = function (ta, text, start, end) {
    ta.setRangeText(text, start, end, 'end');
    ta.focus();
    this.autoGrow(ta);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  };

  Editor.prototype.applyRawFormat = function (kind) {
    var el = this.viewport.getMountedElement(this.editing);
    var ta = el && (el.querySelector('.mf-code-area') || el.querySelector('.mf-math-area') || el.querySelector('.mf-src'));
    if (!ta) return false;
    if (ta.classList.contains('mf-code-area') || ta.classList.contains('mf-math-area')) return false;
    var s = ta.selectionStart, e = ta.selectionEnd;
    var selected = ta.value.slice(s, e);
    if (kind === 'bold') return this.wrapSelection('**');
    if (kind === 'italic') return this.wrapSelection('*');
    if (kind === 'underline') return this.wrapSelection('<u>', '</u>');
    if (kind === 'strike') return this.wrapSelection('~~');
    if (kind === 'mark') return this.wrapSelection('==');
    if (kind === 'code') return this.wrapSelection('`');
    if (kind === 'link') return this.wrapSelection('[', '](https://)');
    if (kind === 'footnote') {
      var cleanSel = selected.trim().replace(/^\[\^?/, '').replace(/\]$/, '').replace(/[\s\]]+/g, '');
      var token = '[^' + cleanSel + ']';
      ta.setRangeText(token, s, e, 'end');
      ta.focus();
      ta.setSelectionRange(s + 2, s + 2 + cleanSel.length);
      this.autoGrow(ta);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    if (kind === 'paragraph' || /^h[1-6]$/.test(kind) || kind === 'list' || kind === 'olist' || kind === 'tasklist' || kind === 'quote') {
      var ls = ta.value.lastIndexOf('\n', s - 1) + 1;
      var le = ta.value.indexOf('\n', e); if (le < 0) le = ta.value.length;
      var lines = ta.value.slice(ls, le).split('\n');
      for (var i = 0; i < lines.length; i++) {
        if (kind === 'paragraph') lines[i] = lines[i].replace(/^ {0,3}(?:#{1,6}|>|[-*+]|\d{1,9}[.)])[ \t]*/, '');
        else if (/^h[1-6]$/.test(kind)) lines[i] = new Array(+kind.slice(1) + 1).join('#') + ' ' + lines[i].replace(/^ {0,3}#{1,6}[ \t]*/, '');
        else if (kind === 'list') lines[i] = '- ' + lines[i].replace(/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/, '');
        else if (kind === 'tasklist') lines[i] = '- [ ] ' + lines[i].replace(/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, '');
        else if (kind === 'olist') lines[i] = (i + 1) + '. ' + lines[i].replace(/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/, '');
        else lines[i] = '> ' + lines[i].replace(/^ {0,3}>[ \t]?/, '');
      }
      this.replaceRawSelection(ta, lines.join('\n'), ls, le);
      return true;
    }
    if (kind === 'codeblock') this.replaceRawSelection(ta, '```\n' + selected + '\n```', s, e);
    else if (kind === 'mathblock') this.replaceRawSelection(ta, '$$\n' + selected + '\n$$', s, e);
    else if (kind === 'table') this.replaceRawSelection(ta, selected.indexOf('\n') >= 0 && selected.indexOf('|') >= 0 ? selected : '| ' + (selected || '列 1') + ' | 列 2 |\n|---|---|\n|  |  |', s, e);
    else if (kind === 'image') this.replaceRawSelection(ta, '![' + (selected || '描述') + '](https://)', s, e);
    else if (kind === 'hr') this.replaceRawSelection(ta, '\n\n---\n\n', e, e);
    else return false;
    return true;
  };


  Editor.prototype.onKey = function (e) {
    if (this.composing || e.isComposing) return;
    var t = e.target;
    var richView = t && t.closest ? t.closest('.mf-view[contenteditable="true"]') : null;
    var rawSrc = t && t.classList && t.classList.contains('mf-src');
    var codeArea = t && t.classList && t.classList.contains('mf-code-area');
    var langInput = t && t.classList && t.classList.contains('mf-lang-input');
    var mathArea = t && t.classList && t.classList.contains('mf-math-area');

    if (!richView && !rawSrc && !codeArea && !langInput && !mathArea) return;
    if (e.key === 'Escape' && this.ui.isMenuOpen()) return;

    if (!langInput && (e.ctrlKey || e.metaKey) && !e.altKey) {
      var low = e.key.toLowerCase();
      if (!e.shiftKey && low === 'z') {
        e.preventDefault();
        this.doc.undo();
        return;
      }
      if ((e.shiftKey && low === 'z') || (!e.shiftKey && low === 'y')) {
        e.preventDefault();
        this.doc.redo();
        return;
      }
    }

    // Ctrl+Enter: inside a table inserts row below; otherwise commits block or inserts paragraph below code/math
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (richView) {
        var sel0 = global.getSelection();
        var cell0 = sel0 && sel0.anchorNode && (sel0.anchorNode.nodeType === 1 ? sel0.anchorNode : sel0.anchorNode.parentElement);
        var inCell0 = cell0 && cell0.closest ? cell0.closest('td,th') : null;
        if (inCell0) {
          e.preventDefault();
          this._activeCell = inCell0;
          this.handleTableAction('rowBelow', inCell0.closest('.mf-table-wrap'));
          return;
        }
      }
      if (codeArea || mathArea) {
        e.preventDefault();
        var curIdx = this.editing;
        if (!this.commit(false)) return;
        var nextP = this.doc.appendEmptyParagraphAfter(curIdx);
        if (nextP >= 0) { this.viewport.scrollToIndex(nextP, 'nearest'); this.enter(nextP, { atStart: true }); }
        return;
      }
      e.preventDefault();
      if (!this.commit(false)) return;
      if (rawSrc) t.blur(); else if (richView) richView.blur();
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      this.commit(true);
      if (t && t.blur) t.blur();
      return;
    }

    if (langInput) {
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault();
        var cArea = langInput.closest('.mf-code-editor').querySelector('.mf-code-area');
        if (cArea) cArea.focus();
      }
      return;
    }

    if (codeArea || mathArea) {
      this.onWidgetKey(e, t, codeArea);
      return;
    }

    if (richView) {
      this.onRichKey(e, richView);
      return;
    }

    // Raw .mf-src handling
    if (e.key === 'Tab' || ((e.ctrlKey || e.metaKey) && (e.key === '[' || e.key === ']'))) {
      e.preventDefault();
      this.indentOutdent(t, e.key === 'Tab' ? e.shiftKey : e.key === ']');
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var pos = t.selectionStart;
      if (pos !== t.selectionEnd) return;
      var start = t.value.lastIndexOf('\n', pos - 1) + 1;
      var line = t.value.slice(start, pos);
      var m = LIST_MARKER.exec(line);
      if (!m) return;
      e.preventDefault();
      var rest = line.slice(m[0].length);
      if (rest.trim() === '') {
        t.setRangeText('', start, pos, 'end');
        this.autoGrow(t);
        t.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      var nextMarker = m[3] ? (String(parseInt(m[3], 10) + 1) + m[4]) : m[2];
      var prefix = m[1] + nextMarker + (m[5] || ' ');
      var tm = /^(\[[ xX]\])([ \t]+|$)/.exec(rest);
      if (tm) prefix += '[ ] ';
      t.setRangeText('\n' + prefix, pos, pos, 'end');
      this.autoGrow(t);
      t.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      var up = e.key === 'ArrowUp';
      var p = t.selectionStart;
      if (p !== t.selectionEnd) return;
      var lineStart = t.value.lastIndexOf('\n', p - 1) + 1;
      var lineEnd = t.value.indexOf('\n', p); if (lineEnd === -1) lineEnd = t.value.length;
      var atFirst = lineStart === 0 && p <= lineEnd;
      var atLast = lineEnd === t.value.length && p >= lineStart;
      if (up && !atFirst) return;
      if (!up && !atLast) return;
      e.preventDefault();
      this.moveVertical(up);
    }
  };


  Editor.prototype.placeCaretInInlineOwner = function (owner, atStart) {
    if (!owner || !owner.isConnected) return false;
    var walker = document.createTreeWalker(owner, NodeFilter.SHOW_TEXT, null);
    var first = null, last = null, n;
    while ((n = walker.nextNode())) {
      if (n.parentElement && n.parentElement.closest && n.parentElement.closest('.mf-delimiter')) continue;
      if (!first) first = n;
      last = n;
    }
    var r = document.createRange();
    if (atStart) {
      if (first) r.setStart(first, 0);
      else r.setStart(owner, 0);
    } else {
      if (last) r.setStart(last, last.nodeValue.length);
      else r.setStart(owner, owner.childNodes.length);
    }
    r.collapse(true);
    var sel = global.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(r); }
    this.updateContext();
    return true;
  };

  Editor.prototype.applyPairedDelimiterMutation = function (owner, role, newRoleText, caretOffset) {
    var group = this.inlineMarkerGroupFor(owner);
    var defaults = inlineDefaultDelimiters(owner);
    var openSpan = group && group.spans.open && group.spans.open.isConnected ? group.spans.open : null;
    var closeSpan = group && group.spans.close && group.spans.close.isConnected ? group.spans.close : null;
    if (role === 'open' && openSpan) openSpan.textContent = newRoleText;
    if (role === 'close' && closeSpan) closeSpan.textContent = newRoleText;
    var openTxt = role === 'open'
      ? newRoleText
      : (openSpan ? cleanDelimiterVal(openSpan.textContent) : (owner.getAttribute('data-mf-open') !== null ? cleanDelimiterVal(owner.getAttribute('data-mf-open')) : defaults.open));
    var closeTxt = role === 'close'
      ? newRoleText
      : (closeSpan ? cleanDelimiterVal(closeSpan.textContent) : (owner.getAttribute('data-mf-close') !== null ? cleanDelimiterVal(owner.getAttribute('data-mf-close')) : defaults.close));
    owner.setAttribute('data-mf-open', openTxt);
    owner.setAttribute('data-mf-close', closeTxt);
    var decision = classifyPairedDelimiters(owner, openTxt, closeTxt);
    if (decision.unwrap) {
      this.unwrapInlineOwner(owner, { region: role, offset: caretOffset }, { openTxt: openTxt, closeTxt: closeTxt });
      return true;
    }
    if (decision.convert) {
      var converted = this.convertInlineOwner(owner, decision.convert, openTxt, closeTxt);
      var newGrp = this.inlineMarkerGroupFor(converted);
      if (newGrp && newGrp.spans[role]) this.placeCaretInSpan(newGrp.spans[role], caretOffset);
      return true;
    }
    if (role === 'open' && openSpan) this.placeCaretInSpan(openSpan, caretOffset);
    else if (role === 'close' && closeSpan) this.placeCaretInSpan(closeSpan, caretOffset);
    this.markChanged();
    return true;
  };

  Editor.prototype.handlePairedDelimiterKey = function (e, view, delimiter, owner) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) return false;
    var role = delimiter.getAttribute('data-mf-role');
    if (role !== 'open' && role !== 'close') return false;
    var txt = cleanDelimiterVal(delimiter.textContent);

    // Handle Backspace / Delete on a non-collapsed selection within the delimiter
    if (!sel.isCollapsed && (e.key === 'Backspace' || e.key === 'Delete')) {
      var rng = sel.getRangeAt(0);
      if (delimiter.contains(rng.startContainer) && delimiter.contains(rng.endContainer)) {
        e.preventDefault();
        var rS = document.createRange();
        rS.selectNodeContents(delimiter); rS.setEnd(rng.startContainer, rng.startOffset);
        var sPos = cleanDelimiterVal(rS.toString()).length;
        var rE = document.createRange();
        rE.selectNodeContents(delimiter); rE.setEnd(rng.endContainer, rng.endOffset);
        var ePos = cleanDelimiterVal(rE.toString()).length;
        var nextTxt = txt.slice(0, sPos) + txt.slice(ePos);
        this.applyPairedDelimiterMutation(owner, role, nextTxt, sPos);
        return true;
      }
      return false;
    }
    if (!sel.isCollapsed) return false;

    var rPos = document.createRange();
    rPos.selectNodeContents(delimiter);
    rPos.setEnd(sel.anchorNode, sel.anchorOffset);
    var pos = cleanDelimiterVal(rPos.toString()).length;

    if (e.key === 'Backspace') {
      if (pos > 0) {
        e.preventDefault();
        var bsTxt = txt.slice(0, pos - 1) + txt.slice(pos);
        this.applyPairedDelimiterMutation(owner, role, bsTxt, pos - 1);
        return true;
      }
      if (role === 'open') {
        var prevTxt = delimiter.previousSibling;
        if (prevTxt && prevTxt.nodeType === 3) {
          var cleanPrev = prevTxt.nodeValue.replace(/\u200b/g, '');
          if (cleanPrev.length > 0) {
            e.preventDefault();
            prevTxt.nodeValue = cleanPrev.slice(0, -1);
            this.placeCaretInSpan(delimiter, 0);
            this.markChanged();
            return true;
          }
        }
        return false;
      }
      if (role === 'close') {
        e.preventDefault();
        var wLast = document.createTreeWalker(owner, NodeFilter.SHOW_TEXT, null);
        var lastT = null, tn;
        while ((tn = wLast.nextNode())) {
          if (tn.parentElement && tn.parentElement.closest && tn.parentElement.closest('.mf-delimiter')) continue;
          if (tn.nodeValue.replace(/\u200b/g, '').length > 0) lastT = tn;
        }
        if (lastT) {
          var cleanVal = lastT.nodeValue.replace(/\u200b/g, '');
          lastT.nodeValue = cleanVal.slice(0, -1);
          var rl = document.createRange();
          rl.setStart(lastT, lastT.nodeValue.length);
          rl.collapse(true);
          sel.removeAllRanges(); sel.addRange(rl);
          this.markChanged();
          this.updateContext();
        } else {
          this.placeCaretInInlineOwner(owner, false);
        }
        return true;
      }
    }

    if (e.key === 'Delete') {
      if (pos < txt.length) {
        e.preventDefault();
        var delTxt = txt.slice(0, pos) + txt.slice(pos + 1);
        this.applyPairedDelimiterMutation(owner, role, delTxt, pos);
        return true;
      }
      if (role === 'open') {
        e.preventDefault();
        var wFirst = document.createTreeWalker(owner, NodeFilter.SHOW_TEXT, null);
        var firstT = null, fn;
        while ((fn = wFirst.nextNode())) {
          if (fn.parentElement && fn.parentElement.closest && fn.parentElement.closest('.mf-delimiter')) continue;
          if (fn.nodeValue.replace(/\u200b/g, '').length > 0) { firstT = fn; break; }
        }
        if (firstT) {
          var cleanF = firstT.nodeValue.replace(/\u200b/g, '');
          firstT.nodeValue = cleanF.slice(1);
          var rf = document.createRange();
          rf.setStart(firstT, 0);
          rf.collapse(true);
          sel.removeAllRanges(); sel.addRange(rf);
          this.markChanged();
          this.updateContext();
        } else {
          this.placeCaretInInlineOwner(owner, true);
        }
        return true;
      }
      if (role === 'close') {
        var nextTxtNode = delimiter.nextSibling;
        if (nextTxtNode && nextTxtNode.nodeType === 3) {
          var cleanNext = nextTxtNode.nodeValue.replace(/\u200b/g, '');
          if (cleanNext.length > 0) {
            e.preventDefault();
            nextTxtNode.nodeValue = cleanNext.slice(1);
            this.placeCaretInSpan(delimiter, txt.length);
            this.markChanged();
            return true;
          }
        }
        return false;
      }
    }

    if (!e.shiftKey && e.key === 'ArrowLeft') {
      if (role === 'open' && pos === 0) {
        var pSib = delimiter.previousSibling;
        if (pSib && pSib.nodeType === 3) {
          e.preventDefault();
          var rPL = document.createRange();
          rPL.setStart(pSib, Math.max(0, pSib.nodeValue.length - 1));
          rPL.collapse(true);
          sel.removeAllRanges(); sel.addRange(rPL);
          this.updateContext();
          return true;
        }
      } else if (role === 'close' && pos === 0) {
        e.preventDefault();
        this.placeCaretInInlineOwner(owner, false);
        return true;
      }
    }

    if (!e.shiftKey && e.key === 'ArrowRight') {
      if (role === 'open' && pos >= txt.length) {
        e.preventDefault();
        this.placeCaretInInlineOwner(owner, true);
        return true;
      } else if (role === 'close' && pos >= txt.length) {
        var nSib = delimiter.nextSibling;
        if (nSib && nSib.nodeType === 3) {
          e.preventDefault();
          var stepOff = nSib.nodeValue.charAt(0) === '\u200b'
            ? Math.min(nSib.nodeValue.length, 2)
            : Math.min(1, nSib.nodeValue.length);
          var rNR = document.createRange();
          rNR.setStart(nSib, stepOff);
          rNR.collapse(true);
          sel.removeAllRanges(); sel.addRange(rNR);
          this.updateContext();
          return true;
        }
      }
    }

    return false;
  };

  Editor.prototype.handlePairedOwnerBoundaryKey = function (e, view, sel, anchor, anchorEl) {
    if (!sel || !sel.isCollapsed || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key !== 'Backspace' && e.key !== 'Delete' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.shiftKey) return false;

    // 1. Caret is inside a paired inline element (e.g. <strong>|XXX</strong> or <strong>XXX|</strong>)
    var cur = anchorEl;
    var insideOwner = null;
    while (cur && cur !== view) {
      if (isPairedInlineOwner(cur)) { insideOwner = cur; break; }
      cur = cur.parentElement;
    }
    if (insideOwner) {
      var rBefore = document.createRange();
      rBefore.selectNodeContents(insideOwner);
      rBefore.setEnd(anchor, sel.anchorOffset);
      var beforeLen = fragmentVisibleText(rBefore.cloneContents()).length;

      var rAfter = document.createRange();
      rAfter.selectNodeContents(insideOwner);
      rAfter.setStart(anchor, sel.anchorOffset);
      var afterLen = fragmentVisibleText(rAfter.cloneContents()).length;

      if (beforeLen === 0 && (e.key === 'Backspace' || e.key === 'ArrowLeft')) {
        var grpL = this.inlineMarkerGroupFor(insideOwner);
        if (!grpL) { this.updateContext(); grpL = this.inlineMarkerGroupFor(insideOwner); }
        var openSp = grpL && grpL.spans.open && grpL.spans.open.isConnected ? grpL.spans.open : null;
        var openVal = openSp ? cleanDelimiterVal(openSp.textContent) : inlineDefaultDelimiters(insideOwner).open;
        if (e.key === 'Backspace' && openVal.length > 0) {
          e.preventDefault();
          this.applyPairedDelimiterMutation(insideOwner, 'open', openVal.slice(0, -1), openVal.length - 1);
          return true;
        }
        if (e.key === 'ArrowLeft' && openSp && openVal.length > 0) {
          e.preventDefault();
          this.placeCaretInSpan(openSp, Math.max(0, openVal.length - 1));
          return true;
        }
      }
      if (afterLen === 0 && (e.key === 'Delete' || e.key === 'ArrowRight')) {
        var grpR = this.inlineMarkerGroupFor(insideOwner);
        if (!grpR) { this.updateContext(); grpR = this.inlineMarkerGroupFor(insideOwner); }
        var closeSp = grpR && grpR.spans.close && grpR.spans.close.isConnected ? grpR.spans.close : null;
        var closeVal = closeSp ? cleanDelimiterVal(closeSp.textContent) : inlineDefaultDelimiters(insideOwner).close;
        if (e.key === 'Delete' && closeVal.length > 0) {
          e.preventDefault();
          this.applyPairedDelimiterMutation(insideOwner, 'close', closeVal.slice(1), 0);
          return true;
        }
        if (e.key === 'ArrowRight' && closeSp && closeVal.length > 0) {
          e.preventDefault();
          this.placeCaretInSpan(closeSp, Math.min(1, closeVal.length));
          return true;
        }
      }
    }

    // 2. Caret is right outside a paired inline element (or its delimiter)
    var prevAdj = null, nextAdj = null;
    if (anchor && anchor.nodeType === 3) {
      var bTxt = anchor.nodeValue.slice(0, sel.anchorOffset).replace(/\u200b/g, '');
      var aTxt = anchor.nodeValue.slice(sel.anchorOffset).replace(/\u200b/g, '');
      if (bTxt === '') {
        prevAdj = anchor.previousSibling;
        while (prevAdj && prevAdj.nodeType === 3 && prevAdj.nodeValue.replace(/\u200b/g, '') === '') prevAdj = prevAdj.previousSibling;
      }
      if (aTxt === '') {
        nextAdj = anchor.nextSibling;
        while (nextAdj && nextAdj.nodeType === 3 && nextAdj.nodeValue.replace(/\u200b/g, '') === '') nextAdj = nextAdj.nextSibling;
      }
    } else if (anchor && anchor.nodeType === 1 && !anchor.classList.contains('mf-delimiter')) {
      prevAdj = anchor.childNodes[sel.anchorOffset - 1] || null;
      while (prevAdj && prevAdj.nodeType === 3 && prevAdj.nodeValue.replace(/\u200b/g, '') === '') prevAdj = prevAdj.previousSibling;
      nextAdj = anchor.childNodes[sel.anchorOffset] || null;
      while (nextAdj && nextAdj.nodeType === 3 && nextAdj.nodeValue.replace(/\u200b/g, '') === '') nextAdj = nextAdj.nextSibling;
    }

    if (prevAdj && prevAdj.nodeType === 1 && (e.key === 'Backspace' || e.key === 'ArrowLeft')) {
      var prevOwner = null, prevCloseSp = null;
      if (prevAdj.classList.contains('mf-delimiter-close')) {
        var pid = prevAdj.getAttribute('data-mf-for');
        var candP = pid ? view.querySelector('[data-mf-inline-id="' + pid + '"]') : null;
        if (isPairedInlineOwner(candP)) { prevOwner = candP; prevCloseSp = prevAdj; }
      } else if (isPairedInlineOwner(prevAdj)) {
        prevOwner = prevAdj;
        var pg = this.inlineMarkerGroupFor(prevOwner);
        prevCloseSp = pg && pg.spans.close && pg.spans.close.isConnected ? pg.spans.close : null;
      }
      if (prevOwner) {
        if (e.key === 'Backspace') {
          var cVal = prevCloseSp
            ? cleanDelimiterVal(prevCloseSp.textContent)
            : (prevOwner.getAttribute('data-mf-close') !== null ? cleanDelimiterVal(prevOwner.getAttribute('data-mf-close')) : inlineDefaultDelimiters(prevOwner).close);
          if (cVal.length > 0) {
            e.preventDefault();
            this.applyPairedDelimiterMutation(prevOwner, 'close', cVal.slice(0, -1), cVal.length - 1);
            return true;
          }
        } else if (e.key === 'ArrowLeft' && prevCloseSp) {
          var cLen = cleanDelimiterVal(prevCloseSp.textContent).length;
          e.preventDefault();
          if (cLen > 0) this.placeCaretInSpan(prevCloseSp, Math.max(0, cLen - 1));
          else this.placeCaretInInlineOwner(prevOwner, false);
          return true;
        }
      }
    }

    if (nextAdj && nextAdj.nodeType === 1 && (e.key === 'Delete' || e.key === 'ArrowRight')) {
      var nextOwner = null, nextOpenSp = null;
      if (nextAdj.classList.contains('mf-delimiter-open')) {
        var nid = nextAdj.getAttribute('data-mf-for');
        var candN = nid ? view.querySelector('[data-mf-inline-id="' + nid + '"]') : null;
        if (isPairedInlineOwner(candN)) { nextOwner = candN; nextOpenSp = nextAdj; }
      } else if (isPairedInlineOwner(nextAdj)) {
        nextOwner = nextAdj;
        var ng = this.inlineMarkerGroupFor(nextOwner);
        nextOpenSp = ng && ng.spans.open && ng.spans.open.isConnected ? ng.spans.open : null;
      }
      if (nextOwner) {
        if (e.key === 'Delete') {
          var oVal = nextOpenSp
            ? cleanDelimiterVal(nextOpenSp.textContent)
            : (nextOwner.getAttribute('data-mf-open') !== null ? cleanDelimiterVal(nextOwner.getAttribute('data-mf-open')) : inlineDefaultDelimiters(nextOwner).open);
          if (oVal.length > 0) {
            e.preventDefault();
            this.applyPairedDelimiterMutation(nextOwner, 'open', oVal.slice(1), 0);
            return true;
          }
        } else if (e.key === 'ArrowRight' && nextOpenSp) {
          var oLen = cleanDelimiterVal(nextOpenSp.textContent).length;
          e.preventDefault();
          if (oLen > 0) this.placeCaretInSpan(nextOpenSp, Math.min(1, oLen));
          else this.placeCaretInInlineOwner(nextOwner, true);
          return true;
        }
      }
    }

    return false;
  };

  Editor.prototype.onRichKey = function (e, richView) {
    var sel = global.getSelection();
    var anchor = sel && sel.anchorNode;
    var anchorEl = anchor && (anchor.nodeType === 1 ? anchor : anchor.parentElement);

    // The key handlers below can edit delimiters, selections and block
    // structure without dispatching beforeinput.
    if (/^(Backspace|Delete|Enter|Tab|\[|\])$/.test(e.key)) this.syncRichHistoryCaret(richView);

    // Inline editing inside a footnote reference [^id] or paired inline delimiters (**bold**, *em*, etc.)
    var activeFnDelim = anchorEl && anchorEl.closest ? anchorEl.closest('.mf-delimiter') : null;
    if (activeFnDelim && richView.contains(activeFnDelim) &&
        (!sel || sel.isCollapsed || (sel.focusNode && activeFnDelim.contains(sel.focusNode)))) {
      var delimOwnerId = activeFnDelim.getAttribute('data-mf-for');
      var delimFnRef = delimOwnerId ? richView.querySelector('.mf-fnref[data-mf-inline-id="' + delimOwnerId + '"]') : null;
      if (delimFnRef && this.handleFootnoteDelimiterKey(e, richView, activeFnDelim, delimFnRef)) return;
      var delimOwner = delimOwnerId ? richView.querySelector('[data-mf-inline-id="' + delimOwnerId + '"]') : null;
      if (isPairedInlineOwner(delimOwner) && this.handlePairedDelimiterKey(e, richView, activeFnDelim, delimOwner)) return;
    }
    var activeFnRef = anchorEl && anchorEl.closest ? anchorEl.closest('.mf-fnref') : null;
    if (activeFnRef && richView.contains(activeFnRef) &&
        (!sel || sel.isCollapsed || (sel.focusNode && activeFnRef.contains(sel.focusNode)))) {
      if (this.handleFootnoteKey(e, richView, activeFnRef)) return;
    }
    // Seamless Backspace / Delete / Arrow navigation right at the boundary of a footnote reference
    if (sel && sel.isCollapsed && anchor && anchor.nodeType === 3 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var beforeNodeTxt = anchor.nodeValue.slice(0, sel.anchorOffset).replace(/\u200b/g, '');
      var afterNodeTxt = anchor.nodeValue.slice(sel.anchorOffset).replace(/\u200b/g, '');
      if (beforeNodeTxt === '' && (e.key === 'Backspace' || (!e.shiftKey && e.key === 'ArrowLeft'))) {
        var prevAdj = anchor.previousSibling;
        var prevFn = null;
        if (prevAdj && prevAdj.nodeType === 1) {
          if (prevAdj.classList.contains('mf-fnref')) prevFn = prevAdj;
          else if (prevAdj.classList.contains('mf-delimiter-close')) {
            var prevOwnerId = prevAdj.getAttribute('data-mf-for');
            prevFn = prevOwnerId ? richView.querySelector('.mf-fnref[data-mf-inline-id="' + prevOwnerId + '"]') : null;
          }
        }
        if (prevFn) {
          e.preventDefault();
          var prevSpans = this.fnrefMarkerSpans(prevFn);
          if (e.key === 'Backspace') {
            if (!prevSpans.close) {
              this.focusFootnoteRef(prevFn, { atEnd: true });
              prevSpans = this.fnrefMarkerSpans(prevFn);
            }
            if (prevSpans.close && prevSpans.close.textContent.length > 0) {
              prevSpans.close.textContent = prevSpans.close.textContent.slice(0, -1);
              this.syncMarkerState();
              this.markChanged();
              if (prevSpans.close.textContent.length > 0) {
                this.placeCaretInSpan(prevSpans.close, prevSpans.close.textContent.length);
              } else {
                this.focusFootnoteRef(prevFn, { atEnd: true });
              }
            } else {
              var pAnchor = this.ensureFootnoteAnchor(prevFn);
              var pBody = (pAnchor.textContent || '').replace(/\u200b/g, '');
              if (pBody.length > 0) {
                pAnchor.textContent = pBody.slice(0, -1) || '\u200b';
                this.syncFootnoteRef(prevFn);
                this.focusFootnoteRef(prevFn, { atEnd: true });
                this.markChanged();
              } else if (prevSpans.open && prevSpans.open.textContent.length > 0) {
                prevSpans.open.textContent = prevSpans.open.textContent.slice(0, -1);
                this.syncMarkerState();
                this.markChanged();
                if (prevSpans.open.textContent.length > 0) this.placeCaretInSpan(prevSpans.open, prevSpans.open.textContent.length);
                else this.unwrapFootnoteRef(prevFn, 0);
              } else {
                this.unwrapFootnoteRef(prevFn, 0);
              }
            }
          } else {
            // ArrowLeft right after [6] or [^6]
            if (!prevSpans.close) {
              this.focusFootnoteRef(prevFn, { atEnd: true });
              prevSpans = this.fnrefMarkerSpans(prevFn);
              if (prevSpans.close && prevSpans.close.textContent.length > 0) {
                this.placeCaretInSpan(prevSpans.close, prevSpans.close.textContent.length);
              }
            } else if (prevSpans.close.textContent.length > 1) {
              this.placeCaretInSpan(prevSpans.close, prevSpans.close.textContent.length - 1);
            } else {
              this.focusFootnoteRef(prevFn, { atEnd: true });
            }
          }
          return;
        }
      }
      if (afterNodeTxt === '' && (e.key === 'Delete' || (!e.shiftKey && e.key === 'ArrowRight'))) {
        var nextAdj = anchor.nextSibling;
        var nextFn = null;
        if (nextAdj && nextAdj.nodeType === 1) {
          if (nextAdj.classList.contains('mf-fnref')) nextFn = nextAdj;
          else if (nextAdj.classList.contains('mf-delimiter-open')) {
            var nextOwnerId = nextAdj.getAttribute('data-mf-for');
            nextFn = nextOwnerId ? richView.querySelector('.mf-fnref[data-mf-inline-id="' + nextOwnerId + '"]') : null;
          }
        }
        if (nextFn) {
          e.preventDefault();
          var nextSpans = this.fnrefMarkerSpans(nextFn);
          if (e.key === 'Delete') {
            if (!nextSpans.open) {
              this.focusFootnoteRef(nextFn, { atStart: true });
              nextSpans = this.fnrefMarkerSpans(nextFn);
            }
            if (nextSpans.open && nextSpans.open.textContent.length > 0) {
              nextSpans.open.textContent = nextSpans.open.textContent.slice(1);
              this.syncMarkerState();
              this.markChanged();
              if (nextSpans.open.textContent.length > 0) this.placeCaretInSpan(nextSpans.open, 0);
              else this.focusFootnoteRef(nextFn, { atStart: true });
            } else {
              var nAnchor = this.ensureFootnoteAnchor(nextFn);
              var nBody = (nAnchor.textContent || '').replace(/\u200b/g, '');
              if (nBody.length > 0) {
                nAnchor.textContent = nBody.slice(1) || '\u200b';
                this.syncFootnoteRef(nextFn);
                this.focusFootnoteRef(nextFn, { atStart: true });
                this.markChanged();
              } else {
                this.unwrapFootnoteRef(nextFn, 0);
              }
            }
          } else {
            // ArrowRight right before [6] or [^6]
            if (!nextSpans.open) {
              this.focusFootnoteRef(nextFn, { atStart: true });
              nextSpans = this.fnrefMarkerSpans(nextFn);
              if (nextSpans.open && nextSpans.open.textContent.length > 0) {
                this.placeCaretInSpan(nextSpans.open, 0);
              }
            } else if (nextSpans.open.textContent.length > 1) {
              this.placeCaretInSpan(nextSpans.open, 1);
            } else {
              this.focusFootnoteRef(nextFn, { atStart: true });
            }
          }
          return;
        }
      }
    }

    // Seamless Backspace / Delete / Arrow editing across paired inline delimiters (**bold**, *em*, ~~del~~, ==mark==, `code`, <u>)
    if (this.handlePairedOwnerBoundaryKey(e, richView, sel, anchor, anchorEl)) return;

    // Smart wrap when text is selected and user types *, `, ~, =, $ or CJK/ASCII brackets
    if (sel && !sel.isCollapsed && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
      if (!(anchorEl && anchorEl.closest('code'))) {
        var rWrap = sel.getRangeAt(0);
        if (e.key === '`') {
          e.preventDefault();
          this.syncRichHistoryCaret(richView);
          this.insertInline(rWrap, 'code', 'mf-code', true);
          this.markChanged();
          return;
        }
        var bracketPairs = { '(': ')', '[': ']', '{': '}', '"': '"', '（': '）', '【': '】', '《': '》', '「': '」', '『': '』', '“': '”' };
        if (bracketPairs[e.key]) {
          e.preventDefault();
          this.syncRichHistoryCaret(richView);
          var wrappedText = e.key + rWrap.toString() + bracketPairs[e.key];
          this.exec('insertText', wrappedText);
          this.markChanged();
          return;
        }
      }
    }

    // Table keyboard navigation (Tab / Shift+Tab / Enter)
    var inCell = anchorEl && anchorEl.closest ? anchorEl.closest('td,th') : null;
    if (inCell) {
      this._activeCell = inCell;
      var tbl = inCell.closest('table');
      if (e.key === 'Tab') {
        e.preventDefault();
        var allCells = Array.from(tbl.querySelectorAll('th,td'));
        var ci = allCells.indexOf(inCell);
        if (!e.shiftKey) {
          if (ci + 1 < allCells.length) this.focusCell(allCells[ci + 1], false);
          else {
            this.handleTableAction('rowBelow', inCell.closest('.mf-table-wrap'));
            var updatedCells = tbl.rows[tbl.rows.length - 1].cells;
            if (updatedCells[0]) this.focusCell(updatedCells[0], true);
          }
        } else if (ci > 0) {
          this.focusCell(allCells[ci - 1], false);
        }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        var curRow = inCell.parentElement;
        var nextRowIdx = curRow.rowIndex + 1;
        if (nextRowIdx < tbl.rows.length) {
          this.focusCell(tbl.rows[nextRowIdx].cells[inCell.cellIndex], false);
        } else {
          this.handleTableAction('rowBelow', inCell.closest('.mf-table-wrap'));
        }
        return;
      }
    }

    // Tab / Shift+Tab / Ctrl+[ / Ctrl+]
    if (e.key === 'Tab' || ((e.ctrlKey || e.metaKey) && (e.key === '[' || e.key === ']'))) {
      e.preventDefault();
      var out = e.key === 'Tab' ? e.shiftKey : e.key === ']';
      if (anchorEl && anchorEl.closest('li')) this.exec(out ? 'outdent' : 'indent');
      else this.exec('insertText', out ? '' : '  ');
      this.normalizeRichView(richView);
      this.markChanged();
      return;
    }

    // Enter handling in Rich Mode
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (this.handleRichEnter(e, richView, sel, anchorEl)) return;
    }

    // Full-block selection deletion (e.g. Ctrl+A or drag-select all + Backspace/Delete)
    if ((e.key === 'Backspace' || e.key === 'Delete') && sel && sel.rangeCount && !sel.isCollapsed && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!inCell && this.isFullViewSelection(richView, sel.getRangeAt(0))) {
        e.preventDefault();
        this.clearRichView(richView);
        return;
      }
    }

    // Backspace / Delete at block boundaries
    var insideNote = anchorEl && anchorEl.closest('.mf-fn-body');
    if (e.key === 'Backspace' && sel && sel.isCollapsed && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (insideNote && this.richBoundary(richView, true)) { e.preventDefault(); return; }
      if (!insideNote && this.handleRichBackspace(e, richView, sel, anchorEl)) return;
    }
    if (e.key === 'Delete' && sel && sel.isCollapsed && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (this.richBoundary(richView, false)) {
        if (insideNote) { e.preventDefault(); return; }
        if (this.mergeWithNextBlock(richView)) { e.preventDefault(); return; }
      }
    }

    // ArrowUp / ArrowDown across blocks
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      var up = e.key === 'ArrowUp';
      if (inCell) {
        var rIdx = inCell.parentElement.rowIndex;
        var totR = inCell.closest('table').rows.length;
        if ((up && rIdx === 0) || (!up && rIdx === totR - 1)) {
          e.preventDefault();
          this.moveVertical(up, !up);
        }
        return;
      }
      if (this.richBoundary(richView, up)) {
        e.preventDefault();
        this.moveVertical(up);
      } else {
        var self = this;
        requestAnimationFrame(function () { self.keepTypewriterScroll(); });
      }
    }
  };

  Editor.prototype.commitAndAppendParagraphAfter = function (idx) {
    var beforeCount = this.doc.blockCount();
    if (!this.changed) {
      this.changed = true;
      this.window.onDirtyChange();
    }
    if (!this.commit(false)) return;
    var targetIdx = idx + Math.max(0, this.doc.blockCount() - beforeCount);
    var newP = this.doc.appendEmptyParagraphAfter(targetIdx);
    if (newP >= 0) {
      this.viewport.scrollToIndex(newP, 'nearest');
      this.enter(newP, { atStart: true });
      this.keepTypewriterScroll();
    }
  };

  Editor.prototype.handleRichEnter = function (e, view, sel, anchorEl) {
    if (!sel || !sel.rangeCount) return false;
    var range = sel.getRangeAt(0);

    var noteBody = anchorEl && anchorEl.closest('.mf-fn-body');
    var noteParagraph = noteBody && anchorEl.closest('p');
    if (noteParagraph && noteParagraph.parentElement === noteBody && !e.shiftKey) {
      e.preventDefault();
      range.deleteContents();
      var tail = document.createRange();
      tail.selectNodeContents(noteParagraph);
      tail.setStart(range.endContainer, range.endOffset);
      var nextNoteParagraph = document.createElement('p');
      nextNoteParagraph.className = 'mf-p';
      nextNoteParagraph.appendChild(tail.extractContents());
      if (!nextNoteParagraph.firstChild) nextNoteParagraph.appendChild(document.createElement('br'));
      if (!noteParagraph.firstChild) noteParagraph.appendChild(document.createElement('br'));
      noteParagraph.after(nextNoteParagraph);
      this.placeCaret(nextNoteParagraph, true);
      this.markChanged();
      return true;
    }

    // 1. Inside List Item (UL / OL / Task)
    var li = anchorEl && anchorEl.closest ? anchorEl.closest('li') : null;
    if (li && view.contains(li)) {
      if (e.shiftKey) return false;
      var liClone = li.cloneNode(true);
      var subLists = liClone.querySelectorAll('ul,ol,.mf-task,.mf-delimiter');
      for (var s = 0; s < subLists.length; s++) subLists[s].remove();
      var liEmpty = cleanBoundary(liClone.textContent).length === 0 && !liClone.querySelector('img');

      if (liEmpty) {
        e.preventDefault();
        var parentList = li.parentElement;
        var outerLi = parentList && parentList.parentElement && parentList.parentElement.closest('li');
        if (outerLi) {
          this.exec('outdent');
          this.normalizeRichView(view);
          this.markChanged();
          return true;
        }
        if (noteBody && noteBody.contains(parentList)) {
          var afterList = document.createElement('p');
          afterList.className = 'mf-p';
          afterList.appendChild(document.createElement('br'));
          parentList.after(afterList);
          li.remove();
          if (!parentList.querySelector('li')) parentList.remove();
          this.placeCaret(afterList, true);
          this.markChanged();
          return true;
        }
        // Top-level empty list item -> exit list cleanly into a new paragraph below!
        var idx = this.editing;
        li.remove();
        var remainingItems = parentList ? parentList.querySelectorAll('li').length : 0;
        if (!remainingItems) {
          this.endEditSession();
          this.cleanupWidgets(this.viewport.getMountedElement(idx));
          this.doc.convertBlockToEmptyParagraph(idx);
          this.enter(idx, { atStart: true });
        } else {
          this.commitAndAppendParagraphAfter(idx);
        }
        return true;
      }

      // Task item continuation: create a fresh unchecked task item!
      if (li.classList.contains('mf-li-task') || li.querySelector(':scope > .mf-task')) {
        e.preventDefault();
        range.deleteContents();
        var tailRange = document.createRange();
        tailRange.selectNodeContents(li);
        tailRange.setStart(range.endContainer, range.endOffset);
        var tailFrag = tailRange.extractContents();
        var strayTasks = tailFrag.querySelectorAll('.mf-task');
        for (var st = 0; st < strayTasks.length; st++) strayTasks[st].remove();

        var newLi = document.createElement('li');
        newLi.className = 'mf-li mf-li-task';
        var cb = document.createElement('input');
        cb.type = 'checkbox'; cb.className = 'mf-task'; cb.setAttribute('data-task', '1');
        newLi.appendChild(cb);
        var pWrap = document.createElement('p');
        pWrap.className = 'mf-p';
        pWrap.appendChild(tailFrag);
        if (!cleanBoundary(pWrap.textContent) && !pWrap.querySelector('img')) {
          pWrap.innerHTML = '';
        }
        var zNode = document.createTextNode('\u200b');
        pWrap.insertBefore(zNode, pWrap.firstChild);
        newLi.appendChild(pWrap);
        li.parentNode.insertBefore(newLi, li.nextSibling);

        var nr = document.createRange();
        nr.setStart(zNode, 1); nr.collapse(true);
        sel.removeAllRanges(); sel.addRange(nr);
        this.markChanged();
        this.keepTypewriterScroll();
        return true;
      }
      return false;
    }

    // 2. Inside Blockquote
    var bq = anchorEl && anchorEl.closest ? anchorEl.closest('blockquote') : null;
    if (bq && view.contains(bq)) {
      if (e.shiftKey) return false;
      var qP = anchorEl.closest('p');
      if (qP && bq.contains(qP)) {
        if (isQuoteParagraphEmpty(qP) && !qP.nextElementSibling) {
          e.preventDefault();
          var qIdx = this.editing;
          var outerBq = bq.parentElement && bq.parentElement.closest ? bq.parentElement.closest('blockquote') : null;
          if ((outerBq && view.contains(outerBq)) || (noteBody && noteBody.contains(bq))) {
            qP.remove();
            var steppedP = document.createElement('p');
            steppedP.className = 'mf-p';
            steppedP.appendChild(document.createElement('br'));
            bq.parentNode.insertBefore(steppedP, bq.nextSibling);
            if (!bq.querySelector('p')) bq.remove();
            this.prepareQuoteMarkers(view);
            this.placeCaretInQuoteParagraph(steppedP, true);
            this.markChanged();
            this.keepTypewriterScroll();
            return true;
          }
          qP.remove();
          if (!bq.querySelector('p')) {
            this.endEditSession();
            this.cleanupWidgets(this.viewport.getMountedElement(qIdx));
            this.doc.convertBlockToEmptyParagraph(qIdx);
            this.enter(qIdx, { atStart: true });
          } else {
            this.commitAndAppendParagraphAfter(qIdx);
          }
          return true;
        }

        // Split paragraph inside the same blockquote so paragraphs stay connected (> abc\n>\n> d)
        e.preventDefault();
        this.updateInlineMarkers(null, []);
        range = sel.getRangeAt(0);
        var curMarker = qP.querySelector(':scope > .mf-quote-marker');
        if (curMarker && (curMarker.contains(range.startContainer) || curMarker.contains(range.endContainer))) {
          range = document.createRange();
          range.setStartAfter(curMarker);
          range.collapse(true);
        } else {
          range.deleteContents();
        }
        var tailRange = document.createRange();
        tailRange.selectNodeContents(qP);
        tailRange.setStart(range.endContainer, range.endOffset);
        var tailFrag = tailRange.extractContents();
        var strayQm = tailFrag.querySelectorAll('.mf-quote-marker');
        for (var sq = 0; sq < strayQm.length; sq++) strayQm[sq].remove();

        if (isQuoteParagraphEmpty(qP) && !qP.querySelector('br')) {
          qP.appendChild(document.createElement('br'));
        }

        var newQP = document.createElement('p');
        newQP.className = 'mf-p';
        if (curMarker) newQP.appendChild(createQuoteMarker(curMarker.textContent));
        newQP.appendChild(tailFrag);
        qP.parentNode.insertBefore(newQP, qP.nextSibling);
        this.normalizeRichView(view);
        this.prepareQuoteMarkers(view);
        this.placeCaretInQuoteParagraph(newQP, true);
        this.markChanged();
        this.keepTypewriterScroll();
        return true;
      }
      var self = this;
      requestAnimationFrame(function () {
        if (self.editing >= 0 && self.rich) {
          self.normalizeRichView(view);
          self.prepareQuoteMarkers(view);
          self.markChanged();
        }
      });
      return false;
    }

    // 3. Top-level Heading or Paragraph
    var host = anchorEl && anchorEl.closest ? anchorEl.closest('h1,h2,h3,h4,h5,h6,p') : null;
    if (!host || host.parentElement !== view) return false;

    if (e.shiftKey) {
      // Shift+Enter inserts a hard break <br> inside the same paragraph/heading
      e.preventDefault();
      range.deleteContents();
      var br = document.createElement('br');
      range.insertNode(br);
      var zw = document.createTextNode('\u200b');
      br.parentNode.insertBefore(zw, br.nextSibling);
      var brRange = document.createRange();
      brRange.setStart(zw, 1); brRange.collapse(true);
      sel.removeAllRanges(); sel.addRange(brRange);
      this.markChanged();
      return true;
    }

    var fullLine = host.textContent.replace(/\u200b/g, '').trim();

    // Block-level Enter triggers on standalone paragraph syntax:
    if (host.tagName === 'P' && view.children.length === 1) {
      // ```lang -> Code Block
      var fenceM = /^(`{3,}|~{3,})[ \t]*([^\s`~]*)[ \t]*$/.exec(fullLine);
      if (fenceM) {
        e.preventDefault();
        var cIdx = this.editing;
        var fChars = fenceM[1], fLang = fenceM[2] || '';
        this.endEditSession();
        this.cleanupWidgets(this.viewport.getMountedElement(cIdx));
        this.doc.applyEdit(cIdx, fChars + fLang + '\n\n' + fChars + '\n');
        this.enter(cIdx, { atStart: true });
        return true;
      }
      // $$ -> Math Block
      if (fullLine === '$$' && this.ui.getSettings().math !== false) {
        e.preventDefault();
        var mIdx = this.editing;
        this.endEditSession();
        this.cleanupWidgets(this.viewport.getMountedElement(mIdx));
        this.doc.applyEdit(mIdx, '$$\n\n$$\n');
        this.enter(mIdx, { atStart: true });
        return true;
      }
      // --- / *** / ___ / ——— -> Horizontal Rule + new empty paragraph below
      if (/^(?:---|___|\*\*\*|——+|—{2,})$/.test(fullLine)) {
        e.preventDefault();
        var hrIdx = this.editing;
        this.endEditSession();
        this.cleanupWidgets(this.viewport.getMountedElement(hrIdx));
        this.doc.applyEdit(hrIdx, '---\n');
        var nextAfterHr = this.doc.appendEmptyParagraphAfter(hrIdx);
        if (nextAfterHr >= 0) this.enter(nextAfterHr, { atStart: true });
        return true;
      }
      // | col1 | col2 | -> Table
      if (/^\|.+\|$/.test(fullLine) && this.ui.getSettings().tables !== false) {
        var cols = fullLine.replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); });
        if (cols.length >= 1) {
          e.preventDefault();
          var tIdx = this.editing;
          var headLine = '| ' + cols.map(function (c) { return c || '列'; }).join(' | ') + ' |';
          var sepLine = '| ' + cols.map(function () { return '---'; }).join(' | ') + ' |';
          var rowLine = '| ' + cols.map(function () { return ''; }).join(' | ') + ' |';
          this.endEditSession();
          this.cleanupWidgets(this.viewport.getMountedElement(tIdx));
          this.doc.applyEdit(tIdx, headLine + '\n' + sepLine + '\n' + rowLine + '\n');
          this.enter(tIdx, { atStart: false });
          var newView = this.activeView();
          var firstTd = newView && newView.querySelector('tbody td');
          if (firstTd) this.focusCell(firstTd, true);
          return true;
        }
      }
    }

    // Standard Typora block split on Enter (Heading -> Heading + Paragraph; Paragraph -> Paragraph + Paragraph)
    e.preventDefault();
    this.updateInlineMarkers(null, []);
    range = sel.getRangeAt(0);
    range.deleteContents();

    var rightRange = document.createRange();
    rightRange.selectNodeContents(host);
    rightRange.setStart(range.endContainer, range.endOffset);
    var rightFrag = rightRange.extractContents();

    // The live view may hold several top-level blocks (e.g. multi-line plain paste makes sibling <p>s
    // before commit). Keep every sibling: all content before the caret goes left, all content after goes right.
    var hasSiblings = view.children.length > 1;
    var leftDiv = document.createElement('div');
    for (var ls = view.firstChild; ls && ls !== host; ls = ls.nextSibling) leftDiv.appendChild(ls.cloneNode(true));
    leftDiv.appendChild(host.cloneNode(true));
    var rightP = document.createElement('p');
    rightP.className = 'mf-p';
    rightP.appendChild(rightFrag);
    var rightDiv = document.createElement('div');
    rightDiv.appendChild(rightP);
    for (var rs = host.nextSibling; rs; rs = rs.nextSibling) rightDiv.appendChild(rs.cloneNode(true));

    var opts = Object.assign(this.ui.getRenderOpts(), { hadNewline: true });
    var leftMd = MF.viewToMarkdown(leftDiv, opts).trim();
    var rightMd = MF.viewToMarkdown(rightDiv, opts).trim();
    // Caret at the end of a host that still has following siblings: the new empty line must sit between them.
    var rightHostDiv = document.createElement('div');
    rightHostDiv.appendChild(rightP.cloneNode(true));
    var needEmptyBeforeRight = !!host.nextSibling && !MF.viewToMarkdown(rightHostDiv, opts).trim();

    var splitIdx = this.editing;
    var el = this.viewport.getMountedElement(splitIdx);
    this.endEditSession();
    this.cleanupWidgets(el);

    // Heading with empty left side -> user pressed Enter at start of Heading: insert empty paragraph BEFORE heading!
    if (!hasSiblings && /^H[1-6]$/.test(host.tagName) && (/^#{1,6}$/.test(leftMd) || !cleanBoundary(host.textContent))) {
      var fullHeadingMd = new Array(+host.tagName.slice(1) + 1).join('#') + ' ' + rightMd + '\n';
      this.doc.applyEdit(splitIdx, fullHeadingMd);
      var insertedBefore = this.doc.insertEmptyParagraphBefore(splitIdx);
      if (insertedBefore >= 0) this.enter(splitIdx + 2, { atStart: true });
      return true;
    }

    var focusBlockIdx = this.doc.splitBlockIntoTwo(splitIdx, leftMd, rightMd, needEmptyBeforeRight ? { emptyBeforeRight: true } : undefined);
    if (focusBlockIdx >= 0) {
      this.viewport.scrollToIndex(focusBlockIdx, 'nearest');
      this.enter(focusBlockIdx, { atStart: true });
      this.keepTypewriterScroll();
    }
    return true;
  };

  Editor.prototype.handleRichBackspace = function (e, view, _sel, anchorEl) {
    if (!this.richBoundary(view, true)) {
      // Also check if at start of a task item right after checkbox -> remove checkbox!
      var liTask = anchorEl && anchorEl.closest ? anchorEl.closest('li.mf-li-task') : null;
      if (liTask && view.contains(liTask)) {
        var rTest = document.createRange();
        rTest.selectNodeContents(liTask);
        var selNow = global.getSelection();
        rTest.setEnd(selNow.anchorNode, selNow.anchorOffset);
        var f = rTest.cloneContents();
        var ig = f.querySelectorAll('.mf-task,.mf-delimiter');
        for (var i = 0; i < ig.length; i++) ig[i].remove();
        if (cleanBoundary(f.textContent).length === 0) {
          e.preventDefault();
          var cb = liTask.querySelector(':scope > .mf-task');
          if (cb) cb.remove();
          liTask.classList.remove('mf-li-task');
          this.markChanged();
          return true;
        }
      }
      // Also check if at start of a non-first paragraph inside a blockquote -> merge into previous quote paragraph!
      var curQP = anchorEl && anchorEl.closest ? anchorEl.closest('blockquote p') : null;
      if (curQP && view.contains(curQP) && !(anchorEl.closest && anchorEl.closest('.mf-quote-marker'))) {
        var rQ = document.createRange();
        rQ.selectNodeContents(curQP);
        var selQ = global.getSelection();
        rQ.setEnd(selQ.anchorNode, selQ.anchorOffset);
        var fQ = rQ.cloneContents();
        var igQ = fQ.querySelectorAll('.mf-quote-marker,.mf-delimiter');
        for (var iq = 0; iq < igQ.length; iq++) igQ[iq].remove();
        if (cleanBoundary(fQ.textContent).length === 0 && !fQ.querySelector('img,.katex,.mf-fnref')) {
          var prevQP = curQP.previousElementSibling;
          if (prevQP && prevQP.tagName === 'P') {
            e.preventDefault();
            var qmCur = curQP.querySelector(':scope > .mf-quote-marker');
            if (qmCur) qmCur.remove();
            if (prevQP.lastChild && prevQP.lastChild.nodeType === 1 && prevQP.lastChild.tagName === 'BR') {
              prevQP.lastChild.remove();
            }
            var joinMarker = document.createTextNode('\u200b');
            prevQP.appendChild(joinMarker);
            while (curQP.firstChild) {
              if (curQP.firstChild.nodeType === 1 && curQP.firstChild.tagName === 'BR' && !curQP.firstChild.nextSibling) {
                curQP.firstChild.remove();
              } else {
                prevQP.appendChild(curQP.firstChild);
              }
            }
            curQP.remove();
            if (isQuoteParagraphEmpty(prevQP)) {
              this.placeCaretInQuoteParagraph(prevQP, true);
            } else {
              var rJoin = document.createRange();
              rJoin.setStart(joinMarker, 1);
              rJoin.collapse(true);
              selQ.removeAllRanges(); selQ.addRange(rJoin);
            }
            this.markChanged();
            return true;
          }
        }
      }
      return false;
    }

    var firstChild = view.firstElementChild;
    if (!firstChild) return false;

    // 1. At start of Heading -> convert Heading back to Paragraph (Typora behavior)
    if (/^H[1-6]$/.test(firstChild.tagName)) {
      e.preventDefault();
      var p = document.createElement('p');
      p.className = 'mf-p';
      while (firstChild.firstChild) p.appendChild(firstChild.firstChild);
      firstChild.replaceWith(p);
      this.placeCaret(view, true);
      this.markChanged();
      return true;
    }

    // 2. At start of List -> unwrap task checkbox first, or unwrap single-item list to paragraph
    if (firstChild.tagName === 'UL' || firstChild.tagName === 'OL') {
      var firstLi = firstChild.querySelector(':scope > li');
      if (firstLi) {
        e.preventDefault();
        var taskCb = firstLi.querySelector(':scope > .mf-task');
        if (taskCb) {
          taskCb.remove();
          firstLi.classList.remove('mf-li-task');
          this.placeCaret(view, true);
          this.markChanged();
          return true;
        }
        if (firstChild.querySelectorAll(':scope > li').length === 1) {
          var pFromLi = document.createElement('p');
          pFromLi.className = 'mf-p';
          while (firstLi.firstChild) pFromLi.appendChild(firstLi.firstChild);
          firstChild.replaceWith(pFromLi);
          this.normalizeRichView(view);
          this.placeCaret(view, true);
          this.markChanged();
          return true;
        }
      }
      return false;
    }

    // 3. At start of Blockquote -> unwrap to Paragraph
    if (firstChild.tagName === 'BLOCKQUOTE') {
      var qFirstP = firstChild.querySelector('p');
      if (qFirstP && firstChild.querySelectorAll('p').length === 1) {
        e.preventDefault();
        var qm = qFirstP.querySelector(':scope > .mf-quote-marker');
        if (qm) qm.remove();
        firstChild.replaceWith(qFirstP);
        this.placeCaret(view, true);
        this.markChanged();
        return true;
      }
      return false;
    }

    // 4. At start of Paragraph -> merge into previous block!
    if (firstChild.tagName === 'P') {
      if (this.mergeWithPrevBlock(view)) {
        e.preventDefault();
        return true;
      }
      if (this.editing === 0 && this.isViewVisuallyEmpty(view)) {
        e.preventDefault();
        return true;
      }
    }
    return false;
  };

  Editor.prototype.mergeWithPrevBlock = function (view) {
    var curIdx = this.editing;
    if (curIdx <= 0) return false;
    var prevIdx = curIdx - 1;
    while (prevIdx >= 0 && this.doc.getBlock(prevIdx).type === 'blank') prevIdx--;
    if (prevIdx < 0) return false;

    var prevBlock = this.doc.getBlock(prevIdx);
    this.updateInlineMarkers(null, []);
    var curMd = MF.viewToMarkdown(view, Object.assign(this.ui.getRenderOpts(), { hadNewline: false })).trim();

    // If previous block is HR, Backspace deletes the HR!
    if (prevBlock.type === 'hr') {
      this.endEditSession();
      this.cleanupWidgets(this.viewport.getMountedElement(curIdx));
      var newCurIdx = this.doc.mergeBlocks(prevIdx, curIdx, curMd ? curMd + '\n' : '');
      if (newCurIdx >= 0) this.enter(newCurIdx, { atStart: true });
      return true;
    }

    if (prevBlock.type !== 'paragraph' && prevBlock.type !== 'heading') {
      if (!curMd) {
        this.endEditSession();
        this.cleanupWidgets(this.viewport.getMountedElement(curIdx));
        this.doc.removeEmptyBlockAt(curIdx);
        this.enter(prevIdx, { atStart: false });
        return true;
      }
      return false;
    }

    // Measure plain-text length of prevBlock so we place the caret right at the join seam!
    var prevHtml = prevBlock.empty ? '<p class="mf-p"></p>' : MF.renderBlock(this.doc.getLi(), prevBlock, this.ui.getRenderOpts(), 0);
    var probe = document.createElement('div');
    probe.innerHTML = prevHtml;
    var seamOffset = probe.textContent.replace(/\u200b/g, '').length;

    var prevRaw = prevBlock.empty ? '' : this.doc.getBlockText(prevBlock).replace(/\n+$/, '');
    var mergedRaw = (prevRaw || curMd) ? (prevRaw + curMd) + '\n' : '';

    this.endEditSession();
    this.cleanupWidgets(this.viewport.getMountedElement(curIdx));
    var targetIdx = this.doc.mergeBlocks(prevIdx, curIdx, mergedRaw);
    if (targetIdx >= 0) {
      this.viewport.scrollToIndex(targetIdx, 'nearest');
      this.enter(targetIdx, mergedRaw ? { caretOffset: seamOffset } : { atStart: true });
      this.keepTypewriterScroll();
    }
    return true;
  };

  Editor.prototype.mergeWithNextBlock = function (view) {
    var curIdx = this.editing;
    var nextIdx = curIdx + 1;
    while (nextIdx < this.doc.blockCount() && this.doc.getBlock(nextIdx).type === 'blank') nextIdx++;
    if (nextIdx >= this.doc.blockCount()) return false;
    var nextBlock = this.doc.getBlock(nextIdx);

    this.updateInlineMarkers(null, []);
    var seamOffset = this.textOffsetInView(view);
    var curMd = MF.viewToMarkdown(view, Object.assign(this.ui.getRenderOpts(), { hadNewline: false })).trim();
    if (!curMd && nextBlock.type !== 'paragraph' && nextBlock.type !== 'hr') {
      var keepNextRaw = this.doc.getBlockText(nextBlock);
      this.endEditSession();
      this.cleanupWidgets(this.viewport.getMountedElement(curIdx));
      var pulledIdx = this.doc.mergeBlocks(curIdx, nextIdx, keepNextRaw);
      if (pulledIdx >= 0) {
        this.viewport.scrollToIndex(pulledIdx, 'nearest');
        this.enter(pulledIdx, { atStart: true });
        this.keepTypewriterScroll();
      }
      return true;
    }
    if (nextBlock.type !== 'paragraph' && nextBlock.type !== 'hr') return false;

    var nextMd = (nextBlock.type === 'hr' || nextBlock.empty) ? '' : this.doc.getBlockText(nextBlock).trim();
    var mergedRaw = (curMd || nextMd) ? (curMd + nextMd) + '\n' : '';

    this.endEditSession();
    this.cleanupWidgets(this.viewport.getMountedElement(curIdx));
    var targetIdx = this.doc.mergeBlocks(curIdx, nextIdx, mergedRaw);
    if (targetIdx >= 0) {
      this.viewport.scrollToIndex(targetIdx, 'nearest');
      this.enter(targetIdx, mergedRaw ? { caretOffset: seamOffset } : { atStart: true });
      this.keepTypewriterScroll();
    }
    return true;
  };

  Editor.prototype.indentOutdent = function (ta, out) {
    var s = ta.selectionStart, en = ta.selectionEnd;
    if (s !== en && ta.value.slice(s, en).indexOf('\n') !== -1) {
      var ls = ta.value.lastIndexOf('\n', s - 1) + 1;
      var le = ta.value.indexOf('\n', en); if (le === -1) le = ta.value.length;
      var seg = ta.value.slice(ls, le);
      var mod = out ? seg.replace(/^([ \t]{1,2}| {1,2})/gm, '') : seg.replace(/^/gm, '  ');
      ta.setRangeText(mod, ls, le, 'select');
    } else if (out) {
      var a = ta.value.lastIndexOf('\n', s - 1) + 1;
      if (ta.value.slice(a, s) === '  ') ta.setRangeText('', a, s, 'end');
    } else {
      ta.setRangeText('  ', s, en, 'end');
    }
    if (ta.classList.contains('mf-src')) this.autoGrow(ta);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  };

  Editor.prototype.moveVertical = function (up, appendAtEnd) {
    var from = this.editing;
    var idx = from;
    for (var guard = 0; guard < this.doc.blockCount(); guard++) {
      idx += up ? -1 : 1;
      if (idx < 0 || idx >= this.doc.blockCount()) {
        if (!appendAtEnd || !this.commit(false)) return false;
        var next = this.doc.appendEmptyParagraphAfter(from);
        if (next < 0) return false;
        this.enter(next, { atStart: true });
        return true;
      }
      if (this.ui.getMode() === 'source' ? !(this.doc.getBlock(idx).empty && !this.doc.getBlock(idx).raw && this.doc.blockCount() > 1) : this.doc.getBlock(idx).type !== 'blank') break;
    }
    var targetBlock = this.doc.getBlock(idx);
    var targetId = targetBlock ? targetBlock.id : null;
    if (!this.commit(false)) return false;
    var target = (targetId !== null && this.doc.indexOfId) ? this.doc.indexOfId(targetId) : idx;
    if (target < 0) return false;
    this.viewport.scrollToIndex(target, 'nearest');
    this.enter(target, { atStart: !up });
    this.keepTypewriterScroll();
    return true;
  };

  Editor.prototype.wrapSelection = function (before, after) {
    var el = this.viewport.getMountedElement(this.editing);
    var ta = el && el.querySelector('.mf-src');
    if (!ta) return false;
    var s = ta.selectionStart, e = ta.selectionEnd;
    var sel = ta.value.slice(s, e), close = after === undefined ? before : after;
    var toggle = before !== '[' && close.indexOf('](') < 0;
    if (toggle && sel.length >= before.length + close.length && sel.indexOf(before) === 0 && sel.slice(-close.length) === close) {
      ta.setRangeText(sel.slice(before.length, sel.length - close.length), s, e, 'select');
    } else if (toggle && s >= before.length && e + close.length <= ta.value.length &&
               ta.value.slice(s - before.length, s) === before && ta.value.slice(e, e + close.length) === close) {
      ta.setRangeText(sel, s - before.length, e + close.length, 'select');
    } else {
      ta.setRangeText(before + sel + close, s, e, 'select');
    }
    ta.focus();
    this.autoGrow(ta);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };


  Editor.prototype.selectText = function (view, query, occurrence, focus, caseSensitive) {
    if (!view || !query) return false;
    var walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
    var nodes = [], text = '', node;
    while ((node = walker.nextNode())) {
      var parent = node.parentElement;
      if (parent && parent.closest('.katex, .mf-code-bar, .mf-table-tools, script, style, .mf-delimiter, .mf-quote-marker, .mf-fn-label, .mf-fn-back')) continue;
      nodes.push({ node: node, start: text.length });
      text += node.nodeValue;
    }
    var at = -1, from = 0, remaining = occurrence || 0;
    var hay = caseSensitive ? text : text.toLowerCase();
    var needle = caseSensitive ? query : query.toLowerCase();
    do { at = hay.indexOf(needle, from); if (at >= 0) from = at + Math.max(1, needle.length); } while (at >= 0 && remaining-- > 0);
    if (at < 0) return false;
    var end = at + query.length;
    var range = document.createRange(), started = false;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i], len = n.node.nodeValue.length;
      if (!started && at >= n.start && at < n.start + len) { range.setStart(n.node, at - n.start); started = true; }
      if (started && end >= n.start && end <= n.start + len) { range.setEnd(n.node, end - n.start); break; }
    }
    if (!started) return false;
    var sel = global.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    if (focus !== false) view.focus({ preventScroll: true });
    return true;
  };

  Editor.prototype.hasUncommittedChanges = function () { return !!this.changed; };

  Editor.prototype.isEditing = function () { return this.editing >= 0; };
  Editor.prototype.FORMAT_ACTION = FORMAT_ACTION;
  Editor._internal = {
    STRUCTURAL_HISTORY: STRUCTURAL_HISTORY,
    RICH_HISTORY_LIMIT: RICH_HISTORY_LIMIT,
    RICH_HISTORY_SKIP: RICH_HISTORY_SKIP,
    RICH_FIXED_CONTENT: RICH_FIXED_CONTENT,
    cleanDelimiterVal: cleanDelimiterVal,
    isPairedInlineOwner: isPairedInlineOwner,
    inlineDefaultDelimiters: inlineDefaultDelimiters,
    sanitizeFootnoteId: sanitizeFootnoteId,
    rawBody: rawBody,
    restoreRawSeparators: restoreRawSeparators,
    richInputHistory: richInputHistory,
    fragmentVisibleText: fragmentVisibleText,
    RICH_BLOCK_TAG_RE: RICH_BLOCK_TAG_RE,
    isMeaningfulInlineNode: isMeaningfulInlineNode,
    restoreSelectionPoints: restoreSelectionPoints,
    wrapInlineRunsInParagraphs: wrapInlineRunsInParagraphs,
    LIST_MARKER: LIST_MARKER,
    cleanBoundary: cleanBoundary,
    isShiftSelection: isShiftSelection,
    visibleTextLength: visibleTextLength
  };

  MF.Editor = Editor;
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
    require('./editor-widgets.js');
    require('./editor-history.js');
    require('./editor-selection.js');
  }
})(typeof window !== 'undefined' ? window : globalThis);
