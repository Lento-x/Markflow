/*!
 * Timaeus - editor rich & raw undo/redo history engine
 */
(function (global) {
  'use strict';

  var MF = global.MF;
  var Editor = MF && MF.Editor;
  if (!Editor) return;
  var H = Editor._internal;
  var STRUCTURAL_HISTORY = H.STRUCTURAL_HISTORY;
  var RICH_HISTORY_LIMIT = H.RICH_HISTORY_LIMIT;
  var RICH_HISTORY_SKIP = H.RICH_HISTORY_SKIP;
  var RICH_FIXED_CONTENT = H.RICH_FIXED_CONTENT;
  var cleanDelimiterVal = H.cleanDelimiterVal;
  var isPairedInlineOwner = H.isPairedInlineOwner;
  var inlineDefaultDelimiters = H.inlineDefaultDelimiters;
  var restoreSelectionPoints = H.restoreSelectionPoints;
  var visibleTextLength = H.visibleTextLength;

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

})(typeof window !== 'undefined' ? window : globalThis);
