/*!
 * Timaeus - editor widgets (footnotes, tables, live code/mermaid/math blocks)
 */
(function (global) {
  'use strict';

  var MF = global.MF;
  var Editor = MF && MF.Editor;
  if (!Editor) return;
  var H = Editor._internal;
  var sanitizeFootnoteId = H.sanitizeFootnoteId;
  var rawBody = H.rawBody;

  /* ====================================================================== *
   * Interactive Footnote Reference Editing ([^id] with Typora delimiters)
   * ====================================================================== */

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
      '<button type="button" class="mf-tbl-btn danger" data-tbl-act="rowDel" title="删除行">删行</button>' +
      '<button type="button" class="mf-tbl-btn danger" data-tbl-act="colDel" title="删除列">删列</button>'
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
    if (this.editing < 0 || !this.rich || this.ui.getMode() === 'source') {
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
    var scroller = this.viewport.getScroller();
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

  function selectedTableCell(node, table) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    var cell = el && el.closest('td,th');
    return cell && cell.closest('table') === table ? cell : null;
  }

  Editor.prototype.handleTableAction = function (act, wrap) {
    if (!wrap) return;
    var tbl = wrap.querySelector('table');
    if (!tbl || !tbl.rows.length) return;
    var header = tbl.rows[0];
    var cell = selectedTableCell(this._activeCell, tbl) || header.cells[0];
    if (!cell) return;
    var rIdx = cell.parentElement.rowIndex;
    var cIdx = cell.cellIndex;
    var firstRow = rIdx, lastRow = rIdx, firstCol = cIdx, lastCol = cIdx;
    var sel = global.getSelection();
    var selecting = sel && !sel.isCollapsed;
    var anchorCell = selecting && selectedTableCell(sel.anchorNode, tbl);
    var focusCell = selecting && selectedTableCell(sel.focusNode, tbl);
    if (anchorCell && focusCell) {
      firstRow = Math.min(anchorCell.parentElement.rowIndex, focusCell.parentElement.rowIndex);
      lastRow = Math.max(anchorCell.parentElement.rowIndex, focusCell.parentElement.rowIndex);
      firstCol = Math.min(anchorCell.cellIndex, focusCell.cellIndex);
      lastCol = Math.max(anchorCell.cellIndex, focusCell.cellIndex);
    }
    this.syncRichHistoryCaret(wrap.closest('.mf-view'));
    var colCount = header.cells.length;
    var tbody = tbl.tBodies[0] || tbl.appendChild(document.createElement('tbody'));

    function makeCell(tag, align) {
      var td = document.createElement(tag);
      if (align) td.style.textAlign = align;
      td.innerHTML = '';
      return td;
    }

    function makeBodyRow() {
      var tr = document.createElement('tr');
      for (var c = 0; c < colCount; c++) tr.appendChild(makeCell('td', header.cells[c].style.textAlign));
      return tr;
    }

    if (act === 'alignLeft' || act === 'alignCenter' || act === 'alignRight') {
      var align = act === 'alignLeft' ? 'left' : act === 'alignCenter' ? 'center' : 'right';
      for (var r = 0; r < tbl.rows.length; r++) {
        if (tbl.rows[r].cells[cIdx]) tbl.rows[r].cells[cIdx].style.textAlign = align;
      }
      this.focusCell(cell, false);
    } else if (act === 'rowBelow' || act === 'rowAbove') {
      var above = act === 'rowAbove';
      var edgeRow = tbl.rows[above ? firstRow : lastRow];
      var newTr = makeBodyRow();
      if (edgeRow === header) {
        tbody.insertBefore(newTr, tbody.firstChild);
      } else {
        edgeRow.parentNode.insertBefore(newTr, above ? edgeRow : edgeRow.nextSibling);
      }
      this.focusCell(newTr.cells[Math.min(cIdx, newTr.cells.length - 1)], true);
    } else if (act === 'rowDel') {
      if (firstRow === 0 && !tbody.rows.length && !(anchorCell && focusCell)) return;
      var promoted = tbl.rows[lastRow + 1];
      if (firstRow === 0 && promoted && promoted.dataset.mfRow &&
          MF.splitTableRow(JSON.parse(promoted.dataset.mfRow)[0]).cells.length > colCount) {
        this.ui.toast('下一行含隐藏列，请在源码模式下调整表头，以免丢失数据。');
        return;
      }
      var nextFocusRow = tbl.rows[lastRow + 1] || tbl.rows[firstRow - 1];
      for (var d = lastRow; d >= Math.max(1, firstRow); d--) tbl.rows[d].remove();
      if (firstRow === 0) {
        var promote = tbody.rows[0];
        for (var p = 0; p < colCount; p++) {
          header.cells[p].innerHTML = promote && promote.cells[p] ? promote.cells[p].innerHTML : '';
        }
        if (promote) promote.remove();
        nextFocusRow = header;
      }
      if (!tbody.rows.length) {
        var blankTr = tbody.appendChild(makeBodyRow());
        if (firstRow > 0) nextFocusRow = blankTr;
      }
      this.focusCell(nextFocusRow.cells[Math.min(cIdx, nextFocusRow.cells.length - 1)], false);
    } else if (act === 'colLeft' || act === 'colRight') {
      var insertPos = act === 'colLeft' ? firstCol : lastCol + 1;
      var insertedCell;
      for (var rr = 0; rr < tbl.rows.length; rr++) {
        var tr = tbl.rows[rr];
        var tag = rr === 0 ? 'th' : 'td';
        var nc = makeCell(tag, '');
        if (rr === 0) nc.textContent = '新列';
        tr.insertBefore(nc, tr.cells[insertPos] || null);
        if (rr === rIdx) insertedCell = nc;
      }
      this.focusCell(insertedCell, false);
    } else if (act === 'colDel') {
      if (colCount <= 1 || (firstCol === 0 && lastCol >= colCount - 1)) {
        var bIdx = this.editing;
        if (!this.commit(false)) return;
        this.doc.applyEdit(bIdx, '');
        return;
      }
      for (var rd = 0; rd < tbl.rows.length; rd++) {
        var cells = tbl.rows[rd].cells;
        for (var cd = Math.min(lastCol, cells.length - 1); cd >= firstCol; cd--) cells[cd].remove();
      }
      var targetCol = Math.min(firstCol, tbl.rows[rIdx].cells.length - 1);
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
    var original = parsed && parsed.fence || '```';
    var marker = original.charAt(0) === '~' ? '~' : '`';
    var runs = content.match(marker === '~' ? /~+/g : /`+/g) || [];
    var length = Math.max(3, original.length);
    for (var run of runs) length = Math.max(length, run.length + 1);
    var fence = marker.repeat(length);
    return (parsed && parsed.indent || '') + fence + (lang ? lang : '') + '\n' + content + '\n' + (parsed && parsed.indent || '') + fence;
  }

  H.buildCodeRaw = buildCodeRaw;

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
    var idx = this.editing;
    var block = this.doc.getBlock(idx);
    if (!el || !block || this.viewport.getMountedElement(idx) !== el) return;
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
      var docId = self.doc.getDocId(), epoch = self.doc.getPartitionEpoch(), revision = self.doc.getRevision(), blockId = block.id;
      var session = this._editSession, body = area.value;
      function isCurrent() {
        return self.doc.getDocId() === docId && self.doc.getPartitionEpoch() === epoch && self.doc.getRevision() === revision && self.editing === idx &&
          self._editSession === session && self._mermaidRequest === request &&
          self.doc.getBlock(idx) && self.doc.getBlock(idx).id === blockId && self.viewport.getMountedElement(idx) === el;
      }
      this._mermaidTimer = setTimeout(function () {
        if (!isCurrent()) return;
        var view = el.querySelector('.mf-view');
        if (view && global.mermaid) {
          if (!view.querySelector('.mf-mermaid')) view.innerHTML = '<div class="mf-mermaid" lang="mermaid"></div>';
          var mBox = view.querySelector('.mf-mermaid');
          var rid = 'mmd-live-' + self.viewport.nextMermaidId();
          Promise.resolve().then(function () { return global.mermaid.render(rid, body); }).then(function (r) {
            if (!isCurrent() || !el.contains(mBox)) return;
            mBox.innerHTML = r.svg;
            self.viewport.invalidate(idx);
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
    if (global.katex && this.ui.getSettings().math !== false) {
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
      if (i !== this.editing) this.viewport.invalidate(i);
      this.markChanged();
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
      this.cleanupWidgets(this.viewport.getMountedElement(bIdx));
      this.doc.convertBlockToEmptyParagraph(bIdx);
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
        this.moveVertical(false, true);
      }
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);
