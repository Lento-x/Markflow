'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

assert.equal(typeof window, 'undefined');
assert.equal(typeof document, 'undefined');
require('../js/document-model.js');
require('../js/lexer.js');
require('../js/height-map.js');

const MF = globalThis.MF;
const FENCE = String.fromCharCode(96).repeat(3);

function load(text) {
  const doc = new MF.DocumentModel();
  doc.load(text);
  return doc;
}

function state(doc) {
  return doc.blocks.map(b => [b.id, b.type, MF.blockText(doc.li, b), b.empty, b.ephemeral, b.hadNl]);
}

function partition(doc) {
  return doc.blocks.map(b => [b.type, MF.blockText(doc.li, b), b.closed, b.level]);
}

function checkIndexes(doc) {
  assert.equal(doc.blockCount(), doc.blocks.length);
  assert.equal(doc.idIndex.size, doc.blocks.length);
  for (const [i, block] of doc.blocks.entries()) {
    assert.equal(doc.getBlock(i), block);
    assert.equal(doc.getBlockById(block.id), block);
    assert.equal(doc.indexOfId(block.id), i);
    assert.equal(doc.sourceLineOf(i), doc.serialize(0, i).split('\n').length);
  }
  assert.equal(doc.totalSourceLines(), doc.serialize().split('\n').length);
}

function checkReceipt(doc, before, receipt) {
  assert.equal(receipt.ok, true);
  assert.equal(receipt.beforeRevision, before.revision);
  assert.equal(receipt.revision, doc.revision);
  assert.equal(receipt.oldLines, before.lines);
  assert.equal(receipt.newLines, doc.totalSourceLines());
  assert.equal(receipt.lineDelta, receipt.newLines - receipt.oldLines);
  assert.equal(receipt.delta, receipt.insertedCount - receipt.removedCount);
  assert.equal(receipt.insertedCount, receipt.inserted.length);
  const ids = before.ids.slice();
  ids.splice(receipt.idx, receipt.removedCount, ...receipt.inserted.map(b => b.id));
  assert.deepEqual(ids, doc.blocks.map(b => b.id));
  checkIndexes(doc);
  return receipt;
}

function transact(doc, fn) {
  const before = { revision: doc.revision, lines: doc.totalSourceLines(), ids: doc.blocks.map(b => b.id) };
  return checkReceipt(doc, before, fn());
}

function batchState(doc) {
  return {
    text: doc.serialize(), blocks: state(doc), idIndex: new Map(doc.idIndex),
    sourceLines: doc.blocks.map((_, i) => doc.sourceLineOf(i)), totalSourceLines: doc.totalSourceLines(),
    refs: structuredClone(doc.refs), countsReady: doc.countsReady,
    charCount: doc.charCount, wordCount: doc.wordCount, revision: doc.revision
  };
}

function assertEditFailure(doc, error, run) {
  const before = batchState(doc);
  const changeSeq = doc.changeSeq;
  const history = structuredClone([doc.undoStack, doc.redoStack]);
  const availability = [doc.canUndo(), doc.canRedo()];
  const blocks = doc.blocks.slice();
  const undo = doc.undoStack.slice(), redo = doc.redoStack.slice();
  const fields = ['li', 'blocks', 'idIndex', 'sourceLines', 'refs', '_emptyStates', 'undoStack', 'redoStack'];
  const references = fields.map(field => doc[field]);
  const { h, bit, ids, total, size } = doc.sourceLines;
  const lineArrays = [h.slice(), bit.slice(), ids.slice()];

  assert.throws(run, err => err === error);
  assert.deepEqual(batchState(doc), before);
  assert.equal(doc.changeSeq, changeSeq);
  assert.deepEqual([doc.undoStack, doc.redoStack], history);
  assert.deepEqual([doc.canUndo(), doc.canRedo()], availability);
  fields.forEach((field, i) => assert.equal(doc[field], references[i], field));
  for (const [i, field] of ['h', 'bit', 'ids'].entries()) {
    assert.equal(doc.sourceLines[field], [h, bit, ids][i]);
    assert.deepEqual(doc.sourceLines[field], lineArrays[i]);
  }
  assert.deepEqual([doc.sourceLines.total, doc.sourceLines.size], [total, size]);
  blocks.forEach((block, i) => assert.equal(doc.blocks[i], block));
  undo.forEach((op, i) => assert.equal(doc.undoStack[i], op));
  redo.forEach((op, i) => assert.equal(doc.redoStack[i], op));
}

function structuralBatchDocument() {
  const text = 'alpha open\n\n# inside\n\nalpha close\n\n[link]: https://example.com/old\n\nlast';
  const doc = load(text);
  doc.setCounts(text.length, MF.countWords(text));
  return doc;
}

function replaceFenceAndRef(raw, block) {
  if (raw === 'alpha open\n') return { text: FENCE + 'txt\nbody\n', count: 1 };
  if (raw === 'alpha close\n') return { text: FENCE + '\n', count: 1 };
  if (block.type === 'refdef') return { text: '[link]: https://example.com/new\n', count: 1 };
  return null;
}

test('loads ordinary, empty, terminal LF and CRLF Markdown without a DOM', () => {
  assert.equal(typeof window, 'undefined');
  assert.equal(typeof document, 'undefined');
  assert.equal(process.versions.electron, undefined);
  assert.equal(typeof MF.App, 'undefined');
  for (const text of ['first\n\n# second', '', 'end\n', 'end\n\n', '\n',
    '# first\r\n\r\nsecond', '\r\n\r\nend\r\n', '  \r\n\r\n']) {
    const doc = load(text);
    assert.equal(doc.serialize(), text);
    assert.equal(doc.revision, 0);
    assert.equal(doc.changeSeq, 0);
    assert.equal(doc.getBlockById(-1), undefined);
    assert.equal(doc.indexOfId(-1), -1);
    checkIndexes(doc);
    if (!text) assert.equal(doc.getBlock(0).empty, true);
  }

  const doc = load('old');
  doc.applyEdit(0, 'new');
  doc.undo();
  doc.setCounts(3, 1);
  const text = '[picture]: https://example.com/image.png\n\n';
  const lexed = MF.lex(text);
  doc.loadLexed(lexed.li, lexed.blocks, text);
  assert.equal(doc.li, lexed.li);
  assert.equal(doc.serialize(), text);
  assert.equal(doc.refs.picture.url, 'https://example.com/image.png');
  assert.deepEqual([doc.revision, doc.changeSeq, doc.charCount, doc.wordCount], [0, 0, 0, 0]);
  assert.equal(doc.countsReady, false);
  assert.equal(doc.canUndo(), false);
  assert.equal(doc.canRedo(), false);
});

test('edits with stable anchors, shifts source lines and maintains ready counts', () => {
  const original = 'one\r\n\r\nlast';
  const doc = load(original);
  const before = state(doc);
  const first = doc.getBlock(0);
  const last = doc.getBlock(2);
  const sourceLine = last.start;
  doc.setCounts(original.length, 2);
  const editedRaw = 'one two\r\nthree\r\n';
  const edit = transact(doc, () => doc.applyEdit(0, editedRaw));
  assert.deepEqual([edit.idx, edit.removedCount, edit.focusIndex, edit.lineDelta], [0, 1, 0, 1]);
  assert.equal(edit.fullRefresh, false);
  assert.equal(edit.anyHeading, false);
  assert.equal(edit.touchesRefs, false);
  assert.equal(doc.getBlock(0).id, first.id);
  assert.equal(doc.getBlock(2), last);
  assert.equal(last.start, sourceLine);
  assert.equal(doc.sourceGutter(2, 2), '4\n5');
  assert.deepEqual([doc.charCount, doc.wordCount], [doc.serialize().length, 4]);
  const after = state(doc);

  const undo = transact(doc, () => doc.undo());
  assert.deepEqual([undo.beforeRevision, undo.revision, doc.changeSeq], [1, 0, 1]);
  assert.deepEqual(state(doc), before);
  assert.deepEqual([doc.charCount, doc.wordCount], [original.length, 2]);
  assert.equal(doc.sourceGutter(2, 1), '3');
  const redo = transact(doc, () => doc.redo());
  assert.deepEqual([redo.beforeRevision, redo.revision, doc.changeSeq], [0, 1, 1]);
  assert.deepEqual(state(doc), after);
  assert.deepEqual([doc.charCount, doc.wordCount], [doc.serialize().length, 4]);

  doc.undo();
  const branch = transact(doc, () => doc.applyEdit(0, 'branch\r\n'));
  assert.deepEqual([branch.beforeRevision, branch.revision, doc.changeSeq], [0, 2, 2]);
  assert.equal(doc.canRedo(), false);
  const unrecorded = transact(doc, () => doc.applyEdit(0, 'unrecorded\r\n', { record: false }));
  assert.equal(unrecorded.revision, 3);
  assert.equal(doc.undoStack.length, 1);
  assert.equal(doc.undo(), null);
  doc.clearCounts();
  assert.equal(doc.countsReady, false);
});

test('split can open an empty paragraph before the right-hand content in one undo step', () => {
  const doc = load('one two');
  const original = state(doc);
  const split = transact(doc, () => doc.splitBlockIntoTwo(0, 'one', 'two', { emptyBeforeRight: true }));
  assert.equal(split.focusIndex, 2);
  assert.equal(doc.getBlock(2).type, 'paragraph');
  assert.equal(doc.getBlock(2).empty, true);
  assert.equal(doc.getBlock(4).type, 'paragraph');
  assert.ok(/two/.test(doc.serialize()));
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), original);
});

test('split uses the local line ending and keeps supplied internal separators', () => {
  const cases = [
    ['one two\r\n', 0, 'one', 'two', {}, 'one\r\n\r\ntwo\r\n'],
    ['one two\r\n', 0, 'one', 'two', { emptyBeforeRight: true }, 'one\r\n\r\n\r\ntwo\r\n'],
    ['# earlier\n\none two\r\n\r\n# later\n', 2, 'one', 'two', {},
      '# earlier\n\none\r\n\r\ntwo\r\n\r\n# later\n'],
    ['# earlier\n\r\none two', 2, 'one', 'two', {}, '# earlier\n\r\none\r\n\r\ntwo\r\n'],
    ['one\r\ntwo three\n', 0, 'one\r\ntwo', 'three', {}, 'one\r\ntwo\n\nthree\n'],
    ['one\r\ntwo three', 0, 'one\r\ntwo', 'three', {}, 'one\r\ntwo\r\n\r\nthree\r\n'],
    ['one', 0, 'one', '', {}, 'one\n\n']
  ];
  for (const [original, idx, left, right, opts, expected] of cases) {
    const doc = load(original);
    transact(doc, () => doc.splitBlockIntoTwo(idx, left, right, opts));
    assert.equal(doc.serialize(), expected);
    transact(doc, () => doc.undo());
    assert.equal(doc.serialize(), original);
    transact(doc, () => doc.redo());
    assert.equal(doc.serialize(), expected);
  }
});

test('consecutive Enter at a CRLF heading and its empty paragraph keeps CRLF through reopen', () => {
  const original = '### first\r\n\r\n### second\r\n';
  const doc = load(original);
  const first = transact(doc, () => doc.splitBlockIntoTwo(0, '### first', ''));
  assert.equal(doc.serialize(), '### first\r\n\r\n\r\n### second\r\n');
  transact(doc, () => doc.splitBlockIntoTwo(first.focusIndex, '', ''));
  const saved = '### first\r\n\r\n\r\n\r\n### second\r\n';
  assert.equal(doc.serialize(), saved);
  const reopened = load(saved);
  assert.equal(reopened.serialize(), saved);
  assert.equal(reopened.blocks.filter(block => block.empty).length, 2);
  checkIndexes(reopened);
});

test('insert, append and empty replacement take their separators from live blocks', () => {
  const original = '# first\n\r\nlast';
  const doc = load(original);
  const inserted = transact(doc, () => doc.insertEmptyParagraphBefore(2));
  assert.equal(doc.serialize(), '# first\n\r\n\r\nlast');
  transact(doc, () => doc.undo());
  assert.equal(doc.serialize(), original);
  transact(doc, () => doc.redo());
  assert.equal(doc.serialize(), '# first\n\r\n\r\nlast');

  const last = inserted.focusIndex + 2;
  transact(doc, () => doc.applyEdit(last, 'last\n'));
  const appended = transact(doc, () => doc.appendEmptyParagraphAfter(last, true));
  assert.equal(doc.serialize(), '# first\n\r\n\r\nlast\n');
  const empty = doc.getBlock(appended.focusIndex);
  empty.empty = empty.ephemeral = false;
  transact(doc, () => doc.applyEdit(appended.focusIndex, 'new tail'));
  assert.equal(doc.serialize(), '# first\n\r\n\r\nlast\n\nnew tail');

  const crlf = load('# first\r\n\r\nlast');
  transact(crlf, () => crlf.appendEmptyParagraphAfter(2, false));
  assert.equal(crlf.serialize(), '# first\r\n\r\nlast\r\n\r\n');
  transact(crlf, () => crlf.undo());
  transact(crlf, () => crlf.replaceBlocks(2, 1, []));
  assert.equal(crlf.serialize(), '# first\r\n\r\n\r\n');
});

test('splits, merges, inserts, converts and removes empty paragraphs', () => {
  const doc = load('hello world');
  const original = state(doc);
  const split = transact(doc, () => doc.splitBlockIntoTwo(0, 'hello', 'world'));
  assert.equal(split.focusIndex, 2);
  assert.equal(doc.serialize(), 'hello\n\nworld\n');
  const splitState = state(doc);
  const merge = transact(doc, () => doc.mergeBlocks(0, split.focusIndex, 'hello world'));
  assert.equal(merge.focusIndex, 0);
  assert.deepEqual(state(doc), original);
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), splitState);

  const before = transact(doc, () => doc.insertEmptyParagraphBefore(2));
  assert.equal(before.focusIndex, 2);
  assert.equal(doc.getBlock(2).empty, true);
  assert.equal(doc.getBlock(2).id, splitState[2][0]);
  assert.equal(doc.serialize(), 'hello\n\n\nworld\n');
  const insertedState = state(doc);
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), splitState);
  transact(doc, () => doc.redo());
  assert.deepEqual(state(doc), insertedState);

  const appended = transact(doc, () => doc.appendEmptyParagraphAfter(doc.blocks.length - 1, false));
  assert.equal(doc.getBlock(appended.focusIndex).empty, true);
  assert.equal(doc.serialize(), 'hello\n\n\nworld\n\n');
  transact(doc, () => doc.removeEmptyBlockAt(appended.focusIndex));
  assert.equal(doc.serialize(), 'hello\n\n\nworld\n');
  transact(doc, () => doc.convertBlockToEmptyParagraph(0));
  assert.equal(doc.getBlock(0).empty, true);
  assert.equal(doc.serialize(), '\n\nworld\n');
  assert.equal(doc.convertBlockToEmptyParagraph(0), null);
  assert.equal(doc.removeEmptyBlockAt(0), null);
});

test('ephemeral paragraph undo restores a dormant separator and committed flags', () => {
  const doc = load('text');
  const original = state(doc);
  const appended = transact(doc, () => doc.appendEmptyParagraphAfter(0, true));
  const placeholder = state(doc);
  assert.equal(appended.focusIndex, 2);
  assert.equal(doc.serialize(), 'text\n');
  assert.equal(doc.sourceLineOf(appended.focusIndex), 2);
  const empty = doc.getBlock(appended.focusIndex);
  empty.empty = empty.ephemeral = false; // Rich editor commit clears live flags first.
  transact(doc, () => doc.applyEdit(appended.focusIndex, 'written'));
  const written = state(doc);
  assert.equal(doc.serialize(), 'text\n\nwritten');
  assert.equal(doc.sourceLineOf(appended.focusIndex), 3);
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), placeholder);
  assert.equal(doc.serialize(), 'text\n');
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), original);
  transact(doc, () => doc.redo());
  assert.deepEqual(state(doc), placeholder);
  transact(doc, () => doc.redo());
  assert.deepEqual(state(doc), written);
});

test('a plain edit rolls back revision and redo clearing when recording throws', () => {
  const doc = load('paragraph\n\ntail');
  doc.applyEdit(0, 'earlier edit\n');
  doc.applyEdit(0, 'future edit\n');
  doc.undo();
  doc.setCounts(doc.serialize().length, MF.countWords(doc.serialize()));
  const error = new Error('record failed after clearing redo');
  const before = batchState(doc);
  const record = doc._record;
  doc._record = function (op, receipt) {
    record.call(this, op, receipt);
    assert.equal(this.serialize(), 'replacement with\nmore words\n\ntail');
    assert.equal(this.revision, 3);
    assert.equal(this.canRedo(), false);
    throw error;
  };
  assertEditFailure(doc, error, () => doc.applyEdit(0, 'replacement with\nmore words\n', {
    beforeCommit() { assert.deepEqual(batchState(doc), before); }
  }));
  delete doc._record;
  transact(doc, () => doc.redo());
  transact(doc, () => doc.undo());
  assert.deepEqual(batchState(doc), before);
  transact(doc, () => doc.applyEdit(0, 'replacement with\nmore words\n'));
  assert.equal(doc.revision, 3);
  assert.equal(doc.undoStack.length, 2);
});

test('a split rolls back the splice and a pruned history entry when recording throws', () => {
  const doc = load('start\n\ntail');
  for (let i = 0; i < 300; i++) doc.applyEdit(0, 'edit ' + i + '\n');
  const first = doc.undoStack[0];
  const error = new Error('record failed after pruning history');
  const record = doc._record;
  doc._record = function (op, receipt) {
    record.call(this, op, receipt);
    assert.equal(this.blockCount(), 5);
    assert.equal(this.undoStack.length, 300);
    assert.notEqual(this.undoStack[0], first);
    throw error;
  };
  assertEditFailure(doc, error, () => doc.splitBlockIntoTwo(0, 'left', 'right'));
  delete doc._record;
  const before = batchState(doc);
  transact(doc, () => doc.splitBlockIntoTwo(0, 'left', 'right'));
  transact(doc, () => doc.undo());
  assert.deepEqual(batchState(doc), before);
});

test('an exact staged replacement rolls back partially updated source lines', () => {
  const doc = load('text');
  const { focusIndex } = doc.appendEmptyParagraphAfter(0, true);
  const original = doc.getBlock(focusIndex);
  const { set } = doc.sourceLines;
  const error = new Error('source line update failed');
  doc.sourceLines.set = function (idx, height) {
    set.call(this, idx, height);
    if (idx === focusIndex) {
      assert.equal(this.get(idx - 1), 1);
      throw error;
    }
  };
  const blocks = [{ ...original, raw: 'written\n', empty: false, ephemeral: false }];
  const replace = () => doc.replaceBlocks(focusIndex, 1, blocks, { stage: true, exact: true });
  assertEditFailure(doc, error, replace);
  delete doc.sourceLines.set;
  const receipt = transact(doc, replace);
  assert.equal(receipt.revision, 1);
  assert.equal(doc.undoStack.length, 1);
  assert.equal(doc.getBlock(focusIndex).id, original.id);
  assert.equal(doc.serialize(), 'text\n\nwritten\n');
});

test('a reference refresh failure rolls back a structural edit and its statistics', () => {
  const doc = structuralBatchDocument();
  const { collectRefDefs } = MF;
  const error = new Error('reference refresh failed');
  const before = batchState(doc);
  MF.collectRefDefs = (li, blocks) => {
    assert.equal(blocks, doc.blocks);
    assert.equal(collectRefDefs(li, blocks).link.url, 'https://example.com/new');
    assert.notEqual(doc.charCount, before.charCount);
    assert.notEqual(doc.wordCount, before.wordCount);
    throw error;
  };
  const edit = () => doc.applyEdit(6, '[link]: https://example.com/new\n\nmore words here\n');
  try {
    assertEditFailure(doc, error, edit);
  } finally {
    MF.collectRefDefs = collectRefDefs;
  }
  const receipt = transact(doc, edit);
  assert.ok(receipt.delta > 0);
  assert.equal(doc.refs.link.url, 'https://example.com/new');
});

test('undo rolls back when publishing redo history fails with or without a syntax switch', () => {
  for (const changedSyntax of [false, true]) {
    const doc = load('| header |\n| --- |\nold\n\ntail');
    const initial = doc.serialize();
    doc.applyEdit(0, '| header |\n| --- |\nnew\n');
    if (changedSyntax) doc.setSyntax({ tables: false });
    const error = new Error('redo publication failed');
    Object.defineProperty(doc.redoStack, 'push', {
      configurable: true,
      value(op) {
        Array.prototype.push.call(this, op);
        assert.equal(doc.serialize(), initial);
        assert.equal(doc.canUndo(), false);
        throw error;
      }
    });
    assertEditFailure(doc, error, () => doc.undo());
    delete doc.redoStack.push;
    transact(doc, () => doc.undo());
    assert.equal(doc.serialize(), initial);
    transact(doc, () => doc.redo());
    assert.match(doc.serialize(), /\bnew\b/);
  }
});

test('front splits shift the origin, keep suffix positions and survive mixed undo/redo', () => {
  const doc = load('paragraph\n\n'.repeat(50) + 'tail');
  const index = doc.idIndex, set = index.set;
  const tail = doc.blocks.at(-1);
  let writes = 0;
  index.set = function (id, position) { writes++; return set.call(this, id, position); };
  doc.applyEdit(2, 'a\n\nb\n');
  assert.ok(writes < 10);
  assert.equal(index.get(tail.id), 102);
  doc.applyEdit(100, 'c\n\nd\n');
  const verify = () => {
    checkIndexes(doc);
    assert.deepEqual(new Map(doc.idIndex), new Map(doc.blocks.map((b, i) => [b.id, i])));
  };
  verify();
  for (const action of ['undo', 'undo', 'redo', 'redo']) {
    assert.ok(doc[action]());
    verify();
  }
});

test('a successful small edit updates the existing indexes only within its splice', () => {
  const doc = load('paragraph\n\n'.repeat(1000) + 'tail');
  const { blocks, idIndex, sourceLines } = doc;
  const { h, bit } = sourceLines;
  const setId = idIndex.set;
  const idx = 1000;
  let updates = 0;
  idIndex.set = function (id, position) {
    assert.equal(position, idx);
    updates++;
    return setId.call(this, id, position);
  };
  const receipt = doc.applyEdit(idx, 'new\nline\n');
  assert.equal(receipt.insertedCount, 1);
  assert.equal(receipt.lineDelta, 1);
  assert.equal(doc.sourceLineOf(idx + 1), idx + 3);
  assert.equal(updates, 1);
  assert.equal(doc.blocks, blocks);
  assert.equal(doc.idIndex, idIndex);
  assert.equal(doc.sourceLines, sourceLines);
  assert.equal(sourceLines.h, h);
  assert.equal(sourceLines.bit, bit);
});

test('a disjoint structural batch reports one splice and replays atomically', () => {
  const doc = load('prefix\n\nleft\n\nkeep\n\nright\n\nend');
  const initial = batchState(doc);
  const kept = doc.getBlock(4);
  const tail = doc.getBlock(8);
  let prepared = 0;
  const batch = transact(doc, () => doc.applyBatchReplace(raw => {
    if (raw === 'left\n') return { text: '# left\n', count: 1 };
    if (raw === 'right\n') return { text: 'right one\n\nright two\n', count: 2 };
    return null;
  }, { beforeCommit() { assert.deepEqual(batchState(doc), initial); prepared++; } }));
  assert.equal(prepared, 1);
  assert.equal(batch.fullRefresh, true);
  assert.equal(batch.anyHeading, true);
  assert.equal(batch.touchesRefs, false);
  assert.equal(batch.totalReplaced, 3);
  assert.deepEqual([batch.idx, batch.removedCount, batch.insertedCount, batch.lineDelta], [2, 5, 7, 2]);
  assert.equal(doc.getBlockById(kept.id), kept);
  assert.equal(doc.getBlockById(tail.id), tail);
  assert.deepEqual(batch.inserted, doc.blocks.slice(batch.idx, batch.idx + batch.insertedCount));
  assert.deepEqual(partition(doc), partition(load(doc.serialize())));
  assert.equal(doc.undoStack.length, 1);
  const edited = batchState(doc);

  const op = doc.undoStack[0];
  const first = op.batch[0];
  const id = first.id;
  first.id = -1;
  assert.equal(doc.undo({ beforeCommit() { assert.fail('invalid history cannot prepare a commit'); } }), null);
  assert.deepEqual(batchState(doc), edited);
  assert.equal(doc.revision, 1);
  assert.equal(doc.undoStack[0], op);
  assert.equal(doc.canRedo(), false);
  first.id = id;
  transact(doc, () => doc.undo());
  assert.deepEqual(batchState(doc), initial);
  assert.equal(doc.revision, 0);

  const last = op.batch.at(-1);
  last.beforeCount++;
  assert.equal(doc.redo({ beforeCommit() { assert.fail('invalid history cannot prepare a commit'); } }), null);
  assert.deepEqual(batchState(doc), initial);
  assert.equal(doc.redoStack[0], op);
  assert.equal(doc.canUndo(), false);
  last.beforeCount--;
  transact(doc, () => doc.redo());
  assert.deepEqual(batchState(doc), edited);
  assert.equal(doc.revision, 1);
});

test('a full-span batch reuses the live blocks for its refresh receipt', () => {
  const doc = load('first\n\n# middle\n\nlast');
  const heading = doc.getBlock(2);
  const batch = transact(doc, () => doc.applyBatchReplace(raw => {
    if (raw === 'first\n' || raw === 'last') return { text: raw.toUpperCase(), count: 1 };
    return null;
  }));
  assert.equal(batch.fullRefresh, true);
  assert.equal(batch.inserted, doc.blocks);
  assert.deepEqual([batch.idx, batch.removedCount, batch.insertedCount, batch.totalReplaced], [0, 5, 5, 2]);
  assert.equal(doc.getBlock(2), heading);
});

test('batch callbacks visit later matches before an opening fence consumes them', () => {
  const doc = load('before\n\nopen\n\n# middle\n\nclose\n\n# after');
  const before = state(doc);
  const first = doc.getBlock(0);
  const last = doc.blocks.at(-1);
  const batch = transact(doc, () => doc.applyBatchReplace(raw => {
    if (raw === 'open\n') return { text: FENCE + 'txt\n', count: 1 };
    if (raw === 'close\n') return { text: FENCE + '\n', count: 1 };
    return null;
  }));
  assert.equal(batch.totalReplaced, 2);
  assert.equal(batch.anyHeading, true);
  assert.equal(doc.getBlock(0), first);
  assert.equal(doc.blocks.at(-1), last);
  assert.equal(doc.getBlock(2).closed, true);
  assert.equal(MF.blockText(doc.li, doc.getBlock(2)), FENCE + 'txt\n\n# middle\n\n' + FENCE + '\n');
  assert.deepEqual(partition(doc), partition(load(doc.serialize())));
  const after = state(doc);
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), before);
  transact(doc, () => doc.redo());
  assert.deepEqual(state(doc), after);
});

test('batch callback failure after a match leaves the document and selection untouched', () => {
  const doc = load('alpha\n\nalpha');
  const error = new Error('second match failed');
  const before = batchState(doc);
  let matches = 0;
  assertEditFailure(doc, error, () => doc.applyBatchReplace(raw => {
    assert.deepEqual(batchState(doc), before);
    if (++matches === 2) throw error;
    return { text: raw.replace('alpha', 'beta'), count: 1 };
  }, { beforeCommit() { assert.fail('callback failure cannot prepare a commit'); } }));
  assert.equal(matches, 2);
});

test('batch finalization failure discards plain and structural replacements', () => {
  const plain = load('alpha\n\nalpha');
  const structural = structuralBatchDocument();
  const error = new Error('batch finalization failed');
  for (const [doc, replace] of [
    [plain, raw => ({ text: raw.replace('alpha', 'beta'), count: 1 })],
    [structural, replaceFenceAndRef]
  ]) {
    const before = batchState(doc);
    const finish = doc._finishRangeBatch;
    doc._finishRangeBatch = function (changes) {
      assert.notEqual(this, doc);
      const normalized = finish.call(this, changes);
      assert.deepEqual(batchState(doc), before);
      if (doc === structural) {
        assert.ok(normalized);
        assert.equal(this.getBlock(0).closed, true);
        assert.equal(this.refs.link.url, 'https://example.com/new');
        assert.equal(this.totalSourceLines(), before.totalSourceLines + 1);
        assert.notEqual(this.charCount, before.charCount);
        assert.notEqual(this.wordCount, before.wordCount);
      }
      throw error;
    };
    assertEditFailure(doc, error, () => doc.applyBatchReplace(replace, {
      beforeCommit() { assert.fail('finalization failure cannot prepare a commit'); }
    }));
  }
});

test('batch beforeCommit failure leaves the live document untouched after finalization', () => {
  const doc = structuralBatchDocument();
  const before = batchState(doc);
  const error = new Error('beforeCommit failed');
  const finish = doc._finishRangeBatch;
  let finalized = false;
  doc._finishRangeBatch = function (changes) {
    const normalized = finish.call(this, changes);
    finalized = true;
    return normalized;
  };
  assertEditFailure(doc, error, () => doc.applyBatchReplace(replaceFenceAndRef, {
    beforeCommit() {
      assert.equal(finalized, true);
      assert.deepEqual(batchState(doc), before);
      throw error;
    }
  }));
});

test('batch record failure rolls back publication with existing undo and redo history', () => {
  const doc = structuralBatchDocument();
  doc.applyEdit(doc.blocks.length - 1, 'earlier edit');
  doc.applyEdit(doc.blocks.length - 1, 'future edit');
  doc.undo();
  assert.equal(doc.canUndo(), true);
  assert.equal(doc.canRedo(), true);
  const before = batchState(doc);
  const error = new Error('history publication failed');
  const record = doc._record;
  doc._record = function (op, receipt) {
    assert.equal(this, doc);
    assert.equal(this.revision, 3);
    assert.equal(this.refs.link.url, 'https://example.com/new');
    record.call(this, op, receipt);
    assert.equal(this.undoStack.length, 2);
    assert.equal(this.canRedo(), false);
    throw error;
  };
  assertEditFailure(doc, error, () => doc.applyBatchReplace(replaceFenceAndRef, {
    beforeCommit() { assert.deepEqual(batchState(doc), before); }
  }));
  transact(doc, () => doc.redo());
  assert.equal(doc.revision, 2);
  transact(doc, () => doc.undo());
  assert.deepEqual(batchState(doc), before);
});

test('a fence and changed reference replay together in one undo and redo', () => {
  const doc = structuralBatchDocument();
  const before = batchState(doc);
  const receipt = transact(doc, () => doc.applyBatchReplace(replaceFenceAndRef));
  assert.equal(receipt.totalReplaced, 3);
  assert.equal(receipt.touchesRefs, true);
  assert.equal(receipt.lineDelta, 1);
  assert.equal(doc.getBlock(0).closed, true);
  assert.equal(doc.refs.link.url, 'https://example.com/new');
  assert.equal(doc.serialize(), FENCE + 'txt\nbody\n\n# inside\n\n' + FENCE +
    '\n\n[link]: https://example.com/new\n\nlast');
  assert.deepEqual(partition(doc), partition(load(doc.serialize())));
  assert.deepEqual([doc.charCount, doc.wordCount], [doc.serialize().length, MF.countWords(doc.serialize())]);
  const after = batchState(doc);
  assert.equal(after.revision, 1);
  assert.equal(doc.undoStack.length, 1);
  transact(doc, () => doc.undo());
  assert.deepEqual(batchState(doc), before);
  transact(doc, () => doc.redo());
  assert.deepEqual(batchState(doc), after);
  assert.equal(doc.changeSeq, 1);
});

test('a normalized full-span batch returns the published block array', () => {
  const doc = load('open\n\nclose');
  const receipt = transact(doc, () => doc.applyBatchReplace(raw =>
    ({ text: FENCE + (raw.endsWith('\n') ? 'txt\n' : ''), count: 1 })));
  assert.equal(doc.blocks.length, 1);
  assert.equal(doc.getBlock(0).closed, true);
  assert.equal(receipt.inserted, doc.blocks);
});

test('reparses fence and YAML boundaries and restores original block snapshots', () => {
  const doc = load('before\n\nold\n\ncode body\n' + FENCE + '\n\n# tail');
  const before = state(doc);
  const closeFence = transact(doc, () => doc.applyEdit(2, FENCE + 'txt\n'));
  assert.equal(closeFence.anyHeading, true);
  assert.equal(doc.getBlock(2).closed, true);
  assert.equal(doc.blocks.at(-1).type, 'heading');
  const fenced = state(doc);
  transact(doc, () => doc.applyEdit(2, 'old\n\ncode body\n'));
  assert.equal(doc.blocks.some(b => b.type === 'code'), false);
  assert.deepEqual(partition(doc), partition(load(doc.serialize())));
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), fenced);
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), before);

  const yaml = load('---\n\nkey: value\n\nlast');
  const yamlBefore = state(yaml);
  const closing = transact(yaml, () => yaml.applyEdit(4, '...'));
  assert.deepEqual([closing.idx, closing.removedCount, closing.insertedCount], [0, 5, 1]);
  assert.equal(yaml.getBlock(0).type, 'frontmatter');
  const yamlClosed = state(yaml);
  transact(yaml, () => yaml.applyEdit(0, '---\n\nkey: value\n\nlast'));
  assert.equal(yaml.getBlock(0).type, 'hr');
  assert.deepEqual(partition(yaml), partition(load(yaml.serialize())));
  transact(yaml, () => yaml.undo());
  assert.deepEqual(state(yaml), yamlClosed);
  transact(yaml, () => yaml.undo());
  assert.deepEqual(state(yaml), yamlBefore);
});

test('reference image edits refresh the reference map and skip data URLs in word counts', () => {
  const original = '![icon][icon]\n\nplaceholder';
  const doc = load(original);
  doc.setCounts(original.length, 3);
  const first = 'data:image/png;base64,AAAA';
  const second = 'data:image/gif;base64,BBBB';
  const add = transact(doc, () => doc.applyEdit(2, '[icon]: ' + first));
  assert.equal(add.touchesRefs, true);
  assert.equal(doc.refs.icon.isDataImg, true);
  assert.equal(doc.refs.icon.url, first);
  assert.deepEqual([doc.charCount, doc.wordCount], [doc.serialize().length, 2]);
  assert.equal(transact(doc, () => doc.applyEdit(2, '[icon]: ' + second)).touchesRefs, true);
  assert.equal(doc.refs.icon.url, second);
  const batch = transact(doc, () => doc.applyBatchReplace((raw, block) =>
    block.type === 'refdef' ? { text: 'removed image', count: 1 } : null));
  assert.equal(batch.fullRefresh, true);
  assert.equal(batch.touchesRefs, true);
  assert.equal(doc.refs.icon, undefined);
  assert.deepEqual([doc.charCount, doc.wordCount], [doc.serialize().length, 4]);
  assert.equal(transact(doc, () => doc.undo()).touchesRefs, true);
  assert.equal(doc.refs.icon.url, second);
  assert.equal(transact(doc, () => doc.undo()).touchesRefs, true);
  assert.equal(doc.refs.icon.url, first);
  assert.equal(transact(doc, () => doc.undo()).touchesRefs, true);
  assert.equal(doc.refs.icon, undefined);
  assert.equal(doc.serialize(), original);
  assert.equal(transact(doc, () => doc.redo()).touchesRefs, true);
  assert.equal(doc.refs.icon.url, first);
});

test('invalid ranges, unchanged edits and empty history leave selection hooks untouched', () => {
  const doc = load('unchanged');
  const initial = state(doc);
  const opts = { beforeCommit() { assert.fail('a no-op cannot prepare a commit'); } };
  assert.equal(doc.applyEdit(0, 'unchanged', opts), null);
  assert.equal(doc.applyEdit(-1, 'invalid', opts), null);
  assert.equal(doc.mergeBlocks(0, 1, 'invalid', opts), null);
  assert.equal(doc.applyBatchReplace(() => null, opts), null);
  assert.equal(doc.applyBatchReplace(raw => ({ text: raw, count: 1 }), opts), null);
  assert.equal(doc.undo(opts), null);
  assert.equal(doc.redo(opts), null);
  assert.equal(doc.revision, 0);
  assert.deepEqual(state(doc), initial);
});

test('syntax repartition preserves bytes, revisions and undo/redo through changed block boundaries', () => {
  for (const eol of ['\n', '\r\n']) {
    const text = ['# 文档', '', '| 表格 |', '---', '行', '', '[^注]: 首段', '', '\t续段', '', '结尾', ''].join(eol);
    const doc = load(text);
    const headingId = doc.blocks[0].id;
    const tableIndex = doc.blocks.findIndex(b => b.type === 'table');
    const tableRaw = doc.serialize(tableIndex, 1);
    transact(doc, () => doc.applyEdit(tableIndex, tableRaw.replace('表格', '修订')));
    const edited = doc.serialize();
    const revision = doc.revision;
    const commonMark = { tables: false, footnotes: false };
    assert.equal(doc.setSyntax(commonMark), true);
    assert.equal(doc.blocks[0].id, headingId);
    assert.equal(doc.serialize(), edited);
    assert.equal(doc.revision, revision);
    const expected = new MF.DocumentModel(commonMark);
    expected.load(edited);
    assert.deepEqual(partition(doc), partition(expected));
    transact(doc, () => doc.undo());
    assert.equal(doc.serialize(), text);
    assert.equal(doc.revision, 0);
    expected.load(text);
    assert.deepEqual(partition(doc), partition(expected));
    assert.equal(doc.setSyntax({ tables: false, footnotes: true }), true);
    assert.equal(doc.blocks.find(b => b.type === 'footnote').footnoteId, '注');
    transact(doc, () => doc.redo());
    assert.equal(doc.serialize(), edited);
    assert.equal(doc.revision, revision);
  }
});

test('batched history remains atomic across a table and footnote syntax switch', () => {
  const raw = '| x |\n| --- |\nrow\n\n[^n]: x\n\n    x\n\ntrailing\n';
  const doc = load(raw);
  transact(doc, () => doc.applyBatchReplace(text => {
    const count = (text.match(/x/g) || []).length;
    return { text: text.replaceAll('x', 'edited'), count };
  }));
  const edited = doc.serialize();
  doc.setSyntax({ tables: false, footnotes: false });
  transact(doc, () => doc.undo());
  assert.equal(doc.serialize(), raw);
  assert.equal(doc.revision, 0);
  transact(doc, () => doc.redo());
  assert.equal(doc.serialize(), edited);
});

test('undo and redo restore exact source after switching away and back to the same syntax', () => {
  for (const eol of ['\n', '\r\n']) {
    const original = ['前言', '', '[^n]: 脚注', '', '    续段', '', '末段', ''].join(eol);
    const doc = load(original);
    const lastParagraph = doc.blocks.findIndex((_, idx) => doc.serialize(idx, 1) === '末段' + eol);
    assert.ok(lastParagraph >= 0);
    transact(doc, () => doc.applyEdit(lastParagraph, ''));
    const edited = doc.serialize();
    doc.setSyntax({ tables: false, footnotes: false });
    doc.setSyntax({});
    transact(doc, () => doc.undo());
    assert.equal(doc.serialize(), original);
    transact(doc, () => doc.redo());
    assert.equal(doc.serialize(), edited);
  }
});

test('footnote indentation changes reparse locally with current options and chunked boundaries', async () => {
  const text = '前言\r\n\r\n[^续]: 首段\r\n\r\n续段\r\n\r\n尾段\r\n\r\n# 稳定尾部\r\n';
  const doc = load(text);
  const continuation = doc.blocks.findIndex(b => doc.serialize(doc.indexOfId(b.id), 1) === '续段\r\n');
  transact(doc, () => doc.applyEdit(continuation, '    续段\r\n'));
  const edited = doc.serialize();
  assert.match(doc.serialize(doc.blocks.findIndex(b => b.type === 'footnote'), 1), /\r\n\r\n    续段/);
  for (const opts of [{}, { tables: false, footnotes: false }]) {
    doc.setSyntax(opts);
    const chunked = await MF.lexChunked(edited, null, 1, null, opts);
    const sync = MF.lex(edited, opts);
    assert.deepEqual(chunked.blocks.map(b => [b.type, MF.blockText(chunked.li, b)]),
      sync.blocks.map(b => [b.type, MF.blockText(sync.li, b)]));
    assert.equal(doc.serialize(), edited);
    const idx = doc.blocks.findIndex(b => b.type === 'code' || b.type === 'footnote');
    transact(doc, () => doc.applyEdit(idx, doc.serialize(idx, 1).replace('续段', '新段')));
    const expected = new MF.DocumentModel(opts);
    expected.load(doc.serialize());
    assert.deepEqual(partition(doc), partition(expected));
    transact(doc, () => doc.undo());
  }
});

test('statistics reject stale versions, including a syntax change without revision change', () => {
  const doc = load('hello');
  const epoch = doc.partitionEpoch;
  doc.setSyntax({ tables: false });
  assert.equal(doc.publishCounts(0, epoch, 100, 10), false);
  assert.equal(doc.publishCounts(0, doc.partitionEpoch, 5, 1), true);
  doc.applyEdit(0, 'new');
  assert.equal(doc.publishCounts(0, doc.partitionEpoch, 100, 10), false);
  assert.equal(doc.charCount, 3);
});

test('dense structural edits preserve callback coordinates, identity and a single history range', () => {
  const source = 'item\nnext\n\n'.repeat(40) + 'keep\n\n' + 'item\nnext\n\n'.repeat(40) + 'tail';
  const doc = load(source);
  const keep = doc.getBlock(80);
  const calls = [];
  const receipt = transact(doc, () => doc.applyBatchReplace((text, block, idx) => {
    calls.push(idx);
    return text.startsWith('item') ? { text: text.replace('item', '# head'), count: 1 } : null;
  }));
  assert.equal(receipt.totalReplaced, 80);
  assert.deepEqual(calls.slice(0, 3), [0, 3, 6]);
  assert.equal(doc.getBlockById(keep.id), keep);
  assert.equal(doc.undoStack[0].batch.length, 1);
  const expected = source.replaceAll('item', '# head');
  assert.equal(doc.serialize(), expected);
  assert.deepEqual(partition(doc), partition(load(expected)));
  checkIndexes(doc);
  transact(doc, () => doc.undo());
  assert.equal(doc.serialize(), source);
  transact(doc, () => doc.redo());
  assert.equal(doc.serialize(), expected);
  doc.setSyntax({ tables: false });
  transact(doc, () => doc.undo());
  assert.equal(doc.serialize(), source);
});

test('dense changes across fences, references and blank lines agree with a fresh parse', () => {
  const source = 'item\nnext\n\n'.repeat(33) + 'open\n\ninside\n\nclose\n\n[ref]: https://example.org/old\n\n\n\nend';
  const doc = load(source);
  const replace = raw => ({ text: raw.replace('item', '# head').replace('open', '~~~js')
    .replace('close', '~~~').replace('old', 'new'), count: 1 });
  const error = new Error('reject dense publication');
  assertEditFailure(doc, error, () => doc.applyBatchReplace(replace, { beforeCommit() { throw error; } }));
  transact(doc, () => doc.applyBatchReplace(replace));
  const expected = replace(source.replaceAll('item', '# head')).text;
  assert.equal(doc.serialize(), expected);
  assert.equal(doc.refs.ref.url, 'https://example.org/new');
  assert.deepEqual(partition(doc), partition(load(expected)));
  transact(doc, () => doc.undo());
  assert.equal(doc.serialize(), source);
  transact(doc, () => doc.redo());
  assert.equal(doc.serialize(), expected);
});

test('a newer edit invalidates a prepared batch before publication', () => {
  const doc = load('item\nnext\n\n'.repeat(40));
  assert.equal(doc.applyBatchReplace(raw => ({ text: raw.replace('item', '# head'), count: 1 }),
    { beforeCommit() { doc.applyEdit(0, 'newer\n'); } }), null);
  assert.ok(doc.serialize().startsWith('newer\n'));
  assert.equal(doc.undoStack.length, 1);
});

test('failed grammar repartition leaves the current syntax and line index intact', t => {
  const doc = load('a | b\n---|---\nc | d\n');
  const initial = doc.syntax, epoch = doc.partitionEpoch;
  const failure = new Error('index failed');
  t.mock.method(MF.HeightMap.prototype, 'rebuild', () => { throw failure; });
  assertEditFailure(doc, failure, () => doc.setSyntax({ tables: false }));
  assert.equal(doc.syntax, initial);
  assert.equal(doc.partitionEpoch, epoch);
});
