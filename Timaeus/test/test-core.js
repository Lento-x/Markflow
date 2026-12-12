/* MarkFlow core test harness (Node).  Run: node test/test-core.js */
'use strict';
require('../js/lexer.js');
require('../js/inline.js');
require('../js/highlighter.js');
require('../js/render.js');
require('../js/height-map.js');
require('../js/virtualizer.js');
require('../js/typora-themes.js');
require('../js/find-replace.js');
require('../js/serializer.js');
require('../js/editor.js');
const MF = globalThis.MF;
let pass = 0; const fails = [];
const BT = String.fromCharCode(96);
const F = BT + BT + BT;
require('../js/editor-widgets.js');
for (const fence of ['~~~', F]) {
  const body = 'before\n' + fence + fence + '\nafter';
  const raw = MF.Editor._internal.buildCodeRaw({ fence }, body, 'js');
  const parsed = MF.lex(raw);
  eq('embedded closing fence stays inside one block ' + fence, parsed.blocks.length, 1);
  eq('fence retains marker and body ' + fence, raw, fence[0].repeat(7) + 'js\n' + body + '\n' + fence[0].repeat(7));
}

function ok(name, cond, extra) { if (cond) pass++; else fails.push(name + (extra !== undefined ? ' :: ' + extra : '')); }
function eq(name, a, b) { ok(name, a === b, 'got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b)); }

/* ============ 1. Round-trip losslessness is the hard contract ============ */
const doc = [
  '---', 'title: Demo', 'tags: [a, b]', '---', '',
  '# Heading One', '',
  'Paragraph with **bold**, *em*, __su__, _eu_, ~~del~~, ==mark==, ' + BT + 'code' + BT + '.',
  'Second line of same paragraph.  ', 'hard break above.', '',
  'Setext H2', '-------', '',
  '- item one', '- item two', '  - nested', '  - nested2', '- [ ] task open', '- [x] task done', '',
  '1. first', '2. second', '',
  '> quote line', '> second quote line', '',
  F + 'js', 'const x = 1; // comment', 'function f(a) { return ' + BT + 'tpl' + BT + '; }', F, '',
  '    indented code', '    more indented', '',
  '| a | b |', '|---|:-:|', '| 1 | 2 |', '| 3 | 4 |', '',
  '$$', 'e = mc^2', '$$', '',
  '<https://example.com> and https://bare.example.com/path', '',
  '<div class="raw">raw html</div>', '',
  '---', '',
  '![alt text](img.png "title")', '',
  'Final paragraph.', ''
].join('\n');

const r = MF.lex(doc);
const rebuilt = r.blocks.map(b => MF.blockRaw(r.li, b)).join('');
eq('round-trip exact', rebuilt, doc);
ok('contiguous partition', r.blocks.every((b, i) => i === 0 || b.start === r.blocks[i - 1].end));

const types = r.blocks.map(b => b.type);
for (const t of ['frontmatter','heading','paragraph','blank','list','quote','code','table','math','html','hr']) {
  ok('block type present: ' + t, types.includes(t));
}

const h1 = r.blocks.find(b => b.type === 'heading' && b.text === 'Heading One');
ok('atx h1 level', h1 && h1.level === 1);
const h2 = r.blocks.find(b => b.type === 'heading' && b.setext);
ok('setext h2 detected', h2 && h2.level === 2 && /Setext H2/.test(h2.text), h2 && h2.text);

eq('exactly one table (--- is not a table)', r.blocks.filter(b => b.type === 'table').length, 1);

/* --- list identity per CommonMark --- */
const lists = r.blocks.filter(b => b.type === 'list');
eq('bullet and ordered are separate lists', lists.length, 2);
eq('bullet list item count', lists[0].items.length, 4);
ok('ordered list detected', lists[1].ordered === true && lists[1].startNum === 1);

/* "1984." must not split a paragraph */
const yr = MF.lex('In the year 1984. it was cold.\n');
eq('numbered year stays one paragraph', yr.blocks.filter(b => b.type === 'paragraph').length, 1);
const one = MF.lex('text\n1. breaks\n');
eq('a 1-list does interrupt a paragraph', one.blocks.filter(b => b.type === 'list').length, 1);

/* loose list across a blank line stays one list */
const loose = MF.lex('- a\n\n- b\n');
eq('loose list is one list', loose.blocks.filter(b => b.type === 'list').length, 1);
ok('loose flag set', loose.blocks.find(b => b.type === 'list').tight === false);

/* fenced code */
const code = r.blocks.find(b => b.type === 'code' && !b.indented);
eq('fenced lang', code && code.lang, 'js');
ok('fence closed', code && code.closed === true);
ok('indented code detected', r.blocks.some(b => b.type === 'code' && b.indented));

/* ============ Clipboard rendering without a DOM ============ */
function plainBlock(text, opts) {
  const parsed = MF.lex(text);
  const block = parsed.blocks.find(b => b.type !== 'blank') || parsed.blocks[0];
  return MF.blockToPlainText(parsed.li, block, opts);
}
eq('clipboard ATX heading', plainBlock('## **Bold** and *italic* ##\n'), 'Bold and italic');
eq('clipboard setext heading', plainBlock('A [link](https://example.org)\n======\n'), 'A link');
eq('clipboard inline formatting and literals', plainBlock(
  ['**bold** __bold__ *em* _em_ ~~del~~ ==mark== <u>line</u>',
    BT + '*literal* &amp; <br>' + BT, '\\*escaped\\*',
    '![caption](pic.png) [**link**](file.md) [^note] $x^2$', '<br>next'].join(' ')),
  'bold bold em em del mark line *literal* &amp; <br> *escaped* caption link note x^2 \nnext');
eq('clipboard HTML entities decoded once', plainBlock(
  '&amp; &lt; &gt; &quot; &#39; &apos; &nbsp; &#65; &#x1f600; &amp;lt;'),
  '& < > " \' \' \u00a0 A 😀 &lt;');
eq('clipboard hard breaks', plainBlock('first  \nsecond\\\nthird'), 'first\nsecond\nthird');
eq('clipboard footnote definition', plainBlock('[^note]: **body** [^other]\n'), 'body other');
eq('clipboard disabled footnotes', plainBlock('[^note]: **body** [^other]\n', { footnotes: false }),
  '[^note]: body [^other]');
eq('clipboard nested quote', plainBlock('> **first**\n>\n> > second\n> > third\n'), 'first\n\nsecond\nthird');
eq('clipboard unordered and task list', plainBlock('- **a**\n  - nested\n- [x] done\n- [ ] open\n'),
  'a\nnested\ndone\nopen');
eq('clipboard ordered list', plainBlock('3. first\n4. _second_\n'), 'first\nsecond');
eq('clipboard table', plainBlock('| *a* | b |\n|---|---|\n| x\\|y | [z](file.md) |\n'), 'a\tb\nx|y\tz');
eq('clipboard fenced code dedent', plainBlock('  ' + F + 'js\n  const a = "<b>";\n    // **literal**\n  ' + F + '\n'),
  'const a = "<b>";\n  // **literal**');
eq('clipboard indented code dedent', plainBlock('    first\n      second\n'), 'first\n  second');
eq('clipboard unclosed fence', plainBlock(F + 'js\nconst a = 1;'), 'const a = 1;');
eq('clipboard math block', plainBlock('$$\n\\frac{1}{2}\n$$\n'), '\\frac{1}{2}');
eq('clipboard frontmatter', plainBlock('---\nname: demo\n---\n'), 'name: demo');
eq('clipboard horizontal rule', plainBlock('* * *\n'), '---');
eq('clipboard blank', plainBlock('\n\n'), '');
const htmlBlock = '<div>Hi &amp; <b>there</b><br>next</div>\n';
eq('clipboard HTML block', plainBlock(htmlBlock), 'Hi & there\nnext');
eq('clipboard disabled HTML retains source', plainBlock(htmlBlock, { html: false }), htmlBlock);
const clipOpts = { forClipboard: true, katex: false };
eq('clipboard code HTML excludes editor controls', MF.renderBlock(r.li, code, clipOpts),
  '<pre><code>' + MF.escapeHtml(MF.blockToPlainText(r.li, code)) + '</code></pre>');
const footnoteClip = MF.lex('[^id]: **body**\n');
const footnoteHTML = MF.renderBlock(footnoteClip.li, footnoteClip.blocks[0], clipOpts);
ok('clipboard footnote HTML excludes editor controls',
  footnoteHTML.includes('<strong>body</strong>') && !/mf-fn-label|mf-fn-back|contenteditable/.test(footnoteHTML), footnoteHTML);

const clipboardFiller = ' A philosophical paragraph asks how a belief and its justification relate to each other.'.repeat(6);
const clipboardUnit = '## Section **title**\n\nText *example*' + clipboardFiller +
  '\n\n' + F + 'js\nconst n = 1;\n' + F + '\n\n';
const clipboardDoc = MF.lex(clipboardUnit.repeat(2500));
const clipboardBlocks = clipboardDoc.blocks.filter(b => b.type !== 'blank');
const clipboardStart = performance.now();
const clipboardText = clipboardBlocks.map(b => MF.blockToPlainText(clipboardDoc.li, b));
const clipboardTextMs = performance.now() - clipboardStart;
const clipboardHtmlStart = performance.now();
const clipboardHtml = clipboardBlocks.map(b => MF.renderBlock(clipboardDoc.li, b, clipOpts));
const clipboardHtmlMs = performance.now() - clipboardHtmlStart;
const expectedClipboardText = ['Section title', 'Text example' + clipboardFiller, 'const n = 1;'];
ok('over 1 MB and 7500 blocks convert to complete clipboard text',
  clipboardBlocks.length === 7500 && clipboardDoc.li.text.length > 1048576 &&
  clipboardText.every((text, i) => text === expectedClipboardText[i % 3]));
ok('over 1 MB converts to complete clipboard HTML',
  clipboardHtml.every((html, i) => i % 3 === 0 ? html.includes('Section <strong>title</strong>') :
    i % 3 === 1 ? html.includes('Text <em>example</em>' + clipboardFiller) : html === '<pre><code>const n = 1;</code></pre>'));
ok('clipboard text rendering budget', clipboardTextMs < 250, clipboardTextMs.toFixed(1) + 'ms');
ok('clipboard HTML rendering budget', clipboardHtmlMs < 350, clipboardHtmlMs.toFixed(1) + 'ms');
console.log('  [clipboard perf] ' + clipboardBlocks.length + ' blocks -> ' +
  clipboardTextMs.toFixed(1) + 'ms text, ' + clipboardHtmlMs.toFixed(1) + 'ms HTML');

/* ============ 2. Unclosed fence at EOF ============ */
const trunc = '# t\n\n' + F + 'py\nprint(1)\nprint(2)\n';
const rt = MF.lex(trunc);
eq('unclosed fence round-trip', rt.blocks.map(b => MF.blockRaw(rt.li, b)).join(''), trunc);
eq('unclosed fence is one code block', rt.blocks.filter(b => b.type === 'code').length, 1);

/* ============ 3. CRLF normalisation ============ */
const crlf = MF.lex('# a\r\n\r\ntext\r\n');
eq('crlf round-trip', crlf.blocks.map(b => MF.blockRaw(crlf.li, b)).join(''), '# a\r\n\r\ntext\r\n');
ok('crlf line has no CR', crlf.li.get(0) === '# a', JSON.stringify(crlf.li.get(0)));

/* ============ 4. Async work ============ */
(async () => {
  /* chunked lex with absurdly small chunks must equal the sync lex exactly */
  const ch = await MF.lexChunked(doc, null, 3);
  eq('chunked block count', ch.blocks.length, r.blocks.length);
  eq('chunked round-trip', ch.blocks.map(b => MF.blockRaw(ch.li, b)).join(''), doc);
  ok('chunked identical partition', ch.blocks.every((b, i) =>
      b.type === r.blocks[i].type && b.start === r.blocks[i].start && b.end === r.blocks[i].end));

  /* progress callbacks must be monotonic and terminate at 1 */
  const seen = [];
  await MF.lexChunked(doc, p => seen.push(p), 2);
  ok('progress monotonic', seen.every((v, i) => i === 0 || v >= seen[i - 1]), JSON.stringify(seen.slice(0, 5)));
  eq('progress ends at 1', seen[seen.length - 1], 1);

  /* incremental re-lex of one edited block */
  const target = r.blocks.find(b => b.type === 'paragraph');
  const edited = MF.relex('Split into two.\n\nAnother block.\n', target.start);
  eq('relex split into 3 blocks', edited.length, 3);
  eq('relex round-trip', edited.map(b => b.raw).join(''), 'Split into two.\n\nAnother block.\n');
  ok('relex line continuity', edited.every((b, i) => i === 0
      ? b.start === target.start : b.start === edited[i - 1].end));

  const hm = new MF.HeightMap(0), hmBlocks = [{ id: 1 }, { id: 2 }, { id: 3 }];
  hm.rebuild(hmBlocks, (b, i) => 10 * (i + 1));
  eq('height map linear rebuild total', hm.total, 60);
  eq('height map prefix sum', hm.prefix(2), 30);
  eq('height map offset lookup', hm.indexAt(10), 1);
  hm.set(1, 25);
  eq('height map incremental update', hm.total, 65);
  hm.rebuild(hmBlocks, () => 100);
  eq('height map rebuild carries measurements', hm.total, 65);
  hm.splice(1, 1, [{ id: 10 }, { id: 11 }], (b) => b.id === 10 ? 15 : 30);
  eq('height map splice grow size', hm.size, 4);
  eq('height map splice grow total', hm.total, 10 + 15 + 30 + 30);
  eq('height map splice prefix(3)', hm.prefix(3), 55);
  hm.splice(1, 2, [{ id: 12 }], () => 20);
  eq('height map splice shrink size', hm.size, 3);
  eq('height map splice shrink total', hm.total, 60);

  // Verify 300k-block Fenwick splice stays fast (< 80ms) for 10MB+ live Enter/Backspace
  const bigHm = new MF.HeightMap(0);
  const fakeBig = Array.from({ length: 300000 }, (_, idx) => ({ id: idx + 1 }));
  bigHm.rebuild(fakeBig, () => 28);
  const spT0 = Date.now();
  bigHm.splice(150000, 1, [{ id: 900001 }, { id: 900002 }], () => 28);
  const spDt = Date.now() - spT0;
  ok('300k-block Fenwick splice < 80ms', spDt < 80, spDt + 'ms');
  eq('300k-block Fenwick splice total exact', bigHm.total, 300001 * 28);

  /* ============ 5. Inline rendering ============ */
  const I = MF.inline;
  eq('bold', I.render('**x**'), '<strong>x</strong>');
  eq('strong+em', I.render('***x***'), '<strong><em>x</em></strong>');
  eq('em', I.render('*x*'), '<em>x</em>');
  eq('intra-word underscore literal', I.render('snake_case_name'), 'snake_case_name');
  eq('del', I.render('~~x~~'), '<del>x</del>');
  eq('mark', I.render('==x=='), '<mark>x</mark>');
  eq('code beats emphasis', I.render(BT + '*not em*' + BT), '<code class="mf-code">*not em*</code>');
  eq('escaped asterisk', I.render('\\*literal\\*'), '*literal*');
  eq('entity preserved', I.render('a &amp; b'), 'a &amp; b');
  eq('raw amp escaped', I.render('a & b'), 'a &amp; b');
  eq('link', I.render('[t](http://e.com)'),
     '<a class="mf-link" href="http://e.com" target="_blank" rel="noopener noreferrer">t</a>');
  ok('image is lazy', I.render('![a](p.png)').includes('loading="lazy"'), I.render('![a](p.png)'));
  ok('bare url autolinked', I.render('see https://e.com/x now').includes('href="https://e.com/x"'));
  eq('two-space hard break trims dead spaces', I.render('a  \nb'), 'a<br>b');
  eq('backslash hard break eats the backslash', I.render('a\\\nb'), 'a<br>b');
  ok('soft newline is not a break', !I.render('a\nb').includes('<br>'));
  eq('nested emphasis', I.render('**a *b* c**'), '<strong>a <em>b</em> c</strong>');

  /* security: untrusted .md must not become executable */
  ok('script escaped', !/<script/i.test(I.render('<script>alert(1)</script>')), I.render('<script>alert(1)</script>'));
  ok('onerror stripped', !/onerror/i.test(I.render('<img src=x onerror=alert(1)>')), I.render('<img src=x onerror=alert(1)>'));
  ok('js: url neutralised', !/javascript:/i.test(I.render('[x](javascript:alert(1))')));
  ok('html entity js: url neutralised', !/javascript|&#x6a;/i.test(I.render('<a href="&#x6a;avascript:alert(1)">x</a>')), I.render('<a href="&#x6a;avascript:alert(1)">x</a>'));
  ok('data:image/svg+xml neutralised', I.safeUrl('data:image/svg+xml,<svg onload=alert(1)>') === '#');
  ok('data:image/png allowed', I.safeUrl('data:image/png;base64,AAAA') !== '#');
  ok('iframe escaped', !/<iframe/i.test(I.render('<iframe src=x></iframe>')));
  ok('benign div survives', I.render('<div class="k">v</div>').includes('<div class="k">'));
  ok('baseUrl resolves relative img',
     I.render('![a](img/p.png)', { baseUrl: 'file:///D:/docs/' }).includes('file:///D:/docs/img/p.png'));

  /* ============ Reference definitions and inline references ============ */
  const dataPayload = 'ABCD'.repeat(550);
  const dataImage = 'data:IMAGE/PNG;base64,' + dataPayload;
  const referenceSource = [
    'Read [**the *guide* here**][ Read \t ME ] ![][SNAP] [Read   ME][] ![snap] [Read ME].',
    '   [Read \t Me]: <./guide> "A \\"title\\""  ',
    '[snap]: \t',
    "  <" + dataImage + "> 'Image title'",
    '[read me]: /duplicate (Later)',
    'After [^n].',
    '[^n]: ./footnote.md',
    '[__proto__]: //example.test/a',
    '[constructor]: #mark',
    ''
  ].join('\r\n');
  const refDoc = MF.lex(referenceSource);
  const refBlocks = refDoc.blocks.filter(b => b.type === 'refdef');
  const refDefs = MF.collectRefDefs(refDoc.li, refDoc.blocks);
  const refOpts = { refs: refDefs, baseUrl: 'file:///D:/docs/' };
  const [refGuide, refImage, refDuplicate] = refBlocks;
  eq('reference definition block partition', refDoc.blocks.map(b => b.type).join(' '),
    'paragraph refdef refdef refdef paragraph footnote refdef refdef blank');
  eq('reference blocks preserve CRLF before caching', refDoc.blocks.map(b => MF.blockText(refDoc.li, b)).join(''), referenceSource);
  eq('reference blocks preserve CRLF after raw materialization', refDoc.blocks.map(b => MF.blockRaw(refDoc.li, b)).join(''), referenceSource);
  eq('reference definition keeps exact label', refGuide.label, 'Read \t Me');
  eq('reference definition normalizes its key', refGuide.labelKey, 'read me');
  eq('angle destination need not look like a bare URL', refGuide.url, './guide');
  eq('escaped quotes inside title', refGuide.title, 'A "title"');
  eq('parenthesized title', refDuplicate.title, 'Later');
  eq('single-quoted title', refImage.title, 'Image title');
  eq('two-line definition spans both lines', refImage.end - refImage.start, 2);
  ok('data image metadata', refImage.isDataUri && refImage.isDataImg &&
    refImage.mime === 'PNG' && refImage.dataBytes === Math.round(dataPayload.length * 3 / 4));
  ok('normal link has no data metadata', !refGuide.isDataUri && !refGuide.isDataImg &&
    refGuide.mime === '' && refGuide.dataBytes === 0);
  eq('label normalization collapses whitespace', MF.normalizeRefLabel('  Two \t\n Words '), 'two words');
  eq('definition map has no prototype', Object.getPrototypeOf(refDefs), null);
  eq('first reference definition wins', refDefs['read me'].url, refGuide.url);
  eq('prototype names can be valid reference labels', refDefs.__proto__.url, '//example.test/a');
  eq('constructor reference resolves through own key', refDefs.constructor.url, '#mark');
  eq('footnote definitions do not enter the map', refDefs['^n'], undefined);
  const twoLineRaw = MF.blockRaw(refDoc.li, refImage);
  const relexedRef = MF.relex(twoLineRaw, 10)[0];
  eq('two-line relex keeps source bytes', relexedRef.raw, twoLineRaw);
  eq('two-line relex keeps the end line', relexedRef.end, 12);
  const chunkedRefs = await MF.lexChunked(referenceSource, null, 1);
  eq('chunked reference lex keeps block boundaries', chunkedRefs.blocks.map(b => b.type + ':' + b.end).join(' '),
    refDoc.blocks.map(b => b.type + ':' + b.end).join(' '));

  for (const bad of [
    '[x]: photo.png trailing words',
    '[x]: photo.png "title" extra',
    '[x]: photo.png "unterminated',
    '[x]: photo.png (unterminated',
    '[x]: <photo.png>"no separating space"',
    '[x]: <photo<name.png>',
    '[x]: <photo\nname.png>',
    '[x]: not-a-path',
    '[x]:\n\n./too-far',
    '[x]:\n[y]: /next',
    '    [x]: /code',
    '\t[x]: /code',
    '[ ]: /blank-label',
    '[' + 'x'.repeat(510) + ']: /past-lookahead'
  ]) {
    ok('malformed definition stays in existing block grammar: ' + bad.slice(0, 65),
      !MF.lex(bad).blocks.some(b => b.type === 'refdef' && b.start === 0));
  }
  eq('definition marker ending at character 512 is accepted',
    MF.lex('[' + 'x'.repeat(509) + ']: /path').blocks[0].type, 'refdef');
  eq('angle URL permits an extensionless destination', MF.lex('[x]: <name>').blocks[0].url, 'name');
  eq('Windows-style relative path is recognized', MF.lex('[x]: assets\\icon').blocks[0].url, 'assets\\icon');
  eq('malformed definition does not interrupt a paragraph',
    MF.lex('before\n[x]: /path "title" extra\nafter').blocks.length, 1);
  for (const preceding of ['> quote', '- list item', '| h |\n|---|\n| cell |']) {
    eq('definition interrupts unindented continuation after ' + preceding.split('\n')[0],
      MF.lex(preceding + '\n[x]: /path').blocks[1].type, 'refdef');
  }
  eq('fenced code does not contribute definitions',
    Object.keys(MF.collectRefDefs(null, MF.lex(F + '\n[x]: /path\n' + F).blocks)).length, 0);

  const referenceHtml = MF.renderBlock(refDoc.li, refDoc.blocks[0], refOpts);
  ok('full reference preserves exact label and renders nested formatting',
    referenceHtml.includes('href="file:///D:/docs/guide"') &&
    referenceHtml.includes('title="A &quot;title&quot;" data-mf-ref=" Read \t ME " data-mf-ref-style="full"') &&
    referenceHtml.includes('<strong>the <em>guide</em> here</strong>'), referenceHtml.slice(0, 185));
  ok('full reference image keeps empty alt and optional title',
    referenceHtml.includes('alt="" title="Image title" data-mf-ref="SNAP" data-mf-ref-style="full"'));
  ok('collapsed and shortcut references preserve source styles',
    referenceHtml.includes('data-mf-ref="Read   ME" data-mf-ref-style="collapsed"') &&
    referenceHtml.includes('data-mf-ref="Read ME" data-mf-ref-style="shortcut"') &&
    I.render('![snap][]', refOpts).includes('data-mf-ref="snap" data-mf-ref-style="collapsed"'));
  ok('both referenced data images load without lazy loading', !referenceHtml.includes('loading='));
  ok('inline data image loads without lazy loading',
    I.render('![alt](' + dataImage + ')').startsWith('<img class="mf-img" src="data:'));
  ok('ordinary referenced image uses lazy and async',
    I.render('![alt][Read ME]', refOpts).includes('loading="lazy" decoding="async"'));
  ok('inline image and link take precedence over shortcut references',
    I.render('![snap](other.png) [snap](another.md)', refOpts).includes('href="file:///D:/docs/another.md"') &&
    !I.render('![snap](other.png) [snap](another.md)', refOpts).includes('data-mf-ref='));
  ok('footnote references still render as footnotes', I.render('[^n]', refOpts).includes('class="mf-fnref"'));
  for (const literal of ['[Read ME][missing]', '![Read ME][missing]', '[unknown][^n]', '![unknown][]', '[unknown]']) {
    eq('unresolved reference stays literal: ' + literal, I.render(literal, refOpts), literal);
  }
  eq('unresolved reference suppresses formatting inside its bracket pairs',
    I.render('[*unknown*][**missing**]', refOpts), '[*unknown*][**missing**]');
  eq('inherited names in a caller map do not resolve', I.render('[toString]', { refs: {} }), '[toString]');
  eq('data-looking angle text stays literal',
    I.render('<data:image/png;base64,AAAA>'), '&lt;data:image/png;base64,AAAA&gt;');
  for (const mime of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'x-icon', 'vnd.microsoft.icon', 'tif', 'tiff']) {
    const url = 'data:image/' + mime + ';base64,AAAA';
    ok('raster MIME accepted consistently: ' + mime,
      I.safeUrl(url) === url && I.sanitizeAttrs('<img src="' + url + '">').includes(url) &&
      MF.lex('[x]: ' + url).blocks[0].isDataImg);
  }
  const nonBase64Image = 'data:image/png,%00';
  const nonBase64Def = MF.lex('[encoded]: ' + nonBase64Image).blocks[0];
  ok('only Base64 images get Base64 metadata', nonBase64Def.isDataUri && !nonBase64Def.isDataImg &&
    nonBase64Def.dataBytes === 0 && I.safeUrl(nonBase64Image) === nonBase64Image);
  for (const url of ['javascript:alert(1)', 'vbscript:alert(1)', 'data:image/svg+xml;base64,AAAA',
    'data:image/png-extra;base64,AAAA', 'data:text/html;base64,AAAA']) {
    const badDoc = MF.lex('[unsafe]: ' + url);
    const badDef = badDoc.blocks[0];
    const badOpts = { refs: MF.collectRefDefs(badDoc.li, badDoc.blocks) };
    ok('unsafe definition destination is neutralized: ' + url,
      !badDef.isDataImg && I.safeUrl(url) === '#' && I.sanitizeAttrs('<img src="' + url + '">') === '<img src="#">' &&
      I.render('[x][unsafe] ![x][unsafe]', badOpts).includes('href="#"') &&
      I.render('![x][unsafe]', badOpts).includes('src="#"') &&
      MF.renderBlock(badDoc.li, badDef, {}).includes('href="#"'));
  }
  eq('named character references cannot hide an unsafe scheme',
    I.sanitizeAttrs('<a href="java&Tab;script&colon;alert(1)">'), '<a href="#">');

  const dataCard = MF.renderBlock(refDoc.li, refImage, refOpts);
  ok('data definition is closed by default and includes thumbnail and preview',
    /^<details class="mf-refdef mf-refdef-data"[^>]*><summary>/.test(dataCard) &&
    !/^<details[^>]*\sopen(?:[=>\s])/.test(dataCard) && dataCard.includes('class="mf-refdef-thumb"') &&
    dataCard.includes('class="mf-refdef-body"') && dataCard.includes('class="mf-refdef-preview"'));
  ok('data definition shows Chinese metadata and a rounded size',
    dataCard.includes('[snap]</span>') && dataCard.includes('内嵌图片 · PNG · 1.6 KB'));
  eq('data definition summary snippet is bounded',
    /class="mf-refdef-snippet">([^<]*)</.exec(dataCard)?.[1], dataImage.slice(0, 72) + '…');
  eq('data definition code preview is bounded',
    /class="mf-refdef-code">([\s\S]*?)<\/pre>/.exec(dataCard)?.[1], MF.escapeHtml(twoLineRaw.slice(0, 600)));
  ok('truncated data definition explains how to view full source',
    dataCard.includes('仅显示源码的前 600 个字符') && dataCard.includes('data-refdef-edit="1">编辑源码'));
  const smallImage = MF.lex('[icon]: data:image/x-icon;base64,AAAA');
  const smallCard = MF.renderBlock(smallImage.li, smallImage.blocks[0], {});
  ok('short definition shows bytes and the entire source without caching raw',
    smallCard.includes('ICO · 3 B') && smallCard.includes(MF.escapeHtml(smallImage.li.text) + '</pre>') &&
    !smallCard.includes('mf-refdef-truncated') && smallImage.blocks[0].raw === null);
  ok('large definition formats size in megabytes',
    MF.renderBlock(smallImage.li, { ...smallImage.blocks[0], dataBytes: 1572864 }, {}).includes('1.5 MB'));
  ok('normal definition shows a safe link and its title',
    /class="mf-refdef mf-refdef-link"[\s\S]*class="mf-link mf-refdef-url" href="file:\/\/\/D:\/docs\/guide"[\s\S]*A &quot;title&quot;/.test(
      MF.renderBlock(refDoc.li, refGuide, refOpts)));
  for (const block of [refImage, refGuide]) {
    eq('definitions are hidden in export: ' + block.label, MF.renderBlock(refDoc.li, block, { forExport: true }), '');
    eq('definitions are hidden in HTML clipboard: ' + block.label, MF.renderBlock(refDoc.li, block, clipOpts), '');
    eq('definitions are empty in plain text: ' + block.label, MF.blockToPlainText(refDoc.li, block, refOpts), '');
  }
  eq('inline references expose only visible text and alt on clipboard',
    MF.blockToPlainText(refDoc.li, refDoc.blocks[0], refOpts), 'Read the guide here  Read   ME snap Read ME.');
  const referenceClip = MF.renderBlock(refDoc.li, refDoc.blocks[0], { ...refOpts, forClipboard: true });
  ok('clipboard HTML resolves reference images without editor metadata',
    referenceClip.includes(dataImage) && !referenceClip.includes('data-mf-ref'));
  const exportedRefs = MF.renderDocument(refDoc.li, refDoc.blocks);
  ok('document export collects references and hides definition cards by default',
    exportedRefs.includes('src="' + dataImage + '"') && exportedRefs.includes('href="./guide"') &&
    !exportedRefs.includes('mf-refdef') && !exportedRefs.includes('/duplicate'));
  ok('renderDocument honors an explicit reference map and live-view flag',
    MF.renderDocument(refDoc.li, refDoc.blocks, { refs: {}, forExport: false }).includes('mf-refdef-data') &&
    MF.renderDocument(refDoc.li, refDoc.blocks, { refs: {} }).includes('![][SNAP]'));

  /* ============ 6. Highlighter ============ */
  const H = MF.highlight;
  ok('js keyword', H('const a = 1;', 'js').includes('t-k'));
  ok('js string', H('var s = "x";', 'js').includes('t-s'));
  ok('js comment', H('// hi\nvar a;', 'js').includes('t-c'));
  ok('js number', H('let n = 42;', 'js').includes('t-n'));
  ok('python decorator', H('@app.route\ndef f(): pass', 'python').includes('t-d'));
  ok('python triple string', H('x = """a\nb"""', 'python').includes('t-s'));
  ok('json key vs value', H('{"k": "v"}', 'json').includes('t-a') && H('{"k": "v"}', 'json').includes('t-s'));
  ok('bash variable', H('echo $HOME', 'bash').includes('t-v'));
  ok('yaml anchored key', H('name: v\nlist:\n  - a', 'yaml').includes('t-a'));
  ok('diff add/remove', H('+added\n-removed', 'diff').includes('t-k') && H('+added\n-removed', 'diff').includes('t-d'));
  ok('md heading', H('# Title\ntext', 'markdown').includes('t-h'));
  ok('html escaped inside code', H('<b>x</b>', 'html').includes('&lt;'));
  eq('plaintext never coloured', H('const x = 1;', 'text'), 'const x = 1;');
  ok('unknown lang falls back', H('if (x) return 1;', 'cobol').includes('t-k'));
  eq('oversize code skips highlighting', H('a'.repeat(200001), 'js'), 'a'.repeat(200001));
  const largeSourcePayload = 'A1b2'.repeat(50000);
  const sourceDataRow = MF.highlightSource('[image]: <data:image/png;base64,' + largeSourcePayload + '>');
  ok('large Base64 source keeps the definition label and one escaped payload span',
    sourceDataRow.includes('<span class="cm-def">[image]:</span>') &&
    sourceDataRow.endsWith('<span class="cm-string">' + largeSourcePayload + '&gt;</span>'));
  ok('highlight output is well-formed spans',
     (H('const a = "x"; // c', 'js').match(/<span/g) || []).length ===
     (H('const a = "x"; // c', 'js').match(/<\/span>/g) || []).length);

  /* ============ 7. Word counting incl. CJK ============ */
  eq('cjk + latin words', MF.countWords('你好世界 hello world'), 6);
  eq('empty word count', MF.countWords(''), 0);

  /* ============ 7b. Block rendering (DOM-free) ============ */
  const R = (src, opts) => {
    const r2 = MF.lex(src, opts);
    return r2.blocks.filter(b => b.type !== 'blank')
      .map(b => MF.renderBlock(r2.li, b, opts || {}, 0)).join('');
  };

  ok('heading renders h1', R('# Title').includes('<h1 class="mf-h mf-h1"'), R('# Title'));
  ok('heading carries an anchor id', /id="h-\d+"/.test(R('# Title')), R('# Title'));
  eq('setext === renders h1', (R('Title\n=====').match(/<h1/g) || []).length, 1);
  eq('setext --- renders h2', (R('Title\n-----').match(/<h2/g) || []).length, 1);
  ok('paragraph inline applied', R('a **b** c').includes('<p class="mf-p">a <strong>b</strong> c</p>'), R('a **b** c'));

  const codeHtml = R(F + 'python\ndef f():\n    return 1\n' + F);
  ok('code wrapped in pre', codeHtml.includes('<pre class="mf-pre') && codeHtml.includes('<code>'), codeHtml);
  ok('code lang labelled', codeHtml.includes('>python<'), codeHtml);
  ok('code highlighted', codeHtml.includes('t-k'), codeHtml);
  ok('code has copy button', codeHtml.includes('data-copy="1"'));
  ok('code fence stripped', !codeHtml.includes(F), codeHtml);

  ok('indented code renders', R('    let x = 1;\n').includes('<pre class="mf-pre'));

  const tbl = R('| a | b |\n|:--|--:|\n| 1 | 2 |\n');
  ok('table element', tbl.includes('<table class="mf-table">'), tbl);
  ok('table header cells', (tbl.match(/<th[ >]/g) || []).length === 2, (tbl.match(/<th[ >]/g) || []).length);
  ok('table body cells', (tbl.match(/<td/g) || []).length === 2, tbl);
  ok('table alignment left', tbl.includes('text-align:left'), tbl);
  ok('table alignment right', tbl.includes('text-align:right'), tbl);
  ok('table horizontally scrollable', tbl.includes('mf-table-wrap'));

  ok('quote wraps paragraph', R('> hello\n').includes('<blockquote class="mf-quote"><p class="mf-p">hello</p></blockquote>'),
     R('> hello\n'));
  ok('nested quote', (R('> a\n> > b\n').match(/<blockquote/g) || []).length === 2);

  const nested = R('- a\n  - b\n    - c\n');
  eq('three list nesting levels', (nested.match(/<ul/g) || []).length, 3);

  const tasks = R('- [ ] open\n- [x] done\n');
  eq('two task checkboxes', (tasks.match(/class="mf-task"/g) || []).length, 2);
  eq('one checked', (tasks.match(/checked/g) || []).length, 1);
  const originalTask = MF.lex('# 标题\n\n- [ ] \n');
  const originalTaskBlock = originalTask.blocks.find(b => b.type === 'list');
  const editedTask = MF.relex('- [x] \n', originalTaskBlock.start)[0];
  const editedTaskItem = editedTask.items[editedTask.items.length - 1];
  ok('relex shifts list item ranges with the block', editedTaskItem.start === originalTaskBlock.start && editedTaskItem.end === originalTaskBlock.start + 1, JSON.stringify(editedTask.items));
  const editedTaskHtml = MF.renderBlock(originalTask.li, editedTask, {}, 0);
  ok('edited empty task renders from new raw and stays checked', editedTaskHtml.includes('mf-task') && editedTaskHtml.includes('checked'), editedTaskHtml);
  const originalList = MF.lex('# 标题\n\n- old\n');
  const originalListBlock = originalList.blocks.find(b => b.type === 'list');
  const editedList = MF.relex('- new\n', originalListBlock.start)[0];
  const editedListHtml = MF.renderBlock(originalList.li, editedList, {}, 0);
  ok('edited list content does not read stale original lines', editedListHtml.includes('new') && !editedListHtml.includes('old'), editedListHtml);

  const ol = R('3. three\n4. four\n');
  ok('ordered list is ol', ol.includes('<ol'), ol);
  ok('ol start preserved', ol.includes('start="3"'), ol);

  eq('hr renders', R('---\n').trim(), '<hr class="mf-hr">');
  ok('frontmatter collapses', R('---\ntitle: x\n---\n').includes('<details class="mf-frontmatter">'));
  ok('math block', R('$$\nx^2\n$$\n').includes('mf-math-block') && R('$$\nx^2\n$$\n').includes('data-mf-tex="x^2"'));
  ok('footnote definition renders anchor and backlink', R('[^1]: 注释内容\n').includes('id="fn-1"') && R('[^1]: 注释内容\n').includes('mf-fn-back'));

  /* raw html block is sanitised */
  const rawHtml = R('<div onclick="x()">hi</div>\n');
  ok('benign html kept', rawHtml.includes('<div'), rawHtml);
  ok('html onclick stripped', !/onclick/i.test(rawHtml), rawHtml);
  const entityJsHtml = R('<a href="&#106;avascript:alert(1)">click</a>\n');
  ok('html block entity js: neutralised', !/&#106;|javascript/i.test(entityJsHtml), entityJsHtml);
  const scriptHtml = R('<script>alert(1)</script>\n');
  ok('script block escaped', !/<script/i.test(scriptHtml), scriptHtml);

  /* relative images resolve against the document folder */
  ok('render honours baseUrl', R('![a](img/p.png)\n', { baseUrl: 'file:///D:/docs/' }).includes('file:///D:/docs/img/p.png'));

  /* list item continuation lines are dedented, not swallowed as code */
  const cont = R('- first line\n  second line\n');
  ok('lazy continuation stays in the item', cont.includes('first line\nsecond line') || cont.includes('first line second line') ||
     (cont.includes('first line') && cont.includes('second line') && !cont.includes('<pre')), cont);

  /* dedent unit behaviour */
  eq('dedent spaces', MF.dedent('    abc', 4), 'abc');
  eq('dedent partial', MF.dedent('    abc', 2), '  abc');
  eq('dedent tab stop', MF.dedent('\tabc', 4), 'abc');
  eq('dedent stops at text', MF.dedent('  a  b', 4), 'a  b');
  eq('dedent no-op', MF.dedent('abc', 4), 'abc');

  /* whole-document render for export */
  const full = MF.renderDocument(r.li, r.blocks, {});
  ok('renderDocument produces markup', full.length > 100 && full.includes('<h1'), full.slice(0, 80));

  /* ============ 7c. Extension gating: GFM off => CommonMark ============ */
  const CM = { tables: false, tasks: false, strike: false, autolink: false, mark: false, footnotes: false, math: false };
  const Ropt = (src, o) => { const r3 = MF.lex(src, o); return r3.blocks.filter(b => b.type !== 'blank').map(b => MF.renderBlock(r3.li, b, o, 0)).join(''); };
  const tblSrc = '| a | b |\n|---|---|\n| 1 | 2 |\n';
  ok('gfm off: table becomes paragraph', !/<table/.test(Ropt(tblSrc, CM)), Ropt(tblSrc, CM));
  ok('gfm on: table renders', /<table/.test(Ropt(tblSrc, {})));
  ok('gfm off: no task checkbox', !/mf-task/.test(Ropt('- [ ] x\n', CM)));
  ok('gfm off: task text literal', Ropt('- [ ] x\n', CM).includes('[ ] x'));
  ok('gfm on: task checkbox', /mf-task/.test(Ropt('- [ ] x\n', {})));
  eq('gfm off: strikethrough literal', MF.inline.render('~~x~~', CM), '~~x~~');
  eq('gfm on: strikethrough', MF.inline.render('~~x~~', {}), '<del>x</del>');
  ok('gfm off: bare url not linked', !/<a /.test(MF.inline.render('see https://e.com now', CM)));
  ok('gfm on: bare url linked', /<a /.test(MF.inline.render('see https://e.com now', {})));
  ok('commonmark <autolink> still works with gfm off', MF.inline.render('<https://e.com>', CM).includes('<a '));
  eq('mark off literal', MF.inline.render('==x==', CM), '==x==');
  eq('mark on', MF.inline.render('==x==', {}), '<mark>x</mark>');
  ok('footnotes off literal', !/mf-fnref/.test(MF.inline.render('[^1]', CM)));
  ok('math off inline literal', !/mf-math/.test(MF.inline.render('$x$', CM)));
  ok('math off block literal', !/mf-math-block/.test(Ropt('$$\nx\n$$\n', CM)));
  /* CommonMark core must stay correct with every extension disabled */
  ok('cm heading', Ropt('# T\n', CM).includes('<h1'));
  ok('cm emphasis+strong', Ropt('*e* **s**\n', CM).includes('<em>e</em>') && Ropt('*e* **s**\n', CM).includes('<strong>s</strong>'));
  ok('cm code fence', Ropt(F + 'js\nconst a=1;\n' + F + '\n', CM).includes('<pre'));
  ok('cm indented code', Ropt('    code\n', CM).includes('<pre'));
  ok('cm list', Ropt('- a\n- b\n', CM).includes('<ul'));
  ok('cm ordered list', Ropt('1. a\n2. b\n', CM).includes('<ol'));
  ok('cm quote', Ropt('> q\n', CM).includes('<blockquote'));
  ok('cm link', Ropt('[t](https://e.com)\n', CM).includes('<a '));
  ok('cm image', Ropt('![a](p.png)\n', CM).includes('<img'));
  ok('cm hr', Ropt('---\n', CM).includes('<hr'));
  ok('cm setext', Ropt('T\n===\n', CM).includes('<h1'));
  ok('cm hard break', Ropt('a  \nb\n', CM).includes('<br>'));

  ok('tables flag off', !/<table/.test(Ropt(tblSrc, { tables: false })));
  ok('tasks flag off', !/mf-task/.test(Ropt('- [ ] x\n', { tasks: false })));
  eq('strike flag off', MF.inline.render('~~x~~', { strike: false }), '~~x~~');
  ok('autolink flag off', !/<a /.test(MF.inline.render('see https://e.com now', { autolink: false })));
  ok('frontmatter off shows raw', Ropt('---\ntitle: x\n---\n', { frontmatter: false }).includes('mf-frontmatter-raw'));
  ok('frontmatter on collapses', Ropt('---\ntitle: x\n---\n', {}).includes('<details'));
  ok('html off escapes block', !/<div/.test(Ropt('<div>hi</div>\n', { html: false })));
  ok('html off escapes inline', !/<div/.test(MF.inline.render('<div>hi</div>', { html: false })));
  ok('html on renders block', Ropt('<div>hi</div>\n', {}).includes('<div'));

  /* GFM structure, nested source mapping, and independent inline switches. */
  const gfmTable = [
    '**左** | *中* | [右](https://e.com)',
    ':--- | :---: | ---:',
    'a\\|b | ' + BT + 'c\\|d' + BT + ' | [^注] | 丢弃',
    '短行', '2. 表格外有序列表', '> 表格外引用', ''
  ].join('\n');
  const tableDoc = MF.lex(gfmTable);
  const tableHtml = R(gfmTable);
  eq('GFM table stops at a list and quote', tableDoc.blocks.map(b => b.type).join(' '), 'table list quote blank');
  eq('GFM table cell padding and truncation', (tableHtml.match(/<td[ >]/g) || []).length, 6);
  ok('GFM table aligns and renders escaped pipes and inline syntax',
    /<strong>左<\/strong>/.test(tableHtml) && /<em>中<\/em>/.test(tableHtml) &&
    ['text-align:left', 'text-align:center', 'text-align:right', '>a|b</td>', '>c|d</code>', '>短行</td>',
      'href="https://e.com"', 'mf-fnref'].every(s => tableHtml.includes(s)) && !tableHtml.includes('丢弃'), tableHtml);
  eq('GFM table Markdown source survives render', tableDoc.blocks.map(b => MF.blockText(tableDoc.li, b)).join(''), gfmTable);
  eq('GFM table plain copy uses header width',
    MF.blockToPlainText(tableDoc.li, tableDoc.blocks[0], {}), '左\t中\t右\na|b\tc|d\t注\n短行\t\t');
  eq('aligned single-column table can omit both outer pipes',
    MF.lex('head\n:---:\nbody').blocks[0].type, 'table');
  eq('GFM rejects mismatched header and delimiter cell counts', MF.lex('a | b\n| --- |\nvalue').blocks[0].type, 'paragraph');
  eq('table off restores a Setext heading and following paragraph', MF.lex('| x |\n---\nrest\n', { tables: false })
    .blocks.filter(b => b.type !== 'blank').map(b => b.type).join(' '), 'heading paragraph');
  ok('table off applies to nested quote parsing', !R('> a | b\n> --- | ---\n> c | d', { tables: false }).includes('<table'));

  const notes = [
    '正文[^多段]。', '', '[^多段]: 第一段', '懒续行', '', '    第二段', '',
    '    - 无序', '      1. 嵌套有序', '', '    > 引用', '',
    '        缩进代码', '', '\t' + F, '\t围栏代码', '\t' + F, '', '顶格结束',
    '[^一]: 单行', '[^二]: 相邻', ''
  ].join('\r\n');
  const noteDoc = MF.lex(notes);
  const note = noteDoc.blocks.find(b => b.footnoteId === '多段');
  const noteHtml = MF.renderBlock(noteDoc.li, note, {}, 0);
  ok('multiblock footnotes recurse with lazy text, Tab, lists, quote and both code forms',
    ['懒续行', '第二段</p>', '<ul', '<ol', '<blockquote', '缩进代码</code>', '围栏代码</code>']
      .every(s => noteHtml.includes(s)) && (noteHtml.match(/<pre/g) || []).length === 2 &&
      !MF.blockText(noteDoc.li, note).includes('顶格结束'), noteHtml);
  eq('multiblock footnote preserves every CRLF and terminal boundary',
    noteDoc.blocks.map(b => MF.blockText(noteDoc.li, b)).join(''), notes);
  eq('adjacent footnotes remain separate', noteDoc.blocks.filter(b => b.type === 'footnote').map(b => b.footnoteId).join(' '), '多段 一 二');
  const notesOff = MF.lex(notes, { footnotes: false });
  ok('footnotes off leaves literal definition and independent indented code',
    notesOff.blocks.some(b => b.type === 'code') && !notesOff.blocks.some(b => b.type === 'footnote') &&
    R(notes, { footnotes: false }).includes('[^多段]: 第一段'));
  const fnLink = '[^link]: https://e.com';
  eq('footnote-like label can be a CommonMark reference with footnotes off',
    MF.lex(fnLink, { footnotes: false }).blocks[0].type, 'refdef');
  eq('unindented line cannot become a lazy continuation inside a footnote code fence',
    MF.lex('[^f]: 首段\n\n    ~~~\n    代码\n\n    仍是代码\n顶格\n').blocks[1].type, 'paragraph');
  const noteExport = MF.renderDocument(noteDoc.li, noteDoc.blocks, {});
  ok('footnote export emits nested structure without editing metadata', /id="fn-多段"/.test(noteExport) &&
    /<blockquote/.test(noteExport) && !/mf-fn-label|data-mf-fn-part|data-mf-fn-source/.test(noteExport));

  const tasksSrc = ['[^n]: 正文 [x] 假', '', '    > - [x]abc', '    > - [x]', '    > - 内容 [x] 假',
    '    > - ' + BT + '[x] 代码' + BT, '    > -     [x] 缩进代码', '    > - [ ] ',
    '    >   1. [X]\t有序', '    >   2. [ ] # 仍是段落', '', '顶格'].join('\r\n');
  const taskDoc = MF.lex(tasksSrc);
  const taskBlock = taskDoc.blocks[0];
  const taskRaw = MF.blockText(taskDoc.li, taskBlock);
  const strictTasks = MF.renderBlock(taskDoc.li, taskBlock, {}, 0);
  const taskPositions = Array.from(strictTasks.matchAll(/data-task-at="(\d+)"/g), m => +m[1]);
  eq('task marker positions map through CRLF note, quote and list prefixes',
    JSON.stringify(taskPositions), JSON.stringify([taskRaw.indexOf('- [ ] ') + 3, taskRaw.indexOf('1. [X]') + 4,
      taskRaw.indexOf('2. [ ]') + 4]));
  ok('task marker only applies to a first paragraph', strictTasks.includes('[x]abc') && /# 仍是段落<\/p>/.test(strictTasks) &&
    !R('- 前一段\n\n  [x] 后一段\n- [ ] 标题\n  ===\n').includes('mf-task'));
  ok('bare task-like text and disabled tasks display literally',
    !R('[x] 文本\n\n' + F + '\n- [x] 代码\n' + F + '\n').includes('mf-task') &&
    !R(tasksSrc, { tasks: false }).includes('mf-task') && R(tasksSrc, { tasks: false }).includes('[X]'));

  const strike = MF.inline.render('中文，~甲~ ~~乙 丙 ' + BT + '~代码~' + BT + '~~；~~~三~~~');
  ok('strike uses equal runs, ignores escaped delimiters and code spans',
    strike.includes('>甲</del>') && strike.includes('乙 丙 <code class="mf-code">~代码~</code></del>') &&
    (strike.match(/<\/del>/g) || []).length === 2 && strike.includes('~~~三~~~'), strike);
  for (const literal of ['~错~~', '~~错~', '\\~假~', '\\~~假~~']) {
    ok('strike does not match unequal or escaped runs ' + literal, !MF.inline.render(literal).includes('<del'));
  }
  eq('strike disabled keeps both lengths literal', MF.inline.render('~甲~ ~~乙~~', { strike: false }), '~甲~ ~~乙~~');
  eq('strike leaves long plain text untouched', MF.inline.render('普通文本'.repeat(12000)), '普通文本'.repeat(12000));

  const urls = '（https://example.com/a(b)）。 www.example.com/path， a+b@example.com； ' +
    '<https://angle.example.com> <name@example.com>';
  const urlsHtml = MF.inline.render(urls);
  ok('extended autolinks handle balanced parentheses, www, mail and trailing punctuation',
    ['href="https://example.com/a(b)"', 'href="http://www.example.com/path"', 'href="mailto:a+b@example.com"',
      'href="mailto:name@example.com"', '</a>）。', '</a>，', '</a>；'].every(s => urlsHtml.includes(s)), urlsHtml);
  ok('extended autolink removes only unmatched trailing closing parentheses',
    MF.inline.render('(https://example.com/a(b)))').includes('>https://example.com/a(b)</a>))'));
  eq('angle URL and email remain when bare autolinks are disabled',
    (MF.inline.render(urls, { autolink: false, html: false }).match(/<a /g) || []).length, 2);

  const tagNames = 'script style iframe textarea title xmp noembed noframes plaintext'.split(' ');
  const tags = tagNames.map(tag => '<' + tag + '>placeholder</' + tag + '>').join(' ');
  const safeTag = '<span onclick="" title="on display">文本</span>';
  for (const src of [tags + ' ' + safeTag, '行内 ' + tags + ' ' + safeTag]) {
    const safeHtml = R(src, { html: true, sanitize: true });
    ok('one sanitizer filters the GFM tag set in ' + (src === tags + ' ' + safeTag ? 'block' : 'inline') + ' HTML',
      tagNames.every(tag => safeHtml.includes('&lt;' + tag + '&gt;') && !safeHtml.includes('<' + tag + '>')) &&
      !safeHtml.includes('onclick=') && safeHtml.includes('title="on display"'), safeHtml);
  }
  const unfiltered = R('行内 ' + safeTag, { html: true, sanitize: false });
  ok('raw HTML and sanitize are independent', unfiltered.includes('onclick=""') &&
    R('行内 ' + safeTag, { html: false, sanitize: false }).includes('&lt;span'));

  /* ============ 7d. Typora theme engine + extra rendering types ============ */
  const T = MF.Typora;
  const fakeFiles = { 'night.css': ':root{--bg-color:#363B40;--text-color:#b8bfc6;} @import "night/codeblock.dark.css"; body{color:#b8bfc6}', 'night/codeblock.dark.css': '.cm-s-inner .cm-keyword{color:#C88FD0}' };
  const resolved = T.resolve(fakeFiles['night.css'], fakeFiles, 'night.css', 0);
  ok('typora @import resolved', resolved.indexOf('.cm-s-inner .cm-keyword') >= 0);
  ok('typora @include-when-export stripped', T.strip('@include-when-export url(x); a{color:red}').indexOf('@include') < 0);
  const vv = T.extractVars(resolved);
  eq('typora var extracted', vv['bg-color'], '#363B40');
  const compiled = T.compile(resolved);
  eq('typora compile bg', compiled['--bg'], '#363B40');
  eq('typora compile fg', compiled['--fg'], '#b8bfc6');
  eq('typora compile token', compiled['--tok-k'], '#C88FD0');
  ok('code highlight carries cm class', MF.highlight('const a=1;', 'js').indexOf('cm-keyword') >= 0);
  ok('source tokenizer cm-header', MF.highlightSource('# T\n').indexOf('cm-header') >= 0);
  ok('source tokenizer cm-code', MF.highlightSource('\u0060x\u0060\n').indexOf('cm-code') >= 0);
  ok('mermaid block flagged', Ropt(F + 'mermaid\ngraph TD;A-->B;\n' + F + '\n', {}).indexOf('lang="mermaid"') >= 0);

  ok('h6 still standard', Ropt('###### T\n', CM).indexOf('<h6') >= 0);

  /* ============ 7e. Find & Replace pure engine ============ */
  const FR = MF.FindReplace;
  const mLit = FR.compileMatcher('res', { caseSensitive: false, wholeWord: false, regex: false });
  eq('find literal count', FR.findInText('res result RES rEs', mLit).length, 4);
  const mCase = FR.compileMatcher('res', { caseSensitive: true, wholeWord: false, regex: false });
  eq('find case-sensitive count', FR.findInText('res result RES rEs', mCase).length, 2);
  const mWord = FR.compileMatcher('res', { caseSensitive: false, wholeWord: true, regex: false });
  eq('find whole-word skips result', FR.findInText('res result (RES) my_res res.', mWord).map(x => x.text).join(','), 'res,RES,res');
  const mCjkWord = FR.compileMatcher('数据', { caseSensitive: false, wholeWord: true, regex: false });
  eq('find whole-word works on CJK', FR.findInText('这是数据与数据库', mCjkWord).length, 2);
  const mBadRe = FR.compileMatcher('([unclosed', { regex: true });
  ok('find invalid regex reports error', !!mBadRe.error);
  for (const source of ['foo', '(?<x>foo)', 'foo(?<x>bar)?']) {
    const matcher = FR.compileMatcher(source, { regex: true });
    const template = "$<x> $<missing> $$ $& $` $'";
    const expected = 'afoob'.replace(new RegExp(source), template);
    const hit = FR.findInText('afoob', matcher)[0];
    eq('single replacement follows JS ' + source, 'a' + FR.expandReplacement('afoob', hit, template, matcher) + 'b', expected);
    eq('all replacement follows JS ' + source, FR.replaceAllInText('afoob', template, matcher).text, expected);
  }
  const mZero = FR.compileMatcher('a*', { regex: true });
  eq('find zero-length regex terminates safely', FR.findInText('baab', mZero).map(x => x.text).join(','), 'aa');
  const mCap = FR.compileMatcher('v(\\d+)\\.(\\d+)', { regex: true });
  const capHits = FR.findInText('v1.2 and v3.4', mCap);
  eq('regex expand capture groups', FR.expandReplacement('v1.2 and v3.4', capHits[0], 'ver-$1_$2', mCap), 'ver-1_2');
  const mLook = FR.compileMatcher('(?<=foo_)res', { regex: true });
  const lookHits = FR.findInText('bar_res foo_res', mLook);
  eq('regex expand preserves lookbehind context', lookHits.length === 1 && FR.expandReplacement('bar_res foo_res', lookHits[0], 'OK', mLook), 'OK');
  eq('literal replace does not expand $1', FR.replaceAllInText('a res b', '$1-$&', mLit).text, 'a $1-$& b');
  const repAllRes = FR.replaceAllInText('v1.2 and v3.4', 'ver-$1.$2', mCap);
  eq('regex replaceAll count & output', repAllRes.count === 2 && repAllRes.text, 'ver-1.2 and ver-3.4');
  const sampleMatches = [
    { idx: 0, offset: 0 }, { idx: 0, offset: 10 }, { idx: 5, offset: 2 }, { idx: 12, offset: 8 }
  ];
  eq('pickInitialMatch at viewport block', FR.pickInitialMatch(sampleMatches, { idx: 4, offset: 0 }), 2);
  eq('pickInitialMatch after replacement offset', FR.pickInitialMatch(sampleMatches, { idx: 0, offset: 6 }), 1);
  eq('pickInitialMatch wraps to 0', FR.pickInitialMatch(sampleMatches, { idx: 99, offset: 0 }), 0);
  const spans = FR.hiddenMarkdownSpans('See [result](https://res.com) and $res$ now');
  eq('hiddenMarkdownSpans finds link url and inline math', spans.length, 2);

  /* ============ 7f. Smart paste spacing (CJK exempt, Western spaced) ============ */
  const ED = MF.Editor;
  const spZhInZh = ED.computePasteSpaces('是', '汉语表达', '测');
  eq('paste Chinese inside Chinese adds no spaces', spZhInZh.before + '|' + spZhInZh.after, '|');
  const spZhInEn = ED.computePasteSpaces('o', '汉语', 'w');
  eq('paste Chinese inside English adds no spaces', spZhInEn.before + '|' + spZhInEn.after, '|');
  const spEnInZh = ED.computePasteSpaces('文', 'API', '接');
  eq('paste English inside Chinese adds no spaces', spEnInZh.before + '|' + spEnInZh.after, '|');
  const spEnInEn = ED.computePasteSpaces('o', 'world', 't');
  eq('paste English between English words adds spaces', spEnInEn.before + '|' + spEnInEn.after, ' | ');
  const spEnAfterSp = ED.computePasteSpaces(' ', 'world', ' ');
  eq('paste English between existing spaces adds no double spaces', spEnAfterSp.before + '|' + spEnAfterSp.after, '|');
  const spFrInFr = ED.computePasteSpaces('é', 'résumé', 'à');
  eq('paste accented Latin words preserves word spacing', spFrInFr.before + '|' + spFrInFr.after, ' | ');
  const spPunct = ED.computePasteSpaces('o', '.', 't');
  eq('paste punctuation adds no spaces', spPunct.before + '|' + spPunct.after, '|');
  eq('extractHtmlFragment strips Windows CF_HTML wrapper newlines',
    ED.extractHtmlFragment('<html>\n<body>\n<!--StartFragment--><span>汉语</span><!--EndFragment-->\n</body>\n</html>'),
    '<span>汉语</span>');

  /* ============ 7g. Typora theme table tokens & empty table row round-trip ============ */
  const ghCompiled = MF.Typora.compile('body{background:#fff;color:#333} table tr:nth-child(2n), thead{background-color:#f8f8f8}');
  eq('Typora compiler extracts table head background', ghCompiled['--table-head-bg'], '#f8f8f8');
  eq('Typora compiler extracts table zebra stripe background', ghCompiled['--table-stripe'], '#f8f8f8');
  const npCompiled = MF.Typora.compile('thead{background-color:#dadada} tr:nth-child(even){background:#e8e7e7}');
  eq('Typora compiler extracts newsprint thead bg', npCompiled['--table-head-bg'], '#dadada');
  eq('Typora compiler extracts newsprint stripe bg', npCompiled['--table-stripe'], '#e8e7e7');
  const emptyRowTable = '| A | B |\n| --- | --- |\n| 1 | 2 |\n|  |  |\n| 3 | 4 |\n';
  const emptyRowLex = MF.lex(emptyRowTable);
  eq('table with empty middle row lexes as one table block', emptyRowLex.blocks.filter(b => b.type === 'table').length, 1);
  eq('table with empty middle row round-trips losslessly', emptyRowLex.blocks.map(b => MF.blockRaw(emptyRowLex.li, b)).join(''), emptyRowTable);
  const emptyRowHtml = MF.renderBlock(emptyRowLex.li, emptyRowLex.blocks[0], { tables: true }, 0);
  eq('table with empty middle row renders 3 tbody rows', (emptyRowHtml.match(/<tr>/g) || []).length, 4);

  /* ============ 7h. Footnote ref inline editing, unescaped brackets & delimiter serializer ============ */
  const fnRefHtml = MF.inline.render('正文[^6]');
  ok('fnref renders anchor with id and draggable=false',
    fnRefHtml.includes('<sup class="mf-fnref" id="fnref-6" data-fn-id="6">') &&
    fnRefHtml.includes('<a href="#fn-6" draggable="false"') &&
    fnRefHtml.includes('>6</a></sup>'), fnRefHtml);
  ok('editor FORMAT_ACTION includes footnote', MF.Editor.prototype.FORMAT_ACTION.test('footnote'));
  const makeClassList = (...cls) => ({ contains: c => cls.includes(c) });
  const makeFnMock = (body, attrs) => ({
    childNodes: [{
      nodeType: 1, tagName: 'P', classList: makeClassList('mf-p'),
      textContent: '正文' + body,
      getAttribute: () => null,
      querySelector: () => null,
      childNodes: [
        { nodeType: 3, nodeValue: '正文' },
        {
          nodeType: 1, tagName: 'SUP', id: attrs.id || '', classList: makeClassList('mf-fnref'),
          textContent: body,
          getAttribute: k => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
          querySelector: () => null,
          childNodes: []
        }
      ]
    }]
  });
  eq('serializer reads live edited fnref text over stale id',
    MF.viewToMarkdown(makeFnMock('9', { id: 'fnref-6', 'data-fn-id': '6' }), { hadNewline: true }), '正文[^9]\n');
  eq('serializer respects edited open delimiter [^ -> [ verbatim',
    MF.viewToMarkdown(makeFnMock('6', { id: 'fnref-6', 'data-fn-id': '6', 'data-mf-open': '[', 'data-mf-close': ']' }), { hadNewline: true }), '正文[6]\n');
  eq('serializer respects deleted close delimiter verbatim',
    MF.viewToMarkdown(makeFnMock('6', { id: 'fnref-6', 'data-fn-id': '6', 'data-mf-open': '[^', 'data-mf-close': '' }), { hadNewline: true }), '正文[^6\n');
  eq('serializer respects deleted both delimiters verbatim',
    MF.viewToMarkdown(makeFnMock('6', { id: 'fnref-6', 'data-fn-id': '6', 'data-mf-open': '', 'data-mf-close': '' }), { hadNewline: true }), '正文6\n');
  eq('serializer preserves empty fnref delimiters literally while open',
    MF.viewToMarkdown(makeFnMock('', { 'data-mf-open': '[^', 'data-mf-close': ']' }), { hadNewline: true }), '正文[^]\n');
  eq('square brackets [ and ] are written verbatim without backslash escaping',
    MF.escapeMarkdownText('正文[说明]与[^6]'), '正文[说明]与[^6]');
  const tightFnsSrc = '## 注释\n\n[^1]: 第一条脚注\n[^2]: 第二条脚注\n  续行内容\n[^3]: 第三条脚注\n---\n';
  const tightFnsLex = MF.lex(tightFnsSrc);
  const tightFnsNonBlank = tightFnsLex.blocks.filter(b => b.type !== 'blank');
  eq('consecutive footnote definitions without blank lines split into separate blocks', tightFnsNonBlank.length, 5);
  eq('consecutive footnote definitions round-trip losslessly',
    tightFnsLex.blocks.map(b => MF.blockRaw(tightFnsLex.li, b)).join(''), tightFnsSrc);
  const tightFnsHtml = tightFnsNonBlank.map(b => MF.renderBlock(tightFnsLex.li, b, {}, 0)).join('');
  ok('every consecutive footnote definition renders its own id and backlink without swallowing the next',
    tightFnsHtml.includes('id="fn-1"') &&
    tightFnsHtml.includes('id="fn-2"') &&
    tightFnsHtml.includes('续行内容') &&
    tightFnsHtml.includes('id="fn-3"') &&
    tightFnsHtml.includes('<hr class="mf-hr">') &&
    !tightFnsHtml.includes('class="mf-fnref"'), tightFnsHtml);

  /* ============ 7i. Virtualizer topOffset breathing margin math ============ */
  const mockScroller = { scrollTop: 0, clientHeight: 400, addEventListener: () => {} };
  const mockContent = { offsetTop: 48, style: { height: '' }, contains: () => false, appendChild: () => {}, insertBefore: () => {} };
  const mockVirt = new MF.Virtualizer({
    scroller: mockScroller,
    content: mockContent,
    estimate: () => 40,
    create: () => {}
  });
  mockVirt.blocks = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, type: 'paragraph' }));
  mockVirt.heights.rebuild(mockVirt.blocks, () => 40);
  eq('virtualizer reads content offsetTop', mockVirt.topOffset(), 48);
  mockScroller.scrollTop = 48 + 120; // scrolled right to block 3 (3 * 40 = 120)
  eq('virtualizer visibleRange accounts for topOffset', mockVirt.visibleRange().first, 3);
  mockScroller.scrollTop = 0;
  eq('virtualizer visibleRange at top starts at block 0', mockVirt.visibleRange().first, 0);
  ok('virtualizer exposes mounted element lookup and iteration',
    typeof MF.Virtualizer.prototype.getMountedElement === 'function' &&
    typeof MF.Virtualizer.prototype.forEachMounted === 'function');
  eq('unmounted blocks have no mounted element', mockVirt.getMountedElement(3), null);
  let renderingDuringPass;
  mockVirt.renderWindow = () => { renderingDuringPass = mockVirt.isRendering(); };
  mockVirt.render();
  ok('virtualizer only reports rendering during the render pass', renderingDuringPass && !mockVirt.isRendering());
  mockVirt.render = () => {};
  mockScroller.scrollTop = 300;
  mockVirt.scrollToIndex(0, 'start');
  eq('scrollToIndex(0, start) restores top breathing margin scrollTop=0', mockScroller.scrollTop, 0);
  mockVirt.scrollToIndex(5, 'start');
  eq('scrollToIndex(5, start) includes topOffset', mockScroller.scrollTop, 48 + 200 - 24);
  mockScroller.scrollTop = mockVirt.heights.total + 48 - 400;
  eq('virtualizer progress reaches 1 at bottom with topOffset', mockVirt.progress(), 1);

  const longContent = { offsetTop: 48, style: {} };
  let physicalTop = 0;
  const longScroller = {
    clientHeight: 400,
    addEventListener() {},
    get scrollHeight() { return parseInt(longContent.style.height, 10) + 48 + 248; },
    get scrollTop() { return physicalTop; },
    set scrollTop(y) { physicalTop = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, Math.round(y / 2) * 2)); }
  };
  const longVirt = new MF.Virtualizer({ scroller: longScroller, content: longContent, estimate: () => 100 });
  longVirt.requestRender = () => {};
  longVirt.render = () => {};
  const longBlocks = Array.from({ length: 250000 }, (_, id) => ({ id }));
  longVirt.setDocument(null, longBlocks);
  const maxPhysical = longScroller.scrollHeight - longScroller.clientHeight;
  const maxLogical = 25000000 + 48 - longScroller.clientHeight;
  eq('long document caps physical content height', longContent.style.height, '8000000px');
  eq('long document exposes logical max scroll', longVirt.maxScrollTop(), maxLogical);
  const middle = maxLogical / 2;
  longVirt.setScrollTop(middle);
  eq('long document jumps the physical thumb to the middle', longScroller.scrollTop, maxPhysical / 2);
  eq('long document reports logical progress at the middle', longVirt.progress(), 0.5);
  ok('long document scrollBy moves by real pixels', longVirt.scrollBy(21.25));
  eq('long document keeps exact logical position after browser readback', longVirt.getScrollTop(), middle + 21.25);

  longScroller.scrollTop = maxPhysical;
  eq('native bottom reaches logical bottom', longVirt.getScrollTop(), maxLogical);
  eq('logical bottom includes final block in visible range', longVirt.visibleRange().last, longBlocks.length - 1);
  eq('logical bottom progress is 1', longVirt.progress(), 1);
  ok('scrollBy reports no movement beyond logical bottom', !longVirt.scrollBy(100));
  longScroller.scrollTop = maxPhysical / 4;
  eq('large native movement remaps scrollbar proportionally', longVirt.getScrollTop(), longScroller.scrollTop / maxPhysical * maxLogical);
  longScroller.scrollTop = 0;
  eq('native top clears the page offset', longVirt.getScrollTop(), 0);

  longVirt.setScrollTop(maxPhysical - 410);
  const blockIdx = longVirt.visibleRange().first + 1;
  const block = { style: {} };
  const adjacent = { style: {} };
  longVirt.nodes.set(blockIdx, block);
  longVirt.nodes.set(blockIdx + 1, adjacent);
  longVirt._positionNodes();
  const beforeShift = parseFloat(block._lastY) - longScroller.scrollTop;
  longScroller.scrollTop += 30;
  eq('small native delta preserves logical pixels across a page change', longVirt.getScrollTop(), maxPhysical - 380);
  ok('native page change moves thumb away from the edge', longScroller.scrollTop < maxPhysical - 400);
  longVirt._positionNodes();
  eq('repositioned block moves only by native delta', parseFloat(block._lastY) - longScroller.scrollTop, beforeShift - 30);
  eq('adjacent blocks preserve their physical spacing', parseFloat(adjacent._lastY) - parseFloat(block._lastY), 100);
  longVirt.nodes.clear();
  longVirt.setBlocks(longBlocks);
  eq('rebuilding long blocks preserves logical scroll position', longVirt.getScrollTop(), maxPhysical - 380);
  longVirt.setDocument(null, longBlocks.slice(0, 20), true);
  eq('returning to a regular document resets the page offset', longVirt._pageOffset, 0);
  eq('regular content keeps its full CSS height', longContent.style.height, '2000px');

  /* ============ 7j. Connected multi-paragraph blockquote serialization & round-trip ============ */
  const makeQuoteP = (text, markerText) => {
    const marker = markerText != null ? {
      nodeType: 1, tagName: 'SPAN', classList: makeClassList('mf-quote-marker'),
      textContent: markerText, getAttribute: () => null, querySelector: () => null, childNodes: []
    } : null;
    return {
      nodeType: 1, tagName: 'P', classList: makeClassList('mf-p'),
      textContent: (markerText || '') + text,
      getAttribute: () => null,
      querySelector: sel => (sel === ':scope > .mf-quote-marker' ? marker : null),
      childNodes: (marker ? [marker] : []).concat([{ nodeType: 3, nodeValue: text }])
    };
  };
  const makeBq = (children) => ({
    nodeType: 1, tagName: 'BLOCKQUOTE', classList: makeClassList('mf-quote'),
    getAttribute: () => null, querySelector: () => null, childNodes: children
  });
  eq('blockquote multi-paragraph joins with > line',
    MF.viewToMarkdown({ childNodes: [makeBq([makeQuoteP('abc', '> '), makeQuoteP('d', '> ')])] }, { hadNewline: true }),
    '> abc\n>\n> d\n');
  eq('nested blockquote multi-paragraph joins with > > line',
    MF.viewToMarkdown({ childNodes: [makeBq([makeBq([makeQuoteP('abc', '> > '), makeQuoteP('d', '> > ')])])] }, { hadNewline: true }),
    '> > abc\n> >\n> > d\n');
  eq('nested-to-outer blockquote paragraphs join with common > line',
    MF.viewToMarkdown({ childNodes: [makeBq([makeBq([makeQuoteP('inner', '> > ')]), makeQuoteP('outer', '> ')])] }, { hadNewline: true }),
    '> > inner\n>\n> outer\n');
  eq('unquoted paragraph inside blockquote breaks cleanly with blank line',
    MF.viewToMarkdown({ childNodes: [makeBq([makeQuoteP('quoted', '> '), makeQuoteP('plain', '')])] }, { hadNewline: true }),
    '> quoted\n\nplain\n');
  const qConnected = MF.lex('> abc\n>\n> d\n');
  eq('connected quote lexes as a single quote block', qConnected.blocks.filter(b => b.type !== 'blank').length, 1);
  eq('connected quote renders one blockquote with two paragraphs',
    MF.renderBlock(qConnected.li, qConnected.blocks[0], {}, 0),
    '<blockquote class="mf-quote"><p class="mf-p">abc</p><p class="mf-p">d</p></blockquote>');

  const makeInlineEl = (tag, text, attrs) => ({
    nodeType: 1, tagName: tag, textContent: text,
    classList: { contains: () => false },
    getAttribute: k => (attrs && Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    hasAttribute: k => !!(attrs && Object.prototype.hasOwnProperty.call(attrs, k)),
    querySelector: () => null,
    childNodes: [{ nodeType: 3, nodeValue: text }]
  });
  const tableNode = Object.assign(makeInlineEl('TABLE', ''), { dataset: {}, rows: [['A','B'], ['one','two']].map(values => ({
    dataset: {}, cells: values.map(v => Object.assign(makeInlineEl('TD', v), { style: {} }))
  })) });
  const tableSource = ['A | B', '---|---', '|  one |two| hidden\\|value |'];
  MF.snapshotTable(tableNode, tableSource, {});
  tableNode.rows[1].cells[0].childNodes[0].nodeValue = 'edited';
  eq('visible edit preserves hidden column, delimiter and spacing', MF.viewToMarkdown({ childNodes: [tableNode] }),
    tableSource.join('\n').replace('one','edited') + '\n');
  for (const row of tableNode.rows) row.cells.pop();
  ok('column deletion retains surplus cells', MF.viewToMarkdown({ childNodes: [tableNode] }).includes('hidden\\|value'));
  const makeInlineP = children => ({
    nodeType: 1, tagName: 'P', textContent: children.map(c => c.nodeValue || c.textContent || '').join(''),
    classList: { contains: () => false },
    getAttribute: () => null, hasAttribute: () => false, querySelector: () => null,
    childNodes: children
  });
  eq('serializer drops bold when custom delimiters are empty or zero-width spaces',
    MF.viewToMarkdown({ childNodes: [makeInlineP([makeInlineEl('STRONG', 'XXX', { 'data-mf-open': '\u200b', 'data-mf-close': '' })])] }, { hadNewline: true }),
    'XXX\n');
  eq('serializer preserves valid custom bold delimiters after stripping zero-width spaces',
    MF.viewToMarkdown({ childNodes: [makeInlineP([makeInlineEl('STRONG', 'XXX', { 'data-mf-open': '\u200b__', 'data-mf-close': '__\u200b' })])] }, { hadNewline: true }),
    '__XXX__\n');

  const makeRefNode = (tag, text, label, style, extra = {}) => makeInlineEl(tag, text, {
    'data-mf-ref': label,
    'data-mf-ref-style': style,
    [tag === 'IMG' ? 'src' : 'href']: dataImage,
    title: 'Resolved title',
    ...extra
  });
  const boldRef = makeRefNode('A', 'details', ' Read \t ME ', 'full');
  boldRef.childNodes = [makeInlineEl('STRONG', 'details')];
  const refMarkdown = MF.viewToMarkdown({ childNodes: [makeInlineP([
    boldRef,
    { nodeType: 3, nodeValue: ' ' },
    makeRefNode('IMG', '', 'SNAP', 'full', { alt: '' }),
    { nodeType: 3, nodeValue: ' ' },
    makeRefNode('IMG', '', 'sNaP', 'collapsed', { alt: 'sNaP' }),
    { nodeType: 3, nodeValue: ' ' },
    makeRefNode('IMG', '', 'snap', 'shortcut', { alt: 'snap' }),
    { nodeType: 3, nodeValue: ' ' },
    makeRefNode('A', 'Read ME', 'Read ME', 'collapsed'),
    { nodeType: 3, nodeValue: ' ' },
    makeRefNode('A', 'Read ME', 'Read ME', 'shortcut')
  ])] }, { hadNewline: false });
  eq('serializer writes all reference styles without resolved data or title', refMarkdown,
    '[**details**][ Read \t ME ] ![][SNAP] ![sNaP][] ![snap] [Read ME][] [Read ME]');
  const serializeInline = node => MF.viewToMarkdown({ childNodes: [node] }, { hadNewline: false });
  eq('serializer preserves original markup in a collapsed label',
    serializeInline(makeRefNode('A', 'text', '__text__', 'collapsed', { 'data-mf-ref-original': 'text' })), '[__text__][]');
  for (const style of ['shortcut', 'collapsed']) {
    eq('edited reference keeps target ' + style, serializeInline(makeRefNode('A', 'new', 'old', style)), '[new][old]');
  }
  eq('serializer re-escapes brackets in full reference text',
    serializeInline(makeRefNode('A', 'a]b', 'snap', 'full')), '[a\\]b][snap]');
  eq('serializer re-escapes brackets in full reference alt',
    serializeInline(makeRefNode('IMG', '', 'snap', 'full', { alt: 'a]b' })), '![a\\]b][snap]');
  eq('serializer honors anchor editor delimiters when a reference is explicitly opened',
    serializeInline(makeRefNode('A', 'details', 'snap', 'full', {
      'data-mf-open': '[', 'data-mf-sep': '](', 'data-mf-close': ')', 'data-mf-url': './edited.md', title: null
    })), '[details](./edited.md)');

  /* ============ 7k. Inline-run grouping in blockquote/list/fragment & nested bold dedup ============ */
  const makeDelimSpan = (role, txt) => ({
    nodeType: 1, tagName: 'SPAN', textContent: txt,
    classList: makeClassList('mf-delimiter', 'mf-delimiter-' + role),
    getAttribute: () => null, hasAttribute: () => false, querySelector: () => null,
    childNodes: [{ nodeType: 3, nodeValue: txt }]
  });
  eq('blockquote with direct bold + text children stays a single quoted paragraph',
    MF.viewToMarkdown({
      childNodes: [makeBq([
        makeDelimSpan('open', '**'),
        makeInlineEl('STRONG', '“神主”为物质凭依物'),
        makeDelimSpan('close', '**'),
        { nodeType: 3, nodeValue: '，亦即后世通称的“木主”。' }
      ])]
    }, { hadNewline: true }),
    '> **“神主”为物质凭依物**，亦即后世通称的“木主”。\n');
  eq('list item with direct bold + text children stays a single item without splitting',
    MF.viewToMarkdown({
      childNodes: [{
        nodeType: 1, tagName: 'UL', classList: makeClassList('mf-list'),
        getAttribute: () => null, querySelector: () => null,
        children: [{
          nodeType: 1, tagName: 'LI', classList: makeClassList('mf-li'),
          getAttribute: () => null, querySelector: () => null,
          childNodes: [
            makeInlineEl('STRONG', '加粗项'),
            { nodeType: 3, nodeValue: '，后续说明' }
          ]
        }],
        childNodes: []
      }]
    }, { hadNewline: true }),
    '- **加粗项**，后续说明\n');
  eq('fragment with direct bold + text siblings serializes as one paragraph',
    MF.viewToMarkdown({
      childNodes: [
        makeDelimSpan('open', '**'),
        makeInlineEl('STRONG', '加粗部分'),
        makeDelimSpan('close', '**'),
        { nodeType: 3, nodeValue: '，普通正文' }
      ]
    }, { hadNewline: false }),
    '**加粗部分**，普通正文');
  eq('nested strong tags collapse to single ** delimiters instead of ****',
    MF.viewToMarkdown({
      childNodes: [makeInlineP([{
        nodeType: 1, tagName: 'STRONG', textContent: '双重加粗',
        classList: { contains: () => false },
        getAttribute: () => null, hasAttribute: () => false, querySelector: () => null,
        childNodes: [makeInlineEl('STRONG', '双重加粗')]
      }])]
    }, { hadNewline: true }),
    '**双重加粗**\n');
  eq('bold span inside strong collapses to single ** delimiters',
    MF.viewToMarkdown({
      childNodes: [makeInlineP([{
        nodeType: 1, tagName: 'STRONG', textContent: '加粗文本',
        classList: { contains: () => false },
        getAttribute: () => null, hasAttribute: () => false, querySelector: () => null,
        childNodes: [{
          nodeType: 1, tagName: 'SPAN', textContent: '加粗文本',
          style: { fontWeight: '700' },
          classList: { contains: () => false },
          getAttribute: () => null, hasAttribute: () => false, querySelector: () => null,
          childNodes: [{ nodeType: 3, nodeValue: '加粗文本' }]
        }]
      }])]
    }, { hadNewline: true }),
    '**加粗文本**\n');

  /* ============ 7l. Blockquote blank lines render & serialization round-trip ============ */
  const makeEmptyQuoteP = (markerText) => {
    const marker = markerText != null ? {
      nodeType: 1, tagName: 'SPAN', classList: makeClassList('mf-quote-marker'),
      textContent: markerText, getAttribute: () => null, querySelector: () => null, childNodes: []
    } : null;
    const br = {
      nodeType: 1, tagName: 'BR', classList: makeClassList(),
      textContent: '', getAttribute: () => null, querySelector: () => null, childNodes: []
    };
    const p = {
      nodeType: 1, tagName: 'P', classList: makeClassList('mf-p'),
      textContent: markerText || '',
      getAttribute: () => null,
      querySelector: sel => (sel === ':scope > .mf-quote-marker' ? marker : null),
      childNodes: (marker ? [marker] : []).concat([br])
    };
    br.parentElement = p;
    return p;
  };
  eq('quote with 2 blank > lines renders 1 empty paragraph between a and b',
    R('> a\n>\n>\n> b\n'),
    '<blockquote class="mf-quote"><p class="mf-p">a</p><p class="mf-p"><br></p><p class="mf-p">b</p></blockquote>');
  eq('quote with 3 blank > lines renders 2 empty paragraphs between a and b',
    R('> a\n>\n>\n>\n> b\n'),
    '<blockquote class="mf-quote"><p class="mf-p">a</p><p class="mf-p"><br></p><p class="mf-p"><br></p><p class="mf-p">b</p></blockquote>');
  eq('quote with leading blank > line renders leading empty paragraph',
    R('>\n> a\n'),
    '<blockquote class="mf-quote"><p class="mf-p"><br></p><p class="mf-p">a</p></blockquote>');
  eq('quote with trailing blank > line renders trailing empty paragraph',
    R('> a\n>\n'),
    '<blockquote class="mf-quote"><p class="mf-p">a</p><p class="mf-p"><br></p></blockquote>');
  eq('nested quote preserves blank > > lines visually',
    R('> > a\n> >\n> >\n> >\n> > b\n'),
    '<blockquote class="mf-quote"><blockquote class="mf-quote"><p class="mf-p">a</p><p class="mf-p"><br></p><p class="mf-p"><br></p><p class="mf-p">b</p></blockquote></blockquote>');
  eq('serializer preserves 1 empty paragraph inside quote as 2 blank > lines',
    MF.viewToMarkdown({ childNodes: [makeBq([makeQuoteP('a', '> '), makeEmptyQuoteP('> '), makeQuoteP('b', '> ')])] }, { hadNewline: true }),
    '> a\n>\n>\n> b\n');
  eq('serializer preserves 2 empty paragraphs inside quote as 3 blank > lines',
    MF.viewToMarkdown({ childNodes: [makeBq([makeQuoteP('a', '> '), makeEmptyQuoteP('> '), makeEmptyQuoteP('> '), makeQuoteP('b', '> ')])] }, { hadNewline: true }),
    '> a\n>\n>\n>\n> b\n');
  eq('serializer preserves leading empty paragraph inside quote',
    MF.viewToMarkdown({ childNodes: [makeBq([makeEmptyQuoteP('> '), makeQuoteP('a', '> ')])] }, { hadNewline: true }),
    '>\n> a\n');
  eq('serializer preserves trailing empty paragraph inside quote',
    MF.viewToMarkdown({ childNodes: [makeBq([makeQuoteP('a', '> '), makeEmptyQuoteP('> ')])] }, { hadNewline: true }),
    '> a\n>\n');
  eq('serializer preserves nested quote empty paragraphs',
    MF.viewToMarkdown({ childNodes: [makeBq([makeBq([makeQuoteP('a', '> > '), makeEmptyQuoteP('> > '), makeEmptyQuoteP('> > '), makeQuoteP('b', '> > ')])])] }, { hadNewline: true }),
    '> > a\n> >\n> >\n> >\n> > b\n');
  eq('serializer preserves single empty quote line',
    MF.viewToMarkdown({ childNodes: [makeBq([makeEmptyQuoteP('> ')])] }, { hadNewline: true }),
    '>\n');
  ok('loose list does not emit extra empty <p><br></p> paragraphs',
    !R('- one\n\n\n- two\n').includes('<p class="mf-p"><br></p>'));

  /* ============ 7m. HeightMap.splice preserves measured heights for matching block ids ============ */
  const hmSplice = new MF.HeightMap(0);
  hmSplice.rebuild([{ id: 10 }, { id: 20 }, { id: 30 }], () => 40);
  hmSplice.set(1, 520); // measured tall blockquote
  hmSplice.splice(1, 1, [{ id: 20 }, { id: 21 }, { id: 22 }], b => (b.id === 21 ? 0 : 44));
  eq('HeightMap.splice keeps measured height of preserved block id', hmSplice.get(1), 520);
  eq('HeightMap.splice estimates newly inserted blocks', [hmSplice.get(2), hmSplice.get(3)].join(','), '0,44');
  eq('HeightMap.splice keeps prefix sum of trailing block accurate', hmSplice.prefix(4), 40 + 520 + 0 + 44);

  /* ============ 7n. Typora theme compiler resolves prose font from #write and CSS vars ============ */
  const compiledTheme = MF.Typora.compile(':root { --text-font: "Songti SC", serif; } #write { font-family: var(--text-font); }');
  eq('Typora compiler resolves var() prose font from #write', compiledTheme['--prose-font'], '"Songti SC", serif');

  /* ============ 7o. Top-level blank line expansion & byte-exact round-trip ============ */
  const expandAndRoundTrip = (src) => {
    const lexed = MF.lex(src);
    const expanded = MF.expandBlankBlocks(lexed.li, lexed.blocks);
    const emptyCount = expanded.filter(b => b.empty).length;
    const roundTrip = expanded.map(b => (b.empty && !b.raw) ? '' : MF.blockText(lexed.li, b)).join('');
    return { emptyCount, roundTrip, count: expanded.length, rawCount: lexed.blocks.length };
  };
  const exNorm = expandAndRoundTrip('### 神主不是什么\n\n### 神主是什么\n');
  eq('single blank separator adds 0 empty blocks and round-trips', exNorm.emptyCount === 0 && exNorm.count === exNorm.rawCount && exNorm.roundTrip === '### 神主不是什么\n\n### 神主是什么\n', true);
  const exOne = expandAndRoundTrip('### 神主不是什么\n\n\n### 神主是什么\n');
  eq('2 blank lines between headings expand to 1 empty paragraph and round-trip', exOne.emptyCount === 1 && exOne.roundTrip === '### 神主不是什么\n\n\n### 神主是什么\n', true);
  const exCrlf = expandAndRoundTrip('### 神主不是什么\r\n\r\n\r\n\r\n### 神主是什么\r\n');
  eq('3 CRLF blank lines between headings expand to 2 empty paragraphs with lossless CRLF', exCrlf.emptyCount === 2 && exCrlf.roundTrip === '### 神主不是什么\r\n\r\n\r\n\r\n### 神主是什么\r\n', true);
  const exLead = expandAndRoundTrip('\n\n# 标题\n');
  eq('2 leading blank lines expand to 2 empty paragraphs and round-trip', exLead.emptyCount === 2 && exLead.roundTrip === '\n\n# 标题\n', true);
  const exTrail = expandAndRoundTrip('# 标题\n\n\n');
  eq('2 trailing blank lines expand to 2 empty paragraphs and round-trip', exTrail.emptyCount === 2 && exTrail.roundTrip === '# 标题\n\n\n', true);
  const exOnlyNl = expandAndRoundTrip('\n');
  eq('single-newline blank doc expands to 2 empty paragraphs and round-trips', exOnlyNl.emptyCount === 2 && exOnlyNl.roundTrip === '\n', true);

  /* ============ 8. Rich history grouping and branch handling ============ */
  class HeadlessEditor extends MF.Editor { bind() {} }
  const host = Object.freeze({ doc: {}, viewport: {}, ui: {}, window: {} });
  const editor = new HeadlessEditor(host);
  ok('editor takes four explicit capabilities from its host',
    Object.keys(host).every(key => editor[key] === host[key]) &&
    !('app' in editor) && !('dirtyBefore' in editor));
  eq('new editor has no uncommitted changes', editor.hasUncommittedChanges(), false);
  editor.editing = 0;
  editor.rich = true;
  const view = {};
  const entry = (text, structure = 'P') => ({ html: structure + ':' + text, text, structure, caret: null });
  editor.activeView = () => view;
  const history = { idx: 0, entries: [entry('')], pos: 0, lastAt: 0, lastKind: null };
  editor._richHistory = history;
  let nextEntry;
  editor.captureRichSnapshot = () => nextEntry;
  const record = (text, kind = 'insert', structure = 'P', forceNew = false) => {
    nextEntry = entry(text, structure);
    editor.recordRichHistory({ kind, forceNew });
  };
  const originalNow = Date.now;
  let now = 1000;
  Date.now = () => now;
  try {
    record('a');
    record('ab');
    eq('rapid typing coalesces without overwriting the initial rich snapshot', history.entries.map(e => e.text).join('|'), '|ab');
    record('ab，');
    record('ab，c');
    record('ab，cd');
    eq('punctuation breaks rich typing groups on both sides', history.entries.map(e => e.text).join('|'), '|ab|ab，|ab，cd');
    record('ab，cd ');
    record('ab，cd e');
    eq('whitespace breaks rich typing groups', history.entries.map(e => e.text).slice(-2).join('|'), 'ab，cd |ab，cd e');
    now += 450;
    record('ab，cd ef');
    eq('a 450ms pause starts a new rich typing group', history.entries.map(e => e.text).slice(-2).join('|'), 'ab，cd e|ab，cd ef');
    record('ab，cd efg', 'insert', 'P,STRONG');
    eq('DOM structure changes force a new history entry', history.entries[history.pos - 1].structure, 'P');
    record('ab，cd ef', 'structural', 'P', true);
    record('ab，cd e', 'delete');
    record('ab，cd ', 'delete');
    eq('rapid deletion coalesces separately from structural edits', history.entries.map(e => e.text).slice(-2).join('|'), 'ab，cd ef|ab，cd ');
    record('ab，cd ', 'delete');
    eq('identical rich HTML does not add another entry', history.entries.map(e => e.text).slice(-2).join('|'), 'ab，cd ef|ab，cd ');
    history.pos--;
    record('ab，cd efZ', 'insert');
    eq('editing after undo discards the rich redo branch', history.entries.map(e => e.text).slice(-2).join('|'), 'ab，cd ef|ab，cd efZ');
    eq('new rich branch is positioned at its tip', history.pos, history.entries.length - 1);
    for (let i = 0; i < 210; i++) record(String(i), 'structural', 'P', true);
    eq('rich history is bounded at 200 entries', history.entries.length, 200);
    eq('rich history cap preserves the clean baseline', history.entries[0].text, '');
    eq('rich history cap keeps the newest entry current', history.entries[history.pos].text, '209');
  } finally {
    Date.now = originalNow;
  }

  /* ============ Document block edits, independent of the browser shell ============ */
  const fs = require('node:fs');
  const vm = require('node:vm');
  const shell = { MF, PF: {}, performance, queueMicrotask, clearTimeout,
    document: { readyState: 'loading', addEventListener() {} } };
  shell.window = shell;
  shell.globalThis = shell;
  for (const mod of ['../js/document-model.js', '../js/document-session.js', '../js/app.js', '../js/document-view.js', '../js/app-document.js', '../js/app-chrome.js']) {
    vm.runInNewContext(fs.readFileSync(require.resolve(mod), 'utf8'), shell);
  }
  ok('MF.App and MF.Editor expose modular prototypes cleanly',
    typeof shell.MF.App === 'function' && typeof shell.MF.App.prototype.applyBatchReplace === 'function' &&
    typeof shell.MF.App.prototype.destroy === 'function' && typeof MF.Editor.prototype.applyRichHistory === 'function' &&
    typeof MF.Editor.prototype.extractDocSelectionPayload === 'function' && typeof MF.Editor.prototype.handleTableAction === 'function' &&
    typeof MF.Editor.computePasteSpaces === 'function');
  eq('DocumentModel exposes blockCount', typeof MF.DocumentModel.prototype.blockCount, 'function');
  ok('App no longer exposes peekHistory to Editor',
    !/\bpeekHistory\b/.test(MF.App.prototype.init.toString()));
  const inert = () => {};
  function engine(source) {
    const app = new shell.MF.App();
    app.doc.load(source);
    app.editor = { isEditing: () => false, hasUncommittedChanges: () => false, hasDocSelection: () => false, clearDocSelection: inert };
    let scrollTop = 0;
    app.virt = {
      replaceRange: inert, setDocument: inert, render: inert,
      getScrollTop: () => scrollTop,
      setScrollTop: y => { scrollTop = y; }
    };
    app.updateChrome = app.updateTitle = app.updateStatus = app.scheduleOutline =
      app.scheduleCounts = app.scheduleAutoSave = app.toast = inert;
    return app;
  }

  {
    const assert = require('node:assert/strict');
    const a = engine('- first\n- second\n\n[ref]: https://example.org\n');
    const list = a.blocks[0], text = a.serialize(), id = list.id;
    const descriptor = Object.getOwnPropertyDescriptor(a.blocks, '0');
    for (const mutate of [
      () => a.blocks.push(list), () => a.blocks.splice(0, 1),
      () => { a.blocks.length = 0; }, () => { list.id = -1; },
      () => { descriptor.value.raw = 'poison'; }, () => { delete list.items[0].start; },
      () => { a.refs.ref.url = 'poison'; }, () => Object.defineProperty(list, 'id', { value: -1 }),
      () => Object.setPrototypeOf(list, {}), () => Object.freeze(a.blocks)
    ]) assert.throws(mutate, /read-only/);
    ok('document views reject array, nested list, reference and descriptor mutations',
      a.serialize() === text && a.doc.getBlock(0).id === id && a.doc.refs.ref.url === 'https://example.org' &&
      a.blocks[0] === list && !Object.isFrozen(a.doc.blocks) && !Object.isFrozen(a.doc.getBlock(0)));
    ok('indexes expose queries without their writable arrays and mutators',
      !a.li.starts && !a.idIndex.set && !a._sourceLines.h && !a._sourceLines.set &&
      a.li.get(0) === '- first' && a.idIndex.get(id) === 0 && a._sourceLines.prefix(1) > 0);
    const history = a.undoStack;
    a.applyEdit(0, 'changed\n');
    ok('history exposes only its current depth, including after undo',
      history.length === 1 && !history[0] && !history.pop && a.undo() &&
      a.undoStack.length === 0 && a.redoStack.length === 1 && a.serialize() === text);
    const old = a.blocks;
    a.doc.load('replacement');
    ok('model replacement invalidates the current view without retargeting old blocks',
      a.blocks !== old && old[0].id === id && a.li.text === 'replacement' && !a.redoStack.length);
  }

  async function checkSaveRequests() {
    const assert = require('node:assert/strict');
    const app = engine('Original\n');
    const writes = [], disk = new Map(), toasts = [];
    const hold = (kind, path, text, mtime) => new Promise(resolve => writes.push({
      kind, path, text, mtime,
      finish(result) {
        if (result && !result.error) disk.set(result.path || path, text);
        resolve(result);
      }
    }));
    shell.PF.save = (path, text, mtime) => hold('save', path, text, mtime);
    shell.PF.saveAs = (name, text, path) => hold('copy', path, text);
    const take = kind => {
      const write = writes.shift();
      assert.equal(write?.kind, kind);
      return write;
    };
    const btnSave = { disabled: false, setAttribute: inert };
    app.dom = { btnSave, findbar: { classList: { contains: () => true } },
      welcome: { classList: { add: inert } }, scroller: {} };
    app.editor.hideFloatingTableTools = inert;
    app.showLoading = app.hideLoading = app.hideFloatingBar = app.buildOutline =
      app.refreshRecent = app.renderFilesList = inert;
    app.updateChrome = () => { btnSave.disabled = !!app._savePromise; };
    app.toast = message => toasts.push(message);
    const open = (name, mtime) => app.openDoc({ path: '/docs/' + name, name, mtime, text: 'Original\n' });
    const edit = text => app.applyEdit(0, text + '\n');

    assert.equal(await open('source.md', 1), true);
    edit('Shared snapshot');
    const shared = app.save({ silent: true });
    eq('same revision shares the active write', app.save() === shared, true);
    const sharedWrite = take('save');
    eq('same revision writes once', writes.length, 0);
    let conflicts = 0;
    app.showDialog = async () => { conflicts++; return 'cancel'; };
    sharedWrite.finish({ code: 'external-modified', error: 'conflict' });
    eq('shared callers receive a real conflict cancellation', await shared, false);
    eq('explicit save upgrades an active silent conflict to a prompt', conflicts, 1);

    assert.equal(await app.save({ silent: true }), false);
    eq('autosave remains paused after a conflict', writes.length, 0);
    const retry = app.save();
    take('save').finish({ mtime: 1.5 });
    assert.equal(await retry, true);
    const first = app.save({ silent: true });
    const firstWrite = take('save');
    edit('Queued revision');
    const queued = app.save({ silent: true });
    edit('Latest queued revision');
    eq('adjacent queued saves share a separate promise', queued !== first && app.save() === queued, true);
    eq('queued save waits for the old snapshot', writes.length, 0);
    const draft = 'Edited while waiting\n';
    app.editor.isEditing = () => true;
    app.editor.hasUncommittedChanges = () => true;
    app.editor.commit = () => {
      app.editor.isEditing = app.editor.hasUncommittedChanges = () => false;
      app.applyEdit(0, draft);
      return true;
    };
    firstWrite.finish({ mtime: 2 });
    eq('first save reports success and writes its own snapshot', await first && disk.get(app.filePath), 'Shared snapshot\n');
    eq('save button stays disabled through the handoff', btnSave.disabled && app._savePromise === queued, true);
    const latest = take('save');
    eq('queued save uses the latest mtime and commits the waiting draft', JSON.stringify([latest.mtime, latest.text]), JSON.stringify([2, draft]));
    latest.finish({ mtime: 3 });
    eq('queued save writes the latest revision and reports success', await queued && disk.get(app.filePath), draft);
    eq('explicit queued save toasts and leaves the document clean', toasts.at(-1), '已保存 source.md');
    eq('save button recovers after the queue drains', btnSave.disabled || app.dirty, false);

    const originalPath = app.filePath;
    const original = app.save();
    const originalWrite = take('save');
    edit('Content before copy');
    const beforeCopy = app.save();
    const copy = app.saveAs();
    const afterCopy = app.save();
    const canceledCopy = app.saveAs();
    eq('ordinary saves and separate Save As requests have distinct promises',
      new Set([original, beforeCopy, copy, afterCopy, canceledCopy]).size, 5);
    eq('Save As waits for the preceding writes', writes.length, 0);
    originalWrite.finish({ error: 'write failed' });
    eq('failed ordinary save reports failure and releases its successor', await original, false);
    take('save').finish({ mtime: 4 });
    eq('queued ordinary save before Save As reports its own success', await beforeCopy, true);
    const copyWrite = take('copy');
    eq('Save As uses the original path and latest text', JSON.stringify([copyWrite.path, copyWrite.text]),
      JSON.stringify([originalPath, 'Content before copy\n']));
    const copyPath = '/docs/copy.md';
    copyWrite.finish({ path: copyPath, name: 'copy.md', mtime: 5 });
    eq('Save As creates the copy and switches paths', await copy && app.filePath === copyPath && disk.get(copyPath), 'Content before copy\n');
    const redirected = take('save');
    eq('ordinary save after Save As uses the copy path and mtime', JSON.stringify([redirected.path, redirected.mtime]), JSON.stringify([copyPath, 5]));
    redirected.finish({ mtime: 6 });
    eq('ordinary save after Save As reports its own success', await afterCopy, true);
    const canceledWrite = take('copy');
    edit('Unsaved after opening the picker');
    canceledWrite.finish(null);
    eq('canceling Save As preserves path, mtime and dirty state', !await canceledCopy && app.filePath === copyPath &&
      app.fileMtime === 6 && app.dirty && writes.length === 0, true);

    const stale = app.save();
    const staleWrite = take('save');
    edit('Queued in old document');
    const staleQueued = app.save();
    const staleCopy = app.saveAs();
    assert.equal(await open('next.md', 20), true);
    edit('New document changes');
    const current = app.save();
    const currentWrite = take('save');
    const state = () => JSON.stringify([app.filePath, app.fileName, app.fileMtime, app._savedRevision, app.dirty]);
    const currentState = state();
    staleWrite.finish({ code: 'external-modified', error: 'stale conflict' });
    eq('switching documents invalidates active and queued save results', (await Promise.all([stale, staleQueued, staleCopy])).join(','), 'false,false,false');
    eq('stale saves cannot open a picker or conflict prompt', writes.length === 0 && conflicts === 1, true);
    eq('stale saves preserve the new document and its active save', app._savePromise === current && state(), currentState);
    currentWrite.finish({ mtime: 21 });
    eq('the new document saves independently', await current && app.fileMtime === 21 && !app.dirty, true);

    assert.equal(await app.openText('Untitled\n', 'untitled.md'), true);
    const choosePath = app.saveAs();
    const chooseWrite = take('copy');
    edit('After choosing to save');
    const afterChoice = app.save();
    chooseWrite.finish(null);
    eq('canceling the first picker releases the ordinary save', await choosePath, false);
    const fallback = take('copy');
    eq('queued ordinary save opens its own picker when the path is still unset', fallback.text, 'After choosing to save\n');
    fallback.finish({ path: copyPath, name: 'copy.md', mtime: 30 });
    eq('the fallback picker reports its own success', await afterChoice && app.filePath === copyPath, true);

    const beforeBlockedCopy = app.save();
    const beforeBlockedWrite = take('save');
    const blockedCopy = app.saveAs();
    app.editor.isEditing = app.editor.hasUncommittedChanges = () => true;
    app.editor.commit = () => false;
    eq('a failed initial draft commit cannot join the queue', await app.save(), false);
    beforeBlockedWrite.finish({ mtime: 31 });
    eq('a failed draft commit at execution blocks the queued picker', await beforeBlockedCopy &&
      !await blockedCopy && app.dirty && writes.length === 0 && !btnSave.disabled, true);
    app.editor.isEditing = app.editor.hasUncommittedChanges = () => false;

    app.settings.autoSave = true;
    const beforeAuto = app.save();
    const beforeAutoWrite = take('save');
    const copyBeforeAuto = app.saveAs();
    edit('Autosave after queue drains');
    app._autoSavePending = true;
    app._resumeAutoSave();
    beforeAutoWrite.finish({ mtime: 32 });
    eq('pending autosave yields to the queued copy', await beforeAuto && app._autoSavePending, true);
    const copyBeforeAutoWrite = take('copy');
    eq('no autosave starts while the picker is pending', writes.length, 0);
    copyBeforeAutoWrite.finish(null);
    eq('canceling the copy preserves its own result before autosave', await copyBeforeAuto, false);
    const autosave = take('save');
    eq('autosave resumes with the unsaved revision after the queue drains', autosave.text, 'Autosave after queue drains\n');
    autosave.finish({ mtime: 33 });
    eq('resumed autosave clears the saved revision', await app._savePromise && !app.dirty, true);
  }
  await checkSaveRequests();

  function makeFindHost(app, query, replacement = '') {
    return Object.freeze({
      doc: Object.freeze({
        getDocId: () => app._docId,
        getRevision: () => app.doc.revision,
        getPartitionEpoch: () => app.doc.partitionEpoch,
        blockCount: () => app.doc.blockCount(),
        getBlock: idx => app.blocks[idx],
        searchTextAt: idx => app.doc.searchTextAt(idx),
        getBlockText: block => MF.blockText(app.doc.li, block),
        getBlockCharLen: block => MF.blockCharLen(app.doc.li, block),
        indexOfId: id => app.doc.indexOfId(id),
        applyEdit: (idx, raw) => app.applyEdit(idx, raw),
        applyBatchReplace: replaceBlock => app.applyBatchReplace(replaceBlock)
      }),
      ui: Object.freeze({ dom: Object.freeze({
        findInput: { value: query }, replaceInput: { value: replacement }
      }) })
    });
  }
  const state = app => JSON.stringify(app.blocks.map(b => [b.id, b.type, MF.blockText(app.li, b),
    !!b.empty, !!b.hadNl, !!b.ephemeral]));
  const partition = app => JSON.stringify(app.blocks.map(b => [b.type, MF.blockText(app.li, b),
    !!b.empty, b.level, b.closed, b.tight, b.items && b.items.map(item => [item.start - b.start, item.end - b.start])]));
  const indexesMatch = app => app.idIndex.size === app.blocks.length &&
    app.blocks.every((b, i) => app.indexOfId(b.id) === i);
  {
    const app = engine('first\r\n\r\nsecond\r\n\r\nthird');
    const initial = state(app);
    const tail = app.blocks[4], sourceStart = tail.start;
    const visibleGutter = { textContent: '5' };
    app.mode = 'source';
    app.virt.forEachMounted = fn => fn({ querySelector: () => visibleGutter }, 4);
    app.applyEdit(2, 'second\r\ncontinued\r\n');
    const edited = state(app);
    eq('source gutter follows edits above an untouched block', app._sourceGutter(4, 1), '6');
    eq('already mounted source gutter updates after line insertion', visibleGutter.textContent, '6');
    eq('source ranges remain tied to the opening document', tail.start, sourceStart);
    eq('immutable tail still slices the original bytes', MF.blockText(app.li, tail), 'third');
    app.mergeBlocks(0, 2, 'first and second\r\n');
    const merged = state(app);
    ok('merge removes every retired ID', indexesMatch(app));
    ok('undo merge restores the second paragraph ID and its bytes', app.undo() && state(app) === edited);
    ok('second undo reaches the original document and IDs', app.undo() && state(app) === initial && !app.dirty);
    eq('undo restores source line numbers', app._sourceGutter(4, 1), '5');
    ok('redo both edits restores the merged IDs', app.redo() && app.redo() && state(app) === merged && indexesMatch(app));
    const old = app.blocks.slice(0, 2), duplicate = Object.assign({}, old[0], { id: app.blocks[2].id });
    app._replaceBlocks(0, 2, [duplicate, duplicate], true);
    ok('equal-length replacements remove old IDs and resolve duplicates and outside collisions',
      indexesMatch(app) && app.indexOfId(old[1].id) === -1);
  }
  {
    const app = engine('text');
    const original = state(app);
    const idx = app.appendEmptyParagraphAfter(0, true);
    const appended = state(app), saved = app.serialize();
    eq('line total excludes a dormant ephemeral separator', app._sourceLines.total + 1, saved.split('\n').length);
    app.doc.blocks[idx].empty = app.doc.blocks[idx].ephemeral = false; // inject a legacy placeholder mutation at the model boundary
    app.applyEdit(idx, 'written');
    const written = state(app);
    ok('undo typing restores the exact ephemeral placeholder and serialized separator',
      app.undo() && state(app) === appended && app.serialize() === saved);
    ok('undo and redo structural placeholder operations preserve IDs and flags',
      app.undo() && state(app) === original && app.redo() && state(app) === appended && app.redo() && state(app) === written);
    for (const [label, change] of [['split', a => a.splitBlockIntoTwo(0, '', '')],
      ['insert before', a => a.insertEmptyParagraphBefore(0)], ['clear', a => a.convertBlockToEmptyParagraph(0)]]) {
      const a = engine('text'), before = state(a);
      change(a);
      const after = state(a);
      ok('structural empty paragraph replay ' + label, a.undo() && state(a) === before &&
        a.redo() && state(a) === after && indexesMatch(a));
    }
  }
  const contextCases = [
    ['unclosed fence consumes following blocks to EOF', 'old\n\n' + 'part\n\n'.repeat(35) + '# tail\n', 0, F + 'js\n'],
    ['unclosed math consumes following blocks to EOF', '# first\nold\n\npart\n\nlast', 1, '$$\n'],
    ['later fence closes the edited opener', 'old\n\nbody\n' + F + '\n\n# tail\n', 0, F + '\n'],
    ['list continues across blank lines', '- first\n\nold\n\n# tail', 2, '- second\n'],
    ['quote continues across a blank line', '> first\n\nold\n\n# tail', 2, '> second\n'],
    ['new table delimiter consumes previous header and body', 'header\n# old\nrow\n\nend', 1, '|---|\n'],
    ['ordinary paragraph absorbs following prose', '# old\nnext\n\nend', 0, 'prose\n'],
    ['removed terminator joins the next source line', 'old\n\nnext', 0, 'no newline'],
    ['distant new delimiter closes initial frontmatter', '---\n\n' + 'part\n\n'.repeat(20) + 'end', 42, '...'],
    ['mid-document delimiter remains a thematic break', '# top\n\nold\n\nend', 2, '---\nkey: value\n---\n'],
    ['list item offsets after other relexed blocks', 'old\n\n# tail', 0, 'new\n\n- a\n- b\n']
  ];
  for (const [label, source, idx, raw] of contextCases) {
    const a = engine(source), before = state(a);
    const bytes = a._rawRange(0, idx) + raw + a._rawRange(idx + 1, a.blocks.length - idx - 1);
    a.applyEdit(idx, raw);
    eq(label + ' matches full lex', partition(a), partition(engine(bytes)));
    eq(label + ' preserves exact bytes', a.serialize(), bytes);
    const after = state(a);
    ok(label + ' replays exact ranges', a.undo() && state(a) === before &&
      a.redo() && state(a) === after && indexesMatch(a));
  }
  {
    const a = engine('find\n\nsecond find\n\nthird find');
    const before = state(a);
    const finder = new MF.FindReplace(makeFindHost(a, 'find', F));
    eq('replace all still visits later matches when an opener consumes their blocks', finder.replaceAll(), 3);
    const after = state(a), revision = a._revision;
    eq('structural batch matches full lex', partition(a), partition(engine(a.serialize())));
    const op = a.doc.undoStack[0], sub = op.batch[0], anchor = sub.id;
    sub.id = -1;
    ok('bad final undo anchor leaves the entire batch and revision intact',
      !a.undo() && state(a) === after && a._revision === revision && a.doc.undoStack[0] === op && !a.redoStack.length);
    sub.id = anchor;
    ok('valid batch undoes exact blocks', a.undo() && state(a) === before && indexesMatch(a));
    const last = op.batch[op.batch.length - 1];
    last.beforeCount++;
    ok('bad late redo range leaves both stacks and all blocks intact',
      !a.redo() && state(a) === before && a._revision === 0 && a.doc.redoStack[0] === op && !a.undoStack.length);
    last.beforeCount--;
    ok('valid batch redo restores IDs and final text', a.redo() && state(a) === after && indexesMatch(a));
  }
  {
    const a = engine('<x>\nbody\n\nold\n\n<x>\n# heading\n- list\n$$\nbody\n\n' +
      'continuation\n\n'.repeat(12) + '$$\nend');
    const finder = new MF.FindReplace(makeFindHost(a, '<x>', 'plain'));
    eq('batch changes both HTML blocks before reparsing', finder.replaceAll(), 2);
    eq('batch exposes math opener inside old HTML and finds its distant close', partition(a), partition(engine(a.serialize())));
    ok('batch restores original HTML and replays normalized math', a.undo() && a.redo() && indexesMatch(a));
  }
  {
    const original = 'needle and needle\n\nunchanged\n\nneedle again\n';
    const a = engine(original);
    const host = makeFindHost(a, 'needle', 'changed');
    const finder = new MF.FindReplace(host);
    finder.toggleCase();
    finder.toggleWord();
    finder.toggleRegex();
    eq('narrow find host replaces every match across blocks', finder.replaceAll(), 3);
    eq('narrow find host commits the expected text', a.serialize(), original.replaceAll('needle', 'changed'));
    ok('replace all undoes in exactly one document transaction',
      a.undoStack.length === 1 && a.undo() && a.serialize() === original && !a.undoStack.length);
    const fields = ['matches', 'matchPos', 'findCase', 'findWord', 'findRegex', '_findDone', '_findToken'];
    ok('find state stays on the finder and leaves the App and host untouched',
      finder.caseSensitive && finder.wholeWord && finder.useRegex && finder.done &&
      fields.every(field => !(field in a) && !(field in host)));
  }
  {
    const a = engine('needle old\n\n'.repeat(2600));
    const finder = new MF.FindReplace(makeFindHost(a, 'needle'));
    finder.runFind('needle');
    const oldMatches = finder.matches, partialCount = oldMatches.length;
    ok('large find has queued slices after publishing its first results',
      a.doc.blocks.length > 2500 && !finder.done && partialCount > 0 && partialCount < 2600);
    const nextText = 'needle new\n';
    const next = MF.lex(nextText);
    a.doc.loadLexed(next.li, next.blocks, nextText);
    a._docId++;
    finder.onDocumentReset();
    ok('document reset clears the pending find',
      finder.done && finder.matches.length === 0 && finder.matchPos === -1);
    finder.runFind('needle');
    await new Promise(resolve => setTimeout(resolve, 0));
    eq('queued old find slices stop scanning', oldMatches.length, partialCount);
    ok('queued old find slices leave the new document results intact',
      finder.done && finder.matchPos === 0 && finder.matches.length === 1 &&
      finder.matches[0].snapshot.block === a.blocks[0] && finder.matches[0].snapshot.raw === nextText);
  }
  {
    const a = engine('paragraph\n\n'.repeat(16000) + 'end');
    const calls = [], relex = MF.relex;
    MF.relex = function (raw, ...args) { calls.push(raw); return relex(raw, ...args); };
    try { a.applyEdit(24000, 'plain edit\n'); } finally { MF.relex = relex; }
    eq('large document plain paragraph edit lexes just the edited block', JSON.stringify(calls), '["plain edit\\n"]');
    eq('plain edit records one block', a.doc.undoStack[0].beforeCount, 1);
  }
  {
    /* Stage 3: cancellable chunked lex & HeightMap reset generation */
    let progressCalls = 0;
    const aborted = await MF.lexChunked('line\n'.repeat(200), () => { progressCalls++; }, 10, () => progressCalls >= 1);
    eq('lexChunked returns null when aborted mid-scan', aborted, null);
    ok('lexChunked stops early instead of scanning all chunks', progressCalls === 1, progressCalls);

    const hmReset = new MF.HeightMap(0);
    const items = [{ id: 10 }, { id: 20 }];
    hmReset.rebuild(items, () => 40);
    hmReset.set(0, 180);
    hmReset.rebuild(items, () => 40, false);
    eq('HeightMap.rebuild preserves measured heights by default', hmReset.get(0), 180);
    hmReset.rebuild(items, () => 60, true);
    eq('HeightMap.rebuild resets stale heights when reset=true', [hmReset.get(0), hmReset.get(1)].join(','), '60,60');
  }

  /* ============ 9. No artificial size ceiling ============ */
  // A representative section: heading, prose, list, code, table, quote.
  const unit = [
    '## Section heading', '',
    'A paragraph of **prose** with an [link](https://e.com), some ' + BT + 'inline code' + BT +
      ' and a trailing clause that keeps the line a plausible length.', '',
    '- first bullet item', '- second bullet item', '  - a nested item', '',
    F + 'js', 'const total = items.reduce((n, x) => n + x.value, 0);', F, '',
    '| column a | column b |', '|---|---|', '| value | value |', '',
    '> A quoted note spanning one line.', '',
  ].join('\n');

  const makeDoc = bytes => { let s = ''; while (s.length < bytes) s += unit; return s; };

  for (const [label, bytes, budgetMs] of [['1.1MB', 1.1 * 1048576, 4000], ['5MB', 5 * 1048576, 20000]]) {
    const big = makeDoc(bytes);
    const t0 = Date.now();
    const rb = MF.lex(big);
    const dt = Date.now() - t0;
    const mb = (big.length / 1048576).toFixed(2);
    ok(label + ' lexes within budget', dt < budgetMs, dt + 'ms');
    eq(label + ' round-trip', rb.blocks.map(b => MF.blockRaw(rb.li, b)).join(''), big);
    ok(label + ' partitions into many blocks', rb.blocks.length > 1000, rb.blocks.length);
    console.log('  [perf] ' + mb + 'MB -> ' + dt + 'ms, ' + rb.blocks.length + ' blocks (' +
                Math.round(big.length / rb.blocks.length) + ' B/block)');
  }

  console.log('\n  PASS ' + pass + '   FAIL ' + fails.length);
  if (fails.length) { console.log('\n  Failures:'); fails.forEach(f => console.log('   - ' + f)); }
  process.exit(fails.length ? 1 : 0);
})();
