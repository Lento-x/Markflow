/* Shared Fenwick index for source lines and viewport heights. */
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

  HeightMap.prototype.clone = function () {
    var copy = new HeightMap(0);
    copy.size = this.size;
    copy.total = this.total;
    copy.h = this.h.slice();
    copy.bit = this.bit.slice();
    if (this.ids) copy.ids = this.ids.slice();
    return copy;
  };

  // Splices replace the backing arrays. Same-size writes only need the
  // overwritten interval to roll back, even for a very large document.
  HeightMap.prototype.checkpoint = function (start, end) {
    var map = this, h = this.h, ids = this.ids, bit = this.bit, total = this.total;
    var saved = end > start ? h.slice(start, end) : null;
    return function () {
      map.size = h.length;
      map.h = h;
      map.ids = ids;
      if (saved) {
        h.set(saved, start);
        HeightMap.prototype._buildBit.call(map);
        bit.set(map.bit);
      }
      map.bit = bit;
      map.total = total;
    };
  };

  MF.HeightMap = HeightMap;
})(globalThis);
