/* MarkFlow large-file benchmark (Node, DOM-free). Run: node test/bench-large.js
 * Generates 1/5/10/20 MB documents, measures lex / round-trip / single-block
 * edit cost, and writes fixtures the desktop app can open directly. */
'use strict';
require('../js/lexer.js');
require('../js/inline.js');
require('../js/highlighter.js');
require('../js/render.js');
const MF = globalThis.MF;
const fs = require('fs');
const path = require('path');
const BT = String.fromCharCode(96), F = BT + BT + BT;
const unit = ['## Section heading', '', 'A paragraph of **prose** with a [link](https://e.com), some ' + BT + 'inline code' + BT + ' and a trailing clause that keeps the line a plausible length.', '',
  '- first bullet item', '- second bullet item', '  - a nested item', '', F + 'js', 'const total = items.reduce((n, x) => n + x.value, 0);', F, '',
  '| column a | column b |', '|---|---|', '| value | value |', '', '> A quoted note spanning one line.', ''].join('\n');
function makeDoc(bytes) { let s = ''; while (s.length < bytes) s += unit; return s; }
const dir = path.join(__dirname, 'fixtures');
fs.mkdirSync(dir, { recursive: true });
console.log('  size      blocks     lex(ms)   roundtrip(ms)   edit1block(ms)   render1block(ms)');
for (const mb of [1, 5, 10, 20]) {
  const text = makeDoc(mb * 1048576);
  let t0 = Date.now(); const r = MF.lex(text); const lexMs = Date.now() - t0;
  t0 = Date.now(); const rebuilt = r.blocks.map(b => MF.blockRaw(r.li, b)).join(''); const rtMs = Date.now() - t0;
  const ok = rebuilt === text;
  const idx = r.blocks.findIndex(b => b.type === 'paragraph');
  t0 = Date.now(); for (let k = 0; k < 100; k++) MF.relex('edited paragraph ' + k + '\n', r.blocks[idx].start); const editMs = (Date.now() - t0) / 100;
  t0 = Date.now(); for (let k = 0; k < 100; k++) MF.renderBlock(r.li, r.blocks[idx], {}, 0); const rendMs = (Date.now() - t0) / 100;
  const file = path.join(dir, 'stress-' + mb + 'MB.md');
  fs.writeFileSync(file, text);
  console.log('  ' + (mb + 'MB').padEnd(9) + String(r.blocks.length).padEnd(10) + String(lexMs).padEnd(10) + String(rtMs).padEnd(16) + editMs.toFixed(3).padEnd(17) + rendMs.toFixed(3) + (ok ? '' : '  ROUNDTRIP-FAIL'));
  if (!ok) process.exitCode = 1;
}
console.log('\n  fixtures written to test/fixtures/ (open them in MarkFlow to feel the smoothness)');
