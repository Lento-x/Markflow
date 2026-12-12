/* Timaeus - committed Markdown document and block transactions. */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});

  var STRUCTURAL_EXTENSIONS = ['tables', 'footnotes'];
  function syntaxOptions(opts) {
    var syntax = {};
    STRUCTURAL_EXTENSIONS.forEach(function (key) { syntax[key] = !opts || opts[key] !== false; });
    return syntax;
  }

  function sameSyntax(a, b) {
    return !!a && STRUCTURAL_EXTENSIONS.every(key => a[key] === b[key]);
  }

  // Store positions relative to a movable origin. Front insertions shift the
  // origin and rewrite the short prefix instead of touching the entire suffix.
  class BlockIndex {
    constructor(other) {
      this.positions = new Map(other?.positions);
      this.origin = other?.origin || 0;
    }
    get size() { return this.positions.size; }
    has(id) { return this.positions.has(id); }
    delete(id) { return this.positions.delete(id); }
    get(id) {
      var pos = this.positions.get(id);
      return pos === undefined ? undefined : pos + this.origin;
    }
    set(id, pos) {
      this.positions.set(id, pos - this.origin);
      return this;
    }
    *entries() {
      for (var [id, pos] of this.positions) yield [id, pos + this.origin];
    }
    [Symbol.iterator]() { return this.entries(); }
    rebuild(blocks) {
      this.origin = 0;
      this.positions.clear();
      for (var i = 0; i < blocks.length; i++) this.positions.set(blocks[i].id, i);
    }
  }

  function DocumentModel(opts) {
    this.syntax = syntaxOptions(opts);
    this.syntaxChanged = false;
    this.li = new MF.LineIndex('');
    this.blocks = [];
    this.idIndex = new BlockIndex();
    this.refs = null;
    this.sourceLines = new MF.HeightMap(0);
    this.undoStack = [];
    this.redoStack = [];
    this.revision = 0;
    this.changeSeq = 0;
    this.partitionEpoch = 0;
    this._emptyStates = new WeakMap();
    this.clearCounts();
  }

  function newlineCount(li, b) {
    if (b.raw == null) return Math.min(b.end, li.count - 1) - b.start;
    var n = 0;
    for (var i = b.raw.indexOf('\n'); i >= 0; i = b.raw.indexOf('\n', i + 1)) n++;
    return n;
  }

  function dormantSeparator(blocks, idx) {
    var next = blocks[idx + 1];
    return blocks[idx].type === 'blank' && next && next.ephemeral && next.empty && !next.raw;
  }

  function createEmptyParagraph(line, hadNl) {
    return {
      id: MF.nextBlockId(), type: 'paragraph', start: line || 0, end: (line || 0) + 1,
      raw: '', empty: true, hadNl: !!hadNl, html: null, height: -1, level: 0, text: null
    };
  }
  DocumentModel.createEmptyParagraph = createEmptyParagraph;

  function makeBlankBlock(line, eol) {
    return {
      id: MF.nextBlockId(), type: 'blank', start: line || 0, end: (line || 0) + 1,
      raw: eol, html: null, height: -1, level: 0, text: null
    };
  }

  function blockEol(li, b, fromStart) {
    var raw = b.raw, lf;
    if (raw == null) {
      // Unedited blocks can read the boundary directly from the source index.
      var end = Math.min(b.end, li.count - 1);
      if (b.start >= end) return '';
      raw = li.text;
      lf = li.lineStart(fromStart ? b.start + 1 : end) - 1;
    } else {
      lf = fromStart ? raw.indexOf('\n') : raw.lastIndexOf('\n');
      if (lf < 0) return '';
    }
    return raw.charCodeAt(lf - 1) === 13 ? '\r\n' : '\n';
  }

  function preferredEol(li, blocks, idx, fromStart) {
    var eol = blockEol(li, blocks[idx], fromStart);
    // A placeholder or unterminated line may need to borrow a separator.
    for (var distance = 1; !eol && (idx >= distance || idx + distance < blocks.length); distance++) {
      var prev = blocks[idx - distance], next = blocks[idx + distance];
      eol = (prev && blockEol(li, prev, false)) || (next && blockEol(li, next, true));
    }
    return eol || '\n';
  }

  function copyBlock(b) { return Object.assign({}, b); }

  // The rich editor can clear the live placeholder flags just before committing.
  function rememberEmpty(states, b) {
    if (b.empty) states.set(b, copyBlock(b));
  }

  DocumentModel.prototype.load = function (text) {
    var lexed = MF.lex(text, this.syntax);
    this.loadLexed(lexed.li, lexed.blocks, text);
  };

  DocumentModel.prototype.loadLexed = function (li, blocks, text, opts) {
    if (opts) this.syntax = syntaxOptions(opts);
    this.syntaxChanged = false;
    this._installPartition(li, blocks, text);
    this.undoStack = [];
    this.redoStack = [];
    this.revision = this.changeSeq = 0;
  };

  DocumentModel.prototype._installPartition = function (li, blocks, text) {
    if (!text) {
      if (!blocks.length) blocks = [createEmptyParagraph(0)];
      else {
        blocks[0].type = 'paragraph';
        blocks[0].raw = '';
        blocks[0].empty = true;
      }
    } else {
      blocks = MF.expandBlankBlocks(li, blocks);
    }
    this.refs = MF.collectRefDefs(li, blocks);
    this.partitionEpoch++;
    this.li = li;
    this.blocks = blocks;
    this._emptyStates = new WeakMap();
    this.rebuildIndexes();
    this.clearCounts();
  };

  DocumentModel.prototype._repartition = function (text) {
    var oldLi = this.li, blocks = this.blocks, old = 0;
    var lexed = MF.lex(text, this.syntax);
    var oldLines = this.totalSourceLines(), previousLines = this.sourceLines;
    this.sourceLines = new MF.HeightMap(0);
    this._installPartition(lexed.li, lexed.blocks, text);
    var oldLine = 0, nextLine = 0;
    for (var i = 0; i < this.blocks.length && old < blocks.length; i++) {
      // Match surviving blocks at the same source line. Placeholder and blank
      // blocks may share a source line, so consume only the actual match.
      while (old < blocks.length && oldLine < nextLine) oldLine += previousLines.get(old++);
      for (var k = old; k < blocks.length && oldLine === nextLine; k++) {
        var previous = blocks[k], current = this.blocks[i];
        if (previous.type === current.type && !!previous.empty === !!current.empty &&
            MF.blockText(oldLi, previous) === MF.blockText(this.li, current)) {
          this.idIndex.delete(current.id);
          current.id = previous.id;
          this.idIndex.set(current.id, i);
          while (old <= k) oldLine += previousLines.get(old++);
          break;
        }
        if (previousLines.get(k)) break;
      }
      nextLine += this.sourceLines.get(i);
    }
    var receipt = makeReceipt(0, blocks.length, this.blocks, this.revision, oldLines, this.totalSourceLines(), true, true);
    receipt.fullRefresh = true;
    return receipt;
  };

  DocumentModel.prototype.setSyntax = function (opts) {
    var syntax = syntaxOptions(opts);
    if (sameSyntax(syntax, this.syntax)) return false;
    if (!this.blocks.length) { this.syntax = syntax; return false; }
    // Repartition builds fresh blocks and indexes. Publish them only after
    // parsing and matching surviving IDs both succeed.
    var candidate = Object.assign(Object.create(DocumentModel.prototype), this, { syntax: syntax, syntaxChanged: true });
    candidate._repartition(this.serialize());
    Object.assign(this, candidate);
    return true;
  };

  DocumentModel.prototype.rebuildIndexes = function () {
    this.idIndex = new BlockIndex();
    for (var i = 0; i < this.blocks.length; i++) {
      this.idIndex.set(this.blocks[i].id, i);
      rememberEmpty(this._emptyStates, this.blocks[i]);
    }
    this.sourceLines.rebuild(this.blocks, (b, idx) => dormantSeparator(this.blocks, idx) ? 0 : newlineCount(this.li, b), true);
  };

  DocumentModel.prototype.indexOfId = function (id) { var i = this.idIndex.get(id); return i === undefined ? -1 : i; };
  DocumentModel.prototype.blockCount = function () { return this.blocks.length; };
  DocumentModel.prototype.getBlock = function (idx) { return this.blocks[idx]; };
  DocumentModel.prototype.searchTextAt = function (idx) {
    var b = this.blocks[idx];
    return !b || b.type === 'blank' || b.empty ? null : MF.blockText(this.li, b);
  };
  DocumentModel.prototype.getBlockById = function (id) { return this.getBlock(this.indexOfId(id)); };
  DocumentModel.prototype.sourceLineOf = function (idx) { return this.sourceLines.prefix(idx) + 1; };
  // The index counts LF terminators. Even an empty document has one logical line.
  DocumentModel.prototype.totalSourceLines = function () { return this.sourceLines.total + 1; };
  DocumentModel.prototype.sourceGutter = function (idx, count) {
    var start = this.sourceLineOf(idx), numbers = [];
    for (var i = 0; i < count; i++) numbers.push(start + i);
    return numbers.join('\n');
  };

  DocumentModel.prototype.serializeDraft = function (edit) {
    if (!edit) return this.serialize();
    return this._rawRange(0, edit.idx, edit.text ? edit.idx : undefined) + edit.text + this.serialize(edit.idx + 1);
  };

  DocumentModel.prototype.serialize = function (idx, count) {
    return this._rawRange(idx === undefined ? 0 : idx, count === undefined ? this.blocks.length : count);
  };
  DocumentModel.prototype.canUndo = function () { return this.undoStack.length > 0; };
  DocumentModel.prototype.canRedo = function () { return this.redoStack.length > 0; };
  DocumentModel.prototype.publishCounts = function (revision, epoch, chars, words) {
    if (this.revision !== revision || this.partitionEpoch !== epoch) return false;
    if (words === undefined) this.charCount = chars;
    else this.setCounts(chars, words);
    return true;
  };
  DocumentModel.prototype.setCounts = function (chars, words) {
    this.charCount = chars;
    this.wordCount = words;
    this.countsReady = true;
  };
  DocumentModel.prototype.clearCounts = function () {
    this.charCount = this.wordCount = 0;
    this.countsReady = false;
  };

  DocumentModel.prototype._rawRange = function (idx, count, materializeAt) {
    var out = [];
    for (var i = idx; i < idx + count && i < this.blocks.length; i++) {
      var b = this.blocks[i];
      if (b.empty && !b.raw) continue;
      if (i + 1 !== materializeAt && dormantSeparator(this.blocks, i)) continue;
      out.push(MF.blockText(this.li, b));
    }
    return out.join('');
  };

  function isRefDef(b) { return b.type === 'refdef'; }

  DocumentModel.prototype._measureDeltaStats = function (slice) {
    var chars = 0, words = 0;
    for (var i = 0; i < slice.length; i++) {
      var b = slice[i];
      if (!b || b.empty) continue;
      chars += MF.blockCharLen(this.li, b);
      if (b.type !== 'blank' && !(isRefDef(b) && b.isDataImg)) words += MF.countWords(MF.blockText(this.li, b));
    }
    return { chars: chars, words: words };
  };

  function validRange(blocks, idx, count) {
    return Number.isInteger(idx) && Number.isInteger(count) && idx >= 0 && count > 0 && idx + count <= blocks.length;
  }

  function spliceBlocks(blocks, idx, count, nb) {
    var delta = nb.length - count;
    if (nb.length < 16384) {
      blocks.splice(idx, count, ...nb);
    } else {
      // Large block pastes can exceed the JavaScript function argument limit.
      var oldLength = blocks.length;
      blocks.length = Math.max(oldLength, oldLength + delta);
      blocks.copyWithin(idx + nb.length, idx + count, oldLength);
      for (var insert = 0; insert < nb.length; insert++) blocks[idx + insert] = nb[insert];
      blocks.length = oldLength + delta;
    }
  }

  function updateSpliceIndex(blocks, index, idx, removed, added) {
    for (var r = 0; r < removed.length; r++) index.delete(removed[r].id);
    var delta = added - removed.length;
    var start = idx, end = idx + added;
    if (delta && idx < blocks.length - end) {
      index.origin += delta;
      start = 0;
    } else if (delta) end = blocks.length;
    for (var i = start; i < end; i++) index.set(blocks[i].id, i);
  }

  function spliceIndexed(blocks, index, idx, count, nb) {
    var removed = blocks.slice(idx, idx + count);
    spliceBlocks(blocks, idx, count, nb);
    updateSpliceIndex(blocks, index, idx, removed, nb.length);
  }

  function makeReceipt(idx, count, inserted, revision, oldLines, newLines, touchesRefs, anyHeading) {
    return {
      ok: true, idx: idx, removedCount: count, inserted: inserted, insertedCount: inserted.length,
      delta: inserted.length - count, revision: revision, beforeRevision: revision,
      touchesRefs: touchesRefs, anyHeading: anyHeading, oldLines: oldLines, newLines: newLines,
      lineDelta: newLines - oldLines, fullRefresh: false, focusIndex: idx, totalReplaced: 1
    };
  }

  DocumentModel.prototype._replaceBlocks = function (idx, count, insertedBlocks, exact, beforeCommit, finish) {
    if (!validRange(this.blocks, idx, count)) return null;
    var removed = this.blocks.slice(idx, idx + count);
    var nb = insertedBlocks.map(copyBlock);
    if (!nb.length) nb = [makeBlankBlock(removed[0].start, preferredEol(this.li, this.blocks, idx, true))];
    if (!exact) nb[0].id = removed[0].id;
    var seen = new Set(), touchesRefs = false, anyHeading = false;
    for (var u = 0; u < nb.length; u++) {
      var b = nb[u], id = b.id, existing = this.indexOfId(id);
      if (id == null || seen.has(id) || (existing >= 0 && (existing < idx || existing >= idx + count))) {
        if (exact) return null;
        do { id = MF.nextBlockId(); } while (seen.has(id) || this.idIndex.has(id));
        b.id = id;
      }
      if (finish === undefined && existing >= 0 && this.blocks[existing] === insertedBlocks[u] && id === insertedBlocks[u].id) {
        nb[u] = insertedBlocks[u];
      }
      seen.add(id);
      touchesRefs = touchesRefs || isRefDef(b);
      anyHeading = anyHeading || b.type === 'heading';
    }
    for (var j = 0; j < removed.length; j++) {
      touchesRefs = touchesRefs || isRefDef(removed[j]);
      anyHeading = anyHeading || removed[j].type === 'heading';
    }
    if (typeof beforeCommit === 'function') beforeCommit();
    var beforeStats = this.countsReady ? this._measureDeltaStats(removed) : null;
    var afterStats = this.countsReady ? this._measureDeltaStats(nb) : null;
    var delta = nb.length - count, oldLines = this.totalSourceLines();
    var patchAt = idx > 0 && this.blocks[idx - 1].type === 'blank' ? idx - 1 : idx;
    var patchLine = this.sourceLines.prefix(patchAt);
    var patchLead = patchAt !== idx ? this.blocks[patchAt] : null;
    var patchTail = this.blocks[idx + count];

    if (!exact) {
      var li = this.li, emptyStates = this._emptyStates;
      var change = {
        id: nb[0].id, beforeCount: count, afterCount: nb.length,
        prevId: idx ? this.blocks[idx - 1].id : null,
        nextId: patchTail ? patchTail.id : null,
        beforeBlocks: removed.map(function (b) { return copyBlock(emptyStates.get(b) || b); }),
        afterBlocks: nb.map(copyBlock),
        get before() { return this.beforeBlocks.map(function (b) { return MF.blockText(li, b); }).join(''); },
        get after() { return this.afterBlocks.map(function (b) { return MF.blockText(li, b); }).join(''); }
      };
      // Saved block offsets refer to this specific line index, even if the
      // grammar switches away and back before the history entry is replayed.
      Object.defineProperty(change, 'sourceIndex', { value: li });
      change.patchLine = patchLine;
      Object.defineProperty(change, 'patchText', { value: function (undo) {
        var parts = undo ? this.afterBlocks : this.beforeBlocks;
        var raw = [];
        if (patchLead) raw.push(patchLead);
        raw = raw.concat(parts);
        return raw.map(function (block, at) {
          var next = raw[at + 1] || patchTail;
          if (block.empty && !block.raw || block.type === 'blank' && next && next.ephemeral && next.empty && !next.raw) return '';
          return MF.blockText(li, block);
        }).join('');
      } });
      Object.defineProperty(nb, 'change', { value: change });
    }
    // Internal batch calls omit the finalizer and can discard the whole draft.
    var live = finish !== undefined;
    var lines = this.sourceLines, restoreLines, history, spliced = false;
    if (live) {
      // A structural splice allocates new arrays. An equal-size edit updates
      // only the affected heights and their Fenwick sums in place.
      restoreLines = lines.checkpoint(patchAt, delta ? patchAt : idx + count);
      if (finish) history = preserveEditHistory(this);
    }
    var refs = this.refs, charCount = this.charCount, wordCount = this.wordCount;
    try {
      spliceBlocks(this.blocks, idx, count, nb);
      spliced = true;
      updateSpliceIndex(this.blocks, this.idIndex, idx, removed, nb.length);
      if (delta) lines.splice(idx, count, nb, function () { return 0; });
      for (var k = patchAt; k < idx + nb.length; k++) {
        lines.set(k, dormantSeparator(this.blocks, k) ? 0 : newlineCount(this.li, this.blocks[k]));
      }
      if (beforeStats) {
        this.charCount = Math.max(0, charCount - beforeStats.chars + afterStats.chars);
        this.wordCount = Math.max(0, wordCount - beforeStats.words + afterStats.words);
      }
      if (touchesRefs) this.refs = MF.collectRefDefs(this.li, this.blocks);
      var receipt = makeReceipt(idx, count, nb, this.revision, oldLines, this.totalSourceLines(), touchesRefs, anyHeading);
      for (var b of nb) rememberEmpty(this._emptyStates, b);
      return finish ? finish(receipt) : receipt;
    } catch (err) {
      if (live && spliced) {
        spliceBlocks(this.blocks, idx, nb.length, removed);
        this.idIndex.rebuild(this.blocks);
        restoreLines();
        this.refs = refs;
        this.charCount = charCount;
        this.wordCount = wordCount;
        for (var b of nb) this._emptyStates.delete(b);
        if (history) history();
      }
      throw err;
    }
  };

  // Prebuilt block replacement. Stage mode supports callers that manage their
  // own revision/history boundary. Exact staging keeps the supplied IDs.
  DocumentModel.prototype.replaceBlocks = function (idx, count, blocks, opts) {
    var stage = opts && opts.stage;
    var finish = stage ? null : receipt => this._finishEdit(receipt, !opts || opts.record !== false);
    return this._replaceBlocks(idx, count, blocks, stage && opts.exact, opts && opts.beforeCommit, finish);
  };

  function sameBlock(li, a, b) {
    return a.type === b.type && !!a.empty === !!b.empty && !!a.ephemeral === !!b.ephemeral &&
      !!a.hadNl === !!b.hadNl && a.end - a.start === b.end - b.start &&
      MF.blockText(li, a) === MF.blockText(li, b);
  }

  function unmatchedFrontmatter(li, first) {
    return first.type === 'hr' && /^ {0,3}---[ \t]*\r?\n?$/.test(MF.blockText(li, first));
  }

  DocumentModel.prototype._plainReplacement = function (idx, count, raw, base) {
    var blocks = this.blocks, n = blocks.length, end = idx + count;
    var old = blocks[idx];
    // A plain paragraph between separators cannot change either boundary.
    if (count === 1 && old.type === 'paragraph' && !old.empty && /^\S/.test(raw) &&
        (!idx || blocks[idx - 1].type === 'blank') && (end === n || (blocks[end].type === 'blank' && raw.endsWith('\n'))) &&
        raw.endsWith('\n') === MF.blockText(this.li, old).endsWith('\n') &&
        !(unmatchedFrontmatter(this.li, blocks[0]) && /^ {0,3}(?:---|\.\.\.)[ \t]*\r?$/m.test(raw))) {
      var local = MF.relex(raw, base == null ? this.sourceLines.prefix(idx) : base, end === n, this.syntax);
      if (local.length === 1 && local[0].type === 'paragraph') return local;
    }
    return null;
  };

  DocumentModel.prototype._parseReplacement = function (idx, count, raw) {
    var blocks = this.blocks, n = blocks.length, end = idx + count;
    // A previous list/indented block can look through an entire run of blank
    // lines. Reference definitions and table delimiters also look one line ahead.
    var left = idx, context = 0;
    while (left > 0 && context < 2) {
      var prev = blocks[--left];
      if (!prev.empty && prev.type !== 'blank') context++;
    }
    if (unmatchedFrontmatter(this.li, blocks[0])) left = 0;
    var prefix = this._rawRange(left, idx - left, raw ? idx : undefined) + raw;
    var right = Math.min(n, end + 4), parsed, suffix;
    var base = this.sourceLines.prefix(left);
    for (;;) {
      var text = prefix + this._rawRange(end, right - end);
      var eof = right === n;
      parsed = text ? MF.expandBlankBlocks(null, MF.relex(text, base, eof, this.syntax), {
        hasPrevOutside: left > 0, hasNextOutside: !eof
      }) : [createEmptyParagraph(base)];
      suffix = 0;
      var real = 0;
      while (suffix < right - end && suffix < parsed.length &&
             sameBlock(this.li, blocks[right - 1 - suffix], parsed[parsed.length - 1 - suffix])) {
        var b = blocks[right - 1 - suffix++];
        if (!b.empty && b.type !== 'blank') real++;
      }
      // Two complete, unchanged nonblank blocks restore the scanner's lookahead.
      // A leading YAML delimiter may still close anywhere.
      var openYaml = !base && /^ {0,3}---[ \t]*(?:\r?\n|$)/.test(text) && parsed[0].type !== 'frontmatter';
      if (eof || (real >= 2 && !openYaml)) break;
      right = Math.min(n, right + Math.max(4, right - end));
    }
    // Keep an anchor even when deleting text coalesces both neighboring blocks.
    var skip = 0;
    while (left + skip < idx && skip + 1 < parsed.length &&
           sameBlock(this.li, blocks[left + skip], parsed[skip])) skip++;
    suffix = Math.min(suffix, parsed.length - skip - 1);
    return { idx: left + skip, count: right - suffix - left - skip,
      blocks: parsed.slice(skip, parsed.length - suffix) };
  };

  DocumentModel.prototype._replaceRange = function (idx, count, newRaw, beforeCommit, finish) {
    if (!validRange(this.blocks, idx, count)) return null;
    var plan, plain = this._plainReplacement(idx, count, newRaw);
    if (plain) {
      plan = { idx: idx, count: count, blocks: plain };
    } else {
      plan = this._parseReplacement(idx, count, newRaw);
    }
    return this._replaceBlocks(plan.idx, plan.count, plan.blocks, false, beforeCommit, finish);
  };

  DocumentModel.prototype._record = function (op, receipt) {
    op.beforeRevision = receipt.beforeRevision;
    op.afterRevision = receipt.revision;
    this.undoStack.push(op);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
  };

  function preserveEditHistory(doc) {
    var revision = doc.revision, seq = doc.changeSeq;
    var undo = doc.undoStack, redo = doc.redoStack;
    var undoEntries = undo.slice(), redoEntries = redo.slice();
    return function () {
      doc.revision = revision;
      doc.changeSeq = seq;
      doc.undoStack = undo;
      doc.redoStack = redo;
      undo.length = undoEntries.length;
      redo.length = redoEntries.length;
      for (var i = 0; i < undoEntries.length; i++) undo[i] = undoEntries[i];
      for (var j = 0; j < redoEntries.length; j++) redo[j] = redoEntries[j];
    };
  }

  DocumentModel.prototype._finishEdit = function (receipt, record, focusIndex) {
    if (!receipt) return null;
    receipt.revision = this.revision = ++this.changeSeq;
    if (focusIndex !== undefined) receipt.focusIndex = focusIndex;
    if (record) this._record(receipt.inserted.change, receipt);
    return receipt;
  };

  DocumentModel.prototype.applyEdit = function (idx, newRaw, opts) {
    if (!validRange(this.blocks, idx, 1) || typeof newRaw !== 'string') return null;
    var old = this.blocks[idx];
    if (!old.empty && MF.blockRaw(this.li, old) === newRaw) return null;
    return this._replaceRange(idx, 1, newRaw, opts && opts.beforeCommit, receipt =>
      this._finishEdit(receipt, !opts || opts.record !== false, Math.min(idx, this.blocks.length - 1)));
  };

  DocumentModel.prototype.splitBlockIntoTwo = function (idx, leftMd, rightMd, opts) {
    if (!validRange(this.blocks, idx, 1)) return null;
    var old = this.blocks[idx];
    var beforeRaw = old.empty ? '' : MF.blockRaw(this.li, old);
    var eol = preferredEol(this.li, this.blocks, idx, false);
    var base = this.sourceLines.prefix(idx);
    var left = leftMd ? MF.relex(leftMd + eol, base, false, this.syntax) : [createEmptyParagraph(base, true)];
    var blank = makeBlankBlock(base + 1, eol);
    var right = rightMd ? MF.relex(rightMd + eol, base + 2, false, this.syntax) : [createEmptyParagraph(base + 2, /\n$/.test(beforeRaw))];
    if (rightMd && opts && opts.emptyBeforeRight) {
      // Caret was at the end of a line that still has content after it: open an empty paragraph in between.
      right = [createEmptyParagraph(base + 2, true), makeBlankBlock(base + 3, eol)].concat(MF.relex(rightMd + eol, base + 4, false, this.syntax));
    }
    return this._replaceBlocks(idx, 1, left.concat([blank], right), false, opts && opts.beforeCommit, receipt =>
      this._finishEdit(receipt, true, idx + left.length + 1));
  };

  DocumentModel.prototype.appendEmptyParagraphAfter = function (idx, ephemeral, opts) {
    if (!validRange(this.blocks, idx, 1)) return null;
    var old = this.blocks[idx];
    var beforeRaw = old.empty ? '' : MF.blockRaw(this.li, old);
    var eol = preferredEol(this.li, this.blocks, idx, false);
    var oldClone = Object.assign({}, old, { raw: beforeRaw || eol, empty: !!old.empty });
    if (!oldClone.empty && !/\n$/.test(oldClone.raw)) oldClone.raw += eol;
    var blank = makeBlankBlock(old.end || 1, eol);
    var empty = createEmptyParagraph((old.end || 1) + 1, true);
    if (ephemeral) empty.ephemeral = true;
    return this._replaceBlocks(idx, 1, [oldClone, blank, empty], false, opts && opts.beforeCommit, receipt =>
      this._finishEdit(receipt, true, idx + 2));
  };

  DocumentModel.prototype.insertEmptyParagraphBefore = function (idx, opts) {
    if (!validRange(this.blocks, idx, 1)) return null;
    var old = this.blocks[idx];
    var beforeRaw = old.empty ? '' : MF.blockRaw(this.li, old);
    var empty = createEmptyParagraph(old.start || 0);
    var blank = makeBlankBlock((old.start || 0) + 1, preferredEol(this.li, this.blocks, idx, true));
    var oldClone = Object.assign({}, old, { id: MF.nextBlockId(), raw: beforeRaw });
    return this._replaceBlocks(idx, 1, [empty, blank, oldClone], false, opts && opts.beforeCommit, receipt =>
      this._finishEdit(receipt, true, idx));
  };

  DocumentModel.prototype.convertBlockToEmptyParagraph = function (idx, opts) {
    if (!validRange(this.blocks, idx, 1)) return null;
    var old = this.blocks[idx];
    if (old.type === 'paragraph' && old.empty && !old.raw && !old.hadNl && !old.ephemeral) return null;
    return this._replaceBlocks(idx, 1, [createEmptyParagraph(old.start || 0)], false, opts && opts.beforeCommit, receipt =>
      this._finishEdit(receipt, true));
  };

  DocumentModel.prototype.removeEmptyBlockAt = function (idx, opts) {
    if (!validRange(this.blocks, idx, 1) || idx === 0) return null;
    var start = this.blocks[idx - 1].type === 'blank' ? idx - 1 : idx;
    if (start > 0) start--; // Anchor onto the preceding real block.
    var anchor = this.blocks[start];
    var keepRaw = anchor.empty ? '' : MF.blockRaw(this.li, anchor);
    return this._replaceRange(start, idx - start + 1, keepRaw, opts && opts.beforeCommit, receipt =>
      this._finishEdit(receipt, true, start));
  };

  DocumentModel.prototype.mergeBlocks = function (firstIdx, lastIdx, raw, opts) {
    if (!Number.isInteger(lastIdx) || typeof raw !== 'string') return null;
    return this._replaceRange(firstIdx, lastIdx - firstIdx + 1, raw, opts && opts.beforeCommit, receipt =>
      this._finishEdit(receipt, true));
  };

  DocumentModel.prototype._finishRangeBatch = function (changes) {
    // Reparse the structural changes together so their boundaries can interact.
    var first = null, end = 0;
    for (var i = 0; i < changes.length; i++) {
      var change = changes[i];
      if (!change.needsContext) continue;
      var idx = this.indexOfId(change.id);
      if (first === null) first = idx;
      end = idx + change.afterCount;
    }
    if (first === null) return null;
    var count = end - first;
    var plan = this._parseReplacement(first, count, this._rawRange(first, count));
    // Align at byte offsets to retain IDs and source slices between matches.
    var old = plan.idx, oldEnd = old + plan.count, offset = 0, oldOffset = 0;
    for (var j = 0; j < plan.blocks.length; j++) {
      var b = plan.blocks[j];
      while (old < oldEnd && oldOffset < offset) oldOffset += MF.blockCharLen(this.li, this.blocks[old++]);
      if (old < oldEnd && offset === oldOffset && sameBlock(this.li, this.blocks[old], b)) {
        plan.blocks[j] = this.blocks[old++];
        oldOffset += MF.blockCharLen(this.li, b);
      }
      offset += MF.blockCharLen(this.li, b);
    }
    if (plan.count === plan.blocks.length &&
        plan.blocks.every(function (b, k) { return b === this.blocks[plan.idx + k]; }, this)) return null;
    return this._replaceBlocks(plan.idx, plan.count, plan.blocks);
  };

  function extendReceipt(range, next) {
    // The envelope is in post-splice coordinates. Extend it in the next splice's
    // input coordinates, then shift its end by that splice's delta.
    var end = Math.max(range.idx + range.insertedCount, next.idx + next.removedCount) + next.delta;
    range.idx = Math.min(range.idx, next.idx);
    range.delta += next.delta;
    range.insertedCount = end - range.idx;
    range.removedCount = range.insertedCount - range.delta;
    range.touchesRefs = range.touchesRefs || next.touchesRefs;
    range.anyHeading = range.anyHeading || next.anyHeading;
    range.newLines = next.newLines;
  }

  /**
   * The callback receives (raw, block, idx) and returns { text, count } for a
   * replacement. It must not mutate the document. All replacements undo together.
   */
  DocumentModel.prototype.applyBatchReplace = function (replaceBlock, opts) {
    var revision = this.revision, epoch = this.partitionEpoch, seq = this.changeSeq;
    var plans = [], total = 0, shift = 0, lineShift = 0, structural = 0;
    // Callers see the index after prior local replacements. Shared boundaries
    // are deliberately resolved only after the final callback.
    for (var i = 0; i < this.blocks.length; i++) {
      var b = this.blocks[i];
      if (!b || b.type === 'blank' || b.empty) continue;
      var raw = MF.blockText(this.li, b);
      var res = replaceBlock(raw, b, i + shift);
      if (!res || !res.count || typeof res.text !== 'string' || res.text === raw) continue;
      var base = this.sourceLines.prefix(i) + lineShift;
      var plain = this._plainReplacement(i, 1, res.text, base);
      var local = plain || (res.text ? MF.relex(res.text, base, false, this.syntax) : [createEmptyParagraph(base)]);
      local[0].id = b.id;
      plans.push({ idx: i, blocks: local, needsContext: !plain });
      if (!plain) structural++;
      total += res.count;
      shift += local.length - 1;
      lineShift -= this.sourceLines.get(i);
      for (var part of local) lineShift += newlineCount(this.li, part);
    }
    if (!plans.length || this.revision !== revision || this.partitionEpoch !== epoch || this.changeSeq !== seq) return null;
    var staged = Object.assign(Object.create(DocumentModel.prototype), {
      li: this.li, _emptyStates: this._emptyStates, syntax: this.syntax,
      blocks: this.blocks.slice(), idIndex: new BlockIndex(this.idIndex),
      sourceLines: this.sourceLines.clone(), refs: this.refs,
      countsReady: this.countsReady, charCount: this.charCount, wordCount: this.wordCount,
      revision: revision, changeSeq: seq
    });
    var range, batch = [];
    var first = plans[0].idx, span = plans[plans.length - 1].idx - first + 1;
    // Bound extra history for distant matches. Dense structural edits share
    // one splice and one inverse, avoiding repeated suffix and Fenwick rebuilds.
    if (structural >= 32 && span <= plans.length * 16) {
      var combined = [], cursor = first;
      for (var plan of plans) {
        while (cursor < plan.idx) combined.push(this.blocks[cursor++]);
        for (var block of plan.blocks) combined.push(block);
        cursor++;
      }
      range = staged._replaceBlocks(first, span, combined);
      range.inserted.change.needsContext = true;
      batch.push(range.inserted.change);
    } else {
      for (var step of plans) {
        var receipt = staged._replaceBlocks(step.idx + (range ? range.delta : 0), 1, step.blocks);
        receipt.inserted.change.needsContext = step.needsContext;
        batch.push(receipt.inserted.change);
        if (range) extendReceipt(range, receipt);
        else range = receipt;
      }
    }

    var normalized = this._finishRangeBatch.call(staged, batch);
    if (normalized) {
      batch.push(normalized.inserted.change);
      extendReceipt(range, normalized);
    }
    // A disjoint batch exposes one equivalent splice, including unchanged
    // blocks between its endpoints.
    if (range.idx === 0 && range.insertedCount === staged.blocks.length) {
      range.inserted = staged.blocks;
    } else if (normalized && normalized.idx === range.idx && normalized.insertedCount === range.insertedCount) {
      range.inserted = normalized.inserted;
    } else if (batch.length > 1) {
      range.inserted = staged.blocks.slice(range.idx, range.idx + range.insertedCount);
    }
    range.lineDelta = range.newLines - range.oldLines;
    range.focusIndex = range.idx;
    range.fullRefresh = true;
    range.totalReplaced = total;
    staged._finishEdit(range, false);
    var op = { batch: batch, totalReplaced: total };

    var previous = {
      blocks: this.blocks, idIndex: this.idIndex, sourceLines: this.sourceLines, refs: this.refs,
      charCount: this.charCount, wordCount: this.wordCount,
      revision: this.revision, changeSeq: this.changeSeq, undoStack: this.undoStack, redoStack: this.redoStack
    };
    // Record on separate stacks so history pruning and redo clearing can be rolled back.
    staged.undoStack = previous.undoStack.slice();
    staged.redoStack = previous.redoStack.slice();
    var fields = Object.keys(previous);
    if (opts && typeof opts.beforeCommit === 'function') opts.beforeCommit();
    if (this.revision !== revision || this.partitionEpoch !== epoch || this.changeSeq !== seq) return null;
    try {
      for (var field of fields) this[field] = staged[field];
      this._record(op, range);
    } catch (err) {
      for (var field of fields) {
        if (this[field] !== previous[field]) this[field] = previous[field];
      }
      throw err;
    }
    return range;
  };

  function historyRange(li, blocks, index, op, undo) {
    if (!op || !Array.isArray(op.beforeBlocks) || !Array.isArray(op.afterBlocks)) return null;
    var from = undo ? op.afterBlocks : op.beforeBlocks, to = undo ? op.beforeBlocks : op.afterBlocks;
    var idx = index.get(op.id);
    if (!to.length || !validRange(blocks, idx, from.length) ||
        op.beforeCount !== op.beforeBlocks.length || op.afterCount !== op.afterBlocks.length ||
        !from[0] || !to[0] || from[0].id !== op.id || to[0].id !== op.id ||
        (idx ? blocks[idx - 1].id : null) !== op.prevId ||
        (blocks[idx + from.length] ? blocks[idx + from.length].id : null) !== op.nextId) return null;
    for (var k = 0; k < from.length; k++) {
      var live = blocks[idx + k];
      if (!from[k] || live.id !== from[k].id || index.get(live.id) !== idx + k || !sameBlock(li, live, from[k])) return null;
    }
    var ids = new Set();
    for (var j = 0; j < to.length; j++) {
      if (!to[j]) return null;
      var id = to[j].id, pos = index.get(id);
      if (id == null || ids.has(id) || (pos !== undefined && (pos < idx || pos >= idx + from.length))) return null;
      ids.add(id);
    }
    return { idx: idx, count: from.length, blocks: to };
  }

  DocumentModel.prototype._replaySourceHistory = function (op, undo, opts, finish) {
    if (!this.syntaxChanged) return null;
    var steps = op.batch ? (undo ? op.batch.slice().reverse() : op.batch) : [op];
    var text = this.serialize();
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i];
      if (!step.patchText) return null;
      var li = new MF.LineIndex(text);
      var at = li.lineStart(step.patchLine);
      if (at === undefined) return null;
      var before = step.patchText(undo);
      if (!text.startsWith(before, at)) return null;
      text = text.slice(0, at) + step.patchText(!undo) + text.slice(at + before.length);
    }
    if (opts && opts.beforeCommit) opts.beforeCommit();
    var previous = {
      sourceLines: this.sourceLines, partitionEpoch: this.partitionEpoch, li: this.li, blocks: this.blocks, idIndex: this.idIndex, refs: this.refs, _emptyStates: this._emptyStates,
      charCount: this.charCount, wordCount: this.wordCount, countsReady: this.countsReady
    };
    var restoreHistory = preserveEditHistory(this);
    try {
      return finish(this._repartition(text));
    } catch (err) {
      Object.assign(this, previous);
      restoreHistory();
      throw err;
    }
  };

  DocumentModel.prototype._replayHistory = function (undo, opts) {
    var stack = undo ? this.undoStack : this.redoStack, op = stack[stack.length - 1];
    if (!op || this.revision !== (undo ? op.afterRevision : op.beforeRevision)) return null;
    var plan;
    if (op.batch && op.batch.every(step => step.sourceIndex === this.li)) {
      if (!op.batch.length) return null;
      // Validate overlapping ranges against each intermediate state off-document.
      var draft = this.blocks.slice(), index = new BlockIndex(this.idIndex);
      for (var i = 0; i < op.batch.length; i++) {
        var sub = op.batch[undo ? op.batch.length - 1 - i : i];
        plan = historyRange(this.li, draft, index, sub, undo);
        if (!plan) break;
        spliceIndexed(draft, index, plan.idx, plan.count, plan.blocks);
      }
      if (plan) {
        var first = 0, tail = 0;
        while (first < draft.length && draft[first] === this.blocks[first]) first++;
        while (tail < draft.length - first && tail < this.blocks.length - first &&
               draft[draft.length - 1 - tail] === this.blocks[this.blocks.length - 1 - tail]) tail++;
        plan = { idx: first, count: this.blocks.length - first - tail, blocks: draft.slice(first, draft.length - tail) };
      }
    } else if (op.sourceIndex === this.li) {
      plan = historyRange(this.li, this.blocks, this.idIndex, op, undo);
    }
    var finish = receipt => {
      stack.pop();
      (undo ? this.redoStack : this.undoStack).push(op);
      receipt.revision = this.revision = undo ? op.beforeRevision : op.afterRevision;
      if (op.batch) receipt.totalReplaced = op.totalReplaced;
      return receipt;
    };
    return plan ? this._replaceBlocks(plan.idx, plan.count, plan.blocks, true, opts && opts.beforeCommit, finish) :
      this._replaySourceHistory(op, undo, opts, finish);
  };

  DocumentModel.prototype.undo = function (opts) { return this._replayHistory(true, opts); };
  DocumentModel.prototype.redo = function (opts) { return this._replayHistory(false, opts); };

  MF.DocumentModel = DocumentModel;
})(globalThis);
