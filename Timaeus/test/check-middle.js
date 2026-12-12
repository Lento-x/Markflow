// Opt-in because every operation verifies all 655,361 positions in a 20 MiB model.
'use strict';
const assert = require('node:assert/strict');
require('../js/lexer');
require('../js/height-map');
require('../js/document-model');

const width = 64, count = 20 * 1024 * 1024 / width;
const text = Array.from({ length: count }, (_, i) => ('paragraph-' + i).padEnd(width - 2, 'a') + '\n\n').join('');
const doc = new MF.DocumentModel();
doc.load(text);
const originalIds = doc.blocks.map(block => block.id);
let checks = 0;

function verify(expected) {
  // Avoid dumping a multi-megabyte diff on a round-trip failure.
  assert.equal(doc.serialize() === expected, true, 'source mismatch after operation ' + (checks + 1));
  assert.equal(doc.idIndex.size, doc.blockCount());
  for (let i = 0; i < doc.blockCount(); i++) {
    assert.equal(doc.indexOfId(doc.getBlock(i).id), i);
    assert.equal(doc.sourceLineOf(i), i + 1);
  }
  checks++;
}

// Both sides of the midpoint exercise the two branches of the origin shift.
for (const offset of [-64, 0, 64]) {
  const i = count + offset;
  const start = i / 2 * width;
  const paragraph = text.slice(start, start + width - 2);
  const split = paragraph.slice(0, 31) + '\n\n' + paragraph.slice(31);
  const expected = text.slice(0, start) + split + text.slice(start + paragraph.length);

  assert.ok(doc.applyEdit(i, split + '\n'));
  verify(expected);
  assert.ok(doc.mergeBlocks(i, i + 2, paragraph + '\n'));
  verify(text);
  assert.ok(doc.undo());
  verify(expected);
  assert.ok(doc.undo());
  verify(text);
  assert.ok(originalIds.every((id, k) => doc.getBlock(k).id === id));
  assert.ok(doc.redo());
  verify(expected);
  assert.ok(doc.redo());
  verify(text);
}
console.log('Middle edits verified:', checks, 'states,', text.length, 'bytes,', doc.blockCount(), 'blocks');
