'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

assert.equal(typeof window, 'undefined');
assert.equal(typeof document, 'undefined');
require('../js/document-model.js');
require('../js/lexer.js');
require('../js/virtualizer.js');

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

test('a disjoint structural batch reports one splice and replays atomically', () => {
  const doc = load('prefix\n\nleft\n\nkeep\n\nright\n\nend');
  const initial = state(doc);
  const kept = doc.getBlock(4);
  const tail = doc.getBlock(8);
  let prepared = 0;
  const batch = transact(doc, () => doc.applyBatchReplace(raw => {
    if (raw === 'left\n') return { text: '# left\n', count: 1 };
    if (raw === 'right\n') return { text: 'right one\n\nright two\n', count: 2 };
    return null;
  }, { beforeCommit() { assert.deepEqual(state(doc), initial); prepared++; } }));
  assert.equal(prepared, 1);
  assert.equal(batch.fullRefresh, true);
  assert.equal(batch.anyHeading, true);
  assert.equal(batch.touchesRefs, false);
  assert.equal(batch.totalReplaced, 3);
  assert.deepEqual([batch.idx, batch.removedCount, batch.insertedCount, batch.lineDelta], [2, 5, 7, 2]);
  assert.equal(doc.getBlockById(kept.id), kept);
  assert.equal(doc.getBlockById(tail.id), tail);
  assert.deepEqual(partition(doc), partition(load(doc.serialize())));
  assert.equal(doc.undoStack.length, 1);
  const edited = state(doc);

  const op = doc.undoStack[0];
  const first = op.batch[0];
  const id = first.id;
  first.id = -1;
  assert.equal(doc.undo({ beforeCommit() { assert.fail('invalid history cannot prepare a commit'); } }), null);
  assert.deepEqual(state(doc), edited);
  assert.equal(doc.revision, 1);
  assert.equal(doc.undoStack[0], op);
  assert.equal(doc.canRedo(), false);
  first.id = id;
  transact(doc, () => doc.undo());
  assert.deepEqual(state(doc), initial);
  assert.equal(doc.revision, 0);

  const last = op.batch.at(-1);
  last.beforeCount++;
  assert.equal(doc.redo({ beforeCommit() { assert.fail('invalid history cannot prepare a commit'); } }), null);
  assert.deepEqual(state(doc), initial);
  assert.equal(doc.redoStack[0], op);
  assert.equal(doc.canUndo(), false);
  last.beforeCount--;
  transact(doc, () => doc.redo());
  assert.deepEqual(state(doc), edited);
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
  assert.equal(doc.applyBatchReplace(raw => ({ text: raw, count: 1 }), opts), null);
  assert.equal(doc.undo(opts), null);
  assert.equal(doc.redo(opts), null);
  assert.equal(doc.revision, 0);
  assert.deepEqual(state(doc), initial);
});
