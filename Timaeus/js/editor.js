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

  function Editor(app) {
    this.app = app;
    this.editing = -1;
    this.lastIndex = -1;
    this.rich = false;
    this.changed = false;
    this.dirtyBefore = false;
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
    var c = this.app.content;
    var scroller = this.app.dom.scroller;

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
      if (self.app.hideFloatingBar) self.app.hideFloatingBar();

      self.mouseSelecting = true;
      self._dragScrollTop = scroller.scrollTop;
      self._dragLastPoint = { x: e.clientX, y: e.clientY };
      if (isShiftSelection(e)) {
        self.startShiftSelection(e);
        return;
      }
      if (e.shiftKey) return;

      self.clearDocSelection(false);
      var anchor = e.detail === 1 ? self.resolveDocPoint(e.clientX, e.clientY) : null;
      var editView = self.rich && self.activeView();
      var fromEditing = !!(editView && editView.contains(target));
      if (self.editing >= 0 && !fromEditing && (editView || self.blockIndexFrom(target) !== self.editing) &&
          !self.closeSelectionEditor()) return;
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
      if (self.app.settings.clickMode === 'double') {
        var i = self.blockIndexFrom(e.target);
        if (i >= 0) { e.preventDefault(); self.enter(i, { range: self.currentRange() }); }
      }
    });

    // Clicking empty area below the last block in #scroller / #write
    this.app.dom.scroller.addEventListener('click', function (e) {
      if (self.dragged || isShiftSelection(e) || self._shiftClicked || self.isScrollbarEvent(e)) return;
      if (e.target === self.app.dom.scroller || e.target === c) {
        self.clickPaperBottom(e);
      }
    });

    c.addEventListener('compositionstart', function () {
      if (self.editing >= 0 && self.rich) {
        self.syncRichHistoryCaret(self.activeView());
        var compEl = self.app.virt.nodes.get(self.editing);
        if (compEl) compEl.classList.remove('mf-empty-block');
      }
      self.composing = true;
    });
    c.addEventListener('compositionend', function (e) {
      self.composing = false;
      self._pendingInputType = null;
      var view = self.rich && self.activeView();
      if (view && view.contains(e.target)) self.finishRichInput(view, STRUCTURAL_HISTORY);
    });

    c.addEventListener('beforeinput', function (e) {
      if (self.editing < 0 || !self.rich || self._executingRichCommand) return;
      var view = self.activeView();
      if (!view || !view.contains(e.target)) return;
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        e.preventDefault();
        if (e.inputType === 'historyUndo') self.app.undo();
        else self.app.redo();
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
      var blockEl = closedIdx >= 0 ? self.app.virt.nodes.get(closedIdx) : null;
      if (!blockEl || !closedTarget || !blockEl.contains(closedTarget)) return;
      setTimeout(function () {
        if (self.editing < 0 || self.editing !== closedIdx) return;
        if (!closedTarget.isConnected) return;
        var currentBlockEl = self.app.virt.nodes.get(self.editing);
        var active = document.activeElement;
        if (!currentBlockEl) return;
        if (active && (currentBlockEl.contains(active) || (active.closest && active.closest('#toolbar,.dropdown,#ctx-menu,#findbar,#modal,#table-tools-float')))) return;
        if (self.mouseSelecting) { self._deferFocusOutCommit = true; return; }
        self.commit(false);
      }, 0);
    });

    document.addEventListener('selectionchange', function () {
      self.scheduleContext();
      if (self._syncingDocSel || self.app.virt._rendering) return;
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
          if ((self.app.mode !== 'source' || self.hasDocSelection()) && self.deleteContentSelection()) e.preventDefault();
        } else if (self.app.mode !== 'source' && e.key && e.key.length === 1) {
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
        if (i >= 0) self.app.virt.invalidate(i);
      }
    }, true);

    global.addEventListener('resize', function () { self.app.virt.invalidateAll(); self.updateFloatingTableTools(); });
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
    var app = this.app;
    if (!app.blocks.length || !app.dom.welcome.classList.contains('hidden')) return;
    var firstIdx = 0;
    while (firstIdx < app.blocks.length - 1 && app.blocks[firstIdx].type === 'blank') firstIdx++;
    var firstEl = app.virt.nodes.get(firstIdx);
    if (firstEl) {
      var firstRect = firstEl.getBoundingClientRect();
      if (e.clientY < firstRect.top) {
        this.enter(firstIdx, { atStart: true });
        return;
      }
    }
    var lastIdx = app.blocks.length - 1;
    while (lastIdx > 0 && app.blocks[lastIdx].type === 'blank') lastIdx--;
    var b = app.blocks[lastIdx];
    if (!b) return;
    if (firstIdx === lastIdx && b.empty) {
      this.enter(firstIdx, { atStart: true });
      return;
    }
    var lastEl = app.virt.nodes.get(lastIdx);
    if (lastEl) {
      var rect = lastEl.getBoundingClientRect();
      if (e.clientY < rect.bottom + 8) return;
    }
    if (app.mode === 'source' || b.type === 'paragraph') {
      this.enter(lastIdx, { atStart: false });
      return;
    }
    // Last block is heading, code, table, math, hr, list, or quote -> append an empty paragraph below!
    if (this.isEditing() && !this.commit(false)) return;
    var newIdx = app.appendEmptyParagraphAfter(lastIdx, true);
    if (newIdx >= 0) {
      app.virt.scrollToIndex(newIdx, 'nearest');
      this.enter(newIdx, { atStart: true });
    }
  };

  Editor.prototype.keepTypewriterScroll = function () {
    if (!this.app.settings.typewriter) return;
    var sel = global.getSelection();
    var rect = null;
    if (sel && sel.rangeCount) {
      var r = sel.getRangeAt(0);
      var rects = r.getClientRects();
      rect = rects.length ? rects[0] : r.getBoundingClientRect();
    }
    if (!rect || (!rect.top && !rect.bottom)) {
      var active = document.activeElement;
      if (active && this.app.content.contains(active)) rect = active.getBoundingClientRect();
    }
    if (!rect || (!rect.top && !rect.bottom)) return;
    var scroller = this.app.dom.scroller;
    var sRect = scroller.getBoundingClientRect();
    var targetCenter = sRect.top + sRect.height * 0.45;
    var delta = (rect.top + rect.height / 2) - targetCenter;
    if (Math.abs(delta) > 18) {
      scroller.scrollTop += delta;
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
    var base = this.app.baseUrl || '';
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
      return (openTxt === '~~' && closeTxt === '~~') ? { valid: true } : { unwrap: true };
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
    var app = this.app;
    var formats = {};
    var previousIdx = this._marked && this._marked.length ? this.blockIndexFrom(this._marked[0]) : -1;
    if (this._marked) {
      for (var m = 0; m < this._marked.length; m++) this._marked[m].classList.remove('mf-inline-context');
    }
    if (previousIdx >= 0) app.virt.invalidate(previousIdx);
    this._marked = [];
    if (this.editing >= 0 && !this.rich) {
      var rawBlock = app.blocks[this.editing];
      if (rawBlock && rawBlock.type === 'code') formats.codeblock = true;
      if (rawBlock && rawBlock.type === 'math') formats.mathblock = true;
      this.updateInlineMarkers(null, []);
      app.updateFormatButtons(formats);
      return;
    }
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) { this.updateInlineMarkers(null, []); app.updateFormatButtons(formats); return; }
    var node = sel.anchorNode;
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    var view = el && el.closest ? el.closest('.mf-view') : null;
    if (!view || !app.content.contains(view)) { this.updateInlineMarkers(null, []); app.updateFormatButtons(formats); return; }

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
    if (contextIdx >= 0) app.virt.invalidate(contextIdx);
    app.updateFormatButtons(formats);
    if (app.updateFloatingBar) app.updateFloatingBar(sel, view, formats);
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
          if (summary.isConnected) self.app.virt.invalidate(self.blockIndexFrom(summary));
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
        this.app.scrollToAnchor(backHash.slice(1));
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
        if (this.isEditing()) this.commit(false);
        if (!this.app.scrollToAnchor('fn-' + targetFnId)) {
          this.app.toast('未找到对应的脚注定义 [^' + targetFnId + ']');
        }
        return;
      }
      var fnBlockIdx = this.blockIndexFrom(fnRef);
      if (fnBlockIdx < 0) return;
      this.lastIndex = fnBlockIdx;
      var fnBlockEl = this.app.virt.nodes.get(fnBlockIdx);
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

    if (this.app.settings.clickMode === 'single') {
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
    var nextTex = await this.app.promptInput({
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
    } else if (global.katex && this.app.settings.math !== false) {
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
    var app = this.app;
    var targetId = app.blocks[idx] ? app.blocks[idx].id : null;
    var boxen = app.virt.nodes.get(idx);
    var which = boxen ? Array.prototype.indexOf.call(boxen.querySelectorAll('.mf-task'), checkbox) : 0;
    var checked = !!checkbox.checked;
    if (which < 0) return;
    if (this.editing >= 0) {
      this.commit(false);
      if (targetId !== null) idx = app.indexOfId(targetId);
    }
    var b = app.blocks[idx];
    if (!b) return;
    var raw = MF.blockRaw(app.li, b);
    var seen = -1;
    var out = raw.replace(/(\[[ xX]\])(?=\s|$)/g, function (m) {
      seen++;
      if (seen !== which) return m;
      return checked ? '[x]' : '[ ]';
    });
    if (out !== raw) app.applyEdit(idx, out);
  };

  Editor.prototype.isRichBlock = function (b) {
    return this.app.mode !== 'source' && b && !RAW_TYPES[b.type] && b.type !== 'blank';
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
   * Interactive Footnote Reference Editing ([^id] with Typora delimiters)
   * ====================================================================== */
  function sanitizeFootnoteId(text) {
    return String(text || '').replace(/[\u200b\u00a0\s\]]+/g, '');
  }

  Editor.prototype.ensureFootnoteAnchor = function (fnref) {
    if (!fnref) return null;
    var anchor = fnref.querySelector('a');
    if (!anchor) {
      var txt = (fnref.textContent || '').replace(/^\[|\]$/g, '');
      anchor = document.createElement('a');
      anchor.textContent = txt;
      fnref.innerHTML = '';
      fnref.appendChild(anchor);
    } else {
      var legacyId = anchor.querySelector('.mf-fnref-id');
      if (legacyId) anchor.textContent = legacyId.textContent;
    }
    anchor.setAttribute('draggable', 'false');
    if (!anchor.getAttribute('title')) anchor.setAttribute('title', '单击编辑脚注引用 · Ctrl+点击跳转到脚注');
    return anchor;
  };

  Editor.prototype.getFootnoteId = function (fnref) {
    if (!fnref) return '';
    var raw = sanitizeFootnoteId((fnref.textContent || '').replace(/^\[|\]$/g, ''));
    if (raw) return raw;
    return sanitizeFootnoteId(fnref.getAttribute('data-fn-id') || (fnref.id && fnref.id.indexOf('fnref-') === 0 ? fnref.id.slice(6) : ''));
  };

  Editor.prototype.syncFootnoteRef = function (fnref, stripZwsp) {
    if (!fnref) return '';
    var anchor = this.ensureFootnoteAnchor(fnref);
    if (anchor) {
      var hasExtra = false;
      for (var c = fnref.firstChild; c; c = c.nextSibling) {
        if (c !== anchor) { hasExtra = true; break; }
      }
      var rawAll = fnref.textContent || '';
      var hasZwsp = stripZwsp && rawAll.indexOf('\u200b') >= 0 && rawAll.replace(/\u200b/g, '').length > 0;
      if (hasExtra || hasZwsp) {
        var sel = global.getSelection();
        var keepOff = null;
        if (sel && sel.rangeCount && sel.isCollapsed && fnref.contains(sel.anchorNode)) {
          try {
            var rKeep = document.createRange();
            rKeep.selectNodeContents(fnref);
            rKeep.setEnd(sel.anchorNode, sel.anchorOffset);
            keepOff = rKeep.toString().replace(/\u200b/g, '').length;
          } catch (_) {}
        }
        var cleanAll = rawAll.replace(/\u200b/g, '');
        while (fnref.firstChild) fnref.firstChild.remove();
        anchor.textContent = cleanAll || '\u200b';
        fnref.appendChild(anchor);
        if (keepOff !== null && anchor.firstChild && anchor.firstChild.nodeType === 3) {
          var rRest = document.createRange();
          rRest.setStart(anchor.firstChild, Math.min(keepOff, anchor.firstChild.nodeValue.length));
          rRest.collapse(true);
          sel.removeAllRanges(); sel.addRange(rRest);
        }
      }
    }
    var id = sanitizeFootnoteId(anchor ? anchor.textContent : fnref.textContent);
    fnref.setAttribute('data-fn-id', id);
    if (id) fnref.id = 'fnref-' + id;
    else fnref.removeAttribute('id');
    if (anchor) anchor.setAttribute('href', id ? ('#fn-' + id) : '#');
    return id;
  };

  Editor.prototype.prepareFootnoteRefs = function (view) {
    if (!view) return;
    var refs = view.querySelectorAll('.mf-fnref');
    for (var i = 0; i < refs.length; i++) {
      refs[i].removeAttribute('contenteditable');
      this.ensureFootnoteAnchor(refs[i]);
    }
  };

  Editor.prototype.createFootnoteRefEl = function (initialId) {
    var cleanId = sanitizeFootnoteId(initialId);
    var sup = document.createElement('sup');
    sup.className = 'mf-fnref';
    sup.setAttribute('data-fn-id', cleanId);
    if (cleanId) sup.id = 'fnref-' + cleanId;
    var a = document.createElement('a');
    a.setAttribute('href', cleanId ? ('#fn-' + cleanId) : '#');
    a.setAttribute('draggable', 'false');
    a.setAttribute('title', '单击编辑脚注引用 · Ctrl+点击跳转到脚注');
    a.textContent = cleanId || '\u200b';
    sup.appendChild(a);
    return sup;
  };

  Editor.prototype.fnrefMarkerSpans = function (fnref) {
    if (!fnref) return { open: null, close: null };
    var view = fnref.closest('.mf-view');
    var mid = fnref.getAttribute('data-mf-inline-id');
    if (!view || !mid) return { open: null, close: null };
    return {
      open: view.querySelector('.mf-delimiter-open[data-mf-for="' + mid + '"]'),
      close: view.querySelector('.mf-delimiter-close[data-mf-for="' + mid + '"]')
    };
  };

  Editor.prototype.focusFootnoteRef = function (fnref, opts) {
    if (!fnref) return false;
    opts = opts || {};
    var view = fnref.closest('.mf-view');
    var anchor = this.ensureFootnoteAnchor(fnref);
    if (!anchor) return false;
    if (view) {
      try { view.focus({ preventScroll: true }); } catch (_) { view.focus(); }
    }
    var rawText = (anchor.textContent || '').replace(/\u200b/g, '');
    if (!anchor.firstChild || anchor.firstChild.nodeType !== 3) {
      anchor.textContent = rawText || '\u200b';
    }
    var txtNode = anchor.firstChild;
    var range = document.createRange();
    if (opts.selectAll && rawText) {
      range.selectNodeContents(anchor);
    } else if (!rawText) {
      range.setStart(txtNode, txtNode.nodeValue.length);
      range.collapse(true);
    } else if (opts.x != null && opts.y != null) {
      var aRect = anchor.getBoundingClientRect();
      if (opts.x <= aRect.left + 2) {
        range.setStart(txtNode, 0);
        range.collapse(true);
      } else if (opts.x >= aRect.right - 2) {
        range.setStart(txtNode, txtNode.nodeValue.length);
        range.collapse(true);
      } else {
        var hit = this.caretRangeAtPoint(opts.x, opts.y);
        if (hit && anchor.contains(hit.startContainer)) range = hit;
        else { range.setStart(txtNode, txtNode.nodeValue.length); range.collapse(true); }
      }
    } else if (opts.atStart) {
      range.setStart(txtNode, 0);
      range.collapse(true);
    } else {
      range.setStart(txtNode, txtNode.nodeValue.length);
      range.collapse(true);
    }
    var sel = global.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(range); }
    this.updateContext();
    return true;
  };

  Editor.prototype.exitFootnoteRef = function (fnref, after, stepPast) {
    if (!fnref || !fnref.parentNode) return false;
    var view = fnref.closest('.mf-view');
    var spans = this.fnrefMarkerSpans(fnref);
    var edgeNode = after !== false ? (spans.close || fnref) : (spans.open || fnref);
    var parent = edgeNode.parentNode;
    if (!parent) return false;
    this.syncRichHistoryCaret(view);
    var targetNode, offset;
    if (after !== false) {
      var next = edgeNode.nextSibling;
      while (next && next.nodeType === 3 && next.nodeValue === '') {
        var emptyNext = next;
        next = next.nextSibling;
        emptyNext.remove();
      }
      if (stepPast && next && next.nodeType === 3) {
        targetNode = next;
        offset = targetNode.nodeValue.charAt(0) === '\u200b'
          ? Math.min(targetNode.nodeValue.length, 2)
          : Math.min(1, targetNode.nodeValue.length);
      } else if (next && next.nodeType === 3 && next.nodeValue.charAt(0) === '\u200b') {
        targetNode = next;
        offset = 1;
      } else {
        targetNode = document.createTextNode('\u200b');
        parent.insertBefore(targetNode, next);
        offset = 1;
      }
    } else {
      var prev = edgeNode.previousSibling;
      while (prev && prev.nodeType === 3 && prev.nodeValue === '') {
        var emptyPrev = prev;
        prev = prev.previousSibling;
        emptyPrev.remove();
      }
      if (prev && prev.nodeType === 3) {
        targetNode = prev;
        var prevLen = targetNode.nodeValue.length;
        offset = stepPast ? Math.max(0, prevLen - 1) : prevLen;
      } else {
        targetNode = document.createTextNode('\u200b');
        parent.insertBefore(targetNode, edgeNode);
        offset = 0;
      }
    }
    if (view) {
      try { view.focus({ preventScroll: true }); } catch (_) { view.focus(); }
    }
    var range = document.createRange();
    range.setStart(targetNode, offset);
    range.collapse(true);
    var sel = global.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(range); }
    this.updateContext();
    this.markChanged();
    return true;
  };

  Editor.prototype.placeCaretInSpan = function (span, offset) {
    if (!span) return false;
    var r = document.createRange();
    if (span.firstChild && span.firstChild.nodeType === 3) {
      r.setStart(span.firstChild, Math.max(0, Math.min(offset, span.firstChild.nodeValue.length)));
    } else {
      r.setStart(span, 0);
    }
    r.collapse(true);
    var sel = global.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(r); }
    this.updateContext();
    return true;
  };

  Editor.prototype.unwrapFootnoteRef = function (fnref, caretOffset) {
    if (!fnref || !fnref.parentNode) return false;
    var view = fnref.closest('.mf-view');
    var spans = this.fnrefMarkerSpans(fnref);
    var openTxt = spans.open ? spans.open.textContent : (fnref.getAttribute('data-mf-open') || '');
    var closeTxt = spans.close ? spans.close.textContent : (fnref.getAttribute('data-mf-close') || '');
    var bodyTxt = (fnref.textContent || '').replace(/\u200b/g, '');
    if (spans.open) spans.open.remove();
    if (spans.close) spans.close.remove();
    var groups = this._inlineMarkerGroups || [];
    this._inlineMarkerGroups = groups.filter(function (g) { return g.owner !== fnref; });
    var combined = openTxt + bodyTxt + closeTxt;
    var sel = global.getSelection();
    if (!combined) {
      var prev = fnref.previousSibling;
      var next = fnref.nextSibling;
      fnref.remove();
      var r0 = document.createRange();
      if (prev && prev.nodeType === 3) {
        r0.setStart(prev, prev.nodeValue.length);
      } else if (next && next.nodeType === 3) {
        r0.setStart(next, 0);
      } else {
        var zw = document.createTextNode('\u200b');
        if (view && view.firstElementChild) view.firstElementChild.appendChild(zw);
        r0.setStart(zw, 0);
      }
      r0.collapse(true);
      if (sel) { sel.removeAllRanges(); sel.addRange(r0); }
    } else {
      var txtNode = document.createTextNode(combined);
      fnref.replaceWith(txtNode);
      var off = caretOffset == null ? combined.length : Math.max(0, Math.min(caretOffset, combined.length));
      var r1 = document.createRange();
      r1.setStart(txtNode, off);
      r1.collapse(true);
      if (sel) { sel.removeAllRanges(); sel.addRange(r1); }
    }
    this.markChanged();
    this.updateContext();
    return true;
  };

  Editor.prototype.handleFootnoteDelimiterKey = function (e, view, delimiter, fnref) {
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) return false;
    var role = delimiter.getAttribute('data-mf-role');
    var anchor = this.ensureFootnoteAnchor(fnref);
    var spans = this.fnrefMarkerSpans(fnref);
    var txt = (delimiter.textContent || '').replace(/\u200b/g, '');
    var rPos = document.createRange();
    rPos.selectNodeContents(delimiter);
    rPos.setEnd(sel.anchorNode, sel.anchorOffset);
    var pos = rPos.toString().replace(/\u200b/g, '').length;

    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      this.syncMarkerState();
      this.syncFootnoteRef(fnref, true);
      this.exitFootnoteRef(fnref, true);
      return true;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.syncMarkerState();
      this.syncFootnoteRef(fnref, true);
      this.exitFootnoteRef(fnref, !e.shiftKey);
      return true;
    }
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && sel.isCollapsed) {
      if (role === 'open') {
        if (e.key === 'ArrowRight') {
          if (pos + 1 >= txt.length) {
            e.preventDefault();
            this.focusFootnoteRef(fnref, { atStart: true });
            return true;
          }
          return false;
        }
        if (e.key === 'ArrowLeft') {
          if (pos === 0) {
            e.preventDefault();
            this.exitFootnoteRef(fnref, false, true);
            return true;
          }
          if (pos === 1 && delimiter.previousSibling && delimiter.previousSibling.nodeType === 3) {
            e.preventDefault();
            this.exitFootnoteRef(fnref, false, false);
            return true;
          }
          return false;
        }
        if (e.key === 'Backspace') {
          if (pos === 0) {
            e.preventDefault();
            var prevTxt = delimiter.previousSibling;
            if (prevTxt && prevTxt.nodeType === 3 && prevTxt.nodeValue.replace(/\u200b/g, '').length > 0) {
              prevTxt.nodeValue = prevTxt.nodeValue.slice(0, -1);
              var rp = document.createRange();
              rp.setStart(prevTxt, prevTxt.nodeValue.length);
              rp.collapse(true);
              sel.removeAllRanges(); sel.addRange(rp);
              this.markChanged();
              this.updateContext();
            } else {
              this.exitFootnoteRef(fnref, false, false);
            }
            return true;
          }
          if (txt.length <= 1) {
            e.preventDefault();
            delimiter.textContent = '';
            this.syncMarkerState();
            var bodyNow = (anchor.textContent || '').replace(/\u200b/g, '');
            if (!bodyNow) {
              this.unwrapFootnoteRef(fnref, 0);
            } else {
              this.focusFootnoteRef(fnref, { atStart: true });
              this.markChanged();
            }
            return true;
          }
          return false;
        }
        if (e.key === 'Delete' && pos >= txt.length) {
          e.preventDefault();
          var bodyDel = (anchor.textContent || '').replace(/\u200b/g, '');
          if (bodyDel.length > 0) {
            anchor.textContent = bodyDel.slice(1) || '\u200b';
            this.syncFootnoteRef(fnref);
            this.focusFootnoteRef(fnref, { atStart: true });
            this.markChanged();
          } else if (spans.close && spans.close.textContent.length > 0) {
            spans.close.textContent = spans.close.textContent.slice(1);
            this.syncMarkerState();
            this.markChanged();
          }
          return true;
        }
      } else if (role === 'close') {
        if (e.key === 'ArrowLeft') {
          if (pos <= 1) {
            e.preventDefault();
            this.focusFootnoteRef(fnref, { atEnd: true });
            return true;
          }
          return false;
        }
        if (e.key === 'ArrowRight') {
          if (pos >= txt.length) {
            e.preventDefault();
            this.exitFootnoteRef(fnref, true, true);
            return true;
          }
          return false;
        }
        if (e.key === 'Backspace') {
          if (pos === 0) {
            e.preventDefault();
            var bodyBs = (anchor.textContent || '').replace(/\u200b/g, '');
            if (bodyBs.length > 0) {
              anchor.textContent = bodyBs.slice(0, -1) || '\u200b';
              this.syncFootnoteRef(fnref);
              this.focusFootnoteRef(fnref, { atEnd: true });
              this.markChanged();
            } else if (spans.open && spans.open.textContent.length > 0) {
              spans.open.textContent = spans.open.textContent.slice(0, -1);
              this.syncMarkerState();
              this.placeCaretInSpan(spans.open, spans.open.textContent.length);
              this.markChanged();
            } else {
              this.unwrapFootnoteRef(fnref, 0);
            }
            return true;
          }
          if (txt.length <= 1) {
            e.preventDefault();
            delimiter.textContent = '';
            this.syncMarkerState();
            this.markChanged();
            this.focusFootnoteRef(fnref, { atEnd: true });
            return true;
          }
          return false;
        }
        if (e.key === 'Delete' && pos === 0 && txt.length <= 1) {
          e.preventDefault();
          delimiter.textContent = '';
          this.syncMarkerState();
          this.markChanged();
          this.focusFootnoteRef(fnref, { atEnd: true });
          return true;
        }
      }
    }
    return false;
  };

  Editor.prototype.handleFootnoteKey = function (e, view, fnref) {
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount) return false;
    var anchor = this.ensureFootnoteAnchor(fnref);
    var spans = this.fnrefMarkerSpans(fnref);
    var rawText = (anchor.textContent || '').replace(/\u200b/g, '');

    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      this.syncMarkerState();
      this.syncFootnoteRef(fnref, true);
      this.exitFootnoteRef(fnref, true);
      return true;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.syncMarkerState();
      this.syncFootnoteRef(fnref, true);
      this.exitFootnoteRef(fnref, !e.shiftKey);
      return true;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === ']') {
      var closeTxt = spans.close ? spans.close.textContent : '';
      if ((closeTxt === ']' || closeTxt === '') && sel.isCollapsed) {
        var rAfter = document.createRange();
        rAfter.selectNodeContents(anchor);
        rAfter.setStart(sel.anchorNode, sel.anchorOffset);
        if (!rAfter.toString().replace(/\u200b/g, '')) {
          e.preventDefault();
          if (closeTxt === '' && spans.close) spans.close.textContent = ']';
          this.syncMarkerState();
          this.syncFootnoteRef(fnref, true);
          this.exitFootnoteRef(fnref, true);
          return true;
        }
      }
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Backspace') {
      var rBefore = document.createRange();
      rBefore.selectNodeContents(anchor);
      rBefore.setEnd(sel.anchorNode, sel.anchorOffset);
      var beforeLen = rBefore.toString().replace(/\u200b/g, '').length;
      if (sel.isCollapsed && beforeLen === 0) {
        // Caret is at start of fnref body (right after open delimiter "[^") -> backspace into open delimiter
        e.preventDefault();
        if (spans.open && spans.open.textContent.length > 0) {
          spans.open.textContent = spans.open.textContent.slice(0, -1);
          this.syncMarkerState();
          if (!spans.open.textContent.length && !rawText) {
            this.unwrapFootnoteRef(fnref, 0);
            return true;
          }
          if (spans.open.textContent.length > 0) {
            this.placeCaretInSpan(spans.open, spans.open.textContent.length);
          } else {
            this.focusFootnoteRef(fnref, { atStart: true });
          }
          this.markChanged();
          return true;
        }
        // Open delimiter is already empty -> unwrap and backspace into preceding text if any
        var prevSib = (spans.open || fnref).previousSibling;
        if (prevSib && prevSib.nodeType === 3 && prevSib.nodeValue.replace(/\u200b/g, '').length > 0) {
          prevSib.nodeValue = prevSib.nodeValue.slice(0, -1);
        }
        this.unwrapFootnoteRef(fnref, 0);
        return true;
      }
      // Prevent Blink from destroying <sup><a> when deleting the final character of the footnote id
      var delLen = sel.isCollapsed ? 1 : sel.toString().replace(/\u200b/g, '').length;
      if (rawText.length > 0 && rawText.length <= delLen) {
        e.preventDefault();
        anchor.textContent = '\u200b';
        var re = document.createRange();
        re.setStart(anchor.firstChild, 1); re.collapse(true);
        sel.removeAllRanges(); sel.addRange(re);
        this.syncFootnoteRef(fnref);
        this.markChanged();
        return true;
      }
      return false;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Delete') {
      var rTail = document.createRange();
      rTail.selectNodeContents(anchor);
      rTail.setStart(sel.anchorNode, sel.anchorOffset);
      var tailLen = rTail.toString().replace(/\u200b/g, '').length;
      if (sel.isCollapsed && tailLen === 0) {
        if (spans.close && spans.close.textContent.length > 0) {
          e.preventDefault();
          spans.close.textContent = spans.close.textContent.slice(1);
          this.syncMarkerState();
          this.markChanged();
          return true;
        }
        return false;
      }
      var delLen2 = sel.isCollapsed ? 1 : sel.toString().replace(/\u200b/g, '').length;
      if (rawText.length > 0 && rawText.length <= delLen2) {
        e.preventDefault();
        anchor.textContent = '\u200b';
        var rd = document.createRange();
        rd.setStart(anchor.firstChild, 1); rd.collapse(true);
        sel.removeAllRanges(); sel.addRange(rd);
        this.syncFootnoteRef(fnref);
        this.markChanged();
        return true;
      }
      return false;
    }
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowLeft' && sel.isCollapsed) {
      var rL = document.createRange();
      rL.selectNodeContents(anchor);
      rL.setEnd(sel.anchorNode, sel.anchorOffset);
      if (rL.toString().replace(/\u200b/g, '').length === 0) {
        e.preventDefault();
        if (spans.open && spans.open.textContent.length > 1) {
          this.placeCaretInSpan(spans.open, spans.open.textContent.length - 1);
        } else if (spans.open && spans.open.textContent.length === 1) {
          if (spans.open.previousSibling && spans.open.previousSibling.nodeType === 3) {
            this.exitFootnoteRef(fnref, false, false);
          } else {
            this.placeCaretInSpan(spans.open, 0);
          }
        } else {
          this.exitFootnoteRef(fnref, false, true);
        }
        return true;
      }
    }
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowRight' && sel.isCollapsed) {
      var rR = document.createRange();
      rR.selectNodeContents(anchor);
      rR.setStart(sel.anchorNode, sel.anchorOffset);
      if (rR.toString().replace(/\u200b/g, '').length === 0) {
        e.preventDefault();
        if (spans.close && spans.close.textContent.length > 0) {
          this.placeCaretInSpan(spans.close, spans.close.textContent.length);
        } else {
          this.syncMarkerState();
          this.syncFootnoteRef(fnref, true);
          this.exitFootnoteRef(fnref, true, true);
        }
        return true;
      }
    }
    return false;
  };

  /* ====================================================================== *
   * Interactive Table Toolbar & Cell Operations
   * ====================================================================== */
  function tableToolsMarkup(dims) {
    return (
      '<span class="mf-tbl-dim">' + dims + '</span>' +
      '<span class="mf-tbl-sep"></span>' +
      '<button type="button" class="mf-tbl-btn" data-tbl-act="alignLeft" title="左对齐">居左</button>' +
      '<button type="button" class="mf-tbl-btn" data-tbl-act="alignCenter" title="居中对齐">居中</button>' +
      '<button type="button" class="mf-tbl-btn" data-tbl-act="alignRight" title="右对齐">居右</button>' +
      '<span class="mf-tbl-sep"></span>' +
      '<button type="button" class="mf-tbl-btn" data-tbl-act="rowAbove" title="在上方插入行">+上行</button>' +
      '<button type="button" class="mf-tbl-btn" data-tbl-act="rowBelow" title="在下方插入行 (Ctrl+Enter)">+下行</button>' +
      '<button type="button" class="mf-tbl-btn" data-tbl-act="colLeft" title="在左侧插入列">+左列</button>' +
      '<button type="button" class="mf-tbl-btn" data-tbl-act="colRight" title="在右侧插入列">+右列</button>' +
      '<span class="mf-tbl-sep"></span>' +
      '<button type="button" class="mf-tbl-btn danger" data-tbl-act="rowDel" title="删除当前行">删行</button>' +
      '<button type="button" class="mf-tbl-btn danger" data-tbl-act="colDel" title="删除当前列">删列</button>'
    );
  }

  Editor.prototype.prepareTableTools = function (view) {
    var wraps = view.querySelectorAll('.mf-table-wrap');
    for (var i = 0; i < wraps.length; i++) {
      var wrap = wraps[i];
      if (!wrap.querySelector(':scope > .mf-table-tools')) {
        var bar = document.createElement('div');
        bar.className = 'mf-table-tools';
        bar.contentEditable = 'false';
        var tbl = wrap.querySelector('table');
        var dims = tbl ? (tbl.rows.length + ' × ' + (tbl.rows[0] ? tbl.rows[0].cells.length : 0)) : '';
        bar.innerHTML = tableToolsMarkup(dims);
        wrap.insertBefore(bar, wrap.firstChild);
      }
      this.syncTableToolState(wrap);
    }
    this.updateFloatingTableTools();
  };

  Editor.prototype.syncTableToolState = function (wrap) {
    if (!wrap) return;
    var tbl = wrap.querySelector('table');
    if (!tbl || !tbl.rows.length) return;
    var dims = tbl.rows.length + ' × ' + (tbl.rows[0] ? tbl.rows[0].cells.length : 0);
    var cell = this._activeCell && tbl.contains(this._activeCell) ? this._activeCell : tbl.rows[0].cells[0];
    var align = '';
    if (cell) {
      align = cell.style.textAlign || (tbl.rows[0].cells[cell.cellIndex] && tbl.rows[0].cells[cell.cellIndex].style.textAlign) || '';
    }
    var bars = [];
    var inlineBar = wrap.querySelector(':scope > .mf-table-tools');
    if (inlineBar) bars.push(inlineBar);
    if (this._floatingTableBar && this._floatingTableWrap === wrap) bars.push(this._floatingTableBar);
    for (var i = 0; i < bars.length; i++) {
      var b = bars[i];
      var dimEl = b.querySelector('.mf-tbl-dim');
      if (dimEl) dimEl.textContent = dims;
      var btns = b.querySelectorAll('[data-tbl-act^="align"]');
      for (var j = 0; j < btns.length; j++) {
        var act = btns[j].getAttribute('data-tbl-act');
        var match = (act === 'alignLeft' && align === 'left') || (act === 'alignCenter' && align === 'center') || (act === 'alignRight' && align === 'right');
        btns[j].classList.toggle('active', match);
        btns[j].setAttribute('aria-pressed', match ? 'true' : 'false');
      }
    }
  };

  Editor.prototype.hideFloatingTableTools = function () {
    if (this._tableToolsRaf) { cancelAnimationFrame(this._tableToolsRaf); this._tableToolsRaf = 0; }
    if (this._floatingTableWrap) {
      var prevInline = this._floatingTableWrap.querySelector(':scope > .mf-table-tools');
      if (prevInline) prevInline.classList.remove('mf-table-tools-ghost');
      this._floatingTableWrap = null;
    }
    if (this._floatingTableBar) {
      this._floatingTableBar.classList.add('hidden');
    }
  };

  Editor.prototype.scheduleFloatingTableTools = function () {
    if (this._tableToolsRaf) return;
    var self = this;
    this._tableToolsRaf = requestAnimationFrame(function () {
      self._tableToolsRaf = 0;
      self.updateFloatingTableTools();
    });
  };

  Editor.prototype.updateFloatingTableTools = function () {
    if (this._tableToolsRaf) { cancelAnimationFrame(this._tableToolsRaf); this._tableToolsRaf = 0; }
    if (!this._floatingTableBar) this._floatingTableBar = document.getElementById('table-tools-float');
    var floatBar = this._floatingTableBar;
    if (!floatBar) return;
    if (this.editing < 0 || !this.rich || this.app.mode === 'source') {
      this.hideFloatingTableTools();
      return;
    }
    var view = this.activeView();
    if (!view) { this.hideFloatingTableTools(); return; }
    var wrap = (this._activeCell && view.contains(this._activeCell)) ? this._activeCell.closest('.mf-table-wrap') : null;
    if (!wrap) wrap = view.querySelector('.mf-table-wrap');
    var inlineBar = wrap && wrap.querySelector(':scope > .mf-table-tools');
    if (!wrap || !inlineBar) { this.hideFloatingTableTools(); return; }

    var editorWrap = document.getElementById('editor-wrap');
    var scroller = this.app.dom && this.app.dom.scroller;
    if (!editorWrap || !scroller) { this.hideFloatingTableTools(); return; }

    var edRect = editorWrap.getBoundingClientRect();
    var scRect = scroller.getBoundingClientRect();
    var wrapRect = wrap.getBoundingClientRect();
    var barRect = inlineBar.getBoundingClientRect();

    // Float inside the top inner edge of the visible editor viewport only when
    // the table's top toolbar has actually scrolled above the viewport while the table remains visible.
    var shouldFloat = barRect.top < scRect.top - 1 && wrapRect.bottom > scRect.top + 36 && wrapRect.top < scRect.bottom;
    if (!shouldFloat) {
      this.hideFloatingTableTools();
      return;
    }

    if (this._floatingTableWrap && this._floatingTableWrap !== wrap) {
      var oldInline = this._floatingTableWrap.querySelector(':scope > .mf-table-tools');
      if (oldInline) oldInline.classList.remove('mf-table-tools-ghost');
    }
    if (this._floatingTableWrap !== wrap || !floatBar.firstElementChild) {
      var tbl = wrap.querySelector('table');
      var dims = tbl ? (tbl.rows.length + ' × ' + (tbl.rows[0] ? tbl.rows[0].cells.length : 0)) : '';
      floatBar.innerHTML = tableToolsMarkup(dims);
    }
    this._floatingTableWrap = wrap;
    inlineBar.classList.add('mf-table-tools-ghost');
    floatBar.classList.remove('hidden');
    this.syncTableToolState(wrap);

    var left = Math.max(8, Math.round(wrapRect.left - edRect.left));
    var rightLimit = Math.max(208, Math.round(edRect.width - 18));
    var right = Math.min(Math.round(wrapRect.right - edRect.left), rightLimit);
    var width = Math.max(200, right - left);
    if (left + width > rightLimit) left = Math.max(8, rightLimit - width);
    var barH = floatBar.offsetHeight || barRect.height || 31;
    var top = Math.min(6, Math.round(wrapRect.bottom - edRect.top - barH - 4));
    floatBar.style.left = left + 'px';
    floatBar.style.width = width + 'px';
    floatBar.style.top = top + 'px';
  };

  Editor.prototype.removeTableTools = function (view) {
    this.hideFloatingTableTools();
    if (!view) return;
    var bars = view.querySelectorAll('.mf-table-tools');
    for (var i = 0; i < bars.length; i++) bars[i].remove();
  };

  Editor.prototype.focusCell = function (cell, atStart) {
    if (!cell) return;
    this._activeCell = cell;
    var r = document.createRange();
    if (!cell.childNodes.length) cell.appendChild(document.createTextNode('\u200b'));
    r.selectNodeContents(cell);
    r.collapse(!!atStart);
    var s = global.getSelection();
    s.removeAllRanges(); s.addRange(r);
    var wrap = cell.closest && cell.closest('.mf-table-wrap');
    if (wrap) this.syncTableToolState(wrap);
  };

  Editor.prototype.handleTableAction = function (act, wrap) {
    if (!wrap) return;
    var tbl = wrap.querySelector('table');
    if (!tbl || !tbl.rows.length) return;
    var cell = this._activeCell && tbl.contains(this._activeCell) ? this._activeCell : tbl.rows[0].cells[0];
    if (!cell) return;
    this.syncRichHistoryCaret(wrap.closest('.mf-view'));
    var row = cell.parentElement;
    var rIdx = row.rowIndex;
    var cIdx = cell.cellIndex;
    var colCount = tbl.rows[0].cells.length;
    var tbody = tbl.tBodies[0] || tbl.appendChild(document.createElement('tbody'));

    function makeCell(tag, align) {
      var td = document.createElement(tag);
      if (align) td.style.textAlign = align;
      td.innerHTML = '';
      return td;
    }

    if (act === 'alignLeft' || act === 'alignCenter' || act === 'alignRight') {
      var align = act === 'alignLeft' ? 'left' : act === 'alignCenter' ? 'center' : 'right';
      for (var r = 0; r < tbl.rows.length; r++) {
        if (tbl.rows[r].cells[cIdx]) tbl.rows[r].cells[cIdx].style.textAlign = align;
      }
      this.focusCell(cell, false);
    } else if (act === 'rowBelow' || act === 'rowAbove') {
      var newTr = document.createElement('tr');
      for (var c = 0; c < colCount; c++) {
        var colAlign = tbl.rows[0].cells[c] ? tbl.rows[0].cells[c].style.textAlign : '';
        newTr.appendChild(makeCell('td', colAlign));
      }
      if (rIdx === 0 && act === 'rowAbove') {
        tbody.insertBefore(newTr, tbody.firstChild);
      } else if (rIdx === 0 && act === 'rowBelow') {
        tbody.insertBefore(newTr, tbody.firstChild);
      } else if (act === 'rowAbove') {
        row.parentNode.insertBefore(newTr, row);
      } else {
        row.parentNode.insertBefore(newTr, row.nextSibling);
      }
      this.focusCell(newTr.cells[Math.min(cIdx, newTr.cells.length - 1)], true);
    } else if (act === 'rowDel') {
      if (rIdx === 0) {
        if (tbody.rows.length > 0) {
          var promote = tbody.rows[0];
          for (var p = 0; p < colCount; p++) {
            tbl.rows[0].cells[p].innerHTML = promote.cells[p] ? promote.cells[p].innerHTML : '';
          }
          promote.remove();
          this.focusCell(tbl.rows[0].cells[cIdx], false);
        } else return;
      } else {
        var nextFocusRow = row.nextElementSibling || row.previousElementSibling || tbl.rows[0];
        row.remove();
        if (!tbody.rows.length) {
          var blankTr = document.createElement('tr');
          for (var b = 0; b < colCount; b++) blankTr.appendChild(makeCell('td', tbl.rows[0].cells[b].style.textAlign));
          tbody.appendChild(blankTr);
          nextFocusRow = blankTr;
        }
        this.focusCell(nextFocusRow.cells[Math.min(cIdx, nextFocusRow.cells.length - 1)], false);
      }
    } else if (act === 'colLeft' || act === 'colRight') {
      var insertPos = act === 'colLeft' ? cIdx : cIdx + 1;
      for (var rr = 0; rr < tbl.rows.length; rr++) {
        var tr = tbl.rows[rr];
        var tag = rr === 0 ? 'th' : 'td';
        var nc = makeCell(tag, '');
        if (rr === 0) nc.textContent = '新列';
        tr.insertBefore(nc, tr.cells[insertPos] || null);
      }
      this.focusCell(tbl.rows[rIdx].cells[insertPos], false);
    } else if (act === 'colDel') {
      if (colCount <= 1) {
        var bIdx = this.editing;
        this.commit(false);
        this.app.applyEdit(bIdx, '');
        return;
      }
      for (var rd = 0; rd < tbl.rows.length; rd++) {
        if (tbl.rows[rd].cells[cIdx]) tbl.rows[rd].cells[cIdx].remove();
      }
      var targetCol = Math.max(0, Math.min(cIdx, tbl.rows[rIdx].cells.length - 1));
      this.focusCell(tbl.rows[rIdx].cells[targetCol], false);
    }

    this.syncTableToolState(wrap);
    this.markChanged();
    this.updateFloatingTableTools();
    var selfTbl = this;
    requestAnimationFrame(function () { selfTbl.updateFloatingTableTools(); });
  };

  /* ====================================================================== *
   * Code Block & Math / Mermaid Interactive Widgets (Typora-style)
   * ====================================================================== */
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

  function parseCodeRaw(raw) {
    var cleanRaw = rawBody(raw);
    var lines = cleanRaw.split('\n');
    var first = lines[0] || '';
    var m = /^( {0,3})(`{3,}|~{3,})[ \t]*(.*)$/.exec(first);
    if (!m) {
      return { fenced: false, indent: '', fence: '```', info: '', body: lines.map(function (l) { return MF.dedent(l, 4); }).join('\n') };
    }
    var fence = m[2];
    var closeRe = new RegExp('^ {0,3}' + (fence.charAt(0) === '~' ? '~' : '`') + '{' + fence.length + ',}[ \\t]*$');
    var end = lines.length;
    if (end > 1 && closeRe.test(lines[end - 1])) end--;
    return {
      fenced: true,
      indent: m[1],
      fence: fence,
      info: m[3].trim(),
      body: lines.slice(1, end).join('\n')
    };
  }

  function buildCodeRaw(parsed, body, info) {
    var lang = (info || '').trim();
    var content = String(body || '');
    var runs = content.match(/`+/g) || [];
    var maxTicks = 2;
    for (var i = 0; i < runs.length; i++) if (runs[i].length > maxTicks) maxTicks = runs[i].length;
    var fence = parsed && parsed.fence && parsed.fence.charAt(0) === '~' ? parsed.fence : new Array(maxTicks + 2).join('`');
    return (parsed && parsed.indent || '') + fence + (lang ? lang : '') + '\n' + content + '\n' + (parsed && parsed.indent || '') + fence;
  }

  Editor.prototype.mountCodeWidget = function (el, b, raw, opts) {
    var parsed = parseCodeRaw(raw);
    var isMermaid = (parsed.info.split(/\s+/)[0] || '').toLowerCase() === 'mermaid' || b.lang === 'mermaid';
    el.classList.toggle('mf-mermaid-editing', isMermaid);
    el.classList.add('mf-code-widget-editing');

    var box = el.querySelector('.mf-code-editor');
    if (!box) {
      box = document.createElement('div');
      box.className = 'mf-code-editor';
      box.innerHTML =
        '<div class="mf-code-ed-bar">' +
          '<span class="mf-code-ed-badge">代码块</span>' +
          '<div class="mf-code-ed-actions">' +
            '<input type="text" class="mf-lang-input" list="mf-lang-datalist" placeholder="选择语言…" spellcheck="false" aria-label="代码语言">' +
            '<button type="button" class="mf-copy" data-copy="1">复制</button>' +
          '</div>' +
        '</div>' +
        '<div class="mf-code-ed-stage">' +
          '<div class="mf-code-gutter" aria-hidden="true"></div>' +
          '<div class="mf-code-canvas">' +
            '<pre class="mf-code-mirror cm-s-inner" aria-hidden="true"><code></code></pre>' +
            '<textarea class="mf-code-area" spellcheck="false" wrap="soft" aria-label="代码内容"></textarea>' +
          '</div>' +
        '</div>';
      el.appendChild(box);
    }
    box._parsed = parsed;
    var langInput = box.querySelector('.mf-lang-input');
    var area = box.querySelector('.mf-code-area');
    langInput.value = parsed.info;
    area.value = parsed.body;
    this.refreshCodeMirror(box);
    if (opts && opts.focus !== false) {
      try { area.focus({ preventScroll: true }); } catch (e) { area.focus(); }
      var c = opts && opts.atStart ? 0 : area.value.length;
      try { area.setSelectionRange(c, c); } catch (e2) {}
    }
  };

  Editor.prototype.refreshCodeMirror = function (box) {
    var area = box.querySelector('.mf-code-area');
    var lang = (box.querySelector('.mf-lang-input').value || '').trim().split(/\s+/)[0].toLowerCase();
    var mirror = box.querySelector('.mf-code-mirror code');
    var gutter = box.querySelector('.mf-code-gutter');
    var val = area.value;
    // Trailing newline ensures mirror matches textarea height when ending with \n
    mirror.innerHTML = MF.highlight(val, lang) + (/\n$/.test(val) || !val ? '\n' : '');
    var lineCount = Math.max(1, val.split('\n').length);
    var nums = [];
    for (var i = 1; i <= Math.min(lineCount, 5000); i++) nums.push(i);
    gutter.textContent = nums.join('\n');
    area.style.height = 'auto';
    var h = Math.max(44, area.scrollHeight);
    area.style.height = h + 'px';
  };

  Editor.prototype.onCodeWidgetInput = function (target) {
    var el = target.closest('.mf-block');
    var app = this.app;
    var idx = this.editing;
    var block = app.blocks[idx];
    if (!el || !block || app.virt.nodes.get(idx) !== el) return;
    var box = el.querySelector('.mf-code-editor');
    var ta = el.querySelector('.mf-src');
    if (!box || !ta) return;
    var area = box.querySelector('.mf-code-area');
    var langInput = box.querySelector('.mf-lang-input');
    this.refreshCodeMirror(box);
    var initial = this._rawHistoryStart;
    ta.value = initial && area.value === initial.value && langInput.value === initial.language
      ? initial.source : buildCodeRaw(box._parsed, area.value, langInput.value);
    var lang = (langInput.value || '').trim().split(/\s+/)[0].toLowerCase();
    var isMermaid = lang === 'mermaid';
    el.classList.toggle('mf-mermaid-editing', isMermaid);
    clearTimeout(this._mermaidTimer);
    var request = ++this._mermaidRequest;
    if (isMermaid) {
      var self = this;
      var docId = app._docId, blocks = app.blocks, blockId = block.id;
      var session = this._editSession, body = area.value;
      function isCurrent() {
        return app._docId === docId && app.blocks === blocks && self.editing === idx &&
          self._editSession === session && self._mermaidRequest === request &&
          app.blocks[idx] && app.blocks[idx].id === blockId && app.virt.nodes.get(idx) === el;
      }
      this._mermaidTimer = setTimeout(function () {
        if (!isCurrent()) return;
        var view = el.querySelector('.mf-view');
        if (view && global.mermaid) {
          if (!view.querySelector('.mf-mermaid')) view.innerHTML = '<div class="mf-mermaid" lang="mermaid"></div>';
          var mBox = view.querySelector('.mf-mermaid');
          var rid = 'mmd-live-' + (++app._mermaidSeq);
          Promise.resolve().then(function () { return global.mermaid.render(rid, body); }).then(function (r) {
            if (!isCurrent() || !el.contains(mBox)) return;
            mBox.innerHTML = r.svg;
            app.virt.invalidate(idx);
          }).catch(function () {});
        }
      }, 220);
    }
    this.markChanged();
  };

  Editor.prototype.mountMathWidget = function (el, _b, raw, opts) {
    el.classList.add('mf-math-widget-editing');
    var body = rawBody(raw).replace(/^\s*\$\$\n?/, '').replace(/\n?\$\$\s*$/, '');
    var box = el.querySelector('.mf-math-editor');
    if (!box) {
      box = document.createElement('div');
      box.className = 'mf-math-editor';
      box.innerHTML =
        '<div class="mf-math-ed-head"><span>$$ 数学公式块 (LaTeX)</span><span class="mf-math-ed-hint">Ctrl+Enter 完成 · Esc 取消</span></div>' +
        '<textarea class="mf-math-area" spellcheck="false" wrap="soft" placeholder="输入 LaTeX 公式，如 \\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}"></textarea>';
      el.insertBefore(box, el.firstChild);
    }
    var area = box.querySelector('.mf-math-area');
    area.value = body;
    this.autoGrow(area);
    this.refreshMathPreview(el, body);
    if (opts && opts.focus !== false) {
      try { area.focus({ preventScroll: true }); } catch (e) { area.focus(); }
      var c = opts && opts.atStart ? 0 : area.value.length;
      try { area.setSelectionRange(c, c); } catch (e2) {}
    }
  };

  Editor.prototype.refreshMathPreview = function (el, tex) {
    var view = el.querySelector('.mf-view');
    if (!view) return;
    var trimmed = String(tex || '').trim();
    if (global.katex && this.app.settings.math !== false) {
      try {
        view.innerHTML = '<div class="mf-math-block" data-mf-tex="' + MF.escapeHtml(trimmed) + '">' +
          global.katex.renderToString(trimmed || '\\;', { throwOnError: false, displayMode: true }) + '</div>';
        return;
      } catch (e) {}
    }
    view.innerHTML = '<div class="mf-math-block mf-math-raw">' + MF.escapeHtml(trimmed) + '</div>';
  };

  Editor.prototype.onMathWidgetInput = function (area) {
    var el = area.closest('.mf-block');
    if (!el) return;
    this.autoGrow(area);
    var ta = el.querySelector('.mf-src');
    var initial = this._rawHistoryStart;
    if (ta) ta.value = initial && area.value === initial.value ? initial.source : '$$\n' + area.value + '\n$$';
    this.refreshMathPreview(el, area.value);
    this.markChanged();
  };

  Editor.prototype.onRawSrcInput = function (ta) {
    this.autoGrow(ta);
    var el = ta.closest('.mf-block');
    if (el) {
      var codeBox = el.querySelector('.mf-code-editor');
      if (codeBox) {
        clearTimeout(this._mermaidTimer);
        this._mermaidRequest++;
        var parsed = parseCodeRaw(ta.value);
        codeBox._parsed = parsed;
        codeBox.querySelector('.mf-lang-input').value = parsed.info;
        codeBox.querySelector('.mf-code-area').value = parsed.body;
        this.refreshCodeMirror(codeBox);
      }
      var mathBox = el.querySelector('.mf-math-editor');
      if (mathBox) {
        var mBody = ta.value.replace(/^\s*\$\$\n?/, '').replace(/\n?\$\$\s*$/, '');
        mathBox.querySelector('.mf-math-area').value = mBody;
        this.refreshMathPreview(el, mBody);
      }
    }
    var i = this.blockIndexFrom(ta);
    if (i >= 0) {
      if (i !== this.editing) this.app.virt.invalidate(i);
      this.markChanged();
    }
  };

  /* ====================================================================== *
   * Enter & Commit Block Lifecycle
   * ====================================================================== */
  Editor.prototype.enter = function (idx, opts) {
    this.clearDocSelection(false);
    opts = opts || {};
    if (idx === this.editing) {
      if (opts.range && this.rich) {
        var current = this.app.virt.nodes.get(idx);
        var currentView = current && current.querySelector('.mf-view');
        if (currentView) this.restoreRange(currentView, opts.range);
      }
      return;
    }
    var app = this.app;
    var range = opts.range || this.currentRange();
    var targetId = app.blocks[idx] ? app.blocks[idx].id : null;
    var currentEl = app.virt.nodes.get(this.editing);
    var focused = document.activeElement;
    if (!this.commit(false)) {
      var draft = currentEl && (currentEl.contains(focused) ? focused :
        (this.rich ? currentEl.querySelector('.mf-view') : this.rawHistoryInput(currentEl)));
      if (draft) draft.focus({ preventScroll: true });
      return;
    }
    if (targetId !== null && app.indexOfId) idx = app.indexOfId(targetId);
    var el = app.virt.nodes.get(idx);
    var b = app.blocks[idx];
    if (!el || !b) return;

    this.editing = idx;
    this._editSession++;
    this.lastIndex = idx;
    this.changed = false;
    this.dirtyBefore = app.dirty;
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
      var raw = MF.blockRaw(app.li, b);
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

      if (app.mode !== 'source' && b.type === 'code') {
        this.mountCodeWidget(el, b, raw, opts);
      } else if (app.mode !== 'source' && b.type === 'math') {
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
    app.virt.invalidate(idx);
    app.updateChrome();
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
  function richHistoryChildren(parent) {
    var children = [];
    for (var node = parent.firstChild, i = 0; node; node = node.nextSibling, i++) {
      if (node.nodeType === 1 && node.matches(RICH_HISTORY_SKIP)) continue;
      var child = children[children.length - 1];
      if (node.nodeType === 3) {
        if (!child || !child.text) {
          child = { node: node, start: i, end: i + 1, text: [], length: 0 };
          children.push(child);
        }
        child.text.push({ node: node, index: i, start: child.length });
        child.end = i + 1;
        child.length += visibleTextLength(node.nodeValue);
      } else {
        children.push({ node: node, start: i, end: i + 1 });
      }
    }
    return children.filter(function (child) { return !child.text || child.length > 0; });
  }

  function richHistoryPath(view, node) {
    var path = [];
    while (node !== view) {
      var parent = node && node.parentNode;
      if (!parent) return null;
      var index = richHistoryChildren(parent).findIndex(function (child) { return child.node === node; });
      if (index < 0) return null;
      path.unshift(index);
      node = parent;
    }
    return path;
  }

  function richHistoryNode(view, path) {
    var node = view;
    for (var i = 0; path && i < path.length && node; i++) {
      var child = richHistoryChildren(node)[path[i]];
      node = child && child.node;
    }
    return path && node;
  }

  Editor.prototype.captureRichHtml = function (view) {
    var clone = view.cloneNode(true);
    clone.querySelectorAll(RICH_HISTORY_SKIP).forEach(function (el) { el.remove(); });
    var structure = [], indices = new Map([[clone, -1]]);
    clone.querySelectorAll('*').forEach(function (el, i) {
      el.removeAttribute('data-mf-inline-id');
      el.removeAttribute('contenteditable');
      el.classList.remove('mf-has-markers', 'mf-inline-context');
      if (!el.classList.length) el.removeAttribute('class');
      if (isPairedInlineOwner(el) || el.classList.contains('mf-fnref')) {
        var defaults = inlineDefaultDelimiters(el);
        if (el.getAttribute('data-mf-open') === defaults.open) el.removeAttribute('data-mf-open');
        if (el.getAttribute('data-mf-close') === defaults.close) el.removeAttribute('data-mf-close');
      }
      if (el.matches('input.mf-task')) el.toggleAttribute('checked', el.checked);
      // Quote markers carry the serializer's per-paragraph depth, including
      // edited markers and empty lines. Only their editability is transient.
      structure.push(indices.get(el.parentNode) + ':' + el.tagName);
      indices.set(el, i);
    });
    var walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue.indexOf('\u200b') >= 0) node.nodeValue = node.nodeValue.replace(/\u200b/g, '');
    }
    return { html: clone.innerHTML, structure: structure.join(','), text: clone.textContent };
  };

  Editor.prototype.captureRichCaret = function (view) {
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount || !view.contains(sel.anchorNode) || !view.contains(sel.focusNode)) return null;
    var self = this;
    function point(node, offset) {
      var charOffset = self.charOffsetAtPoint(view, node, offset);
      var isText = node.nodeType === 3;
      var parent = isText ? node.parentNode : node;
      var path = richHistoryPath(view, parent);
      if (!path) return { charOffset: charOffset };
      var liveOffset = isText ? Array.prototype.indexOf.call(parent.childNodes, node) : offset;
      var children = richHistoryChildren(parent);
      var i = 0;
      for (; i < children.length; i++) {
        var child = children[i];
        if (child.text && (isText ? liveOffset >= child.start && liveOffset < child.end :
          liveOffset > child.start && liveOffset < child.end)) {
          var textOffset = 0;
          for (var j = 0; j < child.text.length; j++) {
            var part = child.text[j];
            if (part.index >= liveOffset) {
              if (part.node === node) textOffset += visibleTextLength(node.nodeValue.slice(0, offset));
              break;
            }
            textOffset += visibleTextLength(part.node.nodeValue);
          }
          return { path: path, child: i, offset: textOffset, charOffset: charOffset };
        }
        if (child.start >= liveOffset) break;
      }
      return { path: path, offset: i, charOffset: charOffset,
        placeholder: isText && !visibleTextLength(node.nodeValue) && node.nodeValue.length > 0 };
    }
    var anchor = point(sel.anchorNode, sel.anchorOffset);
    var focus = sel.isCollapsed ? anchor : point(sel.focusNode, sel.focusOffset);
    var el = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    var delimiter = el && el.closest('.mf-delimiter');
    if (delimiter && delimiter.contains(sel.focusNode)) {
      var id = delimiter.getAttribute('data-mf-for');
      var owner = id && view.querySelector('[data-mf-inline-id="' + id + '"]');
      var ownerPath = owner && richHistoryPath(view, owner);
      if (ownerPath) {
        var range = document.createRange();
        range.selectNodeContents(delimiter);
        range.setEnd(sel.anchorNode, sel.anchorOffset);
        var offset = cleanDelimiterVal(range.toString()).length;
        range.setEnd(sel.focusNode, sel.focusOffset);
        return { kind: 'delimiter', ownerPath: ownerPath, role: delimiter.getAttribute('data-mf-role'),
          offset: offset, focusOffset: cleanDelimiterVal(range.toString()).length, anchor: anchor, focus: focus };
      }
    }
    return { kind: 'range', anchor: anchor, focus: focus };
  };

  Editor.prototype.restoreRichCaret = function (view, caret) {
    if (!caret) { this.placeCaret(view, false); return; }
    var sel = global.getSelection();
    if (caret.kind === 'delimiter') {
      var owner = richHistoryNode(view, caret.ownerPath);
      if (owner && owner.nodeType === 1) {
        this.placeCaretInInlineOwner(owner, true);
        var group = this.inlineMarkerGroupFor(owner);
        var span = group && group.spans[caret.role];
        if (this.placeCaretInSpan(span, caret.offset)) {
          if (span.firstChild && caret.focusOffset !== caret.offset) {
            var max = span.firstChild.nodeValue.length;
            restoreSelectionPoints(sel, span.firstChild, Math.min(caret.offset, max),
              span.firstChild, Math.min(caret.focusOffset, max));
          }
          return;
        }
      }
    }
    var self = this;
    function resolve(point) {
      var parent = richHistoryNode(view, point.path);
      if (parent) {
        var children = richHistoryChildren(parent);
        if (point.child === undefined && point.offset <= children.length) {
          var offset = point.offset < children.length ? children[point.offset].start : parent.childNodes.length;
          if (point.placeholder && caret.anchor === caret.focus) {
            var placeholder = document.createTextNode('\u200b');
            parent.insertBefore(placeholder, parent.childNodes[offset] || null);
            return { node: placeholder, offset: 1 };
          }
          return { node: parent, offset: offset };
        }
        var child = children[point.child];
        if (child && child.text && point.offset <= child.length) {
          for (var i = 0; i < child.text.length; i++) {
            var part = child.text[i], value = part.node.nodeValue;
            var remaining = point.offset - part.start;
            if (remaining > visibleTextLength(value)) continue;
            var textOffset = 0;
            while (remaining > 0 && textOffset < value.length) {
              if (value.charAt(textOffset++) !== '\u200b') remaining--;
            }
            return { node: part.node, offset: textOffset };
          }
        }
      }
      return self.pointAtCharOffset(view, point.charOffset);
    }
    var anchor = resolve(caret.anchor);
    var focus = caret.anchor === caret.focus ? anchor : resolve(caret.focus);
    restoreSelectionPoints(sel, anchor.node, anchor.offset, focus.node, focus.offset);
  };

  Editor.prototype.captureRichSnapshot = function (view) {
    var snapshot = this.captureRichHtml(view);
    snapshot.caret = this.captureRichCaret(view);
    return snapshot;
  };

  function sameIntArray(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function sameRichPoint(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.child === b.child && a.offset === b.offset && a.charOffset === b.charOffset &&
      !!a.placeholder === !!b.placeholder && sameIntArray(a.path, b.path);
  }

  function sameRichCaret(a, b) {
    if (a === b) return true;
    if (!a || !b || a.kind !== b.kind) return false;
    if (a.kind === 'delimiter') {
      return a.role === b.role && a.offset === b.offset && a.focusOffset === b.focusOffset &&
        sameIntArray(a.ownerPath, b.ownerPath) && sameRichPoint(a.anchor, b.anchor) && sameRichPoint(a.focus, b.focus);
    }
    return sameRichPoint(a.anchor, b.anchor) && sameRichPoint(a.focus, b.focus);
  }

  Editor.prototype.syncRichHistoryCaret = function (view) {
    var hist = this._richHistory;
    if (!view || !hist || hist.idx !== this.editing || this._applyingRichHistory || this.composing) return;
    var entry = hist.entries[hist.pos];
    var liveHtml = view.innerHTML;
    if (hist.syncedLiveHtml !== liveHtml) {
      if (this.captureRichHtml(view).html !== entry.html) return;
      hist.syncedLiveHtml = liveHtml;
    }
    var caret = this.captureRichCaret(view);
    if (!caret) return;
    if (hist.lastKind && !sameRichCaret(entry.caret, caret)) hist.lastKind = null;
    entry.caret = caret;
  };

  function richInputHistory(type) {
    if (type === 'insertText') return { kind: 'insert' };
    if (type === 'deleteContentBackward' || type === 'deleteContentForward') return { kind: 'delete' };
    return STRUCTURAL_HISTORY;
  }

  function richTextCrossesBoundary(before, after) {
    var start = 0, endBefore = before.length, endAfter = after.length;
    while (start < endBefore && start < endAfter && before[start] === after[start]) start++;
    while (start < endBefore && start < endAfter && before[endBefore - 1] === after[endAfter - 1]) {
      endBefore--; endAfter--;
    }
    return /[\s\p{P}]/u.test(before.slice(start, endBefore) + after.slice(start, endAfter));
  }

  Editor.prototype.recordRichHistory = function (opts) {
    var hist = this._richHistory;
    if (!hist || hist.idx !== this.editing || this._applyingRichHistory || this.composing) return;
    var view = this.activeView();
    if (!view) return;
    opts = opts || STRUCTURAL_HISTORY;
    var snap = this.captureRichSnapshot(view);
    var cur = hist.entries[hist.pos];
    if (snap.html === cur.html) {
      hist.syncedLiveHtml = view.innerHTML;
      if (snap.caret && !sameRichCaret(cur.caret, snap.caret)) {
        cur.caret = snap.caret;
        hist.lastKind = null;
      }
      return;
    }
    var kind = opts.kind;
    var ordinary = kind === 'insert' || kind === 'delete';
    var boundary = ordinary && richTextCrossesBoundary(cur.text, snap.text);
    var now = Date.now();
    var atTip = hist.pos === hist.entries.length - 1;
    hist.entries.length = hist.pos + 1;
    if (atTip && hist.pos > 0 && ordinary && kind === hist.lastKind && now - hist.lastAt < 450 &&
        !opts.forceNew && !boundary && cur.structure === snap.structure) {
      hist.entries[hist.pos] = snap;
    } else {
      hist.entries.push(snap);
      hist.pos++;
      if (hist.entries.length > RICH_HISTORY_LIMIT) {
        hist.entries.splice(1, 1);
        hist.pos--;
      }
    }
    hist.lastKind = boundary ? null : kind;
    hist.lastAt = now;
    hist.syncedLiveHtml = view.innerHTML;
  };

  Editor.prototype.markChanged = function (historyOpts) {
    if (this.editing < 0) return;
    if (this._applyingRichHistory) return;
    var view = this.rich && this.activeView();
    var hist = this._richHistory;
    if (view && !this.composing) this.recordRichHistory(historyOpts);
    this.changed = view && hist && !this.composing ? hist.pos !== 0 : true;
    var dirty = this.changed || this.dirtyBefore;
    if (dirty !== this.app.dirty) {
      this.app.dirty = dirty;
      this.app.updateTitle();
    }
    this.app.updateChrome();
    if (view) this.syncEmptyBlockState(this.editing, view);
    if (this.app.scheduleAutoSave) this.app.scheduleAutoSave();
    this.app.virt.invalidate(this.editing);
    this.scheduleContext();
  };

  Editor.prototype.endEditSession = function (deferAutoSave) {
    this.editing = -1;
    this.rich = false;
    this.changed = false;
    this.composing = false;
    this._richHistory = null;
    this._pendingInputType = null;
    this._rawHistoryStart = null;
    clearTimeout(this._mermaidTimer);
    if (!deferAutoSave && typeof this.app._resumeAutoSave === 'function') this.app._resumeAutoSave();
  };

  Editor.prototype.cleanupWidgets = function (el) {
    if (!el) return;
    el.classList.remove('mf-editing', 'mf-rich-editing', 'mf-raw-editing', 'mf-code-widget-editing', 'mf-math-widget-editing', 'mf-mermaid-editing');
    var codeEd = el.querySelector('.mf-code-editor');
    if (codeEd) codeEd.remove();
    var mathEd = el.querySelector('.mf-math-editor');
    if (mathEd) mathEd.remove();
  };

  Editor.prototype.commit = function (cancel) {
    var idx = this.editing;
    if (idx < 0) return true;
    this.clearDocSelection(true);
    var app = this.app;
    var el = app.virt.nodes.get(idx);
    var b = app.blocks[idx];
    if (!el || !b) { this.endEditSession(); return false; }

    var wasRich = this.rich;
    var wasChanged = this.changed;
    var oldRaw = MF.blockRaw(app.li, b);
    var view = wasRich ? el.querySelector('.mf-view') : null;
    var newRaw = null;
    if (wasRich && wasChanged && !cancel) {
      try {
        this.syncMarkerState();
        var hadNl = !!b.hadNl || /\n$/.test(oldRaw) || (idx + 1 < app.blocks.length);
        var opts = Object.assign(app.renderOpts(), { hadNewline: hadNl });
        newRaw = MF.viewToMarkdown(view, opts);
      } catch (e) {
        app.toast('暂时无法回写此区块，请继续编辑或使用源码模式。');
        return false;
      }
    }

    this.endEditSession(true);
    try {
      this.scheduleContext();
      this.cleanupWidgets(el);

      if (wasRich) {
        if (!view) return true;
        this.removeTableTools(view);
        view.removeAttribute('contenteditable');
        if (cancel) {
          view.innerHTML = b.empty ? '<p class="mf-p"><br></p>' : MF.renderBlock(app.li, b, app.renderOpts(), 0);
          app.dirty = this.dirtyBefore;
          app.updateTitle();
          app.updateChrome();
        } else if (wasChanged && newRaw !== oldRaw) {
          var isNowEmpty = newRaw === '' || newRaw === '\n';
          if (b.empty && isNowEmpty) {
            view.innerHTML = '<p class="mf-p"><br></p>';
            el.classList.add('mf-empty-block');
            app.dirty = this.dirtyBefore;
            app.updateTitle();
            app.updateChrome();
            app.virt.invalidate(idx);
            return true;
          }
          b.empty = false; b.ephemeral = false;
          app.applyEdit(idx, isNowEmpty ? '' : newRaw);
          return true;
        } else {
          app.dirty = wasChanged ? this.dirtyBefore : app.dirty;
          view.innerHTML = b.empty ? '<p class="mf-p"><br></p>' : MF.renderBlock(app.li, b, app.renderOpts(), 0);
          app.updateTitle();
          app.updateChrome();
        }
        app.virt.invalidate(idx);
        return true;
      }

      var ta = el.querySelector('.mf-src');
      if (!ta) { app.virt.invalidate(idx); return true; }
      newRaw = cancel ? oldRaw : restoreRawSeparators(oldRaw, ta.value);
      if (!oldRaw && newRaw && b.empty && b.hadNl && idx + 1 < app.blocks.length) {
        // An empty paragraph between blocks still occupies a source line.
        var nextRaw = MF.blockText(app.li, app.blocks[idx + 1]);
        newRaw += (nextRaw.match(/\r\n|\r|\n/) || ['\n'])[0];
      }
      if (newRaw === oldRaw) {
        if (cancel) ta.value = rawBody(oldRaw);
        var rawView = el.querySelector('.mf-view');
        if (rawView) {
          rawView.innerHTML = MF.renderBlock(app.li, b, app.renderOpts(), 0);
          if (b.type === 'code' && b.lang === 'mermaid') app.renderMermaid(el, b, idx);
        }
        app.dirty = this.dirtyBefore; app.updateTitle(); app.updateChrome();
        app.virt.invalidate(idx);
        return true;
      }
      app.applyEdit(idx, newRaw);
      return true;
    } finally {
      if (typeof app._resumeAutoSave === 'function') app._resumeAutoSave();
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
    if (tag === 'LI' && !host.classList.contains('mf-li-task') && this.app.settings.tasks !== false) {
      var taskInLi = /^\[([ xX])\][ \u00a0]$/.exec(lead);
      if (taskInLi) {
        if (inputHistory) this.recordRichHistory(inputHistory);
        textNode.nodeValue = textNode.nodeValue.slice(offset) || '\u200b';
        host.classList.add('mf-li-task');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'mf-task';
        cb.setAttribute('data-task', '1');
        cb.checked = taskInLi[1].toLowerCase() === 'x';
        host.insertBefore(cb, host.firstChild);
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
    if (this.app.settings.tasks !== false) {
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

    var s = this.app.settings;
    var patterns = [
      ['img', /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/],
      ['link', /(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/],
      s.footnotes !== false ? ['fnref', /(?<![\\!])\[\^([^\]\s]+)\]/] : null,
      ['code', /(?<!`)`([^`\n\u200b]+)`(?!`)/],
      s.math !== false ? ['math', /(?<![\\$])\$(?!\s)([^$\n\u200b]+?\S)\$(?!\$)/] : null,
      ['boldItalic', /(\*\*\*|___)(?=\S)([^*\n\u200b]+?\S)\1/],
      ['bold', /(?<!\*)\*\*(?=\S)([^*\n\u200b]+?\S)\*\*(?!\*)/],
      ['boldU', /(?<!\w)__(?=\S)([^_\n\u200b]+?\S)__(?!\w)/],
      s.strike !== false ? ['strike', /(?<!~)~~(?=\S)([^~\n\u200b]+?\S)~~(?!~)/] : null,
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
      el.src = MF.inline.resolveUrl(match[2], this.app.renderOpts());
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
      el.textContent = match[1];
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

  function fragmentVisibleText(frag) {
    var ignore = frag.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
    for (var i = 0; i < ignore.length; i++) ignore[i].remove();
    return (frag.textContent || '').replace(/\u200b/g, '');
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
    if (replacingDocSelection && !this.deleteContentSelection()) return;
    if (this.editing < 0) return;
    var view = this.rich && this.activeView();
    if (view) this.syncRichHistoryCaret(view);

    // 1. Clipboard image paste -> save to <doc>.assets/ (Typora convention)
    var items = cd.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file' && /^image\//i.test(items[i].type)) {
        var file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          this.pasteImageFile(file);
          return;
        }
      }
    }

    var mfMd = cd.getData(TIMAEUS_MARKDOWN) || '';
    var plain = (cd.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    if (!this.rich) {
      if (replacingDocSelection) {
        var el = this.app.virt.nodes.get(this.editing);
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
        this.pasteMarkdownBlocks(MF.viewToMarkdown(blocks, Object.assign(this.app.renderOpts(), { hadNewline: false })) || plain);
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
  var TIMAEUS_MARKDOWN = 'application/x-timaeus-markdown';
  var RICH_BLOCK_TAG_RE = /^(P|DIV|H[1-6]|BLOCKQUOTE|UL|OL|PRE|TABLE|HR|DETAILS)$/;

  function isEditorChromeElement(el) {
    if (!el || el.nodeType !== 1 || !el.classList) return false;
    for (var i = 0; i < EDITOR_CHROME_CLASSES.length; i++) {
      if (el.classList.contains(EDITOR_CHROME_CLASSES[i])) return true;
    }
    return false;
  }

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

  function extractMathTex(node) {
    var tex = node.getAttribute('data-mf-tex');
    if (tex !== null) return tex;
    var ann = node.querySelector && node.querySelector('annotation[encoding="application/x-tex"]');
    return ann ? (ann.textContent || '') : (node.textContent || '');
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
    var stop = this.app && this.app.content ? this.app.content : null;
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

    var stripAttrs = ['data-mf-inline-id', 'data-mf-open', 'data-mf-close', 'data-mf-sep', 'data-mf-ref', 'data-mf-ref-style', 'contenteditable', 'spellcheck'];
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
    if (this.app.mode === 'source' || this.app._modalResolve) return null;
    var active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return null;
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    var range = sel.getRangeAt(0);
    if (!this.app.content || !this.app.content.contains(range.commonAncestorContainer)) return null;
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
    var el = this.app.virt.nodes.get(idx);
    if (el) return this.blockSelectionRoot(el);
    var root = document.createElement('div');
    root.innerHTML = MF.renderBlock(this.app.li, this.app.blocks[idx], opts, 0);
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
    root.appendChild(this.cloneRangeWithInlineAncestors(range, this.app.content));
    root.querySelectorAll(DOC_SELECTION_SKIP).forEach(function (el) { el.remove(); });
    if (!root.textContent.replace(/\u200b/g, '') && !root.querySelector('img,hr,.mf-math-block')) return '';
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
    var app = this.app, blocks = app.blocks, li = app.li;
    var first = bounds.start.blockIdx, last = bounds.end.blockIdx;
    var md = [], text = [], html = [];
    if (app.mode === 'source') {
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
    var opts = app.renderOpts();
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
    var opts = Object.assign(this.app.renderOpts(), { hadNewline: false });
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
    var app = this.app;
    if (combined && !/\n$/.test(combined) && (after || idx + 1 < app.blocks.length)) combined += '\n';
    if (combined === MF.blockText(app.li, app.blocks[idx])) {
      this.commit(true);
      return;
    }
    this.clearDocSelection(false);
    this.endEditSession();
    var el = app.virt.nodes.get(idx);
    this.cleanupWidgets(el);
    app.applyEdit(idx, combined);
  };

  Editor.prototype.pasteImageFile = async function (file) {
    var app = this.app, editor = this;
    var block = app.blocks[editor.editing];
    if (!block) return false;
    var docId = app._docId, filePath = app.filePath, rich = editor.rich;
    var session = editor._editSession;

    function isCurrent() {
      var activeBlock = app.blocks[editor.editing];
      return app._docId === docId && app.filePath === filePath && app.editor === editor &&
        editor.rich === rich && session === editor._editSession &&
        activeBlock && activeBlock.id === block.id;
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
      if (isCurrent()) app.toast('保存图片失败：' + (err && err.message || err), 'error');
      return false;
    }
    if (!isCurrent()) return false;
    if (!saved || saved.error) { app.toast('保存图片失败：' + (saved && saved.error || ''), 'error'); return false; }

    if (rich) {
      var view = editor.activeView();
      if (!view) return false;
      view.focus({ preventScroll: true });
      editor.ensureViewSelection(view);
      editor.syncRichHistoryCaret(view);
      var resolved = MF.inline.resolveUrl(saved.src, app.renderOpts());
      editor.exec('insertHTML', '<img class="mf-img" src="' + MF.escapeHtml(resolved) + '" alt="图片">');
      editor.markChanged();
      app.toast('已插入图片 ' + saved.src);
      return true;
    }
    var el = app.virt.nodes.get(editor.editing);
    var ta = el && el.querySelector('.mf-src');
    if (!ta) return false;
    editor.replaceRawSelection(ta, '![](' + saved.src + ')', ta.selectionStart, ta.selectionEnd);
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
    var el = this.app.virt.nodes.get(this.editing);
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
    if (selectionIdx === -2) { this.app.toast('跨区块选择时，请分别设置各区块的格式。'); return true; }
    var range = selectionIdx >= 0 ? this.currentRange() : null;
    var idx = selectionIdx >= 0 ? selectionIdx : this.editing;
    if (idx < 0 && this.lastIndex >= 0 && this.app.blocks[this.lastIndex]) idx = this.lastIndex;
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
        var linkRes = this.app.promptInput({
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
          var resolvedImg = MF.inline.resolveUrl(src, selfImg.app.renderOpts());
          selfImg.exec('insertHTML', '<img class="mf-img" src="' + MF.escapeHtml(resolvedImg) + '" alt="' + MF.escapeHtml(selected || '图片') + '">');
          selfImg.normalizeRichView(view);
          selfImg.markChanged();
        };
        var imgRes = this.app.promptInput({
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
    var el = this.app.virt.nodes.get(this.editing);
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

  /* ====================================================================== *
   * Keyboard Handling: Enter, Backspace/Delete Merge, Table Nav, Code Indent
   * ====================================================================== */
  var LIST_MARKER = /^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+|$)/;
  function cleanBoundary(text) { return String(text || '').replace(/[\s\u200b]/g, ''); }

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

  function isShiftSelection(e) {
    return e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
  }

  Editor.prototype.isScrollbarEvent = function (e) {
    var scroller = this.app.dom.scroller;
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

  function visibleTextLength(text) {
    return text.indexOf('\u200b') < 0 ? text.length : text.replace(/\u200b/g, '').length;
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
    var el = this.app.virt.nodes.get(idx);
    var b = this.app.blocks[idx];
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
    var idx = pt.blockId == null ? -1 : this.app.indexOfId(pt.blockId);
    return idx >= 0 ? idx : Math.min(this.app.blocks.length - 1, Math.max(0, pt.blockIdx));
  };

  Editor.prototype.getDocSelectionBounds = function () {
    if (!this._docSel || !this.app.blocks.length) return null;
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
    var app = this.app;
    var active = document.activeElement;
    return !!(app.mode && !app._modalResolve && app.dom.welcome.classList.contains('hidden') &&
      !(active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)));
  };

  Editor.prototype.activeDocSelectionBounds = function () {
    return this._docSel && this.canUseDocSelection() ? this.getDocSelectionBounds() : null;
  };

  Editor.prototype.selectDocument = function () {
    var blocks = this.app.blocks;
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
    var el = this.app.virt.nodes.get(this.editing);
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
      var el = this.app.virt.nodes.get(idx);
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
      this.app.virt.nodes.forEach(function (el, idx) {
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
    if (hadTableTools && idx >= 0) this.app.virt.invalidate(idx);
    this.app.updateChrome();
    this.scheduleContext();
  };

  Editor.prototype.beginCrossBlockDrag = function (origin) {
    if (!this.closeSelectionEditor()) return false;
    origin.idx = this.resolveBlockIdx(origin.anchorDocPoint);
    return true;
  };

  Editor.prototype.resolveSelectionPoint = function (clientX, clientY) {
    var content = this.app.content;
    var scroller = this.app.dom && this.app.dom.scroller;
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

  Editor.prototype.syncSelectionAfterRender = function () {
    var scrollTop = this.app.dom.scroller.scrollTop;
    if (this.mouseSelecting && this._dragLastPoint && scrollTop !== this._dragScrollTop) {
      this._dragScrollTop = scrollTop;
      if (this.updateDragSelection(this._dragLastPoint.x, this._dragLastPoint.y)) return;
    }
    var virt = this.app.virt;
    // A clean caret can be remembered after its editing block leaves the
    // overscan window. Keep nearby edits and unsaved changes mounted.
    if (!this.mouseSelecting && this.rich && !this.changed && !this.composing && this._selAnchor &&
        (this.editing < virt.first - 80 || this.editing > virt.last + 80)) {
      var el = virt.nodes.get(this.editing);
      var view = el && el.querySelector('.mf-view');
      if (view && global.getSelection().isCollapsed) {
        this.exitRichInPlace(el, view);
        virt.requestRender();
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
    var scroller = this.app.dom && this.app.dom.scroller;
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
      var before = scroller.scrollTop;
      scroller.scrollTop += delta;
      if (scroller.scrollTop !== before) {
        self.app.virt.render(false);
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
    var el = this.app.virt.nodes.get(idx);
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
    if (!range || range.collapsed || !this.app.content) return [];
    var all = this.app.content.querySelectorAll('.mf-block:not(.mf-block-blank)');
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
    var app = this.app;

    if (hits.length === 1) {
      var h = hits[0];
      var b = app.blocks[h.idx];
      if (!b) return false;
      if (this.isRichBlock(b)) {
        var subRange = h.range.cloneRange();
        this.enter(h.idx, { range: subRange });
        var view = this.activeView();
        if (!view) return false;
        return this.deleteRangeInRichView(view, subRange);
      }
      app.convertBlockToEmptyParagraph(h.idx);
      this.enter(h.idx, { atStart: true });
      return true;
    }

    var first = hits[0];
    var last = hits[hits.length - 1];
    var startIdx = first.idx;
    var endIdx = last.idx;
    var opts = Object.assign(app.renderOpts(), { hadNewline: false });

    var prefixMd = '', seamOffset = 0;
    if (this.isRichBlock(app.blocks[startIdx]) && first.view && first.view.contains(first.range.startContainer)) {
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
    if (this.isRichBlock(app.blocks[endIdx]) && last.view && last.view.contains(last.range.endContainer)) {
      try {
        var sufR = document.createRange();
        sufR.selectNodeContents(last.view);
        sufR.setStart(last.range.endContainer, last.range.endOffset);
        var sufDiv = document.createElement('div');
        sufDiv.appendChild(sufR.cloneContents());
        var sufIg = sufDiv.querySelectorAll('.mf-quote-marker, .mf-delimiter, .mf-table-tools, .mf-fn-label, .mf-fn-back');
        for (var q = 0; q < sufIg.length; q++) sufIg[q].remove();
        suffixMd = MF.viewToMarkdown(sufDiv, opts).replace(/^\n+|\n+$/g, '');
        if (prefixMd && app.blocks[endIdx] && app.blocks[endIdx].type === 'heading') {
          suffixMd = suffixMd.replace(/^#{1,6}[ \t]+/, '');
        }
      } catch (_) {}
    }

    return this.mergeSelectionBlocks(startIdx, endIdx, prefixMd, suffixMd, seamOffset);
  };

  Editor.prototype.deleteDocSelection = function (bounds) {
    var app = this.app, start = bounds.start, end = bounds.end;
    var i = start.blockIdx, j = end.blockIdx;
    var first = app.blocks[i], last = app.blocks[j];
    if (app.mode === 'source') {
      var rawFirst = MF.blockRaw(app.li, first), rawLast = MF.blockRaw(app.li, last);
      var prefix = rawFirst.slice(0, sourceSliceOffset(rawFirst, start.charOffset));
      var suffix = rawLast.slice(sourceSliceOffset(rawLast, end.charOffset));
      return this.applySelectionDeletion(i, j, prefix + suffix, prefix.replace(/\r\n/g, '\n').length);
    }

    var opts = Object.assign(app.renderOpts(), { hadNewline: false });
    var prefixMd = '', suffixMd = '', seamOffset = start.charOffset;
    if (start.charOffset > 0) {
      var firstRoot = this.docBlockRoot(i, opts);
      seamOffset = Math.min(start.charOffset, this.charOffsetAtPoint(firstRoot, firstRoot, firstRoot.childNodes.length));
      prefixMd = this.markdownFromSelectionRange(this.docBlockRange(firstRoot, 0, seamOffset), opts);
    }
    if (end.charOffset === 0) {
      suffixMd = MF.blockRaw(app.li, last).replace(/\r?\n$/, '');
    } else if (end.charOffset !== Infinity) {
      var lastRoot = i === j && firstRoot ? firstRoot : this.docBlockRoot(j, opts);
      if (end.charOffset < this.charOffsetAtPoint(lastRoot, lastRoot, lastRoot.childNodes.length)) {
        suffixMd = this.markdownFromSelectionRange(this.docBlockRange(lastRoot, end.charOffset, Infinity), opts);
      }
    }
    if (prefixMd && last.type === 'heading') suffixMd = suffixMd.replace(/^#{1,6}[ \t]+/, '');
    return this.mergeSelectionBlocks(i, j, prefixMd, suffixMd, seamOffset);
  };

  Editor.prototype.mergeSelectionBlocks = function (startIdx, endIdx, prefixMd, suffixMd, seamOffset) {
    var mergedRaw = '';
    if (prefixMd || suffixMd) {
      if (prefixMd && suffixMd && (/\n/.test(prefixMd) || /^(?:[-*+] |\d+[.)] |> |```|\$\$|\|)/.test(prefixMd))) {
        mergedRaw = prefixMd + '\n\n' + suffixMd + '\n';
      } else {
        mergedRaw = (prefixMd + suffixMd) + '\n';
      }
    }

    return this.applySelectionDeletion(startIdx, endIdx, mergedRaw, seamOffset);
  };

  Editor.prototype.applySelectionDeletion = function (startIdx, endIdx, mergedRaw, seamOffset) {
    var app = this.app;
    this.clearDocSelection(false);
    var targetIdx = app.mergeBlocks(startIdx, endIdx, mergedRaw);
    if (targetIdx >= 0) {
      this.endEditSession();
      app.virt.scrollToIndex(targetIdx, 'nearest');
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
        var curEl = this.app.virt.nodes.get(this.editing);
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
    if (!fromBlur && wasDragged && !this.hasDocSelection() && this.editing < 0 && this.app.mode !== 'source' && this.app.settings.clickMode === 'single') {
      var sel = global.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) {
        var hits = this.contentSelectionBlocks(sel.getRangeAt(0));
        if (hits.length === 1 && this.isRichBlock(this.app.blocks[hits[0].idx])) {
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

  Editor.prototype.onKey = function (e) {
    if (this.composing || e.isComposing) return;
    var t = e.target;
    var richView = t && t.closest ? t.closest('.mf-view[contenteditable="true"]') : null;
    var rawSrc = t && t.classList && t.classList.contains('mf-src');
    var codeArea = t && t.classList && t.classList.contains('mf-code-area');
    var langInput = t && t.classList && t.classList.contains('mf-lang-input');
    var mathArea = t && t.classList && t.classList.contains('mf-math-area');

    if (!richView && !rawSrc && !codeArea && !langInput && !mathArea) return;
    if (e.key === 'Escape' && this.app.openMenu) return;

    if (!langInput && (e.ctrlKey || e.metaKey) && !e.altKey) {
      var low = e.key.toLowerCase();
      if (!e.shiftKey && low === 'z') {
        e.preventDefault();
        this.app.undo();
        return;
      }
      if ((e.shiftKey && low === 'z') || (!e.shiftKey && low === 'y')) {
        e.preventDefault();
        this.app.redo();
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
        this.commit(false);
        var nextP = this.app.appendEmptyParagraphAfter(curIdx);
        if (nextP >= 0) { this.app.virt.scrollToIndex(nextP, 'nearest'); this.enter(nextP, { atStart: true }); }
        return;
      }
      e.preventDefault();
      this.commit(false);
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

  Editor.prototype.onWidgetKey = function (e, ta, isCode) {
    if (e.key === 'Tab' || ((e.ctrlKey || e.metaKey) && (e.key === '[' || e.key === ']'))) {
      e.preventDefault();
      this.indentOutdent(ta, e.key === 'Tab' ? e.shiftKey : e.key === ']');
      return;
    }
    if (isCode && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var pos = ta.selectionStart;
      if (pos === ta.selectionEnd) {
        var ls = ta.value.lastIndexOf('\n', pos - 1) + 1;
        var curLine = ta.value.slice(ls, pos);
        var indent = (/^[ \t]*/.exec(curLine) || [''])[0];
        if (/[{[(:\s]$/.test(curLine.trim()) && /[{[(:]$/.test(curLine.trim())) indent += '  ';
        e.preventDefault();
        ta.setRangeText('\n' + indent, pos, pos, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
    }
    if (e.key === 'Backspace' && ta.value === '' && ta.selectionStart === 0 && ta.selectionEnd === 0) {
      e.preventDefault();
      var bIdx = this.editing;
      this.endEditSession();
      this.cleanupWidgets(this.app.virt.nodes.get(bIdx));
      this.app.convertBlockToEmptyParagraph(bIdx);
      this.enter(bIdx, { atStart: true });
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      var up = e.key === 'ArrowUp';
      var p = ta.selectionStart;
      if (p !== ta.selectionEnd) return;
      var lineStart = ta.value.lastIndexOf('\n', p - 1) + 1;
      var lineEnd = ta.value.indexOf('\n', p); if (lineEnd === -1) lineEnd = ta.value.length;
      if (up && lineStart === 0 && p <= lineEnd) { e.preventDefault(); this.moveVertical(true); }
      else if (!up && lineEnd === ta.value.length && p >= lineStart) {
        e.preventDefault();
        if (!this.moveVertical(false)) {
          var cur = this.editing;
          this.commit(false);
          var np = this.app.appendEmptyParagraphAfter(cur);
          if (np >= 0) this.enter(np, { atStart: true });
        }
      }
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
    if (e.key === 'Backspace' && sel && sel.isCollapsed && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (this.handleRichBackspace(e, richView, sel, anchorEl)) return;
    }
    if (e.key === 'Delete' && sel && sel.isCollapsed && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (this.richBoundary(richView, false)) {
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
          if (!this.moveVertical(up) && !up) {
            var cIdx2 = this.editing;
            this.commit(false);
            var np2 = this.app.appendEmptyParagraphAfter(cIdx2);
            if (np2 >= 0) this.enter(np2, { atStart: true });
          }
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
    var beforeCount = this.app.blocks.length;
    this.changed = true;
    this.commit(false);
    var targetIdx = idx + Math.max(0, this.app.blocks.length - beforeCount);
    var newP = this.app.appendEmptyParagraphAfter(targetIdx);
    if (newP >= 0) {
      this.app.virt.scrollToIndex(newP, 'nearest');
      this.enter(newP, { atStart: true });
      this.keepTypewriterScroll();
    }
  };

  Editor.prototype.handleRichEnter = function (e, view, sel, anchorEl) {
    if (!sel || !sel.rangeCount) return false;
    var range = sel.getRangeAt(0);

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
        // Top-level empty list item -> exit list cleanly into a new paragraph below!
        var idx = this.editing;
        li.remove();
        var remainingItems = parentList ? parentList.querySelectorAll('li').length : 0;
        if (!remainingItems) {
          this.endEditSession();
          this.cleanupWidgets(this.app.virt.nodes.get(idx));
          this.app.convertBlockToEmptyParagraph(idx);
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
          if (outerBq && view.contains(outerBq)) {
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
            this.cleanupWidgets(this.app.virt.nodes.get(qIdx));
            this.app.convertBlockToEmptyParagraph(qIdx);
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
        this.cleanupWidgets(this.app.virt.nodes.get(cIdx));
        this.app.blocks[cIdx].empty = false;
        this.app.applyEdit(cIdx, fChars + fLang + '\n\n' + fChars + '\n');
        this.enter(cIdx, { atStart: true });
        return true;
      }
      // $$ -> Math Block
      if (fullLine === '$$' && this.app.settings.math !== false) {
        e.preventDefault();
        var mIdx = this.editing;
        this.endEditSession();
        this.cleanupWidgets(this.app.virt.nodes.get(mIdx));
        this.app.blocks[mIdx].empty = false;
        this.app.applyEdit(mIdx, '$$\n\n$$\n');
        this.enter(mIdx, { atStart: true });
        return true;
      }
      // --- / *** / ___ / ——— -> Horizontal Rule + new empty paragraph below
      if (/^(?:---|___|\*\*\*|——+|—{2,})$/.test(fullLine)) {
        e.preventDefault();
        var hrIdx = this.editing;
        this.endEditSession();
        this.cleanupWidgets(this.app.virt.nodes.get(hrIdx));
        this.app.blocks[hrIdx].empty = false;
        this.app.applyEdit(hrIdx, '---\n');
        var nextAfterHr = this.app.appendEmptyParagraphAfter(hrIdx);
        if (nextAfterHr >= 0) this.enter(nextAfterHr, { atStart: true });
        return true;
      }
      // | col1 | col2 | -> Table
      if (/^\|.+\|$/.test(fullLine) && this.app.settings.tables !== false) {
        var cols = fullLine.replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); });
        if (cols.length >= 1) {
          e.preventDefault();
          var tIdx = this.editing;
          var headLine = '| ' + cols.map(function (c) { return c || '列'; }).join(' | ') + ' |';
          var sepLine = '| ' + cols.map(function () { return '---'; }).join(' | ') + ' |';
          var rowLine = '| ' + cols.map(function () { return ''; }).join(' | ') + ' |';
          this.endEditSession();
          this.cleanupWidgets(this.app.virt.nodes.get(tIdx));
          this.app.blocks[tIdx].empty = false;
          this.app.applyEdit(tIdx, headLine + '\n' + sepLine + '\n' + rowLine + '\n');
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

    var leftDiv = document.createElement('div');
    leftDiv.appendChild(host.cloneNode(true));
    var rightP = document.createElement('p');
    rightP.className = 'mf-p';
    rightP.appendChild(rightFrag);
    var rightDiv = document.createElement('div');
    rightDiv.appendChild(rightP);

    var opts = Object.assign(this.app.renderOpts(), { hadNewline: true });
    var leftMd = MF.viewToMarkdown(leftDiv, opts).trim();
    var rightMd = MF.viewToMarkdown(rightDiv, opts).trim();

    var splitIdx = this.editing;
    var el = this.app.virt.nodes.get(splitIdx);
    this.endEditSession();
    this.cleanupWidgets(el);

    // Heading with empty left side -> user pressed Enter at start of Heading: insert empty paragraph BEFORE heading!
    if (/^H[1-6]$/.test(host.tagName) && (/^#{1,6}$/.test(leftMd) || !cleanBoundary(host.textContent))) {
      var fullHeadingMd = new Array(+host.tagName.slice(1) + 1).join('#') + ' ' + rightMd + '\n';
      this.app.blocks[splitIdx].empty = false;
      this.app.applyEdit(splitIdx, fullHeadingMd);
      var insertedBefore = this.app.insertEmptyParagraphBefore(splitIdx);
      if (insertedBefore >= 0) this.enter(splitIdx + 2, { atStart: true });
      return true;
    }

    var focusBlockIdx = this.app.splitBlockIntoTwo(splitIdx, leftMd, rightMd);
    if (focusBlockIdx >= 0) {
      this.app.virt.scrollToIndex(focusBlockIdx, 'nearest');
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
    var app = this.app;
    var curIdx = this.editing;
    if (curIdx <= 0) return false;
    var prevIdx = curIdx - 1;
    while (prevIdx >= 0 && app.blocks[prevIdx].type === 'blank') prevIdx--;
    if (prevIdx < 0) return false;

    var prevBlock = app.blocks[prevIdx];
    this.updateInlineMarkers(null, []);
    var curMd = MF.viewToMarkdown(view, Object.assign(app.renderOpts(), { hadNewline: false })).trim();

    // If previous block is HR, Backspace deletes the HR!
    if (prevBlock.type === 'hr') {
      this.endEditSession();
      this.cleanupWidgets(app.virt.nodes.get(curIdx));
      var newCurIdx = app.mergeBlocks(prevIdx, curIdx, curMd ? curMd + '\n' : '');
      if (newCurIdx >= 0) this.enter(newCurIdx, { atStart: true });
      return true;
    }

    if (prevBlock.type !== 'paragraph' && prevBlock.type !== 'heading') {
      if (!curMd) {
        this.endEditSession();
        this.cleanupWidgets(app.virt.nodes.get(curIdx));
        app.removeEmptyBlockAt(curIdx);
        this.enter(prevIdx, { atStart: false });
        return true;
      }
      return false;
    }

    // Measure plain-text length of prevBlock so we place the caret right at the join seam!
    var prevHtml = prevBlock.empty ? '<p class="mf-p"></p>' : MF.renderBlock(app.li, prevBlock, app.renderOpts(), 0);
    var probe = document.createElement('div');
    probe.innerHTML = prevHtml;
    var seamOffset = probe.textContent.replace(/\u200b/g, '').length;

    var prevRaw = prevBlock.empty ? '' : MF.blockText(app.li, prevBlock).replace(/\n+$/, '');
    var mergedRaw = (prevRaw || curMd) ? (prevRaw + curMd) + '\n' : '';

    this.endEditSession();
    this.cleanupWidgets(app.virt.nodes.get(curIdx));
    var targetIdx = app.mergeBlocks(prevIdx, curIdx, mergedRaw);
    if (targetIdx >= 0) {
      app.virt.scrollToIndex(targetIdx, 'nearest');
      this.enter(targetIdx, mergedRaw ? { caretOffset: seamOffset } : { atStart: true });
      this.keepTypewriterScroll();
    }
    return true;
  };

  Editor.prototype.mergeWithNextBlock = function (view) {
    var app = this.app;
    var curIdx = this.editing;
    var nextIdx = curIdx + 1;
    while (nextIdx < app.blocks.length && app.blocks[nextIdx].type === 'blank') nextIdx++;
    if (nextIdx >= app.blocks.length) return false;
    var nextBlock = app.blocks[nextIdx];

    this.updateInlineMarkers(null, []);
    var seamOffset = this.textOffsetInView(view);
    var curMd = MF.viewToMarkdown(view, Object.assign(app.renderOpts(), { hadNewline: false })).trim();
    if (!curMd && nextBlock.type !== 'paragraph' && nextBlock.type !== 'hr') {
      var keepNextRaw = MF.blockText(app.li, nextBlock);
      this.endEditSession();
      this.cleanupWidgets(app.virt.nodes.get(curIdx));
      var pulledIdx = app.mergeBlocks(curIdx, nextIdx, keepNextRaw);
      if (pulledIdx >= 0) {
        app.virt.scrollToIndex(pulledIdx, 'nearest');
        this.enter(pulledIdx, { atStart: true });
        this.keepTypewriterScroll();
      }
      return true;
    }
    if (nextBlock.type !== 'paragraph' && nextBlock.type !== 'hr') return false;

    var nextMd = (nextBlock.type === 'hr' || nextBlock.empty) ? '' : MF.blockText(app.li, nextBlock).trim();
    var mergedRaw = (curMd || nextMd) ? (curMd + nextMd) + '\n' : '';

    this.endEditSession();
    this.cleanupWidgets(app.virt.nodes.get(curIdx));
    var targetIdx = app.mergeBlocks(curIdx, nextIdx, mergedRaw);
    if (targetIdx >= 0) {
      app.virt.scrollToIndex(targetIdx, 'nearest');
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

  Editor.prototype.moveVertical = function (up) {
    var app = this.app;
    var from = this.editing;
    var idx = from;
    for (var guard = 0; guard < app.blocks.length; guard++) {
      idx += up ? -1 : 1;
      if (idx < 0 || idx >= app.blocks.length) return false;
      if (app.mode === 'source' ? !(app.blocks[idx].empty && !app.blocks[idx].raw && app.blocks.length > 1) : app.blocks[idx].type !== 'blank') break;
    }
    var targetBlock = app.blocks[idx];
    var targetId = targetBlock ? targetBlock.id : null;
    this.commit(false);
    var target = (targetId !== null && app.indexOfId) ? app.indexOfId(targetId) : idx;
    if (target < 0) return false;
    app.virt.scrollToIndex(target, 'nearest');
    this.enter(target, { atStart: !up });
    this.keepTypewriterScroll();
    return true;
  };

  Editor.prototype.wrapSelection = function (before, after) {
    var el = this.app.virt.nodes.get(this.editing);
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

  Editor.prototype.canUndo = function () {
    if (!this.rich) return true;
    return !!((this._richHistory && this._richHistory.pos > 0) || this.app.undoStack.length);
  };

  Editor.prototype.canRedo = function () {
    if (!this.rich) return true;
    var hist = this._richHistory;
    return !!((hist && hist.pos < hist.entries.length - 1) || (!this.changed && this.app.redoStack.length));
  };

  Editor.prototype.applyRichHistory = function (command) {
    var idx = this.editing;
    var hist = this._richHistory;
    var view = this.activeView();
    var app = this.app;
    if (!hist || hist.idx !== idx || !view || this.composing) return false;
    var next = hist.pos + (command === 'undo' ? -1 : 1);
    if (next < 0 || next >= hist.entries.length) {
      var stack = command === 'undo' ? app.undoStack : app.redoStack;
      if (this.changed || !stack.length) return false;
      this.exitRichInPlace(app.virt.nodes.get(idx), view);
      return app[command]();
    }

    this.syncRichHistoryCaret(view);
    hist.pos = next;
    hist.lastKind = null;
    this._pendingInputType = null;
    var entry = hist.entries[next];
    this._applyingRichHistory = true;
    try {
      this.updateInlineMarkers(null, []);
      this.removeTableTools(view);
      this._activeCell = null;
      view.innerHTML = entry.html;
      view.querySelectorAll(RICH_FIXED_CONTENT).forEach(function (el) { el.contentEditable = 'false'; });
      this.normalizeRichView(view); // Rebuilds footnote anchors and table tools.
      this.prepareQuoteMarkers(view);
      this.syncEmptyBlockState(idx, view);
      view.focus({ preventScroll: true });
      this.suppressMarkers = false;
      this.restoreRichCaret(view, entry.caret);
      this.updateContext();
      hist.syncedLiveHtml = view.innerHTML;
      this.updateFloatingTableTools();
      app.virt.invalidate(idx);
    } finally {
      this._applyingRichHistory = false;
    }
    this.changed = next !== 0;
    app.dirty = this.changed || this.dirtyBefore;
    app.updateTitle();
    app.updateChrome();
    app.scheduleAutoSave();
    return true;
  };

  Editor.prototype.rawHistoryInput = function (el) {
    return el && (el.querySelector('.mf-code-area, .mf-math-area') || el.querySelector('.mf-src'));
  };

  Editor.prototype.nativeHistory = function (command) {
    if (this.editing < 0 || this.composing) return false;
    if (this.rich) return this.applyRichHistory(command);
    var app = this.app;
    var el = app.virt.nodes.get(this.editing);
    var ta = this.rawHistoryInput(el);
    if (!ta) return false;
    var before = ta.value;
    ta.focus({ preventScroll: true });
    document.execCommand(command);
    if (ta.value === before) {
      var stack = command === 'undo' ? app.undoStack : app.redoStack;
      if (this.changed || !stack.length || !this.commit(false)) return false;
      ta.blur();
      return app[command]();
    }
    var initial = this._rawHistoryStart;
    var language = el.querySelector('.mf-lang-input');
    if (initial && ta.value === initial.value && (language && language.value) === initial.language) {
      var source = el.querySelector('.mf-src');
      if (source && source !== ta) source.value = initial.source;
      this.changed = false;
      app.dirty = this.dirtyBefore;
      app.updateTitle();
      app.scheduleAutoSave();
    }
    app.updateChrome();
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

  Editor.prototype.isEditing = function () { return this.editing >= 0; };
  Editor.prototype.FORMAT_ACTION = FORMAT_ACTION;
  Editor.isWesternWordChar = isWesternWordChar;
  Editor.isCjkChar = isCjkChar;
  Editor.computePasteSpaces = computePasteSpaces;
  Editor.extractHtmlFragment = extractHtmlFragment;

  MF.Editor = Editor;
})(typeof window !== 'undefined' ? window : globalThis);
