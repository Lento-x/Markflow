/* Default-zoom large-document reachability check. Run with npm run check:reachability. */
'use strict';

const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const SENTINEL = 'TIMAEUS_END_SENTINEL';
const EDIT_SUFFIX = ' TIMAEUS_END_EDITED';
const paragraph = 'A paragraph of **prose** with a [link](https://e.com), some `inline code` and a trailing clause that keeps the line a plausible length.';
const fence = '```';
// Match bench-large and bench-edit without running either benchmark.
const unit = ['## Section heading', '', paragraph, '',
  '- first bullet item', '- second bullet item', '  - a nested item', '', fence + 'js',
  'const total = items.reduce((n, x) => n + x.value, 0);', fence, '',
  '| column a | column b |', '|---|---|', '| value | value |', '',
  '> A quoted note spanning one line.', ''].join('\n');
const tail = paragraph + ' ' + SENTINEL;

function fixturePrefix(unit) {
  return unit.repeat(Math.ceil(20 * 1048576 / unit.length)) + '\n';
}

async function openFixture(file) {
  while (!window.__app?._typoraReady) {
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
  const a = window.__app;
  const disk = await window.PF.read(file);
  if (disk?.error || !await a.openDoc(disk)) throw new Error(disk?.error || 'Could not open fixture');
  if (a.serialize() !== disk.text) throw new Error('Fixture did not round-trip after opening');
}

async function checkRenderer({ file, tail, sentinel, editSuffix, zoomFactor }) {
  const report = { checks: [] };
  const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    await openFixture(file);
    const a = window.__app;
    const sidebarClosed = () => a.dom.outline.classList.contains('hidden');
    if (!a.setTheme('light')) throw new Error('Could not set the light theme');
    a.setMode('live');
    if (!sidebarClosed()) a.toggleOutline();
    await document.fonts.ready;
    await frames();

    const scroller = a.dom.scroller;
    const lastIdx = a.blocks.length - 1;
    const original = a.serialize();
    const lastRaw = window.MF.blockText(a.li, a.blocks[lastIdx]);
    Object.assign(report, {
      bytes: original.length, blockCount: a.blocks.length, lastIdx,
      mode: a.mode, theme: document.documentElement.dataset.theme, sidebarClosed: sidebarClosed(),
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio, zoomFactor }
    });
    if (a.mode !== 'live' || report.theme !== 'light' || !sidebarClosed() || zoomFactor !== 1) {
      throw new Error('Could not establish default zoom, live mode, light theme and closed sidebar');
    }
    if (a.blocks[lastIdx].type !== 'paragraph' || lastRaw !== tail ||
        original.indexOf(sentinel) !== original.lastIndexOf(sentinel)) {
      throw new Error('Expected a unique sentinel at the end of the final paragraph');
    }

    function position(idx) {
      const node = a.virt.getMountedElement(idx);
      const mounted = !!node?.isConnected;
      const block = mounted ? node.getBoundingClientRect() : null;
      const bounds = scroller.getBoundingClientRect();
      const top = bounds.top + scroller.clientTop;
      const left = bounds.left + scroller.clientLeft;
      const viewport = { top, bottom: top + scroller.clientHeight, left, right: left + scroller.clientWidth };
      const visible = !!block && block.height > 0 && block.width > 0 &&
        block.bottom > viewport.top && block.top < viewport.bottom &&
        block.right > viewport.left && block.left < viewport.right;
      return {
        idx, mounted, visible, blockRect: block?.toJSON() ?? null, viewport,
        logicalHeight: a.virt.heights.total, contentStyleHeight: a.virt.content.style.height,
        scrollHeight: scroller.scrollHeight, maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
        scrollTop: scroller.scrollTop, targetTop: a.virt.topOf(idx), devicePixelRatio, zoomFactor
      };
    }

    async function resetTop() {
      scroller.scrollTop = 0;
      await frames();
    }

    scroller.scrollTop = scroller.scrollHeight;
    await frames();
    const bottom = position(lastIdx);
    report.checks.push({ name: 'scroll-bottom', pass: bottom.visible, ...bottom });

    await resetTop();
    a.dom.findInput.value = sentinel;
    a.openFind(false);
    const deadline = performance.now() + 30000;
    while (!a.finder.done && performance.now() < deadline) await frames();
    await frames();
    const { done, matches, matchPos } = a.finder;
    const matchIndex = matches[matchPos]?.idx ?? null;
    const found = position(lastIdx);
    report.checks.push({
      name: 'find-end', pass: done && matches.length === 1 && matchIndex === lastIdx && found.visible,
      searchDone: done, matchCount: matches.length, matchIndex, ...found
    });
    a.closeFind();

    for (const [name, idx] of [['jump-first', 0], ['jump-middle', Math.floor(lastIdx / 2)], ['jump-last', lastIdx]]) {
      await resetTop();
      a.virt.scrollToIndex(idx, 'center');
      await frames();
      const target = position(idx);
      report.checks.push({ name, pass: target.visible, ...target });
    }

    // If any route reached the tail, use it again before exercising save and undo.
    if (!position(lastIdx).visible && bottom.visible) {
      scroller.scrollTop = scroller.scrollHeight;
      await frames();
    }
    if (!position(lastIdx).visible && found.visible) {
      await resetTop();
      a.openFind(false);
      const retryDeadline = performance.now() + 30000;
      while (!a.finder.done && performance.now() < retryDeadline) await frames();
      await frames();
      a.closeFind();
      await frames();
    }
    const editTarget = position(lastIdx);
    if (!editTarget.visible) {
      report.checks.push({ name: 'edit-save-reopen-undo', pass: false, skipped: 'Final block is outside the viewport', ...editTarget });
      return report;
    }

    const editedRaw = tail + editSuffix;
    const expected = original.slice(0, -lastRaw.length) + editedRaw;
    const edited = a.applyEdit(lastIdx, editedRaw) && a.serialize() === expected;
    report.checks.push({ name: 'edit-serialize', pass: edited, ...editTarget });
    const saved = edited && await a.save();
    report.checks.push({ name: 'save', pass: saved });
  } catch (error) {
    report.error = error.stack || String(error);
  }
  return report;
}

function run(createWindow) {
  const file = path.join(app.getPath('userData'), 'reachability.md');
  const report = { electron: process.versions.electron };
  let finished = false;
  const watchdog = setTimeout(() => finish(new Error('Reachability check exceeded its 3-minute watchdog')), 180000);

  function finish(error) {
    if (finished) return;
    finished = true;
    clearTimeout(watchdog);
    if (error) report.error = error.stack || String(error);
    try {
      fs.rmSync(file, { force: true });
    } catch (cleanupError) {
      report.cleanupError = cleanupError.message;
    }
    const pass = !report.error && !report.cleanupError && !report.renderer?.error &&
      report.renderer?.checks.length > 0 && report.renderer.checks.every(check => check.pass);
    process.exitCode = pass ? 0 : 1;
    const stream = pass ? process.stdout : process.stderr;
    stream.write((pass ? 'REACHABILITY_PASS ' : 'REACHABILITY_FAIL ') +
      JSON.stringify(report) + '\n', () => app.quit());
  }

  async function openWindow() {
    const win = createWindow();
    const web = win.webContents;
    web.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame) finish(new Error('Load failed (' + code + ' ' + description + '): ' + url));
    });
    web.on('preload-error', (_event, file, error) => finish(new Error('Preload failed (' + file + '): ' + error.message)));
    web.on('render-process-gone', (_event, details) => {
      finish(new Error('Renderer exited: ' + details.reason + ' (' + details.exitCode + ')'));
    });
    win.once('closed', () => finish(new Error('Window closed before completion')));
    await Promise.all([once(web, 'did-finish-load'), win.isVisible() ? null : once(win, 'show')]);
    web.setZoomFactor(1);
    return win;
  }

  (async () => {
    const prefix = fixturePrefix(unit);
    // A terminal LF would add an empty lexer block after the sentinel paragraph.
    fs.writeFileSync(file, prefix + tail);
    const win = await openWindow();
    const web = win.webContents;
    const [width, height] = win.getSize();
    const zoomFactor = web.getZoomFactor();
    report.window = { width, height, visible: win.isVisible(), zoomFactor };
    const params = { file, tail, sentinel: SENTINEL, editSuffix: EDIT_SUFFIX, zoomFactor };
    report.renderer = await web.executeJavaScript(
      'const openFixture = (' + openFixture + '); (' + checkRenderer + ')(' + JSON.stringify(params) + ')'
    );
    const { checks } = report.renderer;
    if (checks.some(check => check.name === 'save' && check.pass)) {
      // Reopen in a separate window to preserve the original document's undo history.
      const reopened = await openWindow();
      const diskMatches = fs.readFileSync(file, 'utf8') === prefix + tail + EDIT_SUFFIX;
      await reopened.webContents.executeJavaScript('(' + openFixture + ')(' + JSON.stringify(file) + ')');
      checks.push({ name: 'reopen', pass: diskMatches });
      const pass = await web.executeJavaScript(
        '(() => { const a = window.__app; a.undo(); return a.serialize() === (' +
        fixturePrefix + ')(' + JSON.stringify(unit) + ') + ' + JSON.stringify(tail) + '; })()'
      );
      checks.push({ name: 'undo', pass });
    }
    finish();
  })().catch(finish);
}

module.exports = { run };
