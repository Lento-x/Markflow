/* Default-zoom large-document reachability check. Run with npm run check:reachability. */
'use strict';

const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const SENTINEL = 'TIMAEUS_END_SENTINEL';
const EDIT_SUFFIX = ' TIMAEUS END EDITED';
const paragraph = 'A paragraph of **prose** with a [link](https://e.com), some `inline code` and a trailing clause that keeps the line a plausible length.';
const fence = '```';
// Match bench-large and bench-edit without running either benchmark.
const unit = ['## Section heading', '', paragraph, '',
  '- first bullet item', '- second bullet item', '  - a nested item', '', fence + 'js',
  'const total = items.reduce((n, x) => n + x.value, 0);', fence, '',
  '| column a | column b |', '|---|---|', '| value | value |', '',
  '> A quoted note spanning one line.', ''].join('\n');
const tail = paragraph + ' `' + SENTINEL + '`';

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

async function preparePageChange(programmatic) {
  const a = window.__app;
  const virt = a.virt;
  const scroller = a.dom.scroller;
  const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const name = programmatic ? 'programmatic-page-change' : 'wheel-page-change';
  virt.setScrollTop(0);
  await frames();
  const maxPhysical = scroller.scrollHeight - scroller.clientHeight;
  const target = maxPhysical - scroller.clientHeight - 16;
  virt.setScrollTop(target);
  await frames();
  const bounds = scroller.getBoundingClientRect();
  const { first, last } = virt.visibleRange();
  const idx = a.blocks.findIndex((block, i) => {
    if (i < first || i > last || block.type !== 'paragraph') return false;
    const rect = virt.getMountedElement(i)?.getBoundingClientRect();
    return rect && rect.top > bounds.top + 60 && rect.bottom < bounds.bottom - 60;
  });
  if (idx < 0) throw new Error('No visible paragraph for the page-change check');
  a.editor.enter(idx);
  const node = virt.getMountedElement(idx);
  const view = node.querySelector('.mf-view');
  a.editor.selectText(view, 'paragraph');
  await frames();
  // The editor can change measured heights when it opens. Start from the
  // physical edge only after its layout is stable.
  virt.setScrollTop(0);
  virt.setScrollTop(target);
  virt.render(true, true);
  await frames();
  const logicalBefore = virt.getScrollTop();
  const physicalBefore = scroller.scrollTop;
  const nodeTop = node.getBoundingClientRect().top;
  const scrollHeight = scroller.scrollHeight;
  const selection = getSelection();
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (selection.toString() !== 'paragraph' || document.activeElement !== view) {
    throw new Error('Could not establish the active editor and selection');
  }

  let wheelDelta = null;
  if (!programmatic) scroller.addEventListener('wheel', event => { wheelDelta = event.deltaY; }, { once: true });
  async function finish() {
    await frames();
    const logicalDelta = virt.getScrollTop() - logicalBefore;
    const physicalDelta = scroller.scrollTop - physicalBefore;
    const visualDelta = nodeTop - node.getBoundingClientRect().top;
    const sameSelection = selection.anchorNode === anchorNode && selection.focusNode === focusNode &&
      selection.anchorOffset === anchorOffset && selection.focusOffset === focusOffset &&
      selection.toString() === 'paragraph';
    const sameEditor = virt.getMountedElement(idx) === node && a.editor.editing === idx &&
      node.classList.contains('mf-editing') && document.activeElement === view;
    const pass = (programmatic ? Math.abs(logicalDelta - 32) <= 1 : wheelDelta > 0 && logicalDelta > 16) &&
      Math.abs(logicalDelta - visualDelta) <= 2 && logicalDelta < scroller.clientHeight &&
      physicalDelta < -scroller.clientHeight && scroller.scrollHeight === scrollHeight &&
      sameSelection && sameEditor;
    a.commitActiveEdit();
    return { name, pass, wheelDelta, logicalDelta, physicalDelta, visualDelta, logicalBefore, physicalBefore,
      target, sameSelection, sameEditor };
  }
  if (programmatic) {
    virt.scrollBy(32);
    return finish();
  }
  window.finishReachabilityWheel = finish;
  return { x: Math.round(bounds.left + bounds.width / 2), y: Math.round(bounds.top + bounds.height / 2) };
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
        scrollTop: scroller.scrollTop, logicalScrollTop: a.virt.getScrollTop(),
        targetTop: a.virt.topOf(idx), devicePixelRatio, zoomFactor
      };
    }

    async function resetTop() {
      scroller.scrollTop = 0;
      await frames();
    }

    scroller.scrollTop = scroller.scrollHeight;
    await frames();
    const bottom = position(lastIdx);
    report.checks.push({
      name: 'scroll-bottom',
      pass: bottom.visible && a.virt.progress() === 1 && Number(bottom.contentStyleHeight.slice(0, -2)) === 8000000 &&
        Math.abs(bottom.blockRect.bottom - bottom.viewport.bottom) <= 2,
      ...bottom
    });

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

    const editTarget = position(lastIdx);
    if (!editTarget.visible) {
      report.checks.push({ name: 'edit-save-reopen-undo', pass: false, skipped: 'Final block is outside the viewport', ...editTarget });
      return report;
    }

    const editedRaw = tail + editSuffix;
    const expected = original.slice(0, -lastRaw.length) + editedRaw;
    a.editor.enter(lastIdx);
    const view = a.virt.getMountedElement(lastIdx).querySelector('.mf-view');
    a.editor.placeCaret(view, false);
    const inserted = document.execCommand('insertText', false, editSuffix);
    const committed = inserted && a.commitActiveEdit();
    const actual = a.serialize();
    const edited = committed && actual === expected;
    report.checks.push({ name: 'edit-serialize', pass: edited, ...editTarget,
      ...(edited ? {} : { inserted, committed, actualTail: actual?.slice(-editedRaw.length - 4) }) });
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
      const pageChange = '(' + preparePageChange + ')';
      checks.push(await web.executeJavaScript(pageChange + '(true)'));
      const wheelPoint = await web.executeJavaScript(pageChange + '(false)');
      win.focus();
      web.sendInputEvent({ ...wheelPoint, type: 'mouseWheel', deltaY: -32, deltaX: 0, canScroll: true });
      await new Promise(resolve => setTimeout(resolve, 250));
      checks.push(await web.executeJavaScript('window.finishReachabilityWheel()'));
      const savedScroll = await web.executeJavaScript(`(async () => {
        const a = window.__app;
        a.virt.scrollToIndex(a.blocks.length - 1, 'center');
        a.saveScrollPosition();
        await new Promise(resolve => setTimeout(resolve, 450));
        return JSON.parse(localStorage.getItem('markflow.scroll'))[a.filePath];
      })()`);
      // Reopen in a separate window to preserve the original document's undo history.
      const reopened = await openWindow();
      const diskMatches = fs.readFileSync(file, 'utf8') === prefix + tail + EDIT_SUFFIX;
      const restored = await reopened.webContents.executeJavaScript(`(async () => {
        await (${openFixture})(${JSON.stringify(file)});
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const a = window.__app;
        const node = a.virt.getMountedElement(a.blocks.length - 1);
        const viewport = a.dom.scroller.getBoundingClientRect();
        const block = node?.getBoundingClientRect();
        return { logicalScrollTop: a.virt.getScrollTop(), maxLogicalScrollTop: a.virt.maxScrollTop(),
          tailVisible: !!block && block.top < viewport.bottom && block.bottom > viewport.top };
      })()`);
      checks.push({ name: 'reopen', pass: diskMatches && restored.tailVisible && savedScroll > 8000000 &&
        Math.abs(restored.logicalScrollTop - Math.min(savedScroll, restored.maxLogicalScrollTop)) <= 2,
        savedScroll, ...restored });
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
