'use strict';
// Run with npm run bench:replace. Timings exclude load and correctness checks.
const assert = require('node:assert/strict');
for (const file of ['lexer', 'height-map', 'document-model', 'find-replace']) require('../js/' + file);
const { DocumentModel, FindReplace, HeightMap } = globalThis.MF;
const matcher = FindReplace.compileMatcher('item', { caseSensitive: true });
const now = () => performance.now();
function load(source) {
  const doc = new DocumentModel();
  doc.load(source);
  return doc;
}
function partition(doc) {
  return doc.blocks.map(b => [b.type, b.level, b.closed, MF.blockText(doc.li, b)]);
}
function run(source, replacement, profile = false) {
  const doc = load(source);
  const expected = source.replaceAll('item', replacement);
  const stages = { scan: 0, parse: 0, lineIndex: 0, history: 0 };
  const restore = [];
  // Profile separately, so per-match timer calls do not affect reported medians.
  function wrap(obj, key, phase) {
    const original = obj[key];
    obj[key] = function (...args) {
      const start = now();
      try { return original.apply(this, args); }
      finally { stages[phase] += now() - start; }
    };
    restore.push(() => { obj[key] = original; });
  }
  if (profile) {
    wrap(MF, 'relex', 'parse');
    for (const key of ['splice', 'set']) wrap(HeightMap.prototype, key, 'lineIndex');
    wrap(DocumentModel.prototype, '_record', 'history');
    wrap(FindReplace, 'replaceAllInText', 'scan');
  }
  const start = now();
  let receipt;
  try {
    receipt = doc.applyBatchReplace(raw => FindReplace.replaceAllInText(raw, replacement, matcher));
  } finally { for (const reset of restore) reset(); }
  const replace = now() - start;
  assert.equal(receipt.totalReplaced, source.split('item').length - 1);
  assert.equal(doc.serialize(), expected);
  assert.equal(doc.undoStack.length, 1);
  assert.deepEqual(partition(doc), partition(load(expected)));
  const beforeUndo = now();
  assert.ok(doc.undo());
  const undo = now() - beforeUndo;
  assert.equal(doc.serialize(), source);
  const beforeRedo = now();
  assert.ok(doc.redo());
  const redo = now() - beforeRedo;
  assert.equal(doc.serialize(), expected);
  return { replace, undo, redo, stages };
}
const median = values => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2);
console.log('Node', process.version, 'warmups=1 samples=9 times=ms memory=process peak RSS MiB');
for (const replacement of ['word', '# head']) {
  let previous;
  for (const n of [1000, 2000, 4000]) {
    const source = 'item\nnext\n\n'.repeat(n);
    run(source, replacement);
    const samples = Array.from({ length: 9 }, () => run(source, replacement));
    const times = Object.fromEntries(['replace', 'undo', 'redo'].map(k => [k, median(samples.map(s => s[k]))]));
    const { stages } = run(source, replacement, true);
    console.log(JSON.stringify({ replacement, n, ...times, growth: previous && +(times.replace / previous).toFixed(2),
      profileMs: Object.fromEntries(Object.entries(stages).map(([k,v]) => [k, +v.toFixed(2)])),
      peakRSS: Math.round(process.resourceUsage().maxRSS / 1024) }));
    previous = times.replace;
  }
}
for (const source of ['item\n\n' + 'same\n\n'.repeat(2000) + 'item', 'item\n\nbody\n\nitem\n',
  '[ref]: https://example.org/item\n\n[ref]\n', 'item\n' + '\n'.repeat(100) + 'item']) {
  run(source, source.includes('body') ? '~~~' : 'word');
}
const table = '| item | B |\n| --- | --- |\n| item | C |\n';
const switching = load(table);
assert.equal(switching.applyBatchReplace(raw => FindReplace.replaceAllInText(raw, 'word', matcher)).totalReplaced, 2);
switching.setSyntax({ tables: false });
assert.ok(switching.undo());
assert.equal(switching.serialize(), table);
assert.ok(switching.redo());
assert.equal(switching.serialize(), table.replaceAll('item', 'word'));
console.log('Sparse, fence, reference, blank-line and syntax comparisons passed.');
