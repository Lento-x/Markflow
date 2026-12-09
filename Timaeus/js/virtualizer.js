/*!
 * MarkFlow - virtualizer
 * ---------------------------------------------------------------------------
 * Only blocks intersecting the viewport (plus a small overscan) ever exist in
 * the DOM, so a 50 MB file and a 5 KB file carry the same ~40 live nodes.
 * This is the single change that removes Typora's size ceiling: Typora renders
 * the entire document into one tree, so both layout and memory grow with the
 * file, and it refuses to open past 2 MB at all.
 *
 * Heights live in a Fenwick tree, giving O(log n) height updates, O(log n)
 * prefix sums and O(log n) offset-to-index lookup. A flat prefix-sum array
 * would need an O(n) recompute for every measured block, which is exactly the
 * kind of per-frame cost that makes large documents stutter.
 */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});

  /* ====================================================================== *
   * Fenwick height map
   * ====================================================================== */
  function HeightMap(size) {
    this.size = size;
    this.h = new Float64Array(Math.max(0, size));
    this.bit = new Float64Array(Math.max(0, size) + 1);
    this.total = 0;
  }

  HeightMap.prototype._bump = function (i, delta) {
    for (var k = i + 1; k <= this.size; k += k & -k) this.bit[k] += delta;
  };

  HeightMap.prototype.set = function (i, v) {
    if (i < 0 || i >= this.size) return;
    var d = v - this.h[i];
    if (d === 0) return;
    this.h[i] = v;
    this.total += d;
    this._bump(i, d);
  };

  HeightMap.prototype.get = function (i) { return (i >= 0 && i < this.size) ? this.h[i] : 0; };

  /** Sum of heights of blocks [0, i). */
  HeightMap.prototype.prefix = function (i) {
    if (i > this.size) i = this.size;
    var s = 0;
    for (var k = i; k > 0; k -= k & -k) s += this.bit[k];
    return s;
  };

  /** Index of the block containing absolute offset y. */
  HeightMap.prototype.indexAt = function (y) {
    if (this.size === 0) return 0;
    if (y <= 0) return 0;
    if (y >= this.total) return this.size - 1;
    var idx = 0;
    var step = 1;
    while (step <= this.size) step <<= 1;
    for (step >>= 1; step > 0; step >>= 1) {
      var next = idx + step;
      if (next <= this.size && this.bit[next] <= y) { y -= this.bit[next]; idx = next; }
    }
    return idx < this.size ? idx : this.size - 1;
  };

  /** Construct the Fenwick BIT and total from `this.h` in O(n). */
  HeightMap.prototype._buildBit = function () {
    var n = this.size;
    var bit = new Float64Array(n + 1);
    var total = 0;
    for (var k = 0; k < n; k++) {
      var v = this.h[k];
      bit[k + 1] = v;
      total += v;
    }
    for (var i = 1; i <= n; i++) {
      var parent = i + (i & -i);
      if (parent <= n) bit[parent] += bit[i];
    }
    this.bit = bit;
    this.total = total;
    return this;
  };

  /** Fast typed-array splice when blocks are inserted/removed (e.g. Enter/Backspace). */
  HeightMap.prototype.splice = function (idx, removedCount, inserted, estimate) {
    var oldN = this.size;
    var insLen = inserted.length;
    var newN = oldN - removedCount + insLen;
    var newH = new Float64Array(Math.max(0, newN));
    var newIds = new Float64Array(Math.max(0, newN));
    var carry = null;
    if (this.ids && removedCount > 0) {
      carry = new Map();
      var remEnd = Math.min(oldN, idx + removedCount);
      for (var r = idx; r < remEnd; r++) carry.set(this.ids[r], this.h[r]);
    }
    if (idx > 0 && this.h.length) {
      newH.set(this.h.subarray(0, idx), 0);
      if (this.ids) newIds.set(this.ids.subarray(0, idx), 0);
    }
    for (var j = 0; j < insLen; j++) {
      var b = inserted[j];
      newIds[idx + j] = b.id;
      newH[idx + j] = (carry && carry.has(b.id)) ? carry.get(b.id) : estimate(b, idx + j);
    }
    var tailStart = idx + removedCount;
    if (tailStart < oldN && this.h.length) {
      newH.set(this.h.subarray(tailStart, oldN), idx + insLen);
      if (this.ids) newIds.set(this.ids.subarray(tailStart, oldN), idx + insLen);
    }
    this.size = newN;
    this.h = newH;
    this.ids = newIds;
    return this._buildBit();
  };

  /** Rebuild for a new block count, carrying measured heights across by block id unless reset is set. */
  HeightMap.prototype.rebuild = function (blocks, estimate, reset) {
    var n = blocks.length;
    var carry = null;
    if (!reset && this.ids) {
      carry = new Map();
      for (var i = 0; i < this.ids.length; i++) carry.set(this.ids[i], this.h[i]);
    }
    this.size = n;
    this.h = new Float64Array(n);
    this.ids = new Float64Array(n);
    for (var k = 0; k < n; k++) {
      var b = blocks[k];
      this.ids[k] = b.id;
      this.h[k] = (carry && carry.has(b.id)) ? carry.get(b.id) : estimate(b, k);
    }
    return this._buildBit();
  };

  /* ====================================================================== *
   * Virtualizer
   * ====================================================================== */
  function Virtualizer(o) {
    this.scroller = o.scroller;
    this.content = o.content;
    this.blocks = [];
    this.li = null;
    this.opts = o.opts || {};
    this.estimate = o.estimate;
    this.create = o.create;
    this.overscanTop = o.overscanTop || 10;
    this.overscanBottom = o.overscanBottom || 14;
    this.heights = new HeightMap(0);
    this.nodes = new Map();     // block index -> element
    this.pool = [];
    this.first = 0;
    this.last = -1;
    this.scheduled = false;
    this.onRange = o.onRange || null;
    this.onRender = o.onRender || null;
    this.hasDocSelection = o.hasDocSelection || null;
    this._rendering = false;
    this._onScroll = this.requestRender.bind(this);
    this.scroller.addEventListener('scroll', this._onScroll, { passive: true });
    this._ro = null;
    if (global.ResizeObserver) {
      var self = this;
      this._ro = new ResizeObserver(function () { self.invalidateAll(); });
      this._ro.observe(this.scroller);
    }
  }

  function applyNodeY(el, y) {
    var key = y.toFixed(1);
    if (el._lastY === key) return;
    el._lastY = key;
    el.style.transform = 'translateY(' + key + 'px)';
  }

  Virtualizer.prototype.setDocument = function (li, blocks, resetHeights) {
    this.li = li;
    this.blocks = blocks;
    this.releaseAll();
    this.heights.rebuild(blocks, this.estimate, !!resetHeights);
    this.applyTotal();
    this.first = 0; this.last = -1;
    this.render(true);
  };

  /**
   * Swap in a new block array after an edit. Measured heights travel across by
   * block id, so untouched blocks keep their exact heights and the scrollbar
   * does not twitch while you type.
   */
  Virtualizer.prototype.setBlocks = function (blocks) {
    this.blocks = blocks;
    this.releaseAll();
    this.heights.rebuild(blocks, this.estimate);
    this.applyTotal();
    this.first = 0;
    this.last = -1;
    this.render(true);
  };

  Virtualizer.prototype._recycle = function (el) {
    el.remove();
    el.innerHTML = '';
    el.removeAttribute('style');
    el._lastY = null;
    if (this.pool.length < 100) this.pool.push(el);
  };

  Virtualizer.prototype.replaceRange = function (blocks, idx, removedCount, inserted) {
    var delta = inserted.length - removedCount;
    if (blocks.length !== this.heights.size + delta) {
      this.setDocument(this.li, blocks);
      return;
    }
    // Capture scroll anchor BEFORE mutating heights so a stale estimate on an
    // edited block can never shift anchorIdx down the document and cause a jump.
    var off = this.topOffset();
    var savedSt = this.scroller.scrollTop;
    var relSt = Math.max(0, savedSt - off);
    var prevAnchorIdx = this.heights.indexAt(relSt);
    var prevAnchorOff = (savedSt - off) - this.heights.prefix(prevAnchorIdx);
    var editStrictlyAbove = prevAnchorIdx >= idx + removedCount;

    this.blocks = blocks;
    for (var i = idx; i < idx + removedCount; i++) {
      var el = this.nodes.get(i);
      if (el) { this._recycle(el); this.nodes.delete(i); }
    }
    if (delta !== 0) {
      var shifted = [];
      var tail = idx + removedCount;
      this.nodes.forEach(function (nodeEl, oldIdx) {
        if (oldIdx >= tail) shifted.push([oldIdx, nodeEl]);
      });
      for (var s = 0; s < shifted.length; s++) this.nodes.delete(shifted[s][0]);
      for (var s2 = 0; s2 < shifted.length; s2++) {
        var nextIdx = shifted[s2][0] + delta;
        var movedEl = shifted[s2][1];
        movedEl.setAttribute('data-idx', String(nextIdx));
        this.nodes.set(nextIdx, movedEl);
      }
      this.heights.splice(idx, removedCount, inserted, this.estimate);
    } else {
      for (var j = 0; j < inserted.length; j++) {
        var prevId = this.heights.ids ? this.heights.ids[idx + j] : -1;
        if (this.heights.ids) this.heights.ids[idx + j] = inserted[j].id;
        if (prevId !== inserted[j].id) {
          this.heights.set(idx + j, this.estimate(inserted[j], idx + j));
        }
      }
    }
    this.render(true, true);
    // Re-measure boundary neighbors whose sibling-dependent top margins (e.g.
    // first-block or subordinate heading-after-heading) may have changed.
    var check = [0, 1, idx + inserted.length, idx + inserted.length + 1];
    var boundaryChanged = false;
    for (var c = 0; c < check.length; c++) {
      var ci = check[c];
      var cel = this.nodes.get(ci);
      if (!cel || !this.blocks[ci]) continue;
      var cm = this.measure(cel, this.blocks[ci]);
      if (Math.abs(cm - this.heights.get(ci)) > 0.4) {
        this.heights.set(ci, cm);
        boundaryChanged = true;
      }
    }
    if (boundaryChanged) {
      var self2 = this;
      this.nodes.forEach(function (nel, nIdx) {
        applyNodeY(nel, self2.heights.prefix(nIdx));
      });
      this.applyTotal();
    }
    if (editStrictlyAbove) {
      var nextAnchorIdx = Math.max(0, Math.min(this.blocks.length - 1, prevAnchorIdx + delta));
      var want = Math.max(0, off + this.heights.prefix(nextAnchorIdx) + prevAnchorOff);
      if (Math.abs(want - this.scroller.scrollTop) > 0.5) this.scroller.scrollTop = want;
    } else if (Math.abs(savedSt - this.scroller.scrollTop) > 0.5) {
      var maxSt = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
      this.scroller.scrollTop = Math.min(savedSt, maxSt);
    }
  };

  Virtualizer.prototype.count = function () { return this.blocks.length; };

  Virtualizer.prototype.applyTotal = function () {
    this.content.style.height = Math.ceil(this.heights.total) + 'px';
  };

  Virtualizer.prototype.releaseAll = function () {
    var self = this;
    this.nodes.forEach(function (el) { self._recycle(el); });
    this.nodes.clear();
  };

  Virtualizer.prototype.requestRender = function () {
    if (this.scheduled) return;
    this.scheduled = true;
    var self = this;
    requestAnimationFrame(function () { self.scheduled = false; self.render(false); });
  };

  /** Top breathing margin of content inside the scroll container (e.g. #write margin-top). */
  Virtualizer.prototype.topOffset = function () {
    return (this.content && this.content.offsetTop) ? this.content.offsetTop : 0;
  };

  /** Absolute top offset of block i within content. */
  Virtualizer.prototype.topOf = function (i) { return this.heights.prefix(i); };

  Virtualizer.prototype.visibleRange = function () {
    var off = this.topOffset();
    var st = this.scroller.scrollTop - off;
    var vh = this.scroller.clientHeight || 1;
    var first = this.heights.indexAt(Math.max(0, st));
    var last = this.heights.indexAt(Math.max(0, st + vh));
    return { first: first, last: last };
  };

  Virtualizer.prototype.getMountedElement = function (idx) {
    return this.nodes.get(idx) || null;
  };

  Virtualizer.prototype.forEachMounted = function (fn) {
    this.nodes.forEach(function (el, idx) { fn(el, idx); });
  };

  Virtualizer.prototype.isRendering = function () { return !!this._rendering; };

  Virtualizer.prototype.render = function (force, skipReanchor) {
    this._rendering = true;
    try {
      this.renderWindow(force, skipReanchor);
    } finally {
      this._rendering = false;
    }
    if (this.onRender) this.onRender(this.first, this.last);
  };

  Virtualizer.prototype.renderWindow = function (force, skipReanchor) {
    var n = this.blocks.length;
    if (!n) { this.releaseAll(); this.applyTotal(); this.first = 0; this.last = -1; return; }

    var off = this.topOffset();
    var st = this.scroller.scrollTop;
    var relSt = Math.max(0, st - off);
    var vh = this.scroller.clientHeight || 1;

    // Anchor before anything is re-measured, so estimates that turn out wrong
    // above the viewport cannot make the page jump under the reader.
    var anchorIdx = this.heights.indexAt(relSt);
    var anchorOff = (st - off) - this.heights.prefix(anchorIdx);

    var first = Math.max(0, this.heights.indexAt(relSt) - this.overscanTop);
    var last = Math.min(n - 1, this.heights.indexAt(Math.max(0, st + vh - off)) + this.overscanBottom);

    // Preserve blocks spanned by an active non-collapsed selection so scrolling
    // during cross-paragraph drag never recycles the selection anchor.
    var selAnchorIdx = -1, selFocusIdx = -1, selKeepMin = -1, selKeepMax = -1;
    var sel = global.getSelection && global.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed && !(this.hasDocSelection && this.hasDocSelection())) {
      var aEl = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      var fEl = sel.focusNode && (sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement);
      var aBlk = aEl && aEl.closest && this.content.contains(aEl) ? aEl.closest('.mf-block') : null;
      var fBlk = fEl && fEl.closest && this.content.contains(fEl) ? fEl.closest('.mf-block') : null;
      if (aBlk) selAnchorIdx = parseInt(aBlk.getAttribute('data-idx'), 10);
      if (fBlk) selFocusIdx = parseInt(fBlk.getAttribute('data-idx'), 10);
      if (isNaN(selAnchorIdx)) selAnchorIdx = -1;
      if (isNaN(selFocusIdx)) selFocusIdx = -1;
      if (selAnchorIdx >= 0 && selFocusIdx >= 0 && Math.abs(selFocusIdx - selAnchorIdx) <= 48) {
        selKeepMin = Math.min(selAnchorIdx, selFocusIdx);
        selKeepMax = Math.max(selAnchorIdx, selFocusIdx);
      }
    }

    // 1. Drop everything outside the window.
    var self = this;
    this.nodes.forEach(function (el, idx) {
      var keepSel = (idx === selAnchorIdx || idx === selFocusIdx) ||
                    (selKeepMin >= 0 && idx >= selKeepMin && idx <= selKeepMax);
      if ((idx < first || idx > last) && !el.classList.contains('mf-editing') && !keepSel) {
        self._recycle(el);
        self.nodes.delete(idx);
      }
    });

    // 2. Create the missing nodes first, so all writes happen before any reads.
    var fresh = [];
    for (var i = first; i <= last; i++) {
      if (this.nodes.has(i)) continue;
      var b = this.blocks[i];
      var el = this.pool.pop() || document.createElement('div');
      el.className = 'mf-block mf-block-' + b.type;
      el.setAttribute('data-idx', String(i));
      el.setAttribute('data-id', String(b.id));
      // Register before create() so a factory can look its own node up.
      this.nodes.set(i, el);
      this.create(b, i, el);
      // Insert in ascending index order so multi-block selection follows visual order.
      var refNode = null, bestIdx = Infinity;
      this.nodes.forEach(function (candEl, candIdx) {
        if (candIdx > i && candIdx < bestIdx && candEl.parentNode === self.content) {
          bestIdx = candIdx;
          refNode = candEl;
        }
      });
      if (refNode) this.content.insertBefore(el, refNode);
      else this.content.appendChild(el);
      fresh.push(i);
    }

    // 3. One batched read pass: measure, then reposition. Interleaving reads and
    //    writes here is what normally causes forced synchronous layout.
    //    Include mounted siblings right after freshly inserted blocks so
    //    adjacent-block margin rules (e.g. H1 -> H2 when scrolling up) stay exact.
    var toMeasure = fresh.slice();
    if (fresh.length) {
      var seen = new Set(fresh);
      for (var f0 = 0; f0 < fresh.length; f0++) {
        var fi = fresh[f0];
        if (this.nodes.has(fi + 1) && !seen.has(fi + 1)) { seen.add(fi + 1); toMeasure.push(fi + 1); }
        if (this.nodes.has(fi + 2) && !seen.has(fi + 2)) { seen.add(fi + 2); toMeasure.push(fi + 2); }
      }
    }
    var changed = false;
    for (var f = 0; f < toMeasure.length; f++) {
      var idx = toMeasure[f];
      var node = this.nodes.get(idx);
      var measured = this.measure(node, this.blocks[idx]);
      if (Math.abs(measured - this.heights.get(idx)) > 0.4) {
        this.heights.set(idx, measured);
        changed = true;
      }
    }

    // Reposition live nodes whose vertical offset changed.
    this.nodes.forEach(function (el, idx) {
      applyNodeY(el, self.heights.prefix(idx));
    });

    this.applyTotal();

    // 4. Re-anchor only when a measurement above the viewport moved the content.
    if (changed && !skipReanchor) {
      var want = Math.max(0, off + this.heights.prefix(anchorIdx) + anchorOff);
      if (Math.abs(want - this.scroller.scrollTop) > 0.5) this.scroller.scrollTop = want;
    }

    if (this.first !== first || this.last !== last || force) {
      this.first = first; this.last = last;
      if (this.onRange) this.onRange(first, last, this.domNodes());
    }
  };

  /** Blank blocks carry no box in live view; in source mode they hold empty lines. */
  Virtualizer.prototype.measure = function (el, b) {
    if (!el.firstElementChild && (b.type === 'blank' || b.empty)) return 0;
    return el.offsetHeight;
  };

  Virtualizer.prototype.domNodes = function () { return this.nodes.size; };

  /** Force one block (and immediate sibling-dependent neighbors) to re-measure. */
  Virtualizer.prototype.invalidate = function (idx) {
    var el = this.nodes.get(idx);
    if (!el) return;
    var m = this.measure(el, this.blocks[idx]);
    this.heights.set(idx, m);
    for (var d = 1; d <= 2; d++) {
      var nel = this.nodes.get(idx + d);
      if (nel && this.blocks[idx + d]) {
        this.heights.set(idx + d, this.measure(nel, this.blocks[idx + d]));
      }
    }
    this.applyTotal();
    this.requestRender();
  };

  /** Invalidate every live node - used when fonts, theme or width change. */
  Virtualizer.prototype.invalidateAll = function () {
    var self = this;
    this.nodes.forEach(function (el, idx) {
      self.heights.set(idx, self.measure(el, self.blocks[idx]));
    });
    // Off-screen blocks keep their estimates until they enter the viewport.
    this.applyTotal();
    this.requestRender();
  };

  Virtualizer.prototype.scrollToIndex = function (idx, align) {
    if (idx < 0) idx = 0;
    if (idx >= this.blocks.length) idx = this.blocks.length - 1;
    if (idx < 0) return null;
    var off = this.topOffset();
    var vh = this.scroller.clientHeight || 1;
    for (var pass = 0; pass < 4; pass++) {
      var top = off + this.heights.prefix(idx);
      var bh = this.heights.get(idx) || 32;
      var st = this.scroller.scrollTop;
      var targetY;
      if (align === 'nearest') {
        if (pass === 0 && top >= st + 28 && top + bh <= st + vh - 40 && this.nodes.has(idx)) {
          this.render(true, true);
          return this.nodes.get(idx) || null;
        }
        targetY = top < st + 28 ? (idx === 0 ? 0 : top - 28) : (top + bh - vh + 56);
      } else if (align === 'center') {
        targetY = top - Math.max(0, (vh - bh) / 2);
      } else {
        targetY = idx === 0 ? 0 : (top - 24);
      }
      targetY = Math.max(0, targetY);
      if (targetY + vh > off + this.heights.total) {
        this.content.style.height = Math.ceil(Math.max(this.heights.total, targetY + vh - off)) + 'px';
      }
      this.scroller.scrollTop = targetY;
      this.render(true, true);
      if (this.nodes.has(idx)) {
        var realTop = off + this.heights.prefix(idx);
        var realBh = this.heights.get(idx) || 32;
        var desiredY;
        if (align === 'nearest') {
          var curSt = this.scroller.scrollTop;
          if (realTop >= curSt + 16 && realTop + realBh <= curSt + vh - 24) break;
          desiredY = Math.max(0, realTop < curSt + 16 ? (idx === 0 ? 0 : realTop - 28) : (realTop + realBh - vh + 56));
        } else if (align === 'center') {
          desiredY = Math.max(0, realTop - Math.max(0, (vh - realBh) / 2));
        } else {
          desiredY = Math.max(0, idx === 0 ? 0 : (realTop - 24));
        }
        if (Math.abs(desiredY - this.scroller.scrollTop) <= 2) break;
      }
    }
    return this.nodes.get(idx) || null;
  };

  /** Fraction 0..1 of the document scrolled - stable even with estimated heights. */
  Virtualizer.prototype.progress = function () {
    var t = this.heights.total + this.topOffset();
    if (!t) return 0;
    return Math.min(1, Math.max(0, this.scroller.scrollTop / (t - (this.scroller.clientHeight || 1) || 1)));
  };

  Virtualizer.prototype.destroy = function () {
    if (this.scroller && this._onScroll) this.scroller.removeEventListener('scroll', this._onScroll);
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    this.releaseAll();
    this.pool.length = 0;
  };

  MF.HeightMap = HeightMap;
  MF.Virtualizer = Virtualizer;

})(typeof window !== 'undefined' ? window : globalThis);
