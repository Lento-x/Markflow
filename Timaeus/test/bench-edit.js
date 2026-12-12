/* Live editor benchmark. Run with npm run bench:edit. */
'use strict';

const { once } = require('node:events');
const os = require('node:os');
const { app } = require('electron');

const WARMUPS = 1;
const SAMPLES = 9;
const METRICS = ['modelMs', 'viewportMs', 'frameMs'];
// Keep the historical zoom by default. Use TIMAEUS_BENCH_ZOOM=100 for the normal viewport.
const ZOOM_FACTOR = process.env.TIMAEUS_BENCH_ZOOM === '100' ? 1 : 0.625;

// Runs in the real renderer via executeJavaScript. Keep dependencies inside this function.
async function benchmarkRenderer({ warmups, samples }) {
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  const twoFrames = () => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())));
  });
  const sidebarClosed = () => a.dom.outline.classList.contains('hidden');
  while (!window.__app?._typoraReady) await twoFrames();
  const a = window.__app;
  check(window.PF?.isElectron, 'Electron preload is unavailable');
  check(a.setTheme('light'), 'Could not set the light theme');
  a.setMode('live');
  if (!sidebarClosed()) a.toggleOutline();
  await document.fonts.ready;
  await twoFrames();
  check(a.mode === 'live' && document.documentElement.dataset.theme === 'light' && sidebarClosed(),
    'Could not establish live mode, light theme and closed sidebar');

  // Match the deterministic unit in bench-large.js. Importing that script writes fixtures.
  const BT = String.fromCharCode(96), F = BT + BT + BT;
  const paragraph = 'A paragraph of **prose** with a [link](https://e.com), some ' + BT + 'inline code' + BT + ' and a trailing clause that keeps the line a plausible length.';
  const unit = ['## Section heading', '', paragraph, '',
    '- first bullet item', '- second bullet item', '  - a nested item', '', F + 'js', 'const total = items.reduce((n, x) => n + x.value, 0);', F, '',
    '| column a | column b |', '|---|---|', '| value | value |', '', '> A quoted note spanning one line.', ''].join('\n');
  const linesPerUnit = unit.split('\n').length - 1;
  const originalRaw = paragraph + '\n';
  const charRaw = 'a' + originalRaw.slice(1);
  const splitOffset = paragraph.indexOf('and a trailing clause');
  const splitRaw = originalRaw.slice(0, splitOffset) + '\n\n' + originalRaw.slice(splitOffset);

  async function openDocument(text, name) {
    check(await a.openText(text, name, null), 'Could not open ' + name);
    // Counts and the open notification run after openText resolves.
    while (!a._countsReady || !a.dom.toast.classList.contains('hidden')) await twoFrames();
    await twoFrames();
    check(a.serialize() === text, name + ' did not round-trip on open');
  }

  function targetFor(text, unitIndex, label) {
    const line = unitIndex * linesPerUnit + 2;
    const index = a.blocks.findIndex(b => b.start === line && b.type === 'paragraph');
    check(index >= 0 && window.MF.blockText(a.li, a.blocks[index]) === originalRaw,
      label + ': target paragraph does not match fixture');
    // The entire fixture is ASCII, so the string index is also the UTF-8 byte offset.
    const byteOffset = unitIndex * unit.length + unit.indexOf(paragraph);
    check(text.slice(byteOffset, byteOffset + originalRaw.length) === originalRaw,
      label + ': target byte offset does not match fixture');
    return { label, unitIndex, blockIndex: index, byteOffset };
  }

  async function positionTarget(index, label) {
    a.virt.scrollToIndex(index, 'center');
    await twoFrames();
    const node = a.virt.getMountedElement(index);
    check(node?.isConnected, label + ': block ' + index + ' was not mounted ' +
      `(target Y ${Math.round(a.virt.topOf(index))}, scrollTop ${a.dom.scroller.scrollTop}, ` +
      `scrollHeight ${a.dom.scroller.scrollHeight}, document height ${Math.round(a.virt.heights.total)})`);
    const block = node.getBoundingClientRect();
    const viewport = a.dom.scroller.getBoundingClientRect();
    check(block.height > 0 && block.bottom > viewport.top && block.top < viewport.bottom,
      label + ': block ' + index + ' was outside the viewport');
  }

  async function measure(operation) {
    const virt = a.virt;
    const { replaceRange, setDocument } = virt;
    let depth = 0, viewportMs = 0, viewportCalls = 0;
    const wrap = method => function (...args) {
      // replaceRange can fall back to setDocument. Only charge the outer call.
      const outermost = depth++ === 0;
      const started = outermost ? performance.now() : 0;
      try {
        return method.apply(this, args);
      } finally {
        depth--;
        if (outermost) {
          viewportMs += performance.now() - started;
          viewportCalls++;
        }
      }
    };
    const ownReplaceRange = Object.hasOwn(virt, 'replaceRange');
    const ownSetDocument = Object.hasOwn(virt, 'setDocument');
    virt.replaceRange = wrap(replaceRange);
    virt.setDocument = wrap(setDocument);
    let result, syncMs;
    const started = performance.now();
    try {
      result = operation();
      syncMs = performance.now() - started;
    } finally {
      if (ownReplaceRange) virt.replaceRange = replaceRange;
      else delete virt.replaceRange;
      if (ownSetDocument) virt.setDocument = setDocument;
      else delete virt.setDocument;
    }
    const frameMs = await twoFrames() - started;
    check(viewportCalls > 0, 'Edit bypassed virtualizer instrumentation');
    return { result, timing: { modelMs: syncMs - viewportMs, viewportMs, frameMs } };
  }

  async function exercise(text, position, iterations, instrument) {
    const { blockIndex: i, byteOffset, label } = position;
    const initialBlocks = a.blocks.length;
    const initialChars = a._charCount;
    const before = text.slice(0, byteOffset);
    const after = text.slice(byteOffset + originalRaw.length);
    const charText = before + charRaw + after;
    const splitText = before + splitRaw + after;
    const timings = { charEdit: [], enterSplit: [], backspaceMerge: [] };

    function verify(phase, blocks, expected) {
      check(a.blocks.length === blocks, label + ': unexpected block count after ' + phase);
      check(a.serialize() === expected, label + ': Markdown mismatch after ' + phase);
    }
    async function edit(phase, operation, expectedResult, blocks, expectedText, iteration) {
      const sample = instrument ? await measure(operation) : { result: operation() };
      check(sample.result === expectedResult, label + ': unexpected result from ' + phase);
      verify(phase, blocks, expectedText);
      if (instrument && iteration >= warmups) timings[phase].push(sample.timing);
    }

    for (let iteration = 0; iteration < iterations; iteration++) {
      await positionTarget(i, label);
      await edit('charEdit', () => a.applyEdit(i, charRaw), true, initialBlocks, charText, iteration);
      check(a._charCount === initialChars, label + ': character edit changed character count');
      check(a.applyEdit(i, originalRaw), label + ': could not restore the character edit');
      verify('character restore', initialBlocks, text);

      await positionTarget(i, label);
      await edit('enterSplit', () => a.applyEdit(i, splitRaw), true, initialBlocks + 2, splitText, iteration);
      check(a.blocks[i].type === 'paragraph' && a.blocks[i + 1].type === 'blank' &&
        a.blocks[i + 2].type === 'paragraph', label + ': split did not create two separated paragraphs');

      // Backspace starts in the second paragraph and merges both plus their separator.
      await positionTarget(i + 2, label);
      await edit('backspaceMerge', () => a.mergeBlocks(i, i + 2, originalRaw), i, initialBlocks, text, iteration);
      check(a._charCount === initialChars, label + ': merge did not restore character count');
    }
    return timings;
  }

  const preflight = unit.repeat(4);
  await openDocument(preflight, 'edit-preflight.md');
  await exercise(preflight, targetFor(preflight, 2, 'preflight'), 1, false);

  const documents = [];
  for (const targetMiB of [5, 20]) {
    const units = Math.ceil(targetMiB * 1048576 / unit.length);
    const text = unit.repeat(units);
    const name = 'edit-' + targetMiB + 'MiB.md';
    await openDocument(text, name);
    const blockCount = a.blocks.length;
    const positions = [];
    for (const [label, unitIndex] of [['start', 0], ['middle', Math.floor(units / 2)], ['end', units - 1]]) {
      const position = targetFor(text, unitIndex, name + ' ' + label);
      const timings = await exercise(text, position, warmups + samples, true);
      positions.push({ ...position, label, timings });
    }
    documents.push({ targetMiB, bytes: new TextEncoder().encode(text).byteLength, blockCount, positions });
  }
  return {
    mode: a.mode,
    theme: document.documentElement.dataset.theme,
    sidebar: sidebarClosed() ? 'closed' : 'open',
    viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
    documents
  };
}

function summarize(samples) {
  return Object.fromEntries(METRICS.map(metric => {
    const sorted = samples.map(sample => sample[metric]).sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
    return [metric, { p50: Number(median.toFixed(2)), p95: Number(p95.toFixed(2)) }];
  }));
}

function formatReport(report) {
  const lines = [
    `Timaeus edit benchmark (${report.warmups} warmup + ${report.samples} samples per operation; milliseconds)`,
    '         Bytes  Position     Block  Operation           Model P50/P95   Viewport P50/P95      Frame P50/P95'
  ];
  const pair = ({ p50, p95 }) => (p50.toFixed(2) + ' / ' + p95.toFixed(2)).padStart(18);
  for (const doc of report.documents) {
    for (const position of doc.positions) {
      for (const operation of position.operations) {
        lines.push(String(doc.bytes).padStart(14) + '  ' + position.label.padEnd(8) +
          String(position.blockIndex).padStart(8) + '  ' + operation.name.padEnd(14) +
          METRICS.map(metric => pair(operation[metric])).join(''));
      }
    }
  }
  lines.push('BENCH_EDIT_JSON ' + JSON.stringify(report));
  return lines.join('\n') + '\n';
}

function run(createWindow) {
  let finished = false;
  const watchdog = setTimeout(() => finish(new Error('Benchmark exceeded its 3-minute watchdog')), 180000);
  function finish(error) {
    if (finished) return;
    finished = true;
    clearTimeout(watchdog);
    if (error) console.error('BENCH_EDIT_ERROR', error);
    process.exitCode = error ? 1 : 0;
    setImmediate(() => app.quit());
  }

  (async () => {
    const win = createWindow();
    const web = win.webContents;
    web.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame) finish(new Error(`Load failed (${code} ${description}): ${url}`));
    });
    web.on('preload-error', (_event, file, error) => finish(new Error(`Preload failed (${file}): ${error.message}`)));
    web.on('render-process-gone', (_event, details) => {
      finish(new Error(`Renderer exited: ${details.reason} (${details.exitCode})`));
    });
    win.once('closed', () => finish(new Error('Benchmark window closed before completion')));
    await Promise.all([once(web, 'did-finish-load'), win.isVisible() ? null : once(win, 'show')]);
    web.setZoomFactor(ZOOM_FACTOR);
    const params = { warmups: WARMUPS, samples: SAMPLES };
    const { documents, ...renderer } = await web.executeJavaScript(`(${benchmarkRenderer})(${JSON.stringify(params)})`);
    if (finished) return;
    const [width, height] = win.getSize();
    const report = {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      electron: process.versions.electron,
      window: { width, height, visible: win.isVisible(), zoomFactor: web.getZoomFactor() },
      ...renderer,
      ...params,
      documents: documents.map(doc => ({
        ...doc,
        positions: doc.positions.map(({ timings, ...position }) => ({
          ...position,
          operations: Object.entries(timings).map(([name, samples]) => ({
            name, samples: samples.length, ...summarize(samples)
          }))
        }))
      }))
    };
    await new Promise((resolve, reject) => {
      process.stdout.write(formatReport(report), error => error ? reject(error) : resolve());
    });
    finish();
  })().catch(finish);
}

module.exports = { run };
