/* MarkFlow end-to-end smoke test, run inside the real app main process.
 * Launch: npm run smoke  (electron . --smoke). Drives a real window: opens
 * docs, checks the virtualized DOM stays tiny, verifies lossless round-trips
 * and editing, measures large-file open time, and captures screenshots. */
'use strict';
const { app, BrowserWindow, Menu, dialog, clipboard, nativeImage, ipcMain } = require('electron');
const { randomBytes } = require('crypto');
const { once } = require('events');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SHOTS = process.env.TIMAEUS_SMOKE_SHOTS || path.join(__dirname, 'shots');
const results = [];
let win = null;
function rec(name, ok, detail) { results.push({ name, ok: !!ok, detail }); console.log((ok ? '  PASS ' : '  FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
const run = (js) => win.webContents.executeJavaScript(js, true);
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function shot(name) { try { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(SHOTS, name + '.png'), img.toPNG()); return name + '.png'; } catch (e) { return 'shot-error:' + e.message; } }
function makeDoc(bytes) {
  const unit = ['## Section heading', '', 'A paragraph of **prose** with a [link](https://e.com), some \u0060inline code\u0060 and a trailing clause that keeps the line a plausible length.', '',
    '- first bullet item', '- second bullet item', '  - a nested item', '', '\u0060\u0060\u0060js', 'const total = items.reduce((n, x) => n + x.value, 0);', '\u0060\u0060\u0060', '',
    '| column a | column b |', '|---|---|', '| value | value |', '', '> A quoted note spanning one line.', ''].join('\n');
  let s = ''; while (s.length < bytes) s += unit; return s;
}

async function checkGfmEditing() {
  const pathToNote = path.join(SHOTS, 'gfm-footnote-roundtrip.md');
  const noteText = [
    '正文引用[^长注]。', '', '[^长注]: 第一段脚注。', '紧邻的懒续行。', '', '    第二段脚注。', '',
    '    - 无序列表', '      1. 有序子项', '', '    > 脚注引用块', '', '        缩进代码', '',
    '\t~~~text', '\t围栏代码', '\t~~~', '', '顶格正文。', '[^短一]: 单行', '[^短二]: 相邻'
  ].join('\r\n') + '\r\n';
  fs.writeFileSync(pathToNote, noteText, 'utf8');
  const notes = await run('(' + (async (file, original) => {
    const a = window.__app;
    const write = a.dom.content;
    const checkbox = name => document.getElementById('set-' + name);
    const preset = name => document.querySelector('#settings [data-act="' + name + '"]');
    const select = (view, text) => a.editor.selectText(view, text);
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const start = () => {
      a.toggleSettings();
      document.getElementById('settings-tab-markdown').click();
    };
    function noteStructure() {
      const body = write.querySelector('#fn-长注 .mf-fn-body');
      return !!body && ['p', 'ul ol', 'blockquote', 'pre'].every(sel => body.querySelector(sel)) &&
        body.querySelectorAll('pre').length === 2 && body.textContent.includes('懒续行') &&
        body.textContent.includes('第二段脚注') && !body.textContent.includes('顶格正文') &&
        ['长注', '短一', '短二'].every(id => a.blocks.some(b => b.footnoteId === id));
    }

    a.setMode('live');
    const sample = [
      '[^1]: 这是脚注第一段。', '',
      '    这是脚注第二段（开启脚注/GFM时为普通段落，关闭时才渲染为代码块）。', '',
      '    1. 脚注内的有序列表项', '', '    > 脚注内的引用块', '',
      '这是顶格的正文段落（此处脚注已终结）。'
    ].join('\n');
    await a.openText(sample, 'multi-paragraph-footnote-example.md', null);
    start();
    preset('extGFM').click();
    const sampleBody = write.querySelector('#fn-1 .mf-fn-body');
    const sampleGfm = checkbox('footnotes').checked && sampleBody?.querySelector('p:nth-child(2)')?.textContent.includes('这是脚注第二段') &&
      !!sampleBody.querySelector('ol') && !!sampleBody.querySelector('blockquote') && !sampleBody.querySelector('pre') &&
      !sampleBody.textContent.includes('这是顶格的正文段落') && a.doc.serialize() === sample;
    preset('extCM').click();
    const sampleCommonMark = !checkbox('footnotes').checked && !write.querySelector('#fn-1') &&
      write.querySelector('pre')?.textContent.includes('这是脚注第二段') && a.doc.serialize() === sample;
    a.closeSettings();

    await a.openDoc(await PF.read(file));
    const saved = a._savedRevision;
    const theme = a.settings.theme;
    start();
    checkbox('sanitize').click();
    preset('extGFM').click();
    const gfm = preset('extGFM').getAttribute('aria-pressed') === 'true' && checkbox('footnotes').checked &&
      !checkbox('sanitize').checked && noteStructure() && !!write.querySelector('.mf-fnref');

    preset('extCM').click();
    const commonMark = preset('extCM').getAttribute('aria-pressed') === 'true' && !checkbox('footnotes').checked &&
      !write.querySelector('.mf-footnote-def, .mf-fnref') && write.textContent.includes('[^长注]:') &&
      a.blocks.some(b => b.type === 'code');

    checkbox('footnotes').click();
    const onlyFootnotes = !document.querySelector('#settings .settings-presets .active') &&
      !checkbox('tables').checked && !checkbox('strike').checked && noteStructure();

    preset('extAll').click();
    const all = preset('extAll').getAttribute('aria-pressed') === 'true' && noteStructure() &&
      a.doc.revision === saved && a._savedRevision === saved && !a.dirty && a.doc.serialize() === original &&
      a.settings.theme === theme && a.mode === 'live' && !checkbox('sanitize').checked;
    checkbox('sanitize').click();
    a.closeSettings();

    const idx = a.blocks.findIndex(b => b.footnoteId === '长注');
    a.virt.scrollToIndex(idx, 'center');
    a.editor.enter(idx);
    const view = a.editor.activeView();
    select(view, '第二段脚注');
    document.execCommand('insertText', false, '第二段已改');
    const draft = a.editor.hasUncommittedChanges();
    start();
    preset('extCM').click();
    const draftCommitted = draft && !a.editor.isEditing() && a.dirty && a._savedRevision === saved &&
      a.doc.serialize() === original.replace('第二段脚注', '第二段已改');
    preset('extAll').click();
    a.closeSettings();
    const savedEdit = await a.save();
    const savedRevision = a.doc.revision;
    const stable = savedEdit && !a.dirty && a._savedRevision === savedRevision &&
      write.querySelector('#fn-长注 .mf-fn-body blockquote').textContent.includes('脚注引用块');

    // Enter at the end of the second paragraph and type inside the note.
    a.editor.enter(a.blocks.findIndex(b => b.footnoteId === '长注'));
    const editView = a.editor.activeView();
    select(editView, '第二段已改。');
    getSelection().collapseToEnd();
    editView.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    document.execCommand('insertText', false, '新增脚注段。');
    const withEnter = a.serialize();
    const enter = withEnter.includes('    第二段已改。\r\n\r\n    新增脚注段。\r\n\r\n    - 无序列表') &&
      a.blocks.some(b => b.footnoteId === '长注' && MF.blockText(a.li, b).includes('新增脚注段'));
    a.undo();
    await frame();
    return { sampleGfm, sampleCommonMark, gfm, commonMark, onlyFootnotes, all, draftCommitted, stable, enter, restored: !a.dirty, withEnter };
  }).toString() + ')(' + JSON.stringify(pathToNote) + ',' + JSON.stringify(noteText) + ')');
  const disk = fs.readFileSync(pathToNote, 'utf8') === noteText.replace('第二段脚注', '第二段已改');
  rec('GFM footnote preferences repartition live, preserve drafts and save the Chinese note losslessly',
    notes.sampleGfm && notes.sampleCommonMark && notes.gfm && notes.commonMark && notes.onlyFootnotes && notes.all && notes.draftCommitted &&
    notes.stable && notes.enter && notes.restored && disk, { ...notes, disk });

  const extensions = await run('(' + (async () => {
    const a = window.__app;
    const write = a.dom.content;
    const tick = String.fromCharCode(96);
    const open = raw => a.openText(raw, 'gfm-extensions.md', null);
    const opt = (key, value) => {
      const control = document.getElementById('set-' + key);
      if (control.checked !== value) control.click();
    };
    const input = (view, from, to) => {
      a.editor.selectText(view, from);
      document.execCommand('insertText', false, to);
    };
    const tableSource = ['**左** | *中* | 右', ':--- | :---: | ---:', '甲\\|乙 | ' + tick + '丙\\|丁' + tick +
      ' | [右](https://example.com) | 多余', '短行', '- 表格外', ''].join('\n');
    await open(tableSource);
    const rows = write.querySelector('table')?.rows;
    const tableLayout = rows?.length === 3 && rows[1].cells.length === 3 && rows[2].cells[2].textContent === '' &&
      rows[1].cells[0].textContent === '甲|乙' && rows[1].cells[1].textContent === '丙|丁' && !write.textContent.includes('多余') &&
      rows[0].cells[1].style.textAlign === 'center' && write.querySelector(':scope .mf-block-list');
    const tableBytes = a.doc.serialize() === tableSource;
    a.editor.enter(0);
    input(a.editor.activeView(), '甲|乙', '修改|管道');
    const tableRaw = a.serialize();
    const tableEdit = tableRaw.includes('修改\\|管道') && tableRaw.includes(tick + '丙\\|丁' + tick) &&
      write.querySelector('td code')?.textContent === '丙|丁';
    opt('tables', false);
    const tableOff = !write.querySelector('table') && a.blocks[0].type === 'paragraph' && a.doc.serialize() === tableRaw;
    opt('tables', true);

    const nested = ['[^任]: [x] 伪标记', '', '\t> - [x]abc', '\t> - [x]', '\t> - 文内 [x] 标记',
      '\t> - [ ] 父任务', '\t>   1. [ ] 子任务', ''].join('\r\n');
    await open(nested);
    write.querySelectorAll('.mf-task')[1]?.click();
    const clicked = nested.replace('1. [ ] 子任务', '1. [x] 子任务');
    const taskExact = a.doc.serialize() === clicked && write.querySelectorAll('.mf-task').length === 2;
    a.editor.enter(0);
    input(a.editor.activeView(), '父任务', '已编辑父任务');
    write.querySelectorAll('.mf-task')[1]?.click();
    const draftRaw = a.serialize();
    const taskDraft = draftRaw.includes('已编辑父任务') && draftRaw.includes('1. [ ] 子任务') &&
      draftRaw.includes('[^任]: [x] 伪标记') && draftRaw.includes('文内 [x] 标记');
    opt('tasks', false);
    const taskOff = !write.querySelector('.mf-task') && write.textContent.includes('[ ] 子任务');
    opt('tasks', true);

    await open('- [x] 清空我\n');
    a.editor.enter(0);
    input(a.editor.activeView(), '清空我', '');
    const emptyRaw = a.serialize();
    write.querySelector('.mf-task')?.click();
    const emptyTask = emptyRaw === '- [x] \n' && a.doc.serialize() === '- [ ] \n';

    const linkSrc = '开头 ~单~ ~~双 ' + tick + '~代码~' + tick + '~~，~~~普通~~~ ' +
      '（https://example.com/a(b)）。 www.example.com， mail@example.com； <https://e.com> <a@e.com>\n';
    await open(linkSrc);
    const inline = write.querySelectorAll('del').length === 2 && write.querySelector('del code')?.textContent === '~代码~' &&
      write.querySelectorAll('.mf-bare').length === 3 &&
      write.querySelector('.mf-bare')?.getAttribute('href') === 'https://example.com/a(b)';
    a.editor.enter(0);
    input(a.editor.activeView(), '开头', '新开头');
    const inlineRaw = a.serialize();
    opt('autolink', false);
    opt('strike', false);
    const inlineOff = !write.querySelector('del,.mf-bare') && write.querySelectorAll('a').length === 2 &&
      write.textContent.includes('~单~') && inlineRaw.includes('www.example.com， mail@example.com； <https://e.com> <a@e.com>');
    opt('strike', true);
    opt('autolink', true);

    const blocklist = 'script style iframe textarea title xmp noembed noframes plaintext';
    const tags = blocklist.split(' ').map(tag => '<' + tag + '>占位</' + tag + '>').join(' ');
    await open(tags + '<span onclick="">安全块</span>\n\n行内 ' + tags + '<span onclick="">安全行</span>\n');
    const filter = !write.querySelector(blocklist.replaceAll(' ', ',') + ',[onclick]') &&
      write.querySelectorAll('.mf-view span').length === 2 && write.textContent.includes('<plaintext>占位</plaintext>');
    opt('html', false);
    const htmlOff = !write.querySelector('.mf-view span:not([data-mf-html-source])') &&
      write.textContent.includes('<span onclick="">安全行</span>');
    const literalIdx = a.blocks.findIndex(b => b.type === 'paragraph');
    a.editor.enter(literalIdx);
    input(a.editor.activeView(), '行内', '新行内');
    const htmlRaw = a.serialize();
    const htmlRoundTrip = htmlRaw.includes('新行内 ' + tags + '<span onclick="">安全行</span>');
    opt('html', true);
    await open('行内 <span onclick="">惰性占位</span>\n');
    opt('sanitize', false);
    const sanitizeOff = !!write.querySelector('span[onclick]');
    opt('sanitize', true);
    await open('前缀\n');
    a.editor.enter(0, { atStart: false });
    document.execCommand('insertText', false, ' ~实时 ' + tick + '内~码' + tick + '~');
    const strikeTrigger = !!a.editor.activeView()?.querySelector('del code') &&
      a.serialize().includes('~实时 ' + tick + '内~码' + tick + '~');
    await open('正文[^嵌套]\n\n> [^嵌套]: 引用内脚注\n');
    const nestedJump = a.scrollToAnchor('fn-嵌套') && a.scrollToAnchor('fnref-嵌套') &&
      !!write.querySelector('blockquote #fn-嵌套');
    return { table: !!(tableLayout && tableBytes && tableEdit && tableOff), taskExact, taskDraft, taskOff,
      emptyTask, inline, inlineOff, filter, htmlOff, htmlRoundTrip, sanitizeOff, strikeTrigger, nestedJump, draftRaw, tableRaw, inlineRaw, emptyRaw, htmlRaw: htmlRoundTrip ? undefined : htmlRaw };
  }).toString() + ')()');
  const { table, taskExact, taskDraft, taskOff, emptyTask, inline, inlineOff, filter, htmlOff, htmlRoundTrip,
    sanitizeOff, strikeTrigger, nestedJump } = extensions;
  rec('GFM table, nested task, autolink, strike and HTML switches survive rich editing',
    table && taskExact && taskDraft && taskOff && emptyTask && inline && inlineOff && filter && htmlOff && htmlRoundTrip && sanitizeOff && strikeTrigger && nestedJump, extensions);
}

async function checkThemePersistence() {
  const manager = global.__markflowWindows;
  const settingsFile = path.join(app.getPath('userData'), 'settings.json');
  const diskTheme = () => {
    try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')).theme; } catch (_) { return null; }
  };
  const snapshot = `window.__app ? {
    theme: document.documentElement.dataset.theme,
    label: document.getElementById('theme-current').textContent,
    preference: window.__app.settings.theme,
    mirroredTheme: JSON.parse(localStorage.getItem('markflow.settings'))?.theme,
    mermaidTheme: window.mermaid?.mermaidAPI.getConfig().theme
  } : null`;
  const matches = (state, expected) => state && Object.keys(expected).every(key => state[key] === expected[key]);
  async function waitForTheme(window, expected) {
    let state;
    for (let i = 0; i < 80; i++) {
      state = await window.webContents.executeJavaScript(snapshot);
      if (matches(state, expected)) break;
      await wait(60);
    }
    return state;
  }
  async function reload() {
    await run('localStorage.setItem("markflow.settings", JSON.stringify({ theme: "light" }))');
    const loaded = once(win.webContents, 'did-finish-load', { signal: AbortSignal.timeout(12000) });
    win.webContents.reload();
    await loaded;
  }

  const paper = { theme: 'paper', label: '学术纸面', preference: 'paper', mirroredTheme: 'paper' };
  const dark = { theme: 'dark', label: '深色', preference: 'dark', mirroredTheme: 'dark', mermaidTheme: 'dark' };
  const night = { theme: 'typora', label: 'Night', preference: 'typora:night', mirroredTheme: 'typora:night' };
  let peer;
  try {
    const selectedPaper = await run('window.__app.setTheme("paper") && window.__app.flushSettings()');
    rec('Paper is persisted after settings acknowledgement', selectedPaper && diskTheme() === paper.preference);
    await reload();
    const paperReload = await waitForTheme(win, paper);
    peer = manager.createWindow({ parentWindow: win });
    const paperNew = await waitForTheme(peer, paper);
    rec('Paper restores on reload and in a new window', matches(paperReload, paper) && matches(paperNew, paper), { paperReload, paperNew });

    await peer.webContents.executeJavaScript(`(async () => {
      const a = window.__app;
      await a.openText('Theme draft fixture' + String.fromCharCode(10), 'theme-draft.md', null);
      a.setMode('source');
      a.editor.enter(0, { atStart: false });
      const node = a.virt.nodes.get(0);
      const input = node.querySelector('.mf-src');
      input.value += ' draft';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      window.__themeDraft = { node, input, text: input.value };
    })()`);

    const selectedDark = await run('window.__app.setTheme("dark") && window.__app.flushSettings()');
    rec('Dark is persisted after settings acknowledgement', selectedDark && diskTheme() === dark.preference);
    const darkRemote = await waitForTheme(peer, dark);
    const draftPreserved = await peer.webContents.executeJavaScript(`(() => {
      const a = window.__app, draft = window.__themeDraft;
      return a.editor.isEditing() && a.virt.nodes.get(0) === draft.node &&
        draft.node.querySelector('.mf-src') === draft.input && draft.input.value === draft.text;
    })()`);
    rec('Remote theme updates preserve the active editor node and draft', matches(darkRemote, dark) && draftPreserved, darkRemote);
    peer.destroy();
    peer = null;

    await reload();
    const darkReload = await waitForTheme(win, dark);
    peer = manager.createWindow({ parentWindow: win });
    const darkNew = await waitForTheme(peer, dark);
    rec('Dark restores on reload and in a new window', matches(darkReload, dark) && matches(darkNew, dark), { darkReload, darkNew });

    for (let i = 0; i < 80; i++) {
      if (await run('!!window.__app?.typoraThemes?.night')) break;
      await wait(60);
    }
    const selectedNight = await run('window.__app.setTheme("typora:night") && window.__app.flushSettings()');
    const nightOnDisk = diskTheme();
    await reload();
    const nightReload = await waitForTheme(win, night);
    rec('Typora Night restores after the theme list loads', selectedNight && nightOnDisk === night.preference &&
      matches(nightReload, night), { nightOnDisk, nightReload });
  } finally {
    if (peer && !peer.isDestroyed()) peer.destroy();
    win.focus();
    await run('window.__app?.setTheme("light")');
  }
}

async function checkSaveRequests() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timaeus-save-menu-'));
  const originalDialog = dialog.showSaveDialog;
  const source = path.join(dir, 'original.md'), copy = path.join(dir, 'copy.md');
  const pickers = [];
  let peer;
  try {
    fs.writeFileSync(source, 'Original\n');
    peer = global.__markflowWindows.createWindow({ parentWindow: win });
    const onPeer = js => peer.webContents.executeJavaScript(js, true);
    const until = async (check, description) => {
      for (let i = 0; i < 100; i++) {
        if (await check()) return;
        await wait(50);
      }
      throw new Error('Timed out waiting for ' + description);
    };
    await until(() => onPeer('!!window.__app'), 'save test window');
    peer.focus();
    dialog.showSaveDialog = (parent, opts) => new Promise(resolve => pickers.push({ parent, opts, resolve }));
    await onPeer(`(async () => {
      const a = window.__app, originalSave = PF.save, saveAs = a.saveAs;
      a.settings.autoSave = false;
      await a.openDoc(await PF.read(${JSON.stringify(source)}));
      const fixture = window.__saveFixture = {
        writes: [], copies: [],
        start(text) {
          this.gate = new Promise(resolve => { this.release = resolve; });
          a.applyEdit(0, text);
          this.first = a.save();
        },
        edit(text) { a.applyEdit(0, text); },
        state() { return { path: a.filePath, mtime: a.fileMtime, saved: a._savedRevision,
          dirty: a.dirty, text: a.doc.serialize(), disabled: a.dom.btnSave.disabled }; }
      };
      PF.save = async (...args) => {
        const gate = fixture.gate;
        fixture.gate = null;
        fixture.writes.push(args);
        if (gate) await gate;
        return originalSave(...args);
      };
      a.saveAs = function () {
        const pending = saveAs.call(this);
        fixture.copies.push(pending);
        return pending;
      };
    })()`);
    const fixture = js => onPeer('((f, a) => ' + js + ')(window.__saveFixture, window.__app)');

    const sameRevision = await fixture(String.raw`(() => {
      f.start('First write\n');
      const same = a.save() === f.first;
      f.edit('Latest write\n');
      f.second = a.save();
      return same && f.second !== f.first && f.writes.length === 1 && f.state().disabled;
    })()`);
    const edited = await fixture(`(async () => {
      f.release();
      const results = await Promise.all([f.first, f.second]);
      return { results, writes: f.writes.map(args => args[1]), state: f.state() };
    })()`);
    rec('saving again during an in-flight write persists the latest revision', sameRevision && edited.results.every(Boolean) &&
      edited.writes.join('') === 'First write\nLatest write\n' && fs.readFileSync(source, 'utf8') === 'Latest write\n' &&
      !edited.state.dirty && !edited.state.disabled, edited);

    for (const canceled of [false, true]) {
      const base = canceled ? 'Before cancel\n' : 'Before copy\n';
      const draft = canceled ? 'Unsaved after cancel\n' : 'New copy content\n';
      const currentPath = canceled ? copy : source;
      await fixture(`(f.start(${JSON.stringify(base)}), f.edit(${JSON.stringify(draft)}))`);
      const fileMenu = Menu.getApplicationMenu()?.items.find(item => item.label === '文件(&F)');
      const saveAs = fileMenu?.submenu?.items.find(item => item.label === '另存为…');
      if (!saveAs) throw new Error('Native File > Save As menu item is missing');
      const previousPickers = pickers.length;
      saveAs.click();
      await until(() => fixture(`f.copies.length > ${previousPickers}`), 'native Save As dispatch');
      const waited = await fixture('f.copies.at(-1) !== f.first && f.state().disabled') && pickers.length === previousPickers;
      await fixture('f.release()');
      await until(() => pickers.length > previousPickers, 'Save As file picker');
      const picker = pickers[previousPickers];
      const before = await fixture('f.state()');
      picker.resolve(canceled ? { canceled: true } : { canceled: false, filePath: copy });
      const outcome = await fixture(`(async () => ({ first: await f.first, copy: await f.copies.at(-1), state: f.state() }))()`);
      const expectedTitle = canceled ? '• copy.md — Timaeus' : 'copy.md — Timaeus';
      await until(() => peer.getTitle() === expectedTitle, 'native window title ' + expectedTitle);
      const exactlyOnePicker = pickers.length === previousPickers + 1 && picker.parent === peer &&
        picker.opts.defaultPath === currentPath && picker.opts.title === '另存为';
      const { state } = outcome;
      rec('native File > Save As ' + (canceled ? 'cancels without losing unsaved edits' : 'writes a copy and switches the window to it'),
        waited && exactlyOnePicker && before.disabled && before.dirty && outcome.first && outcome.copy === !canceled &&
        state.path === copy && state.text === draft && !state.disabled && state.dirty === canceled &&
        (canceled ? state.path === before.path && state.mtime === before.mtime && state.saved === before.saved &&
          fs.readFileSync(copy, 'utf8') === base : fs.existsSync(copy) && fs.readFileSync(copy, 'utf8') === draft &&
          fs.readFileSync(source, 'utf8') === base), { waited, exactlyOnePicker, before, outcome, title: peer.getTitle() });
    }
  } finally {
    dialog.showSaveDialog = originalDialog;
    for (const picker of pickers) picker.resolve({ canceled: true });
    if (peer && !peer.isDestroyed()) peer.destroy();
    win.focus();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function runSmoke() {
  fs.mkdirSync(SHOTS, { recursive: true });
  win = new BrowserWindow({ width: 1200, height: 820, show: true, webPreferences: { preload: path.join(__dirname, '..', 'electron', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
  win.webContents.on('console-message', (e, level, message, line, sourceId) => console.log('  [renderer] ' + message + ' (' + sourceId + ':' + line + ')'));
  win.webContents.on('did-fail-load', (e, code, desc, url) => console.log('  [did-fail-load] ' + code + ' ' + desc + ' ' + url));
  win.webContents.on('render-process-gone', (e, d) => console.log('  [gone] ' + JSON.stringify(d)));
  await win.loadFile(path.join(__dirname, '..', 'index.html'));
  for (let i = 0; i < 80; i++) { if (await run('!!window.__app')) break; await wait(60); }
  const diag = await run('({rs:document.readyState,mf:!!window.MF,pf:!!window.PF,katex:!!window.katex,app:!!window.__app})');
  console.log('  [diag] ' + JSON.stringify(diag));
  rec('app booted', await run('!!(window.__app && window.__app.virt)'));
  await checkThemePersistence();
  await run('(function(){var a=window.__app,original=a.showDialog.bind(a);a.action("settingsReset");a.showDialog=function(opts){if(opts.title==="保存未保存的修改？")return Promise.resolve("discard");return original(opts);};})()');
  const am = Menu.getApplicationMenu();
  const fileItem = am && am.items.find(i => /文件/.test(i.label));
  const winMenu = am && am.items.find(i => /窗口/.test(i.label));
  const helpMenu = am && am.items.find(i => /帮助/.test(i.label));
  const aboutItem = helpMenu && helpMenu.submenu && helpMenu.submenu.items.find(i => /Timaeus/.test(i.label));
  rec('native menu localized with populated File, Window and Timaeus Help',
    !!fileItem && !!fileItem.submenu && fileItem.submenu.items.length >= 5 && !!winMenu && !!aboutItem,
    { label: fileItem && fileItem.label, fileOptions: fileItem && fileItem.submenu && fileItem.submenu.items.length, hasWinMenu: !!winMenu, about: aboutItem && aboutItem.label });
  const fileOptions = fileItem?.submenu?.items ?? [];
  const helpOptions = helpMenu?.submenu?.items ?? [];
  const demoLabel = '打开演示', stressLabel = '大文件压力测试（5MB）';
  const demoHelpIndex = helpOptions.findIndex(i => i.label === demoLabel);
  const viewTheme = am?.items.find(i => /视图/.test(i.label))?.submenu?.items.find(i => i.label === '选择主题…');
  rec('native Help groups the two demos and View keeps the theme accelerator',
    fileOptions.length >= 15 && !fileOptions.some(i => [demoLabel, stressLabel].includes(i.label)) &&
      demoHelpIndex > 0 && helpOptions[demoHelpIndex - 1]?.type === 'separator' &&
      helpOptions[demoHelpIndex + 1]?.label === stressLabel && helpOptions[demoHelpIndex + 2]?.type === 'separator' &&
      typeof helpOptions[demoHelpIndex]?.click === 'function' && typeof helpOptions[demoHelpIndex + 1]?.click === 'function' &&
      /Shift\+L$/i.test(viewTheme?.accelerator || ''),
    { fileOptions: fileOptions.length, help: helpOptions.map(i => i.label || i.type), accelerator: viewTheme?.accelerator });
  await wait(250); await shot('00-welcome');
  const branding = await run('({ h1: document.querySelector("#welcome h1") && document.querySelector("#welcome h1").textContent, title: document.title, hasLogoSvg: !!document.querySelector("#welcome .logo-svg path") })');
  rec('Timaeus branding and flat light vector emblem present',
    branding.h1 === 'Timaeus' && /Timaeus/.test(branding.title) && branding.hasLogoSvg &&
    fs.existsSync(path.join(__dirname, '..', 'assets', 'icon.png')) &&
    fs.existsSync(path.join(__dirname, '..', 'assets', 'icon.ico')),
    branding);
  const welcomeBtns = await run('Array.from(document.querySelectorAll("#welcome [data-act]")).map(b=>b.getAttribute("data-act"))');
  rec('welcome has no stress button', welcomeBtns.indexOf('largeDemo') < 0, welcomeBtns);
  const chrome = await run('(function(){var uses=Array.from(document.querySelectorAll("#toolbar use"));var buttons=Array.from(document.querySelectorAll("#toolbar [data-act]"));return {actions:buttons.length,missing:uses.filter(function(u){return !document.querySelector(u.getAttribute("href"));}).length,strokes:buttons.filter(function(b){var i=b.querySelector("svg");return i&&getComputedStyle(i).strokeWidth!=="1.7px";}).length};})()');
  rec('all toolbar actions and icon references preserved', chrome.actions === 39 && chrome.missing === 0, chrome);
  rec('toolbar icons use one stroke style', chrome.strokes === 0, chrome);

  const demo = await run('(async()=>{await window.__app.openDemo();const a=window.__app;const h=a.dom.content.innerHTML;return {blocks:a.blocks.length,nodes:a.virt.nodes.size,roundTrip:a.serialize()===a.originalText,h1:h.indexOf("<h1")>=0,code:h.indexOf("mf-code-wrap")>=0,table:h.indexOf("mf-table")>=0,task:h.indexOf("mf-task")>=0,mark:h.indexOf("<mark")>=0};})()');
  rec('demo round-trip lossless', demo.roundTrip, demo);
  rec('demo WYSIWYG renders heading/code/table/task', demo.h1 && demo.code && demo.table && demo.task && demo.mark, demo);
  rec('demo DOM stays small', demo.nodes < 80, { nodes: demo.nodes });
  await wait(350); await shot('01-demo-light');
  await run('window.__app.setTheme("dark") && window.__app.flushSettings()'); await wait(250); await shot('02-demo-dark');
  await run('window.__app.setTheme("light")');

  const png = (pixels, width, height) =>
    nativeImage.createFromBitmap(pixels, { width, height }).toDataURL();
  const tinyPng = png(Buffer.from([46, 100, 220, 255]), 1, 1);
  const pixels = randomBytes(224 * 224 * 4);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const largePng = png(pixels, 224, 224);
  const refImages = await run(String.raw`(async () => {
    const a = window.__app;
    const tinyPng = ${JSON.stringify(tinyPng)};
    const largePng = ${JSON.stringify(largePng)};
    const body = '正文 ![][image1] ![说明][image2] ![行内](' + tinyPng + ')';
    const definitions = '[image1]: <' + largePng + '>\r\n[image2]: <' + tinyPng + '>\r\n';
    const md = body + '\r\n\r\n' + definitions;
    await a.openText(md, 'reference-images.md', null);
    const q = selector => a.dom.content.querySelector(selector);
    const images = Array.from(a.dom.content.querySelectorAll('.mf-block-paragraph .mf-img'));
    const decoded = await Promise.all(images.map(img => img.decode().then(
      () => img.complete && img.naturalWidth > 0, () => false
    )));
    const card = q('details.mf-refdef-data');
    const result = { imageCount: images.length, decoded, payloadSize: largePng.length, roundTrip: a.serialize() === md };
    if (!card) return result;

    a.computeCounts();
    a.editor.selectDocument();
    const clipboard = a.editor.extractDocSelectionPayload();
    a.editor.clearDocSelection(true);
    const clipDoc = new DOMParser().parseFromString(clipboard.html, 'text/html');
    result.clipboard = clipboard.markdown === md && !clipboard.text.includes('data:image') &&
      clipDoc.body.querySelectorAll('img').length === 3 &&
      !clipDoc.body.querySelector('.mf-refdef, [data-mf-ref], [data-mf-ref-style]');
    result.wordCount = a._wordCount === window.MF.countWords(body);

    const summary = card.querySelector('summary');
    const collapsed = card.getBoundingClientRect().height;
    result.collapsed = !card.open && collapsed > 0 && collapsed < 70 && summary.textContent.length < 160;
    summary.querySelector('.mf-refdef-label').click();
    await new Promise(resolve => setTimeout(resolve, 50));
    const preview = card.querySelector('.mf-refdef-preview');
    const code = card.querySelector('.mf-refdef-code');
    if (preview) await preview.decode().catch(() => {});
    if (preview) preview.click();
    result.expanded = card.open && !!preview && preview.naturalWidth > 0 && preview.getBoundingClientRect().height > 0 &&
      !!code && code.textContent.length < 750 && parseFloat(getComputedStyle(code).fontSize) <= 12 &&
      card.getBoundingClientRect().height > collapsed && !a.editor.isEditing();
    card.querySelector('[data-refdef-edit]').click();
    const editor = q('.mf-block-refdef textarea');
    result.rawEditor = !!editor && editor.value === '[image1]: <' + largePng + '>' &&
      editor.getBoundingClientRect().height <= 261 && editor.scrollHeight > editor.clientHeight &&
      editor.selectionStart === 0;
    a.editor.commit(false);
    result.rawEditorRoundTrip = a.serialize() === md;

    const bodyIdx = a.blocks.findIndex(block => block.type === 'paragraph');
    a.editor.enter(bodyIdx, { atStart: true });
    document.execCommand('insertText', false, '编辑 ');
    a.editor.commit(false);
    const after = a.serialize();
    result.edit = after.startsWith('编辑 ' + body) && after.endsWith(definitions) &&
      !window.MF.blockText(a.li, a.blocks[bodyIdx]).includes(largePng);

    const exportDoc = new DOMParser().parseFromString(a.buildExportHtml(), 'text/html');
    const exportImages = exportDoc.body.querySelectorAll('img');
    result.exported = exportImages.length === 3 && exportImages[0].getAttribute('src') === largePng &&
      !exportDoc.body.querySelector('.mf-refdef-data');

    const defIdx = a.blocks.findIndex(block => block.type === 'refdef');
    const currentSrc = () => q('.mf-block-paragraph img').getAttribute('src');
    a.applyEdit(defIdx, '[image1]: <' + tinyPng + '>\r\n');
    const updated = currentSrc() === tinyPng;
    a.undo();
    const undone = currentSrc() === largePng && a.serialize() === after;
    a.redo();
    const redone = currentSrc() === tinyPng;
    a.undo();
    result.refHistory = updated && undone && redone;

    const t0 = performance.now();
    a.setMode('source');
    const src = q('.mf-block-refdef.mf-src-data-row .mf-source');
    result.sourceMs = Math.round(performance.now() - t0);
    result.compactSource = !!src && src.getBoundingClientRect().height <= 111 && src.scrollHeight > src.clientHeight &&
      src.textContent === '[image1]: <' + largePng + '>';
    a.setMode('live');
    return result;
  })()`);
  rec('embedded references and inline PNGs decode immediately', refImages.imageCount === 3 && refImages.decoded.every(Boolean), refImages);
  rec('reference image cards expand without entering the textarea', refImages.collapsed && refImages.expanded, refImages);
  rec('reference source editor is bounded and round-trips CRLF intact', refImages.payloadSize > 150000 &&
    refImages.roundTrip && refImages.rawEditor && refImages.rawEditorRoundTrip, refImages);
  rec('rich editing keeps image references and the original definitions', refImages.edit, refImages);
  rec('reference data stays in Markdown while rich copy and word count exclude definitions', refImages.clipboard && refImages.wordCount, refImages);
  rec('HTML export resolves images and omits definition cards', refImages.exported, refImages);
  rec('editing, undoing and redoing a definition updates mounted images', refImages.refHistory, refImages);
  rec('source mode keeps a large definition compact and responsive', refImages.compactSource && refImages.sourceMs < 1500, refImages);

  for (const mb of [1, 5, 10]) {
    const text = makeDoc(mb * 1048576);
    await run('window.__text = ' + JSON.stringify(text) + '; true');
    const m = await run('(async()=>{const a=window.__app;await a.openText(window.__text,"stress-' + mb + 'MB.md",null);return {bytes:window.__text.length,blocks:a.blocks.length,nodes:a.virt.nodes.size,roundTrip:a.serialize()===window.__text,openMs:Math.round(a._lastOpenMs)};})()');
    rec(mb + 'MB opens (no ceiling)', m.blocks > 1000 && m.roundTrip, m);
    rec(mb + 'MB DOM stays small (<80 nodes)', m.nodes < 80, { nodes: m.nodes, blocks: m.blocks });
    rec(mb + 'MB open < 6000ms', m.openMs < 6000, { openMs: m.openMs });
    await wait(250);
    if (mb === 5) await shot('03-5MB-top');
    const sc = await run('(async()=>{const a=window.__app;const t0=performance.now();a.virt.scrollToIndex(Math.floor(a.blocks.length/2),"center");await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const midNodes=a.virt.nodes.size;a.virt.scrollToIndex(a.blocks.length-1,"center");await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return {midNodes,endNodes:a.virt.nodes.size,scrollMs:Math.round(performance.now()-t0),pct:Math.round(a.virt.progress()*100)};})()');
    rec(mb + 'MB scroll keeps DOM small', sc.midNodes < 80 && sc.endNodes < 80, sc);
    if (mb === 5) { await wait(200); await shot('04-5MB-bottom'); }
  }

  const edit = await run('(async()=>{const a=window.__app;await a.openDemo();let idx=a.blocks.findIndex(b=>b.type==="paragraph");const before=a.serialize();const oldRaw=a.blocks[idx].raw||a.li.sliceLines(a.blocks[idx].start,a.blocks[idx].end);a.applyEdit(idx,"EDITED_MARKER "+oldRaw);const after=a.serialize();const dirty=a.dirty;const has=after.indexOf("EDITED_MARKER")>=0;a.undo();const restored=a.serialize()===before;return {dirty,has,restored,blocks:a.blocks.length};})()');
  rec('edit marks dirty + splices', edit.dirty && edit.has, edit);
  rec('undo restores exactly', edit.restored, edit);
  const historyUI = await run('(function(){var a=window.__app;var u=document.getElementById("btn-undo"),r=document.getElementById("btn-redo");var afterUndo={u:u.disabled,r:r.disabled};a.redo();var afterRedo={u:u.disabled,r:r.disabled};a.undo();return {afterUndo:afterUndo,afterRedo:afterRedo};})()');
  rec('undo/redo buttons track history state', historyUI.afterUndo.u && !historyUI.afterUndo.r && !historyUI.afterRedo.u && historyUI.afterRedo.r, historyUI);

  const splitHistory = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("第一段"+nl,"split-history.md",null);var before=a.serialize(),beforeCount=a.blocks.length;a.applyEdit(0,"第一段"+nl+nl+"第二段"+nl);var split=a.serialize()==="第一段"+nl+nl+"第二段"+nl&&a.blocks.length===beforeCount+2;a.undo();var undone=a.serialize()===before&&!a.dirty;a.redo();var redone=a.serialize()==="第一段"+nl+nl+"第二段"+nl&&a.dirty;return {split:split,undone:undone,redone:redone,count:a.blocks.length,raw:a.serialize()};})()');
  rec('split-block undo/redo restores the whole range and saved state', splitHistory.split && splitHistory.undone && splitHistory.redone, splitHistory);
  const saveRace = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),oldSave=PF.save,release;await a.openText("旧"+nl,"save-race.md",null);a.filePath="save-race.md";a.fileMtime=1;a.applyEdit(0,"第一次"+nl);PF.save=function(){return new Promise(function(resolve){release=resolve;});};var pending=a.save();a.applyEdit(0,"第二次"+nl);release({ok:true,path:"save-race.md",mtime:2});var saved=await pending;PF.save=oldSave;var ok=saved&&a.dirty&&a.serialize()==="第二次"+nl;return {ok:ok,dirty:a.dirty,raw:a.serialize()};})()');
  rec('saving does not clear edits made while the write is pending', saveRace.ok, saveRace);
  const ioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'markflow-save-test-')), ioFile = path.join(ioDir, '磁盘 文档.md');
  const imageDocs = [path.join(ioDir, 'original.md'), path.join(ioDir, 'copy', 'copy.md')];
  fs.mkdirSync(path.dirname(imageDocs[1]));
  const originalImageDialog = dialog.showSaveDialog;
  try {
    const destinations = imageDocs.slice();
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: destinations.shift() });
    const roundTrip = await run(`(async () => {
      const a = window.__app;
      await a.openText('image', 'untitled.md', null);
      const bytes = Uint8Array.from(atob(${JSON.stringify(tinyPng.split(',')[1])}), c => c.charCodeAt(0));
      a.editor.enter(0, { atStart: false });
      await a.editor.pasteImageFile(new File([bytes], 'test.png', { type: 'image/png' }));
      if (!a.editor.commit(false) || !await a.save()) return false;
      const saved = a.serialize();
      if (!saved.includes('.assets/timaeus-') || saved.includes('file:')) return false;
      for (const file of ${JSON.stringify(imageDocs)}) {
        if (file !== a.filePath && !await a.saveAs()) return false;
        await a.openDoc(await PF.read(file));
        const image = a.dom.content.querySelector('img.mf-img');
        if (!image || a.serialize() !== saved) return false;
        await image.decode();
        if (!image.naturalWidth) return false;
      }
      return true;
    })()`);
    rec('managed image decodes after first save, reopen and cross-directory Save As', roundTrip);
    const pdf = path.join(ioDir, 'image.pdf');
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: pdf });
    let exported, notified = false;
    const ready = event => { notified = event.senderFrame === event.sender.mainFrame && event.sender !== win.webContents; };
    ipcMain.once('print:ready', ready);
    try { exported = await run('window.__app.exportPdf()'); }
    finally { ipcMain.removeListener('print:ready', ready); }
    const bytes = exported && fs.existsSync(pdf) && fs.readFileSync(pdf);
    rec('sandboxed print page exports the reopened document and its image to PDF',
      notified && !!bytes && bytes.subarray(0, 5).toString() === '%PDF-' && /\/Subtype\s*\/Image\b/.test(bytes.toString('latin1')));
  } finally { dialog.showSaveDialog = originalImageDialog; }
  const sourceRoundTrip = '[old] and [old][]\n\n[old]: https://example.org/link\n\nA | B\n---|---\n| one | two | hidden |\n';
  fs.writeFileSync(ioFile, sourceRoundTrip);
  const editedRoundTrip = await run(`(async () => {
    const a = window.__app, file = ${JSON.stringify(ioFile)};
    await a.openDoc(await PF.read(file));
    a.editor.enter(0);
    const links = a.dom.content.querySelectorAll('.mf-editing a[data-mf-ref]');
    for (const link of links) link.textContent = 'new';
    a.editor.markChanged();
    if (!a.editor.commit(false)) return {};
    a.editor.enter(a.blocks.findIndex(b => b.type === 'table'));
    const cell = a.dom.content.querySelector('.mf-editing td');
    if (!cell) return {};
    const range = document.createRange();
    range.selectNode(cell.closest('table'));
    const clipboard = a.editor.extractCleanSelection(range, true);
    const clean = clipboard.html.includes('one') && !/data-mf-row|data-mf-delimiter|hidden/.test(clipboard.html);
    cell.textContent = 'edited';
    a.editor.markChanged();
    if (!a.editor.commit(false) || !await a.save()) return {};
    await a.openDoc(await PF.read(file));
    return { raw: a.serialize(), clean, links: a.dom.content.querySelectorAll('a[data-mf-ref]').length };
  })()`);
  rec('table clipboard excludes private source snapshots and hidden cells', editedRoundTrip.clean, editedRoundTrip);
  rec('edited reference labels and hidden table columns survive disk save and reopen',
    editedRoundTrip.links === 2 && editedRoundTrip.raw === sourceRoundTrip.replace('[old] and [old][]', '[new][old] and [new][old]').replace('one', 'edited'),
    editedRoundTrip);
  fs.writeFileSync(ioFile, '磁盘原文\n', 'utf8');
  const diskSave = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),doc=await PF.read(' + JSON.stringify(ioFile) + ');await a.openDoc(doc);a.applyEdit(0,"本地保存"+nl);var ok=await a.save();return {ok:ok,clean:!a.dirty};})()');
  rec('real IPC save writes atomically and clears only the saved revision', diskSave.ok && diskSave.clean && fs.readFileSync(ioFile, 'utf8') === '本地保存\n', diskSave);
  await wait(30); fs.writeFileSync(ioFile, '外部版本\n', 'utf8');
  const conflictCancel = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),original=a.showDialog;a.applyEdit(0,"本地新版本"+nl);a.showDialog=function(opts){if(opts.title==="文件已在其他程序中修改")return Promise.resolve("cancel");return original(opts);};var result=await a.save();a.showDialog=original;return {cancelled:result===false,dirty:a.dirty};})()');
  rec('external modification is detected and cancel preserves the disk version', conflictCancel.cancelled && conflictCancel.dirty && fs.readFileSync(ioFile, 'utf8') === '外部版本\n', conflictCancel);
  const conflictOverwrite = await run('(async()=>{var a=window.__app,original=a.showDialog;a.showDialog=function(opts){if(opts.title==="文件已在其他程序中修改")return Promise.resolve("overwrite");return original(opts);};var result=await a.save();a.showDialog=original;return {saved:result===true,clean:!a.dirty};})()');
  rec('external version is overwritten only after explicit confirmation', conflictOverwrite.saved && conflictOverwrite.clean && fs.readFileSync(ioFile, 'utf8') === '本地新版本\n', conflictOverwrite);
  try { fs.rmSync(ioDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}
  const guard = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),original=a.showDialog;await a.openText("保留原文"+nl,"guard.md",null);a.applyEdit(0,"未保存修改"+nl);a.showDialog=function(){return Promise.resolve("cancel");};await a.newFile();var cancelled=a.serialize()==="未保存修改"+nl&&a.dirty;a.showDialog=function(){return Promise.resolve("discard");};await a.newFile();var discarded=a.fileName==="未命名.md"&&!a.dirty&&a.editor.isEditing();a.showDialog=original;document.execCommand("insertText",false,"新文档内容");var typed=a.serialize()==="新文档内容";return {cancelled:cancelled,discarded:discarded,typed:typed,raw:a.serialize()};})()');
  rec('document guard cancels safely and discards only after confirmation', guard.cancelled && guard.discarded, guard);
  rec('a new empty document accepts typing immediately', guard.typed, guard);
  const recoveryResult = await run(`(async () => {
    const a = window.__app, original = a.settings.recovery;
    try {
      a.settings.recovery = true;
      await a.saveSettings();
      await a.openText('~~~js\\nold\\n~~~\\n', 'draft.md', null);
      a.editor.enter(0);
      const input = a.dom.content.querySelector('.mf-src');
      input.value = '~~~js\\nnew\\n~~~';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 1500));
      await a._draft?.tail;
      const id = a._draft?.id;
      if (!id || !a.editor.isEditing() || !a.doc.serialize().includes('old')) return false;
      const snapshot = await window.PF.recovery('read', { id });
      if (!snapshot.text?.includes('new') || snapshot.documentId !== a._docId || snapshot.revision !== a.doc.revision) return false;
      a.settings.recovery = false;
      await a.saveSettings();
      a.scheduleRecovery();
      if ((await window.PF.recovery('read', { id })).text !== snapshot.text) return false;
      if (!(await window.PF.recovery('write', { name: 'disabled.md', text: 'blocked' })).error) return false;
      a.settings.recovery = true;
      await a.saveSettings();
      a.editor.commit(true);
      const copy = await window.PF.recovery('write', { name: 'draft.md', text: snapshot.text });
      if (!await a.restoreDraft(copy.id)) return false;
      await window.PF.recovery('remove', { id: copy.id });
      return a.dirty && !a.filePath && a.doc.serialize() === snapshot.text;
    } finally {
      a.settings.recovery = original;
      await a.saveSettings();
      await a.endRecovery();
    }
  })()`);
  rec('recovery snapshots live input without commit and opens a dirty untitled copy', recoveryResult);
  const rawCancel = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),bt=String.fromCharCode(96),md=bt+bt+bt+"js"+nl+"let a=1;"+nl+bt+bt+bt+nl;await a.openText(md,"raw-cancel.md",null);a.editor.enter(0);var ta=a.dom.content.querySelector(".mf-src");ta.value=bt+bt+bt+"js"+nl+"let a=2;"+nl+bt+bt+bt;ta.dispatchEvent(new Event("input",{bubbles:true}));var marked=a.dirty;a.editor.commit(true);return {marked:marked,cancelled:!a.dirty&&a.serialize()===md};})()');
  rec('raw edits mark dirty immediately and Escape restores the saved state', rawCancel.marked && rawCancel.cancelled, rawCancel);
  const rawBoundaries = await run('(' + (async () => {
    const a = window.__app, editor = a.editor, originalMode = a.mode;
    const fence = '~~~js\nconst value = 1;\n~~~';
    const cases = [
      ['LF', fence + '\n', '1', '2', '.mf-code-area'],
      ['CRLF', fence.replaceAll('\n', '\r\n') + '\r\n', '1', '2', '.mf-code-area'],
      ['no terminal newline', fence, '1', '2', '.mf-code-area'],
      ['mixed fence', '~~~js\r\nbefore\nafter\r\n~~~\n', 'before\n', 'extra\nbefore\n', '.mf-src',
        '~~~js\r\nextra\r\nbefore\nafter\r\n~~~\n'],
      ['mixed rewritten line', '~~~js\nbefore\r\nafter\n~~~\r\n', 'before', 'changed', '.mf-code-area'],
      ['mixed line removal', '~~~js\r\nremove\r\nkeep\n~~~\r\n', 'remove\n', '', '.mf-src',
        '~~~js\r\nkeep\n~~~\r\n'],
      ['reference', '[example]: <https://example.test/old>\r\n', 'old', 'new', '.mf-src'],
      ['reference at EOF', '[example]: <https://example.test/old>', 'old', 'new', '.mf-src'],
      ['clear the raw body', 'delete this\r\n', 'delete this', '', '.mf-src'],
      ['empty before another block', '\r\nnext\r\n', '', 'new', '.mf-src', 'new\r\n\r\nnext\r\n'],
      ['empty', '', '', 'new', '.mf-src']
    ];
    const results = [];
    for (const [name, original, from, to, selector, expected = original.replace(from, to)] of cases) {
      a.setMode(selector === '.mf-src' ? 'source' : 'live');
      await a.openText(original, 'raw-boundaries.md', null);
      editor.enter(0);
      let input = a.virt.nodes.get(0).querySelector(selector);
      const normalized = !input.value.includes('\r');
      editor.commit(false);
      const roundTrip = a.serialize() === original && !a.dirty && a.undoStack.length === 0;
      editor.enter(0);
      input = a.virt.nodes.get(0).querySelector(selector);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      editor.commit(false);
      const untouched = a.serialize() === original && !a.dirty && a.undoStack.length === 0;
      editor.enter(0);
      input = a.virt.nodes.get(0).querySelector(selector);
      input.value = input.value.replace(from, to);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      editor.commit(false);
      const actual = a.serialize();
      results.push({ name, normalized, roundTrip, untouched, actual, expected });
    }
    a.setMode(originalMode);
    return results;
  }).toString() + ')()');
  rec('raw editing preserves exact original and edited line boundaries',
    rawBoundaries.every(c => c.normalized && c.roundTrip && c.untouched && c.actual === c.expected), rawBoundaries);

  const draftLifecycle = await run(String.raw`(async () => {
    const a = window.__app, editor = a.editor;
    const original = '原文\n';
    await a.openText(original, 'draft-lifecycle.md', null);
    const isolated = !('app' in editor) && !('dirtyBefore' in editor);
    editor.enter(0);
    const cleanOnEntry = !editor.hasUncommittedChanges() && !a.dirty;
    const type = text => {
      const view = editor.activeView();
      editor.placeCaret(view, false);
      document.execCommand('insertText', false, text);
    };
    type('取消');
    const pending = editor.hasUncommittedChanges() && a.dirty && a.doc.serialize() === original;
    const cancelled = editor.commit(true) && !editor.hasUncommittedChanges() && !a.dirty &&
      a.doc.serialize() === original;
    editor.enter(0);
    type('提交');
    const committed = editor.hasUncommittedChanges() && a.commitActiveEdit() &&
      !editor.hasUncommittedChanges() && !editor.isEditing() && a.dirty && a.doc.serialize() === '原文提交\n';
    return { isolated, cleanOnEntry, pending, cancelled, committed };
  })()`);
  rec('editor owns the active draft and clears it on cancel or commit',
    Object.values(draftLifecycle).every(Boolean), draftLifecycle);

  const failedSwitch = await run('(' + (async () => {
    const a = window.__app, editor = a.editor;
    await a.openText('original\n\nnext\n', 'failed-switch.md', null);
    editor.enter(0);
    const view = editor.activeView();
    view.querySelector('p').textContent = 'draft';
    editor.markChanged();
    view.blur();
    const convert = MF.viewToMarkdown, resume = a._resumeAutoSave;
    const resumed = [];
    const platformCalls = [];
    const platformMethods = ['saveAs', 'export', 'pdf', 'print', 'open'];
    const originals = Object.fromEntries(platformMethods.map(key => [key, PF[key]]));
    for (const key of platformMethods) {
      PF[key] = async () => { platformCalls.push(key); return null; };
    }
    a._resumeAutoSave = () => resumed.push({ editing: editor.isEditing(), revision: a._revision });
    try {
      const revision = a._revision;
      MF.viewToMarkdown = () => { throw new Error('forced write-back failure'); };
      editor.enter(a.blocks.findIndex(b => MF.blockText(a.li, b) === 'next\n'));
      const retained = editor.editing === 0 && editor.activeView() === view &&
        view.textContent === 'draft' && document.activeElement === view && a._revision === revision &&
        resumed.length === 0;
      const blocked = a.serialize() === null && !await a.save() && !await a.saveAs() &&
        !await a.exportHtml() && !await a.exportPdf() && !await a.print() &&
        !await a.openFileDialog() && !await a.openText('other', 'other.md', null) &&
        !a.setTheme('paper') && !a.resetSettings() && platformCalls.length === 0;
      a.setMode('source');
      const unchanged = a.mode === 'live' && a.fileName === 'failed-switch.md' &&
        editor.activeView() === view && editor.hasUncommittedChanges();
      MF.viewToMarkdown = convert;
      const committed = a.commitActiveEdit() && a.serialize() === 'draft\n\nnext\n';
      editor.enter(0);
      editor.commit(true);
      return { retained, blocked, unchanged, committed, resumed: resumed.length === 2 &&
        resumed.every(call => !call.editing && call.revision === a._revision) };
    } finally {
      MF.viewToMarkdown = convert;
      Object.assign(PF, originals);
      if (resume) a._resumeAutoSave = resume;
      else delete a._resumeAutoSave;
    }
  }).toString() + ')()');
  rec('failed block switch keeps the focused draft and autosave resumes when editing ends',
    failedSwitch.retained && failedSwitch.committed && failedSwitch.resumed, failedSwitch);
  rec('window actions abort when the active draft fails to commit', failedSwitch.blocked && failedSwitch.unchanged, failedSwitch);

  const findOccurrences = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),parts=["needle needle"];for(var i=0;i<80;i++)parts.push("段落 "+i);parts.push("needle");await a.openText(parts.join(nl+nl)+nl,"find.md",null);a.openFind();a.dom.findInput.value="needle";a.runFind("needle");await new Promise(r=>setTimeout(r,80));var count=a.finder.matches.length,keptFocus=document.activeElement===a.dom.findInput,activeAtSearch=document.activeElement&&(document.activeElement.id||document.activeElement.className||document.activeElement.tagName);a.finder.matchPos=2;a.gotoMatch();var lastIndex=a.finder.matches[2].idx,rendered=!!a.virt.getMountedElement(lastIndex);var tgt=a.finder.activeTarget;var rect=tgt&&tgt.range?tgt.range.getBoundingClientRect():null;var sRect=a.dom.scroller.getBoundingClientRect();var inView=!!rect&&rect.top>=sRect.top&&rect.bottom<=sRect.bottom;var highlighted=!!(window.CSS&&CSS.highlights&&CSS.highlights.has("mf-find-active"));a.closeFind();return {count:count,keptFocus:keptFocus,rendered:rendered,inView:inView,highlighted:highlighted,scrollTop:Math.round(a.dom.scroller.scrollTop),active:activeAtSearch};})()');
  rec('find counts every occurrence, keeps input focus and scrolls to distant matches', findOccurrences.count === 3 && findOccurrences.keptFocus && findOccurrences.rendered && findOccurrences.inView && findOccurrences.highlighted && findOccurrences.scrollTop > 500, findOccurrences);

  /* ---- Real keyboard & IME find-input focus + code/prose jump + replace E2E ---- */
  await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),bt=String.fromCharCode(96);var parts=["# 检索与替换测试","这是一个包含 sc 和 scale 与 res 以及 result 的中文开篇段落。"];for(var i=0;i<45;i++)parts.push("第 "+i+" 段：这是一段较长的中文测试正文，用来确保文档高度超出数个视口，从而真实测试虚拟化滚动跳转是否精准到位。");parts.push("## 中间代码段");var codeLines=[bt+bt+bt+"js"];for(var c=0;c<45;c++)codeLines.push(c===4?"const res = fetchData(1);":c===38?"return res.value + scale;":"const line_"+c+" = "+c+";");codeLines.push(bt+bt+bt);parts.push(codeLines.join(nl));for(var j=0;j<35;j++)parts.push("尾部段落 "+j+"：继续填充足够多的内容与数据说明。");parts.push("末尾包含 [result](https://res.example.com) 与最后的 res 和 数据 关键字。");await a.openText(parts.join(nl+nl)+nl,"find-e2e.md",null);a.openFind();})()');
  await wait(80);
  // Real hardware keystrokes: type 's', wait >200ms so search runs and renders results, then type 'c' WITHOUT clicking input!
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 's' });
  win.webContents.sendInputEvent({ type: 'char', keyCode: 's' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 's' });
  await wait(260);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'c' });
  win.webContents.sendInputEvent({ type: 'char', keyCode: 'c' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'c' });
  await wait(260);
  const continuousTyping = await run('(function(){var a=window.__app;return {value:a.dom.findInput.value,focused:document.activeElement===a.dom.findInput,matches:a.finder.matches.length,hasHighlight:!!(window.CSS&&CSS.highlights&&CSS.highlights.has("mf-find-active"))};})()');
  rec('continuous typing in find input keeps focus after live search results display', continuousTyping.value === 'sc' && continuousTyping.focused && continuousTyping.matches >= 3 && continuousTyping.hasHighlight, continuousTyping);

  // Chinese IME composition guard: mid-composition input must not steal focus or prematurely search
  const imeFind = await run('(async()=>{var a=window.__app,inp=a.dom.findInput;inp.focus();inp.value="";inp.dispatchEvent(new Event("input",{bubbles:true}));await new Promise(r=>setTimeout(r,150));var runsBefore=a.finder._token;inp.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));inp.value="s";inp.dispatchEvent(new Event("input",{bubbles:true}));await new Promise(r=>setTimeout(r,180));var duringMid=a.finder._token===runsBefore&&a.finder.composing===true;inp.value="shu";inp.dispatchEvent(new Event("input",{bubbles:true}));await new Promise(r=>setTimeout(r,180));var stillMid=a.finder._token===runsBefore&&document.activeElement===inp;inp.value="数据";inp.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"数据"}));await new Promise(r=>setTimeout(r,60));var afterCommit={val:inp.value,focused:document.activeElement===inp,matches:a.finder.matches.length,scrollTop:Math.round(a.dom.scroller.scrollTop)};return {duringMid,stillMid,afterCommit};})()');
  rec('CJK IME composition does not interrupt input or fire mid-pinyin searches', imeFind.duringMid && imeFind.stillMid && imeFind.afterCommit.val === '数据' && imeFind.afterCommit.focused && imeFind.afterCommit.matches >= 1 && imeFind.afterCommit.scrollTop > 200, imeFind);

  // Clicking Next jumps accurately across distant prose, tall code blocks (line 4 -> line 38), and link-bearing tail
  const resJump = await run('(async()=>{var a=window.__app,sRect=a.dom.scroller.getBoundingClientRect();a.dom.scroller.scrollTop=0;a.virt.render(true,true);a.dom.findInput.value="res";a.runFind("res");await new Promise(r=>setTimeout(r,60));var nextBtn=a.dom.findNext;var steps=[];var total=a.finder.matches.length;for(var k=0;k<total;k++){var t=a.finder.activeTarget;var rect=t&&t.range?t.range.getBoundingClientRect():(t&&t.element?t.element.getBoundingClientRect():null);steps.push({pos:a.finder.matchPos,idx:a.finder.matches[a.finder.matchPos].idx,scrollTop:Math.round(a.dom.scroller.scrollTop),inView:!!rect&&rect.top>=sRect.top-4&&rect.bottom<=sRect.bottom+4,focused:document.activeElement===a.dom.findInput});if(k+1<total){nextBtn.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,cancelable:true}));nextBtn.click();await new Promise(r=>setTimeout(r,30));}}var jumpedDown=steps.some(s=>s.scrollTop>1500);var codeMoves=steps.filter(s=>a.blocks[s.idx]&&a.blocks[s.idx].type==="code");var codeScrolledDiff=codeMoves.length>=2&&Math.abs(codeMoves[1].scrollTop-codeMoves[0].scrollTop)>200;var allInView=steps.every(s=>s.inView);var allFocused=steps.every(s=>s.focused);return {total,jumpedDown,codeMovesCount:codeMoves.length,codeScrolledDiff,allInView,allFocused,sample:steps};})()');
  rec('clicking Next jumps accurately across distant prose, tall code blocks and links while keeping focus', resJump.total >= 6 && resJump.jumpedDown && resJump.codeScrolledDiff && resJump.allInView && resJump.allFocused, resJump);

  // Tab from find input jumps directly to replace input when replace bar is open, Shift+Tab returns to find input
  await run('(function(){ var a = window.__app; a.openFind(true); a.dom.findInput.value = "scale"; a.dom.findInput.focus(); a.dom.findInput.dispatchEvent(new Event("input", { bubbles: true })); })()');
  await wait(30);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
  await wait(40);
  const tabToReplace = await run('({ activeId: document.activeElement && document.activeElement.id, matches: window.__app.finder.matches.length })');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: ['shift'] });
  await wait(40);
  const shiftTabToFind = await run('document.activeElement && document.activeElement.id');
  rec('Tab moves focus directly from find input to replace input and Shift+Tab returns to find input',
    tabToReplace.activeId === 'replace-input' && tabToReplace.matches >= 1 && shiftTabToFind === 'find-input',
    { tabToReplace, shiftTabToFind });
  await run('window.__app.closeFind()');

  const src = await run('(async()=>{const a=window.__app;a.setMode("source");const isSrc=a.dom.content.innerHTML.indexOf("mf-source")>=0;a.setMode("live");const isLive=a.dom.content.innerHTML.indexOf("mf-view")>=0;return {isSrc,isLive};})()');
  rec('source/live toggle', src.isSrc && src.isLive, src);

  const wys = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText(["# 标题","","普通文本 加粗这里。","","> 引用文本","","| A | B |","|---|---|","| 单元格 | 内容 |",""].join(nl),"wysiwyg.md",null);var hi=a.blocks.findIndex(b=>b.type==="heading");var hv=a.virt.nodes.get(hi).querySelector(".mf-view");var before={size:getComputedStyle(hv).fontSize,family:getComputedStyle(hv).fontFamily};a.editor.enter(hi);var after={size:getComputedStyle(hv).fontSize,family:getComputedStyle(hv).fontFamily};var rich=hv.contentEditable==="true"&&!a.virt.nodes.get(hi).querySelector(".mf-src");a.editor.selectText(hv,"标题");a.action("h2");var heading=a.serialize().indexOf("## 标题")===0;var pi=a.blocks.findIndex(b=>b.type==="paragraph");var count=a.blocks.length;var pv=a.virt.nodes.get(pi).querySelector(".mf-view");a.editor.enter(pi);a.editor.selectText(pv,"加粗这里");a.action("bold");var noAppend=a.blocks.length===count;var text=a.serialize();var bold=text.indexOf("**加粗这里**")>=0;var qi=a.blocks.findIndex(b=>b.type==="quote");var qv=a.virt.nodes.get(qi).querySelector(".mf-view");a.editor.enter(qi);a.editor.selectText(qv,"引用文本");a.action("bold");var quote=a.serialize().indexOf("> **引用文本**")>=0;var ti=a.blocks.findIndex(b=>b.type==="table");var tv=a.virt.nodes.get(ti).querySelector(".mf-view");a.editor.enter(ti);a.editor.selectText(tv,"单元格");a.action("bold");a.editor.selectText(tv,"内容");document.execCommand("insertText",false,"已修改");var tableText=a.serialize();var table=tableText.indexOf("**单元格**")>=0&&tableText.indexOf("已修改")>=0&&tableText.indexOf("| A | B |")>=0;return {rich,before,after,heading,bold,noAppend,quote,table,text,tableText};})()');
  rec('ordinary blocks edit in place without font/layout switch', wys.rich && wys.before.size === wys.after.size && wys.before.family === wys.after.family, wys);
  rec('heading toolbar transforms selected block without template append', wys.heading && wys.noAppend, wys);
  rec('selection formatting writes back paragraph and quote Markdown', wys.bold && wys.quote, wys);
  rec('table cells edit and format directly with valid table round-trip', wys.table, wys);
  const direct = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText("拖选 文本 内容"+nl,"direct.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"文本");var notEditing=!a.editor.isEditing();a.action("italic");var raw=a.serialize();return {notEditing:notEditing,raw:raw,ok:raw.indexOf("*文本*")>=0&&raw.indexOf("**文本**")<0};})()');
  rec('toolbar acts on a dragged selection before entering edit mode', direct.notEditing && direct.ok, direct);
  const formats = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);var cases=["underline","strike","code","mark","link","image","list","olist","quote","codeblock","table","mathblock","hr"],out={};var oldPrompt=window.prompt;for(var i=0;i<cases.length;i++){var kind=cases[i];window.prompt=function(){return kind==="image"?"https://example.com/a.png":"https://example.com";};await a.openText("普通 选区 文本"+nl,kind+".md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,kind==="table"||kind==="mathblock"?"普通 选区 文本":"选区");a.action(kind);var raw=a.serialize();var ok=true;if(kind==="underline")ok=raw.indexOf("<u>选区</u>")>=0;if(kind==="strike")ok=raw.indexOf("~~选区~~")>=0;if(kind==="code")ok=raw.indexOf("`选区`")>=0;if(kind==="mark")ok=raw.indexOf("==选区==")>=0;if(kind==="link")ok=raw.indexOf("[选区](https://example.com)")>=0;if(kind==="image")ok=raw.indexOf("![选区](https://example.com/a.png)")>=0;if(kind==="list")ok=raw.indexOf("- 普通 选区 文本")>=0;if(kind==="olist")ok=raw.indexOf("1. 普通 选区 文本")>=0;if(kind==="quote")ok=raw.indexOf("> 普通 选区 文本")>=0;if(kind==="codeblock")ok=raw.indexOf("```"+nl+"普通 选区 文本"+nl+"```")>=0;if(kind==="table")ok=raw.indexOf("| 普通 选区 文本 | 列 2 |")>=0;if(kind==="mathblock")ok=raw.indexOf("$$"+nl+"普通 选区 文本"+nl+"$$")>=0;if(kind==="hr")ok=raw.indexOf("普通 选区")>=0&&raw.indexOf("文本")>=0&&raw.indexOf("---")>=0;out[kind]={ok:ok,raw:raw};}window.prompt=oldPrompt;return out;})()');
  rec('every remaining toolbar action uses the current selection', Object.keys(formats).every(k => formats[k].ok), formats);
  const listRoundTrip = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText(["- 父项","  - 子项","- [ ] 待办",""].join(nl),"list.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.enter(0);a.editor.selectText(view,"父项");document.execCommand("insertText",false,"修改项");var raw=a.serialize();return {raw:raw,ok:raw.indexOf("- 修改项")>=0&&raw.indexOf("- 子项")>=0&&raw.indexOf("- [ ] 待办")>=0};})()');
  rec('rich list editing preserves nesting and task markers', listRoundTrip.ok, listRoundTrip);
  const emptyTask = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);async function scenario(editing){await a.openText("- [ ] "+nl,"empty-task.md",null);if(editing)a.editor.enter(0);var box=a.dom.content.querySelector(".mf-task"),calls=[],original=a.applyEdit;a.applyEdit=function(idx,raw){calls.push(raw);return original.call(this,idx,raw);};box.click();await new Promise(r=>setTimeout(r,0));a.applyEdit=original;return {calls:calls,checked:box.checked,raw:a.serialize(),currentChecked:!!(a.dom.content.querySelector(".mf-task")||{}).checked,currentHasTask:!!a.dom.content.querySelector(".mf-task"),blocks:a.blocks.map(function(b){return {type:b.type,raw:MF.blockText(a.li,b)};}),html:a.dom.content.innerHTML};}return {plain:await scenario(false),editing:await scenario(true)};})()');
  rec('clicking an empty task preserves and checks its Markdown source', emptyTask.plain.raw === '- [x] \n' && emptyTask.editing.raw === '- [x] \n' && emptyTask.plain.currentChecked && emptyTask.editing.currentChecked && emptyTask.plain.currentHasTask && emptyTask.editing.currentHasTask, emptyTask);
  const taskList = [];
  for (const editing of [false, true]) {
    await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("- [ ] 第一项"+nl+"  - 子项一"+nl+"  - 子项二"+nl+"- [ ] 第二项"+nl+"- [x] 已完成"+nl,"task-list.md",null);if(' + editing + ')a.editor.enter(0);})()');
    const point = await run('(function(){var r=window.__app.dom.content.querySelectorAll(".mf-task")[1].getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()');
    win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    await wait(150);
    const state = await run('(function(){var a=window.__app,view=a.dom.content.querySelector(".mf-view");return {raw:a.serialize(),text:view?view.textContent:"",items:a.dom.content.querySelectorAll(".mf-li").length,checked:a.dom.content.querySelectorAll(".mf-task")[1].checked};})()');
    taskList.push({ editing, state });
  }
  const expectedTasks = '- [ ] 第一项\n  - 子项一\n  - 子项二\n- [x] 第二项\n- [x] 已完成\n';
  rec('real mouse click preserves every task and its rendered text', taskList.every(x => x.state.raw === expectedTasks && x.state.items === 5 && x.state.checked && ['第一项', '子项一', '子项二', '第二项', '已完成'].every(t => x.state.text.indexOf(t) >= 0)), taskList);
  await run('(async()=>{var a=window.__app;await a.openDemo();var li=a.blocks.findIndex(function(b){return b.type==="list";});if(li>=0)a.virt.scrollToIndex(li,"center");})()');
  const demoTaskPoint = await run('(function(){var r=window.__app.dom.content.querySelector(".mf-task").getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()');
  win.webContents.sendInputEvent({ type: 'mouseDown', x: demoTaskPoint.x, y: demoTaskPoint.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: demoTaskPoint.x, y: demoTaskPoint.y, button: 'left', clickCount: 1 });
  await wait(150);
  const demoTask = await run('(function(){var a=window.__app,task=a.dom.content.querySelector(".mf-task"),view=task&&task.closest(".mf-block").querySelector(".mf-view");return {raw:a.serialize(),expected:a.originalText.replace("- [ ] 待办事项","- [x] 待办事项"),text:view?view.textContent:"",html:view?view.innerHTML:"",hasTask:!!a.dom.content.querySelector(".mf-task"),checked:!!(a.dom.content.querySelector(".mf-task")&&a.dom.content.querySelector(".mf-task").checked)};})()');
  rec('native click on the nested demo list preserves all Markdown and rendered content', demoTask.raw === demoTask.expected && demoTask.checked && ['第一项', '第二项', '嵌套项', '待办事项', '已完成事项'].every(t => demoTask.text.indexOf(t) >= 0), demoTask);
  const preservation = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10),bs=String.fromCharCode(92);await a.openText("[链接](https://example.com) "+bs+"*字面"+bs+"* $x^2$ [^1]"+nl,"preserve.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.enter(0);a.editor.placeCaret(view,false);document.execCommand("insertText",false," 修改");var raw=a.serialize();var before=raw,dirtyBefore=a.dirty;a.editor.enter(0);a.editor.selectText(a.dom.content.querySelector(".mf-view"),"修改");document.execCommand("insertText",false,"取消");a.editor.commit(true);var cancelled=a.serialize()===before&&a.dirty===dirtyBefore;return {raw:raw,cancelled:cancelled,ok:raw.indexOf("[链接](https://example.com)")>=0&&raw.indexOf(bs+"*字面"+bs+"*")>=0&&raw.indexOf("$x^2$")>=0&&raw.indexOf("[^1]")>=0};})()');
  rec('editing preserves links math footnotes and literal markup', preservation.ok, preservation);
  rec('escape cancels rich edits and restores dirty state', preservation.cancelled, preservation);
  const scrollEdit = await run('(async()=>{const a=window.__app;await a.openDemo();var idx=a.blocks.findIndex(b=>b.type==="paragraph");a.editor.enter(idx);var view=a.virt.nodes.get(idx).querySelector(".mf-view");a.editor.placeCaret(view,false);document.execCommand("insertText",false," 保留");a.virt.scrollToIndex(a.blocks.length-1);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));var kept=a.virt.nodes.has(idx);var raw=a.serialize();return {kept:kept,ok:raw.indexOf("保留")>=0};})()');
  rec('scrolling retains the active edited block and its changes', scrollEdit.kept && scrollEdit.ok, scrollEdit);
  const nativeHistory = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText("撤销 文本"+nl,"history.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"文本");a.action("bold");var bold=!!view.querySelector("strong,b");a.undo();var undone=!view.querySelector("strong,b");a.redo();var redone=!!view.querySelector("strong,b");var raw=a.serialize();return {bold:bold,undone:undone,redone:redone,raw:raw};})()');
  rec('undo/redo works during an uncommitted rich edit', nativeHistory.bold && nativeHistory.undone && nativeHistory.redone && nativeHistory.raw.indexOf("**文本**") >= 0, nativeHistory);
  const clickEdit = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText("鼠标 点击 文本"+nl,"click.md",null);var view=a.dom.content.querySelector(".mf-view");var r=view.getBoundingClientRect();var init={bubbles:true,cancelable:true,clientX:r.left+20,clientY:r.top+10};view.dispatchEvent(new MouseEvent("mousedown",init));view.dispatchEvent(new MouseEvent("mouseup",init));view.querySelector("p").dispatchEvent(new MouseEvent("click",init));var rich=a.editor.isEditing()&&view.contentEditable==="true"&&!a.dom.content.querySelector(".mf-src");a.editor.commit(true);return {rich:rich};})()');
  rec('real click event enters in-place editing without a source box', clickEdit.rich, clickEdit);
  const context = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText(["# 标题","","普通 **粗体** *斜体* ~~删除~~ <u>下划线</u> `代码` ==高亮== [链接](https://example.com) $x^2$",""].join(nl),"context.md",null);function caret(node,offset){var r=document.createRange();r.setStart(node,offset);r.collapse(true);var s=getSelection();s.removeAllRanges();s.addRange(r);a.editor.updateContext();}var hv=a.virt.nodes.get(0).querySelector(".mf-view");a.editor.enter(0);var h=hv.querySelector("h1"),heading=true;for(var i=0;i<3;i++){var pos=[0,1,h.firstChild.nodeValue.length][i];caret(h.firstChild,pos);heading=heading&&document.querySelector("[data-act=h1]").classList.contains("active")&&document.getElementById("block-format-label").textContent==="H1"&&getComputedStyle(h,"::before").content.indexOf("H1")>=0;}var pi=a.blocks.findIndex(b=>b.type==="paragraph");var view=a.virt.nodes.get(pi).querySelector(".mf-view");a.editor.enter(pi);var specs=[["strong","bold","**"],["em","italic","*"],["del","strike","~~"],["u","underline","<u>"],["code.mf-code","code","`"],["mark","mark","=="],["a.mf-link","link","["]],checks={},unique={};for(var j=0;j<specs.length;j++){var sp=specs[j],el=view.querySelector(sp[0]),ok=true;for(var k=0;k<3;k++){var p=[0,1,el.firstChild.nodeValue.length][k];caret(el.firstChild,p);var markerId=el.getAttribute("data-mf-inline-id"),markers=Array.from(el.parentElement.querySelectorAll(".mf-delimiter")).filter(function(x){return x.getAttribute("data-mf-for")===markerId;});ok=ok&&document.querySelector("[data-act="+sp[1]+"]").classList.contains("active")&&el.classList.contains("mf-inline-context")&&markers.length>=2&&markers[0].contentEditable==="true"&&markers[0].textContent.indexOf(sp[2])>=0;var uniqueHere=markers.length===(sp[1]==="link"?4:2)&&markers.every(function(m){return m.contentEditable==="true";})&&getComputedStyle(el,"::before").content==="none"&&getComputedStyle(el,"::after").content==="none";unique[sp[1]]=unique[sp[1]]!==false&&uniqueHere;}checks[sp[1]]=ok;}var math=view.querySelector(".katex"),mr=document.createRange();mr.selectNodeContents(math);var ms=getSelection();ms.removeAllRanges();ms.addRange(mr);a.editor.updateContext();var mathId=math.getAttribute("data-mf-inline-id"),mathMarkers=Array.from(math.parentElement.querySelectorAll(".mf-delimiter")).filter(function(x){return x.getAttribute("data-mf-for")===mathId;});var mathActive=document.querySelector("[data-act=mathblock]").classList.contains("active")&&math.classList.contains("mf-inline-context")&&mathMarkers.length===2&&mathMarkers[0].textContent==="$";var mathUnique=mathMarkers.every(function(m){return m.contentEditable==="true";})&&getComputedStyle(math,"::before").content==="none"&&getComputedStyle(math,"::after").content==="none";return {heading:heading,checks:checks,mathActive:mathActive,unique:unique,mathUnique:mathUnique};})()');
  rec('heading context lights toolbar and shows left H1 label at every caret position', context.heading, context);
  rec('inline context shows toolbar state and source delimiters at every caret position', Object.keys(context.checks).every(k => context.checks[k]), context);
  rec('math selection shows source delimiters and active format', context.mathActive, context);
  rec('each inline delimiter appears exactly once and all marker nodes are editable', Object.keys(context.unique).length === 7 && Object.keys(context.unique).every(k => context.unique[k]) && context.mathUnique, { unique: context.unique, mathUnique: context.mathUnique });
  const activeMarkers = await run('(function(){var a=window.__app;var strong=a.dom.content.querySelector("strong");a.editor.enter(a.editor.blockIndexFrom(strong));var r=document.createRange();r.setStart(strong.firstChild,1);r.collapse(true);var s=getSelection();s.removeAllRanges();s.addRange(r);a.editor.updateContext();return Array.from(a.dom.content.querySelectorAll(".mf-delimiter")).map(function(m){var cs=getComputedStyle(m),rect=m.getBoundingClientRect();return {text:m.textContent,display:cs.display,visibility:cs.visibility,opacity:cs.opacity,width:rect.width,height:rect.height,editable:m.contentEditable};});})()');
  rec('active delimiters are visibly rendered as one editable pair', activeMarkers.length === 2 && activeMarkers.every(m => m.text === '**' && m.display !== 'none' && m.visibility === 'visible' && +m.opacity > 0 && m.width > 0 && m.height > 0 && m.editable === 'true'), activeMarkers);
  await wait(150); await shot('17-format-context');
  const dragMarkers = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("普通 **粗体** 文本"+nl,"drag-markers.md",null);a.editor.enter(0);var view=a.dom.content.querySelector(".mf-view"),strong=view.querySelector("strong"),r=document.createRange();r.setStart(strong.firstChild,1);r.collapse(true);var s=getSelection();s.removeAllRanges();s.addRange(r);a.editor.updateContext();var initial=a.dom.content.querySelectorAll(".mf-delimiter").length,created=0,original=a.editor.createInlineMarkers;a.editor.createInlineMarkers=function(owner){created++;return original.call(this,owner);};strong.dispatchEvent(new MouseEvent("mousedown",{button:0,buttons:1,bubbles:true,clientX:20,clientY:20}));var tail=view.querySelector("p").lastChild,stable=true;for(var i=0;i<8;i++){r=document.createRange();r.setStart(strong.firstChild,0);r.setEnd(tail,(i%tail.nodeValue.length)+1);s.removeAllRanges();s.addRange(r);a.editor.updateContext();if(a.dom.content.querySelectorAll(".mf-delimiter").length!==0)stable=false;}var createdBeforeUp=created;document.dispatchEvent(new MouseEvent("mouseup",{button:0,bubbles:true}));a.editor.updateContext();var restored=a.dom.content.querySelectorAll(".mf-delimiter").length;a.editor.createInlineMarkers=original;return {initial:initial,stable:stable,createdDuringDrag:createdBeforeUp,createdOnRelease:created-createdBeforeUp,restored:restored,active:restored===2&&Array.from(a.dom.content.querySelectorAll(".mf-delimiter")).every(function(m){return m.contentEditable==="true";})};})()');
  rec('drag selection suppresses marker churn until mouseup', dragMarkers.initial === 2 && dragMarkers.stable && dragMarkers.createdDuringDrag === 0 && dragMarkers.createdOnRelease === 1 && dragMarkers.restored === 2 && dragMarkers.active, dragMarkers);
  const firstCharacter = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("前缀 **粗体** 后缀"+nl,"first-character.md",null);a.editor.enter(0);var view=a.dom.content.querySelector(".mf-view"),strong=view.querySelector("strong"),p=strong.parentNode,prefix=p.firstChild,s=getSelection(),counts={};function at(name,node,offset){var r=document.createRange();r.setStart(node,offset);r.collapse(true);s.removeAllRanges();s.addRange(r);a.editor.updateContext();counts[name]=a.dom.content.querySelectorAll(".mf-delimiter").length;}at("textStart",strong.firstChild,0);at("parentBeforeStrong",p,Array.prototype.indexOf.call(p.childNodes,strong));at("precedingTextEnd",prefix,prefix.nodeValue.length);return {counts:counts};})()');
  rec('caret immediately before the first formatted character reveals delimiters', Object.keys(firstCharacter.counts).every(k => firstCharacter.counts[k] === 2), firstCharacter);
  const menus = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText("菜单 选区"+nl,"menus.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"选区");document.getElementById("btn-block-format").click();var blockOpen=!document.getElementById("block-menu").classList.contains("hidden");document.querySelector("#block-menu [data-act=h2]").click();var blockApplied=a.serialize().indexOf("## 菜单 选区")===0&&document.getElementById("block-menu").classList.contains("hidden");a.setTheme("light");document.getElementById("btn-theme").click();var themeOpen=!document.getElementById("theme-menu").classList.contains("hidden")&&document.querySelectorAll("#theme-grid [data-theme-value]").length===9;document.querySelector("#theme-grid [data-theme-value=dark]").click();var direct=a.settings.theme==="dark"&&document.documentElement.getAttribute("data-theme")==="dark"&&document.getElementById("theme-current").textContent==="深色"&&document.getElementById("theme-menu").classList.contains("hidden");a.setTheme("light");return {blockOpen:blockOpen,blockApplied:blockApplied,themeOpen:themeOpen,direct:direct};})()');
  rec('format menu preserves selection and applies the chosen block format', menus.blockOpen && menus.blockApplied, menus);
  rec('theme picker opens all themes and selects directly without cycling', menus.themeOpen && menus.direct, menus);
  await run('document.getElementById("btn-theme").click()'); await wait(150); await shot('18-theme-menu'); await run('window.__app.closeMenus()');
  const menuEscape = await run('(async()=>{const a=window.__app;await a.openText("菜单 Escape 保留"+String.fromCharCode(10),"menu-escape.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.enter(0);a.editor.placeCaret(view,false);document.execCommand("insertText",false," 内容");document.getElementById("btn-theme").click();view.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));var ok=!a.openMenu&&a.editor.isEditing()&&view.textContent.indexOf("内容")>=0;a.editor.commit(true);return {ok:ok};})()');
  rec('escape closes only the open menu without cancelling the edit', menuEscape.ok, menuEscape);
  const editableInline = await run('(async()=>{const a=window.__app;await a.openText("普通 **粗体** [链接](https://old.example.com)"+String.fromCharCode(10),"editable-inline.md",null);var view=a.dom.content.querySelector(".mf-view");var strong=view.querySelector("strong");a.editor.enter(0);var r=document.createRange();r.setStart(strong.firstChild,1);r.collapse(true);var s=getSelection();s.removeAllRanges();s.addRange(r);a.editor.updateContext();var id=strong.getAttribute("data-mf-inline-id"),open=Array.from(view.querySelectorAll(".mf-delimiter-open")).find(function(x){return x.getAttribute("data-mf-for")===id;}),close=Array.from(view.querySelectorAll(".mf-delimiter-close")).find(function(x){return x.getAttribute("data-mf-for")===id;});if(!open||!close)return {stage:"strong-markers",id:id,html:view.innerHTML,ok:false};open.textContent="__";close.textContent="__";open.dispatchEvent(new InputEvent("input",{bubbles:true}));var link=view.querySelector("a.mf-link");a.editor.selectText(view,"链接");a.editor.updateContext();var linkId=link.getAttribute("data-mf-inline-id"),url=Array.from(view.querySelectorAll(".mf-delimiter-url")).find(function(x){return x.getAttribute("data-mf-for")===linkId;});var editable=!!url&&url.contentEditable==="true";if(!url)return {stage:"link-url-marker",id:linkId,html:view.innerHTML,ok:false};url.textContent="https://new.example.com/path";url.dispatchEvent(new InputEvent("input",{bubbles:true}));var ur=document.createRange();ur.selectNodeContents(url);s.removeAllRanges();s.addRange(ur);a.editor.updateContext();var copyable=getSelection().toString()==="https://new.example.com/path";var raw=a.serialize();return {editable:editable,copyable:copyable,raw:raw,ok:raw.indexOf("__粗体__")>=0&&raw.indexOf("[链接](https://new.example.com/path)")>=0};})()');
  rec('inline delimiters and link URL are editable and copyable', editableInline.editable && editableInline.copyable && editableInline.ok, editableInline);
  const ctrlOpen = await run('(function(){var a=window.__app;var old=PF.openExternal,opened="";PF.openExternal=function(u){opened=u;return Promise.resolve(true);};var link=a.dom.content.querySelector("a.mf-link");link.dispatchEvent(new MouseEvent("click",{ctrlKey:true,bubbles:true,cancelable:true}));PF.openExternal=old;return {opened:opened};})()');
  rec('ctrl+click opens the newly edited URL externally', ctrlOpen.opened === 'https://new.example.com/path', ctrlOpen);
  const toolbarLink = await run('(async()=>{const a=window.__app;await a.openText("[链接](https://old.example.com)"+String.fromCharCode(10),"toolbar-link.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"链接");a.editor.updateContext();var oldPrompt=window.prompt,initial="";window.prompt=function(message,value){initial=value;return "https://toolbar.example.com";};a.action("link");window.prompt=oldPrompt;var raw=a.serialize();return {initial:initial,raw:raw};})()');
  rec('link toolbar edits the current URL instead of nesting a new link', toolbarLink.initial === 'https://old.example.com' && toolbarLink.raw.indexOf('[链接](https://toolbar.example.com)') >= 0, toolbarLink);
  const editableQuote = await run('(async()=>{const a=window.__app;await a.openText("> 引用文本"+String.fromCharCode(10),"editable-quote.md",null);a.editor.enter(0);var view=a.dom.content.querySelector(".mf-view"),marker=view.querySelector(".mf-quote-marker");var editable=!!marker&&marker.contentEditable==="true";marker.textContent="> > ";marker.dispatchEvent(new InputEvent("input",{bubbles:true}));var nested=a.serialize().indexOf("> > 引用文本")===0;await a.openText("> 引用文本"+String.fromCharCode(10),"editable-quote-2.md",null);a.editor.enter(0);view=a.dom.content.querySelector(".mf-view");marker=view.querySelector(".mf-quote-marker");marker.textContent="";marker.dispatchEvent(new InputEvent("input",{bubbles:true}));var unquoted=a.serialize()==="引用文本"+String.fromCharCode(10);return {editable:editable,nested:nested,unquoted:unquoted};})()');
  rec('quote delimiters can change nesting or remove quoting', editableQuote.editable && editableQuote.nested && editableQuote.unquoted, editableQuote);
  const commitBoundaries = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText("初始"+nl,"before.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.enter(0);a.editor.placeCaret(view,false);document.execCommand("insertText",false," 当前");var html=a.buildExportHtml();var exported=html.indexOf("初始 当前")>=0;view=a.dom.content.querySelector(".mf-view");a.editor.enter(0);a.editor.placeCaret(view,false);document.execCommand("insertText",false," 不混入新文档");await a.openText("新文档"+nl,"after.md",null);var clean=a.serialize()==="新文档"+nl;return {exported:exported,clean:clean};})()');
  rec('export commits current edits and opening a document cannot contaminate it', commitBoundaries.exported && commitBoundaries.clean, commitBoundaries);
  const multiLinePasteEnter = await run('(' + (async () => {
    const a = window.__app, nl = '\n';
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const line1 = ':: 1. 移除四个目录下所有文件上 Everyone 的"拒绝"规则（保留其余 ACL）';
    const line2 = 'for /d %d in ("%TEMP%\\dsh-ops-*") do icacls "%d" /remove:d "Everyone" /t /c /q';
    async function trial(place) {
      await a.openText('前文' + nl + nl + 'X' + nl + nl + '后文' + nl, 'paste-enter.md', null);
      a.editor.enter(2);
      const getView = () => a.virt.nodes.get(2).querySelector('.mf-view');
      let view = getView();
      const sel = getSelection();
      let r = document.createRange(); r.selectNodeContents(view.querySelector('p')); sel.removeAllRanges(); sel.addRange(r);
      document.execCommand('delete');
      const dt = new DataTransfer(); dt.setData('text/plain', line1 + nl + line2);
      view.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(30);
      view = getView();
      const ps = view.querySelectorAll('p');
      if (place !== 'end') {
        const t = ps[0].firstChild; r = document.createRange();
        r.setStart(t, place === 'end1' ? t.nodeValue.length : 6); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
      }
      view.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await sleep(60);
      document.execCommand('insertText', false, '新行');
      a.editor.commit(false);
      await sleep(30);
      return { siblings: ps.length, md: a.serialize() };
    }
    const end = await trial('end'), end1 = await trial('end1'), mid = await trial('mid');
    const has = (md, s) => md.indexOf(s) >= 0;
    const order = (md, xs) => xs.every((x, i) => i === 0 || md.indexOf(xs[i - 1]) < md.indexOf(x));
    const keepsAll = (md) => has(md, '前文') && has(md, '后文') && has(md, '移除四个目录下所有文件上 Everyone') && has(md, 'icacls');
    return {
      end: end, end1: end1, mid: mid,
      ok: [end, end1, mid].every(t => t.siblings === 2 && keepsAll(t.md)) &&
        order(end.md, ['前文', 'Everyone 的', 'icacls', '新行', '后文']) &&
        order(end1.md, ['前文', 'Everyone 的', '新行', 'icacls', '后文']) && !has(end1.md, '新行for') &&
        has(mid.md, '新行移除四个目录') && order(mid.md, [':: 1.', '新行移除', 'icacls', '后文'])
    };
  }) + ')()');
  rec('Enter after a multi-line plain paste never drops sibling lines', multiLinePasteEnter.ok, multiLinePasteEnter);
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'markflow-export-test-'));
  const oldSaveDialog = dialog.showSaveDialog;
  dialog.showSaveDialog = async (parent, opts) => ({ canceled: false, filePath: path.join(exportDir, path.basename(opts.defaultPath || 'export.out')) });
  const exports = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("# 导出测试"+nl+nl+"行内公式 $x^2$ 与 **粗体**。"+nl,"export.md",null);return {html:await a.exportHtml(),pdf:await a.exportPdf()};})()');
  dialog.showSaveDialog = oldSaveDialog;
  const exportToast = await run('window.__app.dom.toast.textContent');
  const exportedHtml = fs.existsSync(path.join(exportDir, 'export.html')) ? fs.readFileSync(path.join(exportDir, 'export.html'), 'utf8') : '';
  const exportedPdf = fs.existsSync(path.join(exportDir, 'export.pdf')) ? fs.readFileSync(path.join(exportDir, 'export.pdf')) : Buffer.alloc(0);
  rec('HTML export preserves the active theme and embeds KaTeX offline', exports.html && exportedHtml.indexOf('data:font/woff2;base64,') >= 0 && exportedHtml.indexOf('cdn.jsdelivr.net') < 0 && exportedHtml.indexOf('--bg:#ffffff') >= 0, { result: exports, toast: exportToast, bytes: exportedHtml.length });
  rec('PDF export renders a real document through the print pipeline', exports.pdf && exportedPdf.length > 1000 && exportedPdf.subarray(0, 4).toString() === '%PDF', { result: exports, bytes: exportedPdf.length });
  try { fs.rmSync(exportDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}

  await run('window.__app.openDemo()'); await wait(200);
  await run('(function(){var a=window.__app;var idx=a.blocks.findIndex(b=>b.type==="paragraph");a.virt.scrollToIndex(idx,"center");a.editor.enter(idx);return idx;})()');
  await wait(250); await shot('06-editing');
  await run('window.__app.editor.commit(false)');
  await run('window.__app.toggleOutline()'); await wait(250); await shot('07-outline');
  await run('window.__app.toggleOutline()');
  await run('window.__app.setMode("source")'); await wait(250); await shot('08-source');
  await run('window.__app.setMode("live")');
  const quoteStyle = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);await a.openText(["# 引用样式","","> 外层引用保留适当的左右留白，让长文阅读更轻松。","","> > 内层引用使用更紧凑的间距和轻微层级差异。",""].join(nl),"quotes.md",null);var q=a.dom.content.querySelector(".mf-quote"),cs=getComputedStyle(q),base=getComputedStyle(q.closest(".mf-view"));return {marginLeft:cs.marginLeft,leftWidth:cs.borderLeftWidth,topWidth:cs.borderTopWidth,rightWidth:cs.borderRightWidth,bottomWidth:cs.borderBottomWidth,padLeft:cs.paddingLeft,padRight:cs.paddingRight,image:cs.backgroundImage,background:cs.backgroundColor,radius:cs.borderRadius,color:cs.color,baseColor:base.color,font:cs.fontFamily,baseFont:base.fontFamily,weight:cs.fontWeight,baseWeight:base.fontWeight,style:cs.fontStyle,baseStyle:base.fontStyle,nested:!!q.querySelector(".mf-quote")};})()');
  rec('quotes use only a subtle indented left rule and inherit body typography', parseFloat(quoteStyle.marginLeft) > 0 && parseFloat(quoteStyle.leftWidth) > 0 && quoteStyle.topWidth === '0px' && quoteStyle.rightWidth === '0px' && quoteStyle.bottomWidth === '0px' && parseFloat(quoteStyle.padLeft) > 0 && quoteStyle.padRight === '0px' && quoteStyle.image === 'none' && quoteStyle.background === 'rgba(0, 0, 0, 0)' && quoteStyle.radius === '0px' && quoteStyle.color === quoteStyle.baseColor && quoteStyle.font === quoteStyle.baseFont && quoteStyle.weight === quoteStyle.baseWeight && quoteStyle.style === quoteStyle.baseStyle && quoteStyle.nested, quoteStyle);
  await wait(150); await shot('19-quotes');
  const gfm = await run('(async()=>{const a=window.__app;await a.openDemo();const ti=a.blocks.findIndex(b=>b.type==="table");a.settings.tables=false;a.settings.tasks=false;a.virt.setDocument(a.li,a.blocks);a.virt.scrollToIndex(ti,"center");await new Promise(r=>setTimeout(r,250));const off=a.dom.content.innerHTML.indexOf("<table")<0 && a.dom.content.innerHTML.indexOf("mf-task")<0;a.settings.tables=true;a.settings.tasks=true;a.virt.setDocument(a.li,a.blocks);a.virt.scrollToIndex(ti,"center");await new Promise(r=>setTimeout(r,250));const on=a.dom.content.innerHTML.indexOf("<table")>=0;return {off,on,ti};})()');
  rec('individual table/task toggles work', gfm.off && gfm.on, gfm);
  await run('(function(){var a=window.__app;a.settings.tables=false;a.settings.tasks=false;a.virt.setDocument(a.li,a.blocks);var ti=a.blocks.findIndex(b=>b.type==="table");a.virt.scrollToIndex(ti,"center");return 1;})()'); await wait(250); await shot('10-gfm-off');
  await run('(function(){var a=window.__app;a.settings.tables=true;a.settings.tasks=true;a.virt.setDocument(a.li,a.blocks);return 1;})()');
  const settingsUI = await run('(' + (() => {
    const app = window.__app, layer = app.dom.settings;
    const dialog = layer.querySelector('.settings-card');
    const opener = document.getElementById('btn-settings');
    const tab = name => document.getElementById('settings-tab-' + name);
    const selected = name => tab(name).getAttribute('aria-selected') === 'true' &&
      Array.from(layer.querySelectorAll('[role="tabpanel"]:not([hidden])')).map(el => el.id).join() === 'settings-' + name;
    const press = (target, key, modifiers = {}) => target.dispatchEvent(new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true, ...modifiers
    }));
    const radio = mode => layer.querySelector('[data-click-mode="' + mode + '"] input');
    const headerClose = layer.querySelector('.settings-head [data-act="settingsClose"]');
    const done = layer.querySelector('.settings-foot [data-act="settingsClose"]');
    opener.focus();
    opener.click();
    const structure = layer.parentElement === document.body && dialog.getAttribute('role') === 'dialog' &&
      dialog.getAttribute('aria-modal') === 'true' && dialog.getAttribute('aria-labelledby') === 'settings-title' &&
      !layer.querySelector('select, [data-act="help"]') && !document.getElementById('set-theme') &&
      !document.getElementById('set-click') && !document.getElementById('theme-optgroup-typora');
    const editing = selected('editing') && document.activeElement === tab('editing') && radio('single').checked;
    radio('double').closest('label').click();
    const double = radio('double').checked && !radio('single').checked && app.settings.clickMode === 'double' &&
      JSON.parse(localStorage.getItem('markflow.settings')).clickMode === 'double';
    radio('single').closest('label').click();
    const single = radio('single').checked && !radio('double').checked && app.settings.clickMode === 'single' &&
      JSON.parse(localStorage.getItem('markflow.settings')).clickMode === 'single';
    tab('reading').click();
    const reading = selected('reading') && document.activeElement === tab('reading');
    press(tab('reading'), 'ArrowDown');
    const markdown = selected('markdown') && document.activeElement === tab('markdown');
    done.focus();
    press(done, 'Tab');
    const forwardWrap = document.activeElement === headerClose;
    press(headerClose, 'Tab', { shiftKey: true });
    const backwardWrap = document.activeElement === done;
    opener.focus();
    const trapped = layer.contains(document.activeElement);
    press(document.activeElement, 'Escape');
    const escape = layer.classList.contains('hidden') && document.activeElement === opener;
    opener.click();
    layer.click();
    const backdrop = layer.classList.contains('hidden') && document.activeElement === opener;
    opener.click();
    done.click();
    const completed = layer.classList.contains('hidden') && document.activeElement === opener;
    opener.click();
    headerClose.click();
    const closeButton = layer.classList.contains('hidden') && document.activeElement === opener;
    opener.click();
    tab('editing').click();
    return { structure, editing, double, single, reading, markdown, forwardWrap, backwardWrap, trapped, escape, backdrop, completed, closeButton };
  }).toString() + ')()');
  rec('settings dialog switches tabs, persists editing choices and keeps or restores focus',
    Object.values(settingsUI).every(Boolean), settingsUI);
  await wait(250); await shot('11-settings');
  await run('document.getElementById("settings-tab-markdown").click()');
  await wait(150); await shot('11-settings-markdown');
  const extBoxes = await run('["set-tables","set-tasks","set-strike","set-autolink","set-mark","set-footnotes","set-math","set-frontmatter","set-html"].every(function(id){return !!document.getElementById(id);})');
  rec('settings exposes all extension toggles', extBoxes);
  const optionLogic = await run('(function(){var a=window.__app;a.action("extGFM");var gfm=document.querySelector("[data-act=extGFM]").classList.contains("active");var tables=document.getElementById("set-tables");tables.checked=false;tables.dispatchEvent(new Event("change",{bubbles:true}));var custom=!document.querySelector(".settings-presets .active");var html=document.getElementById("set-html");html.checked=false;html.dispatchEvent(new Event("change",{bubbles:true}));var sanitizeDisabled=document.getElementById("set-sanitize").disabled;var htmlOffCustom=!document.querySelector(".settings-presets .active");a.action("extAll");var restored=document.querySelector("[data-act=extAll]").classList.contains("active")&&!document.getElementById("set-sanitize").disabled&&document.getElementById("set-html").checked;return {gfm:gfm,custom:custom,sanitizeDisabled:sanitizeDisabled,htmlOffCustom:htmlOffCustom,restored:restored};})()');
  rec('extension presets and sanitize dependency stay in sync', optionLogic.gfm && optionLogic.custom && optionLogic.sanitizeDisabled && optionLogic.htmlOffCustom && optionLogic.restored, optionLogic);
  await run('window.__app.toggleSettings()');
  await checkGfmEditing();
  const panels = await run('(function(){var a=window.__app;a.openFind();var find=a.dom.settings.classList.contains("hidden")&&!a.dom.findbar.classList.contains("hidden")&&document.getElementById("btn-find").getAttribute("aria-pressed")==="true";a.toggleSettings();var settings=a.dom.findbar.classList.contains("hidden")&&!a.dom.settings.classList.contains("hidden")&&document.getElementById("btn-settings").getAttribute("aria-pressed")==="true";a.closeSettings();return {find:find,settings:settings};})()');
  rec('find/settings panels and pressed states stay consistent', panels.find && panels.settings, panels);
  const settingsShortcuts = await run('(' + (() => {
    const app = window.__app;
    const actions = [], dispatch = app.dispatch;
    const shortcut = (key, code, shiftKey) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key, code, ctrlKey: true, shiftKey, bubbles: true, cancelable: true
    }));
    app.toggleSettings();
    try {
      app.dispatch = function (action) {
        actions.push(action);
        if (action === 'find') return dispatch.apply(this, arguments);
      };
      shortcut('t', 'KeyT', false);
      shortcut('s', 'KeyS', false);
      const shortcutsPreserved = actions.join(',') === 'table,save' && app.isSettingsOpen();
      shortcut('f', 'KeyF', false);
      const find = !app.isSettingsOpen() && !app.dom.findbar.classList.contains('hidden');
      shortcut('L', 'KeyL', true);
      const theme = app.openMenu === 'theme-menu' && app.dom.findbar.classList.contains('hidden');
      app.toggleSettings();
      const settings = !app.openMenu && app.isSettingsOpen();
      app.openHelp();
      const help = !app.isSettingsOpen() && !app.dom.helpModal.classList.contains('hidden');
      return { shortcutsPreserved, find, theme, settings, help };
    } finally {
      delete app.dispatch;
      app.closeHelp();
      app.closeMenus();
      app.closeSettings();
      if (!app.dom.findbar.classList.contains('hidden')) app.closeFind();
    }
  }).toString() + ')()');
  rec('settings preserves app shortcuts and can switch to Find, theme and Help',
    Object.values(settingsShortcuts).every(Boolean), settingsShortcuts);
  for (const th of ['paper', 'terminal', 'newsprint', 'pastel', 'nord', 'ink']) {
    await run('window.__app.setTheme("' + th + '")'); await wait(250); await shot('theme-' + th);
  }
  await run('window.__app.setTheme("light")');
  const tlist = await run('Object.keys(window.__app.typoraThemes||{})');
  rec('typora themes loaded', tlist.length >= 5, tlist);
  const nightVars = await run('(function(){window.__app.setTheme("typora:night");var cs=getComputedStyle(document.documentElement);return {bg:cs.getPropertyValue("--bg").trim(),tok:cs.getPropertyValue("--tok-k").trim()};})()');
  rec('typora theme compiles to native vars', nightVars.bg === '#363B40' && nightVars.tok === '#C88FD0', nightVars);
  const themePicker = await run('(' + (() => {
    const app = window.__app;
    const trigger = app.dom.btnTheme, menu = document.getElementById('theme-menu');
    const item = value => Array.from(menu.querySelectorAll('[data-theme-value]')).find(el => el.dataset.themeValue === value);
    const press = key => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const label = option => option.querySelector('.theme-name').textContent;
    trigger.focus();
    trigger.click();
    const night = item('typora:night'), light = item('light');
    const focus = document.activeElement === night && night.getAttribute('role') === 'menuitemradio' &&
      night.getAttribute('aria-checked') === 'true' && trigger.getAttribute('aria-expanded') === 'true';
    const imported = ['GitHub', 'Newsprint', 'Night', 'Pixyll', 'Whitey'].every(name =>
      label(item('typora:' + name.toLowerCase())) === name);
    const naming = imported && document.getElementById('theme-current').textContent === 'Night' &&
      trigger.title.includes('Night') && app.themeName('typora:custom') === 'Custom';
    const preview = getComputedStyle(light.querySelector('.theme-swatch')).backgroundColor === 'rgb(255, 255, 255)' &&
      getComputedStyle(night.querySelector('.theme-swatch')).backgroundColor === 'rgb(54, 59, 64)';
    const bounds = menu.getBoundingClientRect();
    const positioned = menu.parentElement === document.body && getComputedStyle(menu).position === 'fixed' &&
      bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth + 1 &&
      bounds.top >= 0 && bounds.bottom <= innerHeight + 1;
    press('Home');
    const home = document.activeElement === light;
    press('ArrowDown');
    const next = document.activeElement === item('dark');
    press('Escape');
    const returned = document.activeElement === trigger && menu.classList.contains('hidden') &&
      trigger.getAttribute('aria-expanded') === 'false';
    return { focus, naming, preview, positioned, home, next, returned };
  }).toString() + ')()');
  rec('theme menu focuses the current theme and shows accurate named swatches and keyboard navigation',
    Object.values(themePicker).every(Boolean), themePicker);
  await wait(350); await shot('12-typora-night');
  await run('window.__app.setTheme("typora:github")'); await wait(350); await shot('13-typora-github');
  const reset = await run('(function(){var a=window.__app;a.action("settingsReset");return {theme:document.documentElement.getAttribute("data-theme"),inline:document.documentElement.style.getPropertyValue("--bg"),tables:a.settings.tables,font:a.settings.fontSize};})()');
  rec('settings reset clears imported theme and restores defaults', reset.theme === 'light' && !reset.inline && reset.tables && reset.font === 16, reset);
  const resetControls = await run('(' + (() => {
    const app = window.__app, layer = app.dom.settings;
    const byId = id => document.getElementById(id);
    const select = name => byId('settings-tab-' + name).click();
    const radio = mode => layer.querySelector('[data-click-mode="' + mode + '"] input');
    const range = (id, value) => {
      const input = byId(id);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    app.toggleSettings();
    try {
      select('editing');
      radio('double').click();
      byId('set-autosave').click();
      select('reading');
      range('set-font', '32');
      range('set-width', '1400');
      byId('set-focus').click();
      byId('set-typewriter').click();
      byId('set-toolbar').click();
      select('markdown');
      byId('set-html').click();
      const changed = app.settings.autoSave && app.settings.clickMode === 'double' &&
        !app.settings.showToolbar && byId('set-sanitize').disabled &&
        byId('fs-val').textContent === '32px' && byId('lw-val').textContent === '1400px';
      const resetButton = layer.querySelector('[data-act="settingsReset"]');
      resetButton.focus();
      resetButton.click();
      const stored = JSON.parse(localStorage.getItem('markflow.settings'));
      const css = getComputedStyle(document.documentElement);
      const restored = radio('single').checked && !byId('set-autosave').checked && !byId('set-focus').checked &&
        !byId('set-typewriter').checked && byId('set-toolbar').checked && !app.dom.toolbar.classList.contains('hidden') &&
        byId('set-html').checked && byId('set-sanitize').checked && !byId('set-sanitize').disabled &&
        layer.querySelector('[data-act="extAll"]').classList.contains('active') &&
        css.getPropertyValue('--font-size').trim() === '16px' && css.getPropertyValue('--line-width').trim() === '860px' &&
        byId('fs-val').textContent === '16px' && byId('lw-val').textContent === '860px';
      const persisted = stored.clickMode === 'single' && !stored.autoSave && stored.showToolbar && stored.html &&
        stored.fontSize === 16 && stored.lineWidth === 860;
      const pageAndFocus = app.isSettingsOpen() && byId('settings-tab-markdown').getAttribute('aria-selected') === 'true' &&
        document.activeElement === resetButton;
      return { changed, restored, persisted, pageAndFocus, autosaveCleared: app._autoSaveT == null && !app._autoSavePending };
    } finally {
      app.closeSettings();
    }
  }).toString() + ')()');
  rec('restoring defaults updates live controls, layout, storage and the autosave schedule',
    Object.values(resetControls).every(Boolean), resetControls);
  const mmd = await run('(async()=>{const a=window.__app;var nl=String.fromCharCode(10);var bt=String.fromCharCode(96);var md=["# 图","",bt+bt+bt+"mermaid","graph TD;A[开始]-->B[结束];",bt+bt+bt,""].join(nl);await a.openText(md,"m.md",null);await new Promise(r=>setTimeout(r,1200));return {svg:a.dom.content.innerHTML.indexOf("<svg")>=0};})()');
  rec('mermaid renders to svg', mmd.svg, mmd);
  await wait(200); await shot('14-mermaid');
  const mermaidDrafts = await run('(' + (async () => {
    const a = window.__app, editor = a.editor, mermaid = window.mermaid;
    const render = mermaid.render, pending = new Map();
    const docId = a._docId;
    mermaid.render = (id, body) => id.startsWith('mmd-live-')
      ? new Promise(resolve => pending.set(body, () => resolve({ svg: '<span>' + body + '</span>' })))
      : render.call(mermaid, id, body);
    const idx = a.blocks.findIndex(b => b.lang === 'mermaid');
    const update = async (body) => {
      const area = a.virt.nodes.get(idx).querySelector('.mf-code-area');
      area.value = body;
      area.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 250));
    };
    const settle = async (body) => {
      if (!pending.has(body)) return false;
      pending.get(body)();
      await Promise.resolve();
      return true;
    };
    try {
      editor.enter(idx);
      const el = a.virt.nodes.get(idx);
      await update('first');
      await update('second');
      const box = el.querySelector('.mf-mermaid');
      const secondResolved = await settle('second');
      const secondPainted = box.textContent === 'second';
      const firstResolved = await settle('first');
      const latest = secondResolved && secondPainted && firstResolved && box.textContent === 'second';
      await update('old document');
      a._docId++;
      const docResolved = await settle('old document');
      const documentGuard = docResolved && box.textContent === 'second';
      a._docId = docId;
      await update('old block');
      // Simulate a model-side identity change, bypassing the protected UI view.
      const block = a.doc.getBlock(idx), blockId = block.id;
      block.id = -1;
      const blockResolved = await settle('old block');
      const blockGuard = blockResolved && box.textContent === 'second';
      block.id = blockId;
      await update('old language');
      const lang = el.querySelector('.mf-lang-input');
      lang.value = 'text';
      lang.dispatchEvent(new Event('input', { bubbles: true }));
      const languageResolved = await settle('old language');
      const languageGuard = languageResolved && box.textContent === 'second';
      lang.value = 'mermaid';
      await update('old session');
      editor.commit(true);
      editor.enter(idx);
      const sessionResolved = await settle('old session');
      const sessionGuard = sessionResolved && box.textContent === 'second';
      return { latest, documentGuard, blockGuard, languageGuard, sessionGuard };
    } finally {
      a._docId = docId;
      editor.commit(true);
      mermaid.render = render;
    }
  }).toString() + ')()');
  rec('live Mermaid previews reject older requests, documents, blocks, languages and edit sessions',
    Object.values(mermaidDrafts).every(Boolean), mermaidDrafts);
  const srcTok = await run('(function(){var a=window.__app;a.setMode("source");var has=a.dom.content.innerHTML.indexOf("cm-s-typora-default")>=0 && a.dom.content.innerHTML.indexOf("cm-header")>=0;a.setMode("live");return has;})()');
  rec('source mode uses CodeMirror tokens', srcTok);
  const nb = await run('(async()=>{var a=window.__app;await a.action("new");return {name:a.fileName,blocks:a.blocks.length,dirty:a.dirty,editing:a.editor.isEditing()};})()');
  rec('new file resets document', nb.name === '未命名.md' && !nb.dirty && nb.editing, nb);
  const wz = await run('(function(){var a=window.__app;var before=a.settings.fontSize;document.getElementById("scroller").dispatchEvent(new WheelEvent("wheel",{ctrlKey:true,deltaY:-120,bubbles:true,cancelable:true}));return {before:before,after:a.settings.fontSize};})()');
  rec('ctrl+wheel zooms text', wz.after === wz.before + 1, wz);
  const kb = await run('(async()=>{var a=window.__app;await a.openDemo();var idx=a.blocks.findIndex(b=>b.type==="paragraph");a.virt.scrollToIndex(idx,"center");a.editor.enter(idx);var view=a.virt.nodes.get(idx).querySelector(".mf-view");a.editor.selectText(view,"Markdown");document.dispatchEvent(new KeyboardEvent("keydown",{key:"b",code:"KeyB",ctrlKey:true,bubbles:true,cancelable:true}));var has=!!view.querySelector("strong,b");var raw=a.serialize();return {has:has,serialized:raw.indexOf("**Markdown**")>=0};})()');
  rec('ctrl+B formats the rendered selection', kb.has && kb.serialized, kb);
  const imageShortcut = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10),oldPrompt=window.prompt;await a.openText("图片 选区"+nl,"shortcut.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"选区");window.prompt=function(){return "https://example.com/a.png";};document.dispatchEvent(new KeyboardEvent("keydown",{key:"I",code:"KeyI",ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}));window.prompt=oldPrompt;var html=view.innerHTML,toast=a.dom.toast.textContent,raw=a.serialize();return {raw:raw,html:html,toast:toast,ok:raw.indexOf("![选区](https://example.com/a.png)")>=0&&raw.indexOf("*选区*")<0};})()');
  rec('ctrl+shift+I inserts an image instead of applying italic', imageShortcut.ok, imageShortcut);
  const tb = await run('(async()=>{var a=window.__app;await a.action("new");document.dispatchEvent(new KeyboardEvent("keydown",{key:"t",code:"KeyT",ctrlKey:true,bubbles:true,cancelable:true}));a.serialize();return {table:a.blocks.some(b=>b.type==="table")};})()');
  rec('ctrl+T inserts table', tb.table, tb);
  const tips = await run('(function(){var acts=["bold","italic","underline","strike","code","link","h1","h6","list","olist","quote","table","codeblock","mathblock","mark","image"];var bad=acts.filter(function(a){var b=document.querySelector("[data-act="+a+"]");return !b||!/[（(](Ctrl|Alt)/.test(b.getAttribute("title")||"");});return {bad:bad};})()');
  rec('format buttons show name+shortcut tooltips', tips.bad.length === 0, tips);
  await run('(async()=>{var a=window.__app;a.serialize();a.undo();await a.openDemo();})()');
  win.setSize(720, 640); await wait(350);
  const compact = await run('(' + (() => {
    const app = window.__app;
    const buttons = Array.from(document.querySelectorAll('#toolbar [data-act]'));
    const inside = buttons.every(button => {
      const rect = button.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth + 1;
    });
    const boxes = Array.from(app.virt.nodes.entries())
      .filter(([index]) => app.blocks[index].type !== 'blank').sort(([a], [b]) => a - b);
    const overlaps = [];
    for (let i = 1; i < boxes.length; i++) {
      const previous = boxes[i - 1][1].getBoundingClientRect(), current = boxes[i][1].getBoundingClientRect();
      if (current.top < previous.bottom - 1) {
        overlaps.push({ from: boxes[i - 1][0], to: boxes[i][0], fromType: app.blocks[boxes[i - 1][0]].type,
          toType: app.blocks[boxes[i][0]].type, previousBottom: previous.bottom, currentTop: current.top,
          fromHeight: previous.height, toHeight: current.height });
      }
    }
    app.toggleSettings();
    document.getElementById('settings-tab-markdown').click();
    const card = app.dom.settings.querySelector('.settings-card'), body = card.querySelector('.settings-body');
    const rect = card.getBoundingClientRect().toJSON(), footer = card.querySelector('.settings-foot').getBoundingClientRect();
    const panel = rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 &&
      rect.right <= innerWidth && rect.bottom <= innerHeight && footer.bottom <= rect.bottom;
    const overflow = document.documentElement.scrollWidth > innerWidth || card.scrollWidth > card.clientWidth ||
      body.scrollWidth > body.clientWidth;
    return { width: innerWidth, height: innerHeight, inside, panel, overflow, rect, overlaps };
  }).toString() + ')()');
  rec('compact window keeps every toolbar action and settings accessible',
    win.getSize().join('x') === '720x640' && compact.inside && compact.panel && !compact.overflow, compact);
  rec('resized content re-measures without overlapping blocks', compact.overlaps.length === 0, compact);
  await wait(150); await shot('16-compact-settings');
  await run('window.__app.closeSettings()');
  await shot('16-compact');
  win.setSize(620, 500);
  for (let i = 0; i < 60; i++) {
    await wait(30);
    if (await run("innerWidth <= 640 && document.querySelector('.settings-tabs').getAttribute('aria-orientation') === 'horizontal'")) break;
  }
  const narrowSettings = await run('(' + (() => {
    const app = window.__app, opener = app.dom.btnSettings, layer = app.dom.settings;
    const tab = name => document.getElementById('settings-tab-' + name);
    const press = (key, modifiers = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true, ...modifiers
    }));
    const menu = document.getElementById('theme-menu');
    opener.focus();
    opener.click();
    try {
      const tabs = layer.querySelector('.settings-tabs');
      const first = tab('editing').getBoundingClientRect(), last = tab('markdown').getBoundingClientRect();
      const horizontal = innerWidth <= 640 && tabs.getAttribute('aria-orientation') === 'horizontal' &&
        Math.abs(first.top - last.top) < 1 && first.right <= last.left;
      tab('editing').click();
      press('ArrowRight');
      const right = document.activeElement === tab('reading') && tab('reading').getAttribute('aria-selected') === 'true';
      document.getElementById('set-toolbar').click();
      press('Escape');
      const fallback = !app.isSettingsOpen() && document.activeElement === app.dom.scroller &&
        app.dom.toolbar.classList.contains('hidden');
      press('L', { code: 'KeyL', ctrlKey: true, shiftKey: true });
      const rect = menu.getBoundingClientRect(), trigger = app.dom.btnTheme;
      const hiddenTheme = rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight + 1 &&
        Math.abs((rect.left + rect.right) / 2 - innerWidth / 2) <= 1 &&
        trigger.getAttribute('aria-expanded') === 'true' && document.activeElement.dataset.themeValue === 'light';
      app.toggleToolbar();
      const anchored = menu.getBoundingClientRect();
      const repositioned = anchored.top > rect.top && anchored.left >= 0 && anchored.right <= innerWidth + 1;
      app.toggleToolbar();
      press('Escape');
      const themeReturned = menu.classList.contains('hidden') && document.activeElement === app.dom.scroller &&
        trigger.getAttribute('aria-expanded') === 'false';
      return { horizontal, right, fallback, hiddenTheme, repositioned, themeReturned };
    } finally {
      app.closeMenus();
      app.closeSettings();
      if (!app.settings.showToolbar) app.toggleToolbar();
    }
  }).toString() + ')()');
  rec('narrow settings uses horizontal tabs and the theme shortcut works with the toolbar hidden',
    Object.values(narrowSettings).every(Boolean), narrowSettings);
  await run('window.__app.toggleToolbar(); window.__app.toggleTheme()');
  await wait(150); await shot('18-theme-menu-hidden-toolbar');
  await run('window.__app.closeMenus(); window.__app.toggleToolbar()');
  win.setSize(1200, 820); await wait(250);
  await run('window.__app.openDemo()'); await wait(300); await shot('05-final');

  /* ---- Typora Seamless UX & Large-File Splice E2E Checks ---- */
  const typoraVisual = await run('(async()=>{var a=window.__app;await a.openDemo();var hBlock=a.blocks.findIndex(b=>b.type==="heading");var hEl=a.virt.nodes.get(hBlock).querySelector(".mf-h");var idleBadgeOpacity=parseFloat(getComputedStyle(hEl,"::before").opacity);a.editor.enter(hBlock);var editBadgeOpacity=parseFloat(getComputedStyle(hEl,"::before").opacity);var pIdx=a.blocks.findIndex(b=>b.type==="paragraph");a.editor.enter(pIdx);var pView=a.virt.nodes.get(pIdx).querySelector(".mf-view");var boxShadow=getComputedStyle(pView).boxShadow;a.editor.commit(false);return {idleBadgeOpacity,editBadgeOpacity,boxShadow};})()');
  rec('Typora clean paper: no focus box on edited prose and subtle gutter badge only when active', typoraVisual.boxShadow === 'none' && typoraVisual.idleBadgeOpacity === 0 && typoraVisual.editBadgeOpacity > 0, typoraVisual);

  const domOrder = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);var lines=[];for(var i=0;i<120;i++)lines.push("段落 "+i);await a.openText(lines.join(nl+nl)+nl,"order.md",null);a.virt.scrollToIndex(90,"start");await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));a.virt.scrollToIndex(10,"start");await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));var idxs=Array.from(a.dom.content.children).map(el=>+el.getAttribute("data-idx"));var sorted=idxs.every((v,i)=>i===0||v>idxs[i-1]);return {count:idxs.length,sorted,sample:idxs.slice(0,8)};})()');
  rec('virtualizer keeps DOM children strictly ordered after scrolling up and down', domOrder.sorted && domOrder.count > 5, domOrder);

  const liveTriggers = await run('(async()=>{var a=window.__app;await a.newFile();var v=a.dom.content.querySelector(".mf-view");document.execCommand("insertText",false,"## ");document.execCommand("insertText",false,"实时二级标题");var isH2=!!v.querySelector("h2")&&a.serialize().trim()==="## 实时二级标题";await a.newFile();v=a.dom.content.querySelector(".mf-view");document.execCommand("insertText",false,"- ");document.execCommand("insertText",false,"[ ] ");document.execCommand("insertText",false,"实时待办");var isTask=!!v.querySelector(".mf-task")&&a.serialize().trim()==="- [ ] 实时待办";await a.newFile();v=a.dom.content.querySelector(".mf-view");document.execCommand("insertText",false,"前缀 **加粗** 与 `代码` 及 [链接](https://example.com) 结尾");var inlineMd=a.serialize().trim();var hasInline=!!v.querySelector("strong")&&!!v.querySelector("code.mf-code")&&!!v.querySelector("a.mf-link")&&inlineMd==="前缀 **加粗** 与 `代码` 及 [链接](https://example.com) 结尾";return {isH2,isTask,hasInline,inlineMd};})()');
  rec('live Markdown triggers convert headings, task lists, bold, code and links as you type', liveTriggers.isH2 && liveTriggers.isTask && liveTriggers.hasInline, liveTriggers);

  const splitMerge = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("第一段内容"+nl,"split.md",null);a.editor.enter(0,{atStart:false});var v=a.dom.content.querySelector(".mf-view");v.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));document.execCommand("insertText",false,"第二段内容");var twoPara=a.serialize()==="第一段内容"+nl+nl+"第二段内容"+nl;var curIdx=a.blocks.length-1;while(curIdx>0&&a.blocks[curIdx].type==="blank")curIdx--;a.editor.enter(curIdx,{atStart:true});a.editor.activeView().dispatchEvent(new KeyboardEvent("keydown",{key:"Backspace",bubbles:true,cancelable:true}));var merged=a.serialize()==="第一段内容第二段内容"+nl;a.undo();var undone=a.serialize()==="第一段内容"+nl+nl+"第二段内容"+nl;return {twoPara,merged,undone,now:a.serialize()};})()');
  rec('Enter splits paragraphs cleanly and Backspace merges across blocks with Undo', splitMerge.twoPara && splitMerge.merged && splitMerge.undone, splitMerge);

  const widgets = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.newFile();a.editor.enter(0,{atStart:true});document.execCommand("insertText",false,"```python");a.editor.activeView().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));var codeEd=a.dom.content.querySelector(".mf-code-editor");var langOk=codeEd&&codeEd.querySelector(".mf-lang-input").value==="python";var area=codeEd&&codeEd.querySelector(".mf-code-area");if(area){area.value="def hello():"+nl+"  return 42";area.dispatchEvent(new Event("input",{bubbles:true}));}return {hasCodeWidget:!!codeEd,langOk};})()');
  rec('typing ```lang + Enter opens live syntax-highlighted code editor', widgets.hasCodeWidget && widgets.langOk, widgets);
  await wait(150); await shot('20-code-editor');
  await run('window.__app.editor.commit(false)');

  const mathLive = await run('(async()=>{var a=window.__app;await a.newFile();a.editor.enter(0,{atStart:true});document.execCommand("insertText",false,"$$");a.editor.activeView().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));var mathEd=a.dom.content.querySelector(".mf-math-editor");var ma=mathEd&&mathEd.querySelector(".mf-math-area");if(ma){ma.value="\\\\sum_{k=1}^{n} k = \\\\frac{n(n+1)}{2}";ma.dispatchEvent(new Event("input",{bubbles:true}));}var previewVisible=!!a.dom.content.querySelector(".mf-view .katex")&&getComputedStyle(a.dom.content.querySelector(".mf-view")).display!=="none";return {hasMathWidget:!!mathEd,previewVisible};})()');
  rec('typing $$ + Enter opens math block editor with live KaTeX preview', mathLive.hasMathWidget && mathLive.previewVisible, mathLive);
  await wait(150); await shot('23-math-live');
  await run('window.__app.editor.commit(false)');

  const tableInteractive = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("| 姓名 | 分数 |"+nl+"| --- | --- |"+nl+"| 张三 | 95 |"+nl,"tbl.md",null);a.editor.enter(0,{atStart:true});var tools=a.dom.content.querySelector(".mf-table-tools");var alignBtn=tools&&tools.querySelector("[data-tbl-act=alignCenter]");if(alignBtn)alignBtn.click();var addRowBtn=tools&&tools.querySelector("[data-tbl-act=rowBelow]");if(addRowBtn)addRowBtn.click();document.execCommand("insertText",false,"李四");var floatHidden=document.getElementById("table-tools-float").classList.contains("hidden");return {hasTools:!!tools,floatHidden,rows:a.dom.content.querySelectorAll("table tr").length};})()');
  await wait(150); await shot('21-table-tools');
  const tableSerialized = await run('window.__app.serialize()');
  rec('interactive table toolbar aligns columns and inserts rows cleanly', tableInteractive.hasTools && tableInteractive.floatHidden && tableInteractive.rows === 3 && tableSerialized.indexOf(':---:') >= 0 && tableSerialized.indexOf('李四') >= 0, { tableInteractive, tableSerialized });

  /* ---- Table UX: sticky floating bar, right-click table menu, empty-row height, zebra striping ---- */
  const longTableSticky = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);var rows=["# 超长表格测试","","| 编号 | 项目 | 说明 |","| --- | --- | --- |"];for(var i=1;i<=45;i++)rows.push("| "+i+" | 条目 "+i+" | 第 "+i+" 行内容说明 |");await a.openText(rows.join(nl)+nl,"long-tbl.md",null);var ti=a.blocks.findIndex(b=>b.type==="table");a.editor.enter(ti,{atStart:true});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));var fl=document.getElementById("table-tools-float");var hiddenAtTop=fl.classList.contains("hidden");var tbl=a.virt.nodes.get(ti).querySelector("table");var row30Cell=tbl.rows[30].cells[1];row30Cell.scrollIntoView({block:"center"});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));a.editor.focusCell(row30Cell,false);a.editor.updateFloatingTableTools();var edRect=document.getElementById("editor-wrap").getBoundingClientRect();var flRect=fl.getBoundingClientRect();var inlineBar=a.virt.nodes.get(ti).querySelector(".mf-table-tools");var floated=!fl.classList.contains("hidden")&&inlineBar.classList.contains("mf-table-tools-ghost")&&flRect.top>=edRect.top&&flRect.top<=edRect.top+16&&flRect.width>=200;var beforeRows=tbl.rows.length;var addBelow=fl.querySelector("[data-tbl-act=rowBelow]");if(addBelow)addBelow.click();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));var afterRows=tbl.rows.length;var dimText=fl.querySelector(".mf-tbl-dim")?fl.querySelector(".mf-tbl-dim").textContent:"";var stillEditing=a.editor.editing===ti;return {hiddenAtTop,floated,beforeRows,afterRows,dimText,stillEditing,flTop:Math.round(flRect.top-edRect.top),flWidth:Math.round(flRect.width)};})()');
  await wait(150); await shot('26-table-sticky-tools');
  const longTableBackTop = await run('(async()=>{var a=window.__app;a.dom.scroller.scrollTop=0;a.editor.updateFloatingTableTools();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));var fl=document.getElementById("table-tools-float");var hiddenBackTop=fl.classList.contains("hidden");a.editor.commit(false);var hiddenAfterCommit=fl.classList.contains("hidden");return {hiddenBackTop,hiddenAfterCommit};})()');
  rec('long table floats action bar at viewport top edge when scrolled and executes edits in place',
    longTableSticky.hiddenAtTop && longTableSticky.floated && longTableSticky.afterRows === longTableSticky.beforeRows + 1 &&
    longTableSticky.dimText === '47 × 3' && longTableSticky.stillEditing && longTableBackTop.hiddenBackTop && longTableBackTop.hiddenAfterCommit,
    { longTableSticky, longTableBackTop });

  const tableCtxMenu = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("普通段落"+nl+nl+"| 列A | 列B |"+nl+"| --- | --- |"+nl+"| 一 | 10 |"+nl+"| 二 | 20 |"+nl,"ctx-tbl.md",null);var ti=a.blocks.findIndex(b=>b.type==="table");var cell=a.virt.nodes.get(ti).querySelector("tbody tr:nth-child(2) td:nth-child(2)");var r=cell.getBoundingClientRect();cell.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:Math.round(r.left+12),clientY:Math.round(r.top+12)}));var menu=document.getElementById("ctx-menu");var tblSec=document.getElementById("ctx-table-section");var blkSec=document.getElementById("ctx-block-section");var acts=["alignLeft","alignCenter","alignRight","rowAbove","rowBelow","colLeft","colRight","rowDel","colDel"];var presentActs=acts.filter(function(k){var b=tblSec.querySelector("[data-act=\\"tbl:"+k+"\\"]");return !!b&&b.offsetParent!==null;});var menuShown=!menu.classList.contains("hidden")&&!tblSec.classList.contains("hidden")&&blkSec.classList.contains("hidden");return {menuShown,presentCount:presentActs.length,totalActs:acts.length};})()');
  await wait(120); await shot('27-table-context-menu');
  const tableCtxOps = await run('(async()=>{var a=window.__app;function rclick(sel){var el=a.dom.content.querySelector(sel);var r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:Math.round(r.left+10),clientY:Math.round(r.top+10)}));}document.querySelector("#ctx-table-section [data-act=\\"tbl:alignRight\\"]").click();rclick("tbody tr:nth-child(2) td:nth-child(2)");document.querySelector("#ctx-table-section [data-act=\\"tbl:rowAbove\\"]").click();rclick("tbody tr:nth-child(1) td:nth-child(1)");document.querySelector("#ctx-table-section [data-act=\\"tbl:colRight\\"]").click();var md1=a.serialize();rclick("tbody tr:nth-child(2) td:nth-child(1)");document.querySelector("#ctx-table-section [data-act=\\"tbl:rowDel\\"]").click();rclick("thead th:nth-child(2)");document.querySelector("#ctx-table-section [data-act=\\"tbl:colDel\\"]").click();var md2=a.serialize();a.editor.commit(false);var pEl=a.dom.content.querySelector("p");var pr=pEl.getBoundingClientRect();pEl.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:Math.round(pr.left+10),clientY:Math.round(pr.top+10)}));var hiddenOutside=document.getElementById("ctx-table-section").classList.contains("hidden")&&!document.getElementById("ctx-block-section").classList.contains("hidden");document.getElementById("ctx-menu").classList.add("hidden");return {md1,md2,hiddenOutside};})()');
  rec('table right-click menu exposes all 9 toolbar actions and runs them on the clicked cell',
    tableCtxMenu.menuShown && tableCtxMenu.presentCount === 9 &&
    tableCtxOps.md1.indexOf('---:') >= 0 && tableCtxOps.md1.indexOf('新列') >= 0 &&
    tableCtxOps.md2.indexOf('新列') < 0 && tableCtxOps.hiddenOutside,
    { tableCtxMenu, tableCtxOps });

  const selectionTableRow = row => `| ${Array.from({ length: 6 }, (_, col) => `R${row}C${col + 1}`).join(' | ')} |`;
  const selectionTableMarkdown = [selectionTableRow(0), '| :--- | :---: | ---: | --- | --- | --- |',
    ...[1, 2, 3, 4, 5, 6].map(selectionTableRow)].join('\n') + '\n';
  async function openSelectionTable(markdown) {
    const app = window.__app;
    await app.openText(markdown, 'table-selection.md', null);
    app.editor.enter(0, { atStart: true });
    return app.editor.activeView().querySelector('table');
  }
  function selectionTableState(table) {
    const cellText = cell => cell.textContent.replace(/\u200b/g, '').trim();
    const cell = window.__app.editor._activeCell;
    return {
      rows: Array.from(table.rows, row => Array.from(row.cells, cellText)),
      align: Array.from(table.rows[0].cells, cell => cell.style.textAlign),
      focus: cell && table.contains(cell) ? [cell.parentElement.rowIndex, cell.cellIndex + 1] : null
    };
  }
  async function selectAndEditTable(act, anchor, focus, options = {}) {
    const state = await run(`(async (act, anchor, focus, options) => {
      const table = await (${openSelectionTable})(options.markdown || ${JSON.stringify(selectionTableMarkdown)});
      const cellAt = ([row, col], inTable = table) => inTable.rows[row].cells[col - 1];
      const a = cellAt(anchor);
      const app = window.__app;
      app.editor.focusCell(a, false);
      const selection = getSelection();
      const otherTable = options.otherTable && app.dom.content.querySelectorAll('table')[1];
      if (focus) {
        const selectionTable = otherTable || table;
        selection.setBaseAndExtent(cellAt(anchor, selectionTable), 0, cellAt(focus, selectionTable), 0);
      }
      if (options.menuCell) {
        cellAt(options.menuCell).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        document.querySelector('#ctx-table-section [data-ctx-tbl="' + act + '"]').click();
      } else {
        table.closest('.mf-table-wrap').querySelector('[data-tbl-act="' + act + '"]').click();
      }
      if (!app.blocks.some(block => block.type === 'table')) return { removed: true };
      return (${selectionTableState})(table);
    })(${[act, anchor, focus, options].map(value => JSON.stringify(value)).join(',')})
      .catch(error => ({ error: error.stack || String(error) }))`);
    if (state.error) throw new Error(`Table action ${act} failed: ${state.error}`);
    return state;
  }
  const tableRangeCases = [
    { act: 'rowAbove', axis: 'row', expected: '0,1,2,,3,4,5,6', backwardFocus: [3, 2], forwardFocus: [3, 4] },
    { act: 'rowBelow', axis: 'row', expected: '0,1,2,3,4,5,,6', backwardFocus: [6, 2], forwardFocus: [6, 4] },
    { act: 'rowDel', axis: 'row', expected: '0,1,2,6', backwardFocus: [3, 2], forwardFocus: [3, 4] },
    { act: 'colLeft', axis: 'col', expected: '1,2,new,3,4,5,6', backwardFocus: [5, 3], forwardFocus: [5, 3] },
    { act: 'colRight', axis: 'col', expected: '1,2,3,4,5,new,6', backwardFocus: [5, 6], forwardFocus: [5, 6] },
    { act: 'colDel', axis: 'col', expected: '1,2,6', backwardFocus: [5, 3], forwardFocus: [5, 3] }
  ];
  const rowIds = state => state.rows.map(row => row[0].match(/^R(\d+)/)?.[1] || '').join(',');
  const colIds = row => row.map(cell => cell === '新列' || !cell ? 'new' : cell.split('C')[1]).join(',');
  for (const { act, axis, expected, backwardFocus, forwardFocus } of tableRangeCases) {
    const anchor = [5, axis === 'row' ? 2 : 5];
    const focus = axis === 'row' ? [3, 4] : [5, 3];
    const backward = await selectAndEditTable(act, anchor, focus);
    const forward = await selectAndEditTable(act, focus, anchor);
    const matches = state => axis === 'row'
      ? rowIds(state) === expected && state.rows.every(row => row.length === 6)
      : state.rows.length === 7 && state.rows.every(row => colIds(row) === expected);
    rec(`table ${act} uses the same inclusive bounds in both selection directions`,
      matches(backward) && matches(forward) && String(backward.focus) === String(backwardFocus) &&
      String(forward.focus) === String(forwardFocus), { backward, forward });
  }

  const verticalColumn = await selectAndEditTable('colDel', [5, 3], [3, 3]);
  rec('vertical table selection deletes only the endpoints’ shared column',
    rowIds(verticalColumn) === '0,1,2,3,4,5,6' && verticalColumn.rows.every(row => colIds(row) === '1,2,4,5,6'), verticalColumn);

  const promotedHeader = await selectAndEditTable('rowDel', [2, 2], [0, 4], { menuCell: [1, 5] });
  const emptiedRows = await selectAndEditTable('rowDel', [6, 2], [0, 4]);
  const emptiedBody = await selectAndEditTable('rowDel', [6, 2], [1, 4]);
  const removedTable = await selectAndEditTable('colDel', [5, 6], [3, 1]);
  rec('table menu uses the live row range and promotes the first surviving row with header alignment',
    rowIds(promotedHeader) === '3,4,5,6' && promotedHeader.align.slice(0, 3).join(',') === 'left,center,right' &&
    String(promotedHeader.focus) === '0,5', promotedHeader);
  rec('table range deletion keeps the required blank rows or removes a full-width selection as a block',
    emptiedRows.rows.length === 2 && emptiedRows.rows.every(row => row.length === 6 && row.every(cell => !cell)) &&
    rowIds(emptiedBody) === '0,' && emptiedBody.rows[1].every(cell => !cell) && String(emptiedBody.focus) === '1,2' &&
    removedTable.removed, { emptiedRows, emptiedBody, removedTable });

  const otherTableSelection = await selectAndEditTable('rowDel', [5, 2], [3, 4], {
    markdown: selectionTableMarkdown + '\n' + selectionTableMarkdown, otherTable: true, menuCell: [2, 5]
  });
  rec('table context action uses the clicked cell when the selection belongs to another table',
    rowIds(otherTableSelection) === '0,1,3,4,5,6' && String(otherTableSelection.focus) === '2,5', otherTableSelection);

  const headerOnlyTable = { markdown: selectionTableMarkdown.split('\n').slice(0, 2).join('\n') + '\n' };
  const headerCaret = await selectAndEditTable('rowDel', [0, 1], null, headerOnlyTable);
  const headerSelection = await selectAndEditTable('rowDel', [0, 3], [0, 1], headerOnlyTable);
  rec('header-only table preserves a caret edit and clears all rows when selected',
    rowIds(headerCaret) === '0' && headerSelection.rows.length === 2 &&
    headerSelection.rows.every(row => row.every(cell => !cell)), { headerCaret, headerSelection });

  const tableDragPoints = await run(`(async () => {
    const table = await (${openSelectionTable})(${JSON.stringify(selectionTableMarkdown)});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    function center(rect) {
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    }
    function textCenter(row) {
      const range = document.createRange();
      range.selectNodeContents(table.rows[row].cells[1]);
      return center(range.getBoundingClientRect());
    }
    const button = table.closest('.mf-table-wrap').querySelector('[data-tbl-act=rowDel]');
    return { from: textCenter(5), to: textCenter(3), button: center(button.getBoundingClientRect()) };
  })()`);
  const tableDrag = await sendMouseDrag(tableDragPoints.from.x, tableDragPoints.from.y, tableDragPoints.to.x, tableDragPoints.to.y, false);
  await sendMouseClick(tableDragPoints.button.x, tableDragPoints.button.y);
  const draggedTable = await run(`(${selectionTableState})(window.__app.dom.content.querySelector('table'))`);
  rec('dragging backward across table rows and clicking the inline toolbar deletes the full row interval',
    !tableDrag.collapsed && rowIds(draggedTable) === '0,1,2,6' && String(draggedTable.focus) === '3,2', { tableDrag, draggedTable });

  const tableHeightAndZebra = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);a.setTheme("light");await a.openText("| 项目 | 数值 |"+nl+"| --- | --- |"+nl+"| 第一行 | 100 |"+nl+"| 第二行 | 200 |"+nl+"| 第三行 | 300 |"+nl+"| 第四行 | 400 |"+nl,"height-zebra.md",null);a.editor.enter(0,{atStart:true});var tbl=a.dom.content.querySelector("table");var row1=tbl.rows[1];a.editor.focusCell(row1.cells[0],false);a.editor.handleTableAction("rowBelow",tbl.closest(".mf-table-wrap"));var hText=tbl.rows[1].getBoundingClientRect().height;var hEmptyEditing=tbl.rows[2].getBoundingClientRect().height;a.editor.focusCell(tbl.rows[1].cells[0],false);var hEmptyBlurred=tbl.rows[2].getBoundingClientRect().height;a.editor.handleTableAction("colRight",tbl.closest(".mf-table-wrap"));var hEmptyAfterCol=tbl.rows[2].getBoundingClientRect().height;a.editor.commit(false);tbl=a.dom.content.querySelector("table");var hTextCommitted=tbl.rows[1].getBoundingClientRect().height;var hEmptyCommitted=tbl.rows[2].getBoundingClientRect().height;function isTransparent(str){return !str||str==="transparent"||/^rgba\\([^)]*,\\s*0\\s*\\)$/.test(str)||/\\/\\s*0\\s*\\)$/.test(str);}function bgOf(tr){return getComputedStyle(tr).backgroundColor;}var lightRows=Array.from(tbl.rows).map(bgOf);var zebraLight=!isTransparent(lightRows[0])&&isTransparent(lightRows[1])&&!isTransparent(lightRows[2])&&isTransparent(lightRows[3])&&!isTransparent(lightRows[4])&&lightRows[2]===lightRows[4];a.setTheme("dark");tbl=a.dom.content.querySelector("table");var darkRows=Array.from(tbl.rows).map(bgOf);var zebraDark=!isTransparent(darkRows[0])&&isTransparent(darkRows[1])&&!isTransparent(darkRows[2])&&isTransparent(darkRows[3])&&!isTransparent(darkRows[4])&&darkRows[2]===darkRows[4];a.setTheme("light");return {hText:Math.round(hText*10)/10,hEmptyEditing:Math.round(hEmptyEditing*10)/10,hEmptyBlurred:Math.round(hEmptyBlurred*10)/10,hEmptyAfterCol:Math.round(hEmptyAfterCol*10)/10,hTextCommitted:Math.round(hTextCommitted*10)/10,hEmptyCommitted:Math.round(hEmptyCommitted*10)/10,zebraLight,zebraDark,lightRows:lightRows.slice(0,5),darkRows:darkRows.slice(0,5)};})()');
  rec('newly added empty table rows keep identical height to populated rows before and after commit',
    Math.abs(tableHeightAndZebra.hEmptyEditing - tableHeightAndZebra.hText) <= 1.5 &&
    Math.abs(tableHeightAndZebra.hEmptyBlurred - tableHeightAndZebra.hText) <= 1.5 &&
    Math.abs(tableHeightAndZebra.hEmptyAfterCol - tableHeightAndZebra.hText) <= 1.5 &&
    Math.abs(tableHeightAndZebra.hEmptyCommitted - tableHeightAndZebra.hTextCommitted) <= 1.5,
    tableHeightAndZebra);
  rec('table renders Typora-style alternating zebra row colors in light and dark themes',
    tableHeightAndZebra.zebraLight && tableHeightAndZebra.zebraDark,
    tableHeightAndZebra);

  const replaceCheck = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("苹果 香蕉"+nl+nl+"再来一个苹果"+nl,"rep.md",null);document.getElementById("btn-replace").click();var rowOpen=!a.dom.replaceRow.classList.contains("hidden");a.dom.findInput.value="苹果";a.dom.replaceInput.value="橙子";a.runFind("苹果");var n=a.replaceAll();var afterRep=a.serialize();a.closeFind();a.undo();var afterUndo=a.serialize();return {rowOpen,n,afterRep,afterUndo};})()');
  rec('find & replace opens from toolbar, replaces all matches and undoes atomically', replaceCheck.rowOpen && replaceCheck.n === 2 && replaceCheck.afterRep.indexOf('橙子') >= 0 && replaceCheck.afterRep.indexOf('苹果') < 0 && replaceCheck.afterUndo.indexOf('苹果') >= 0, replaceCheck);

  const replaceOneFlow = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("res and result and res"+nl,"rep-one.md",null);a.openFind(true);a.toggleFindWord();a.dom.findInput.value="res";a.dom.replaceInput.value="result";a.runFind("res");var wordMatches=a.finder.matches.length;a.replaceOne();await new Promise(r=>setTimeout(r,260));var afterFirst=a.serialize().trim();var remainingAfterFirst=a.finder.matches.length;a.replaceOne();var afterSecond=a.serialize().trim();var remainingAfterSecond=a.finder.matches.length;a.toggleFindWord();a.closeFind();return {wordMatches,afterFirst,remainingAfterFirst,afterSecond,remainingAfterSecond};})()');
  rec('whole-word single replace advances past replacement without looping', replaceOneFlow.wordMatches === 2 && replaceOneFlow.afterFirst === 'result and result and res' && replaceOneFlow.remainingAfterFirst === 1 && replaceOneFlow.afterSecond === 'result and result and result' && replaceOneFlow.remainingAfterSecond === 0, replaceOneFlow);

  await run('(async()=>{var a=window.__app;await a.openDemo();a.openFind(true);a.dom.findInput.value="支持";a.dom.replaceInput.value="全面支持";a.runFind("支持");})()');
  await wait(200); await shot('25-find-replace');
  await run('window.__app.closeFind()');

  const regexReplace = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("v1.0 和 v2.0"+nl,"regex.md",null);a.openFind(true);if(!a.finder.useRegex)a.toggleFindRegex();a.dom.findInput.value="v(\\\\d+)\\\\.0";a.dom.replaceInput.value="版本$1";a.runFind(a.dom.findInput.value);var cnt=a.finder.matches.length;var n=a.replaceAll();var out=a.serialize();a.toggleFindRegex();a.closeFind();return {cnt,n,out};})()');
  rec('regex find & replace supports capture groups', regexReplace.cnt === 2 && regexReplace.n === 2 && regexReplace.out.trim() === '版本1 和 版本2', regexReplace);

  const freshReplace = await run('(' + (async () => {
    const a = window.__app, editor = a.editor, finder = a.finder;
    const { findInput, replaceInput } = a.dom;
    async function prepare(raw, query, replacement) {
      await a.openText(raw, 'replace-fresh.md', null);
      a.openFind(true);
      findInput.value = query;
      replaceInput.value = replacement;
      a.runFind(query);
    }
    await prepare('xxxx needle tail\r\n', 'needle', 'replaced');
    a.applyEdit(0, 'needle tail\r\n');
    const cachedOffset = finder.matches[0].offset;
    const shifted = cachedOffset === 5 && a.replaceOne() && a.serialize() === 'replaced tail\r\n';

    await prepare('needle needle\n\nother\n', 'needle', 'second');
    a.findNext();
    const other = a.blocks.findIndex(b => MF.blockText(a.li, b) === 'other\n');
    const edited = a.applyEdit(other, 'edited\n');
    const replaced = a.replaceOne();
    const activeRaw = a.serialize();
    const active = edited && replaced && activeRaw === 'needle second\n\nedited\n';

    await prepare('top needle\r\n', 'needle', 'done');
    a.setMode('source');
    editor.enter(0);
    const draft = a.virt.nodes.get(0).querySelector('.mf-src');
    draft.value = 'before top needle';
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    const committed = a.replaceOne() && !editor.isEditing() && a.serialize() === 'before top done\r\n';
    a.setMode('live');

    await prepare('needle\n\nlater needle\n', 'needle', 'changed');
    editor.enter(0);
    const view = editor.activeView();
    view.querySelector('p').textContent = 'draft needle';
    editor.markChanged();
    const convert = MF.viewToMarkdown;
    let failed;
    try {
      MF.viewToMarkdown = () => { throw new Error('forced write-back failure'); };
      failed = !a.replaceOne() && editor.activeView() === view && view.textContent === 'draft needle' &&
        MF.blockText(a.li, a.blocks[0]) === 'needle\n' && a.undoStack.length === 0;
    } finally {
      MF.viewToMarkdown = convert;
      editor.commit(true);
    }

    const selected = () => finder.matches[finder.matchPos];
    const cases = [];
    for (const corrupt of [
      match => { match.blockId = -1; },
      match => { match.offset++; },
      match => { match.text = 'NEEDLE'; },
      () => { a._docId++; }
    ]) {
      await prepare('needle\n\nlater needle\n', 'needle', 'changed');
      corrupt(selected());
      cases.push(!a.replaceOne() && selected().offset === 0 && selected().text === 'needle' &&
        selected().blockId === a.blocks[0].id && a.serialize() === 'needle\n\nlater needle\n');
    }
    a.closeFind();
    return { shifted, active, activeRaw, committed, failed, cases };
  }).toString() + ')()');
  rec('single replace commits drafts, refreshes shifted offsets and rejects invalid cached matches',
    freshReplace.shifted && freshReplace.active && freshReplace.committed && freshReplace.failed &&
    freshReplace.cases.every(Boolean), freshReplace);

  const staleOccurrence = await run('(' + (async () => {
    const a = window.__app, finder = a.finder;
    async function prepare(raw) {
      await a.openText(raw, 'replace-occurrence.md', null);
      a.openFind(true);
      a.dom.findInput.value = 'needle';
      a.dom.replaceInput.value = 'changed';
      a.runFind('needle');
    }
    const selected = () => finder.matches[finder.matchPos];

    await prepare('abc needle | second needle\n');
    a.applyEdit(0, 'xyz needle | abc needle | second needle\n');
    const shifted = a.replaceOne() && a.serialize() === 'xyz needle | abc changed | second needle\n';

    await prepare('needle needle tail\n');
    const repeated = 'needle tail\n';
    a.applyEdit(0, repeated);
    const ambiguous = !a.replaceOne() && a.serialize() === repeated && selected().offset === 0;

    await prepare('lead needle tail\n\nlater needle\n');
    const originalId = selected().blockId;
    const laterBlock = a.blocks.find(b => b.type === 'paragraph' && b.id !== originalId);
    const edited = 'lead tail\n\nlater needle\n';
    a.applyEdit(0, 'lead tail\n');
    const deleted = a.blocks[0].id === originalId && !a.replaceOne() &&
      a.serialize() === edited && !!laterBlock && selected().blockId === laterBlock.id;
    const reselected = a.replaceOne() && a.serialize() === 'lead tail\n\nlater changed\n';
    a.closeFind();
    return { shifted, ambiguous, deleted, reselected };
  }).toString() + ')()');
  rec('single replace preserves the selected occurrence across edits',
    Object.values(staleOccurrence).every(Boolean), staleOccurrence);

  const replaceModes = await run('(' + (async () => {
    const a = window.__app, finder = a.finder;
    const { findInput, replaceInput } = a.dom;
    async function prepare(raw, query, replacement) {
      await a.openText(raw, 'replace-modes.md', null);
      a.openFind(true);
      findInput.value = query;
      replaceInput.value = replacement;
      a.runFind(query);
    }
    await prepare('ITEM item items\n', 'item', '$&');
    const ordinary = a.replaceOne() && a.serialize() === '$& item items\n';
    await prepare('ITEM items item\n', 'item', 'done');
    a.toggleFindCase();
    a.toggleFindWord();
    const wholeWord = a.replaceOne() && a.serialize() === 'ITEM items done\n';
    a.toggleFindCase();
    a.toggleFindWord();

    await prepare('v2.0 v3.0\n', 'v(?<major>\\d+)\\.(\\d+)', '$<major>/$2');
    a.toggleFindRegex();
    const captures = a.replaceOne() && a.serialize() === '2/0 v3.0\n';
    await prepare('lead\ntarget then target\n', '(?:(\\n)(?=target))?target', '$1$1target inserted$1$1');
    const split = a.replaceOne() && a.serialize() === 'lead\n\ntarget inserted\n\n then target\n' &&
      MF.blockText(a.li, a.blocks[finder.matches[finder.matchPos].idx]) === ' then target\n';
    a.toggleFindRegex();

    await prepare('prefix\n\n'.repeat(1300) + '数据\n', 'prefix', '完成');
    findInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    findInput.value = '数据';
    const composing = !a.replaceOne();
    findInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '数据' }));
    const wasPending = !finder.done;
    replaceInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const ime = composing && wasPending && a.serialize() === 'prefix\n\n'.repeat(1300) + '完成\n';
    a.closeFind();
    return { ordinary, wholeWord, captures, split, ime };
  }).toString() + ')()');
  rec('single replace respects literal, case, whole-word, capture, split and immediate IME input',
    Object.values(replaceModes).every(Boolean), replaceModes);

  const switchedFind = await run('(' + (async () => {
    const a = window.__app, finder = a.finder;
    const query = 'switch-needle';
    await a.openText((query + ' old\n\n').repeat(2600), 'find-old.md', null);
    a.openFind();
    a.dom.findInput.value = query;
    a.runFind(query);
    const oldDocId = a._docId, oldBlocks = a.doc.blocks;
    const oldMatches = finder.matches, partialCount = oldMatches.length;
    const pending = oldBlocks.length > 2500 && !finder.done && partialCount > 0 && partialCount < 2600;

    const nextText = query + ' new\n';
    await a.openText(nextText, 'find-new.md', null);
    const reset = a._docId !== oldDocId && a.doc.blocks !== oldBlocks &&
      finder.done && finder.matches.length === 0 && finder.matchPos === -1 &&
      !CSS.highlights.has('mf-find-active') && !CSS.highlights.has('mf-find-match');
    a.openFind();
    await new Promise(resolve => setTimeout(resolve, 0));
    const newResults = finder.done && finder.matchPos === 0 && finder.matches.length === 1 &&
      finder.matches[0].snapshot.block === a.blocks[0] && finder.matches[0].snapshot.raw === nextText;
    const oldScanStopped = oldMatches.length === partialCount;
    const mirrors = ['matches', 'matchPos', 'findCase', 'findWord', 'findRegex', '_findDone', '_findToken']
      .filter(field => field in a);
    a.closeFind();
    return { pending, reset, newResults, oldScanStopped, mirrors };
  }).toString() + ')()');
  rec('switching documents discards pending find slices and keeps search state on the finder',
    switchedFind.pending && switchedFind.reset && switchedFind.newResults &&
    switchedFind.oldScanStopped && !switchedFind.mirrors.length, switchedFind);

  const findHighlightsAndUndo = await run('(' + (async () => {
    const a = window.__app;
    const original = '**stage-needle** here\n\nuntouched\n\nSecond stage-needle\n';
    a.setMode('live');
    await a.openText(original, 'find-modes.md', null);
    a.openFind(true);
    a.dom.findInput.value = 'stage-needle';
    a.dom.replaceInput.value = 'changed';
    a.runFind(a.dom.findInput.value);
    function highlightedWithin(selector) {
      const highlight = CSS.highlights.get('mf-find-active');
      const range = highlight && [...highlight][0];
      return !!range && range.toString() === 'stage-needle' &&
        !!range.startContainer.parentElement.closest(selector) && range.getClientRects().length > 0;
    }
    const live = highlightedWithin('.mf-view');
    a.setMode('source');
    const source = highlightedWithin('.mf-source');
    const count = a.replaceAll();
    const replaced = count === 2 && a.serialize() === original.replaceAll('stage-needle', 'changed');
    const undone = a.undoStack.length === 1 && a.undo() && a.serialize() === original && !a.undoStack.length;
    a.closeFind();
    a.setMode('live');
    return { live, source, replaced, undone };
  }).toString() + ')()');
  rec('active find highlight survives switching to source and replace all undoes in one step',
    Object.values(findHighlightsAndUndo).every(Boolean), findHighlightsAndUndo);

  const modalPromptCheck = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);await a.openText("点击这里"+nl,"modal-link.md",null);var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"点击这里");var p=a.action("link");await new Promise(r=>setTimeout(r,20));var modalOpen=!document.getElementById("modal").classList.contains("hidden")&&!document.getElementById("modal-input").classList.contains("hidden");var inp=document.getElementById("modal-input");inp.value="https://markflow.dev";document.querySelector("#modal-actions [data-choice=ok]").click();await p;await new Promise(r=>setTimeout(r,20));var raw=a.serialize();return {modalOpen,raw,ok:modalOpen&&raw.indexOf("[点击这里](https://markflow.dev)")>=0};})()');
  rec('custom inline modal prompt works in Electron without window.prompt', modalPromptCheck.ok, modalPromptCheck);

  const cjkUxCheck = await run('(async()=>{var a=window.__app;await a.newFile();a.editor.enter(0,{atStart:true});document.execCommand("insertText",false,"重点词汇");var view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"重点词汇");view.dispatchEvent(new KeyboardEvent("keydown",{key:"【",bubbles:true,cancelable:true}));var wrapped=a.serialize().trim()==="【重点词汇】";await a.newFile();a.editor.enter(0,{atStart:true});document.execCommand("insertText",false,"——");a.editor.activeView().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));var hasHr=a.blocks.some(b=>b.type==="hr");return {wrapped,hasHr};})()');
  rec('CJK bracket selection wrap and Chinese dash horizontal rule trigger', cjkUxCheck.wrapped && cjkUxCheck.hasHr, cjkUxCheck);

  const pasteSpacing = await run('(async()=>{var a=window.__app,nl=String.fromCharCode(10);function firePaste(view,plain,html){var dt=new DataTransfer();if(plain!=null)dt.setData("text/plain",plain);if(html!=null)dt.setData("text/html",html);view.dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));}async function runCase(init,offset,plain,html){await a.openText(init+nl,"paste.md",null);a.editor.enter(0,{caretOffset:offset});var view=a.editor.activeView();firePaste(view,plain,html);return a.serialize().trim();}var zhHtml=await runCase("这是测试",2,"汉语表达","<html>"+nl+"<body>"+nl+"<!--StartFragment--><span>汉语表达</span><!--EndFragment-->"+nl+"</body>"+nl+"</html>");var zhBold=await runCase("这是测试",2,"汉语","<html>"+nl+"<body>"+nl+"<!--StartFragment--><strong>汉语</strong><!--EndFragment-->"+nl+"</body>"+nl+"</html>");var zhPlain=await runCase("这是测试",2,"纯文本",null);var zhInEn=await runCase("helloworld",5,"中文",null);var enInEn=await runCase("hellotest",5,"world","<html>"+nl+"<body>"+nl+"<!--StartFragment--><span>world</span><!--EndFragment-->"+nl+"</body>"+nl+"</html>");var enBold=await runCase("hellotest",5,"world","<html>"+nl+"<body>"+nl+"<!--StartFragment--><strong>world</strong><!--EndFragment-->"+nl+"</body>"+nl+"</html>");return {zhHtml,zhBold,zhPlain,zhInEn,enInEn,enBold};})()');
  rec('paste adds no stray spaces for Chinese while preserving Western word spacing',
    pasteSpacing.zhHtml === '这是汉语表达测试' &&
    pasteSpacing.zhBold === '这是**汉语**测试' &&
    pasteSpacing.zhPlain === '这是纯文本测试' &&
    pasteSpacing.zhInEn === 'hello中文world' &&
    pasteSpacing.enInEn === 'hello world test' &&
    pasteSpacing.enBold === 'hello **world** test',
    pasteSpacing);

  const helpModalCheck = await run('(async()=>{var a=window.__app;document.dispatchEvent(new KeyboardEvent("keydown",{key:"F1",bubbles:true,cancelable:true}));var opened=!document.getElementById("help-modal").classList.contains("hidden");var totalGroups=document.querySelectorAll("#help-body .help-group").length;var totalRows=document.querySelectorAll("#help-body .help-row").length;document.querySelector("[data-help-cat=syntax]").click();var syntaxGroups=document.querySelectorAll("#help-body .help-group").length;var inp=document.getElementById("help-filter");inp.value="mermaid";inp.dispatchEvent(new Event("input",{bubbles:true}));var filteredRows=document.querySelectorAll("#help-body .help-row").length;inp.value="";inp.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("[data-help-cat=all]").click();return {opened,totalGroups,totalRows,syntaxGroups,filteredRows};})()');
  await wait(150); await shot('24-help-shortcuts');
  await run('window.__app.closeHelp()');
  rec('in-app operations & shortcuts guide opens via F1, filters by tab and search', helpModalCheck.opened && helpModalCheck.totalGroups === 8 && helpModalCheck.totalRows > 40 && helpModalCheck.syntaxGroups === 2 && helpModalCheck.filteredRows >= 1, helpModalCheck);

  const sidebarFiles = await run('(async()=>{var a=window.__app;var doc=await PF.read(' + JSON.stringify(path.join(__dirname, '..', 'samples', 'demo.md')) + ');await a.openDoc(doc);await new Promise(r=>setTimeout(r,200));a.showSidebarTab("files");var items=a.dom.filesList.querySelectorAll(".file-item").length;var newWinBtns=a.dom.filesList.querySelectorAll("[data-open-new-win]").length;return {items,newWinBtns,folder:a.dom.folderName.textContent};})()');
  rec('dual-tab sidebar lists Markdown files with new-window buttons', sidebarFiles.items >= 1 && sidebarFiles.newWinBtns === sidebarFiles.items, sidebarFiles);
  await wait(150); await shot('22-sidebar-files');
  await run('window.__app.toggleOutline()');

  /* ---- Multi-window simultaneous editing E2E ---- */
  const mwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'markflow-multiwin-'));
  const fileA = path.join(mwDir, 'alpha.md');
  const fileB = path.join(mwDir, 'beta.md');
  const fileC = path.join(mwDir, 'gamma.md');
  fs.writeFileSync(fileA, '# Alpha 文档\n\n窗口一内容。\n', 'utf8');
  fs.writeFileSync(fileB, '# Beta 文档\n\n窗口二内容。\n', 'utf8');
  fs.writeFileSync(fileC, '# Gamma 文档\n\n窗口三内容。\n', 'utf8');
  const wm = global.__markflowWindows;
  const parsedArgs = wm.resolveArgPaths(['MarkFlow.exe', fileA, '--flag', fileB, fileA], mwDir);
  rec('CLI argument parser collects multiple Markdown files and deduplicates', parsedArgs.length === 2, parsedArgs);

  async function waitWinFile(w, expectedName) {
    for (let i = 0; i < 80; i++) {
      if (w.isDestroyed()) return null;
      try {
        const st = await w.webContents.executeJavaScript('window.__app ? {name:window.__app.fileName,path:window.__app.filePath,raw:window.__app.serialize()} : null', true);
        if (st && st.name === expectedName) return st;
      } catch (_) {}
      await wait(60);
    }
    return null;
  }

  const openedPair = wm.openFilesInWindows([fileA, fileB]);
  const wA = openedPair[0].window, wB = openedPair[1].window;
  const stA = await waitWinFile(wA, 'alpha.md');
  const stB = await waitWinFile(wB, 'beta.md');
  await wait(120);
  const bA = wA.getBounds(), bB = wB.getBounds();
  const titleA = wA.getTitle(), titleB = wB.getTitle();
  const dedup = wm.openFileInWindow(fileA);
  rec('multi-window opens multiple md files simultaneously with independent titles and cascaded bounds',
    wm.getWindows().length === 2 &&
    !!stA && stA.raw.indexOf('窗口一内容') >= 0 &&
    !!stB && stB.raw.indexOf('窗口二内容') >= 0 &&
    titleA.indexOf('alpha.md') >= 0 && titleB.indexOf('beta.md') >= 0 &&
    (bB.x !== bA.x || bB.y !== bA.y) &&
    !!dedup && dedup.focusedExisting === true && dedup.window === wA,
    { count: wm.getWindows().length, titleA, titleB, bA: { x: bA.x, y: bA.y }, bB: { x: bB.x, y: bB.y }, dedupFocused: dedup && dedup.focusedExisting });

  const oldOpenDialog = dialog.showOpenDialog;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fileB, fileC] });
  await wA.webContents.executeJavaScript('window.__app.openFileDialog()', true);
  dialog.showOpenDialog = oldOpenDialog;
  const allThree = wm.getWindows();
  const wC = allThree.find(w => w !== wA && w !== wB);
  const stC = wC ? await waitWinFile(wC, 'gamma.md') : null;
  const stAStill = await wA.webContents.executeJavaScript('({name:window.__app.fileName,raw:window.__app.serialize()})', true);
  rec('Ctrl+O multi-select from an occupied window spawns new windows without replacing the current doc',
    allThree.length === 3 &&
    stAStill.name === 'alpha.md' && stAStill.raw.indexOf('窗口一内容') >= 0 &&
    !!stC && stC.raw.indexOf('窗口三内容') >= 0,
    { totalWindows: allThree.length, aStill: stAStill.name, cLoaded: stC && stC.name });

  // 5MB Stress Test & Demo open in a NEW cascaded window when current window already has a doc
  const stressRes = wm.openActionInWindow('largeDemo', { preferredWindow: wA });
  const wStress = stressRes && stressRes.window;
  const stStress = wStress ? await waitWinFile(wStress, 'stress-5MB.md') : null;
  const stAAfterStress = await wA.webContents.executeJavaScript('({name:window.__app.fileName,raw:window.__app.serialize()})', true);
  const demoWinRes = wm.openActionInWindow('demo', { preferredWindow: wA });
  const wDemo = demoWinRes && demoWinRes.window;
  const stDemoWin = wDemo ? await waitWinFile(wDemo, 'demo.md') : null;
  // Clicking fileA from wB focuses wA instead of duplicating alpha.md inside wB
  await wB.webContents.executeJavaScript('window.__app.openPath(' + JSON.stringify(fileA) + ')', true);
  await wait(80);
  const stBAfterDedup = await wB.webContents.executeJavaScript('window.__app.fileName', true);
  rec('5MB stress test & demo spawn new windows without displacing open doc, and cross-window openPath deduplicates',
    !!wStress && wStress !== wA && !!stStress && stStress.raw.length > 4 * 1048576 &&
    stAAfterStress.name === 'alpha.md' && stAAfterStress.raw.indexOf('窗口一内容') >= 0 &&
    !!wDemo && wDemo !== wA && !!stDemoWin && stDemoWin.raw.indexOf('Timaeus 演示文档') >= 0 &&
    stBAfterDedup === 'beta.md',
    { stressWindowNew: wStress !== wA, stressLen: stStress && stStress.raw.length, aStill: stAAfterStress.name, demoNew: wDemo !== wA, bStill: stBAfterDedup });

  try { if (wStress && !wStress.isDestroyed()) wStress.destroy(); } catch (_) {}
  try { if (wDemo && !wDemo.isDestroyed()) wDemo.destroy(); } catch (_) {}
  try { if (wC && !wC.isDestroyed()) wC.destroy(); } catch (_) {}
  await wait(100);

  // Custom in-app unsaved-changes close modal (replaces ugly native OS dialog): Cancel, Save-and-Close, Discard
  let nativeMsgBoxCalled = false;
  const oldMsgBox = dialog.showMessageBox;
  dialog.showMessageBox = async () => { nativeMsgBoxCalled = true; return { response: 2 }; };
  await wA.webContents.executeJavaScript('window.__app.applyEdit(0, "# Alpha 已修改\\n"); true', true);
  await wait(40);
  wA.close();
  let closeModalInfo = null;
  for (let i = 0; i < 40; i++) {
    if (wA.isDestroyed()) break;
    closeModalInfo = await wA.webContents.executeJavaScript('(function(){ var m=document.getElementById("modal"); if(!m||m.classList.contains("hidden"))return null; return { title:document.getElementById("modal-title").textContent, msg:document.getElementById("modal-message").textContent, hasBadge:!!document.querySelector("#modal-badge svg"), choices:Array.from(document.querySelectorAll("#modal-actions [data-choice]")).map(function(b){return b.getAttribute("data-choice");}) }; })()', true);
    if (closeModalInfo) break;
    await wait(40);
  }
  await wait(180);
  try {
    const img = await wA.webContents.capturePage();
    fs.writeFileSync(path.join(SHOTS, '31-close-confirm-modal.png'), img.toPNG());
  } catch (_) {}
  // 1) Click Cancel -> window stays open and dirty
  await wA.webContents.executeJavaScript('document.querySelector("#modal-actions [data-choice=cancel]").click()', true);
  await wait(120);
  const wAAliveAfterCancel = !wA.isDestroyed() && await wA.webContents.executeJavaScript('window.__app.dirty === true', true);
  // 2) Close again and click Save -> saves to disk and closes cleanly
  wA.close();
  for (let i = 0; i < 40; i++) {
    if (wA.isDestroyed()) break;
    const shown = await wA.webContents.executeJavaScript('!document.getElementById("modal").classList.contains("hidden")', true);
    if (shown) break;
    await wait(40);
  }
  await wA.webContents.executeJavaScript('document.querySelector("#modal-actions [data-choice=save]").click()', true);
  for (let i = 0; i < 40 && !wA.isDestroyed(); i++) await wait(50);
  const wAClosedSaved = wA.isDestroyed() && fs.readFileSync(fileA, 'utf8').indexOf('Alpha 已修改') >= 0;
  // 3) Dirty wB -> close and click Discard -> closes without altering fileB on disk
  await wB.webContents.executeJavaScript('window.__app.applyEdit(0, "# Beta 临时放弃\\n"); true', true);
  await wait(40);
  wB.close();
  for (let i = 0; i < 40; i++) {
    if (wB.isDestroyed()) break;
    const shown = await wB.webContents.executeJavaScript('!document.getElementById("modal").classList.contains("hidden")', true);
    if (shown) break;
    await wait(40);
  }
  await wB.webContents.executeJavaScript('document.querySelector("#modal-actions [data-choice=discard]").click()', true);
  for (let i = 0; i < 40 && !wB.isDestroyed(); i++) await wait(50);
  const wBClosedDiscarded = wB.isDestroyed() && fs.readFileSync(fileB, 'utf8').indexOf('Beta 临时放弃') < 0;
  dialog.showMessageBox = oldMsgBox;
  rec('dirty window close shows custom in-app modal (no native OS box) and supports Cancel, Save-and-Close & Discard',
    !nativeMsgBoxCalled &&
    !!closeModalInfo && closeModalInfo.title === '关闭前保存更改？' && closeModalInfo.hasBadge &&
    closeModalInfo.choices.join(',') === 'discard,cancel,save' &&
    wAAliveAfterCancel && wAClosedSaved && wBClosedDiscarded,
    { nativeMsgBoxCalled, closeModalInfo, wAAliveAfterCancel, wAClosedSaved, wBClosedDiscarded });

  for (const extraWin of wm.getWindows()) {
    try { extraWin.destroy(); } catch (_) {}
  }
  await wait(120);
  try { fs.rmSync(mwDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}

  /* ============ Cross-paragraph drag selection & inline footnote editing (v2.1.3) ============ */
  async function sendMouseClick(x, y, modifiers) {
    win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers: modifiers || [] });
    await wait(15);
    win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, modifiers: modifiers || [] });
    await wait(45);
  }
  async function sendMouseDrag(x1, y1, x2, y2, clearSel) {
    if (clearSel) await run('window.__app.hideFloatingBar(); window.getSelection().removeAllRanges();');
    win.webContents.sendInputEvent({ type: 'mouseDown', x: x1, y: y1, button: 'left', clickCount: 1 });
    await wait(15);
    for (let s = 1; s <= 8; s++) {
      win.webContents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(x1 + (x2 - x1) * (s / 8)),
        y: Math.round(y1 + (y2 - y1) * (s / 8)),
        modifiers: ['leftButtonDown']
      });
      await wait(8);
    }
    win.webContents.sendInputEvent({ type: 'mouseUp', x: x2, y: y2, button: 'left', clickCount: 1 });
    await wait(35);
    return run('(function(){ var s=window.getSelection(); return { text: s ? s.toString() : "", collapsed: s ? s.isCollapsed : true, editing: window.__app.editor.editing }; })()');
  }
  async function sendChars(str) {
    for (const ch of str) { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(10); }
    await wait(20);
  }
  async function sendKey(keyCode, modifiers) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: modifiers || [] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: modifiers || [] });
    await wait(25);
  }

  async function richHistoryState(tag) {
    return run(`((tag) => {
      const a = window.__app, editor = a.editor, view = editor.activeView();
      const sel = getSelection(), node = sel.anchorNode;
      const anchor = node && (node.nodeType === 1 ? node : node.parentElement);
      const marker = anchor && anchor.closest('.mf-delimiter');
      const owner = view && view.querySelector(tag);
      const clean = view && view.cloneNode(true);
      if (clean) clean.querySelectorAll('.mf-delimiter, .mf-table-tools').forEach(el => el.remove());
      return {
        editing: editor.editing, dirty: a.dirty, changed: editor.changed,
        undoDisabled: document.getElementById('btn-undo').disabled,
        redoDisabled: document.getElementById('btn-redo').disabled,
        text: clean && clean.textContent.replace(/\u200b/g, ''),
        formatted: owner ? owner.textContent : null,
        marker: marker && { role: marker.dataset.mfRole, text: marker.textContent, offset: sel.anchorOffset,
          visible: marker.getBoundingClientRect().width > 0 }
      };
    })(${JSON.stringify(tag)})`);
  }

  async function checkDelimiterHistory(tag, delimiter, role, label = 'text') {
    const prefix = '前置文本', suffix = '后续';
    const md = prefix + delimiter + label + delimiter + suffix + '\n';
    const coords = await run(`(async () => {
      const a = window.__app;
      await a.openText(${JSON.stringify(md)}, 'rich-history.md', null);
      const rect = a.content.querySelector(${JSON.stringify(tag)}).getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    await sendMouseClick(coords.x, coords.y);
    await run(`(() => {
      const editor = window.__app.editor;
      const owner = editor.activeView().querySelector(${JSON.stringify(tag)});
      editor.placeCaretInInlineOwner(owner, true);
      const span = editor.inlineMarkerGroupFor(owner).spans[${JSON.stringify(role)}];
      editor.placeCaretInSpan(span, span.textContent.length);
    })()`);
    const initial = await richHistoryState(tag);
    const deleted = [], undone = [], redone = [];
    for (const _ of delimiter) {
      await sendKey('Backspace');
      deleted.push(await richHistoryState(tag));
    }
    for (const _ of delimiter) {
      await sendKey('Z', ['control']);
      undone.push(await richHistoryState(tag));
    }
    const restored = undone[undone.length - 1];
    await sendKey('Z', ['control']); // A no-op on a clean document.
    const clean = await richHistoryState(tag);
    for (const _ of delimiter) {
      await sendKey('Z', ['control', 'shift']);
      redone.push(await richHistoryState(tag));
    }
    if (tag === 'strong' && role === 'close') {
      win.webContents.send('menu:action', { action: 'undo' });
      await wait(25);
      const menuUndo = await richHistoryState(tag);
      win.webContents.send('menu:action', { action: 'redo' });
      await wait(25);
      const menuRedo = await richHistoryState(tag);
      await sendKey('Z', ['control']);
      await sendKey('Z', ['control']);
      await sendKey('Y', ['control']);
      const ctrlYFirst = await richHistoryState(tag);
      await sendKey('Y', ['control']);
      const ctrlYSecond = await richHistoryState(tag);
      rec(label + ' native menu IPC uses the same rich history',
        menuUndo.text === deleted[0].text && menuRedo.text === deleted[1].text, { menuUndo, menuRedo });
      rec('Windows Ctrl+Y redoes both rich delimiter edits',
        ctrlYFirst.text === deleted[0].text && ctrlYSecond.text === deleted[1].text &&
        ctrlYSecond.redoDisabled, { ctrlYFirst, ctrlYSecond });
    }
    for (const _ of delimiter) await sendKey('Z', ['control']);
    const serialized = await run('window.__app.serialize()');
    function expected(removed) {
      const shortened = delimiter.slice(0, delimiter.length - removed);
      return prefix + (role === 'open' ? shortened : delimiter) + label +
        (role === 'close' ? shortened : delimiter) + suffix;
    }
    rec(`rich history restores the ${role} ${delimiter} delimiter, style, caret and saved state`,
      initial.editing === 0 && initial.undoDisabled && initial.redoDisabled &&
      deleted.every((s, i) => s.text === expected(i + 1) && s.formatted === null && s.dirty && !s.undoDisabled) &&
      undone.slice(0, -1).every((s, i) => s.text === expected(delimiter.length - i - 1) && s.dirty && !s.redoDisabled) &&
      restored.formatted === label && restored.marker && restored.marker.visible &&
      restored.marker.role === role && restored.marker.text === delimiter && restored.marker.offset === delimiter.length &&
      !restored.dirty && !restored.changed && restored.undoDisabled && !restored.redoDisabled &&
      clean.editing === 0 && !clean.dirty && clean.formatted === label &&
      redone.every((s, i) => s.text === expected(i + 1) && s.formatted === null && s.dirty) &&
      redone[redone.length - 1].redoDisabled && serialized === md,
      { initial, deleted, undone, clean, redone, serialized });
  }

  await checkDelimiterHistory('strong', '**', 'close', '加粗文本');
  await checkDelimiterHistory('strong', '**', 'open', '开头加粗');
  await checkDelimiterHistory('em', '*', 'close');
  await checkDelimiterHistory('del', '~~', 'close');
  await checkDelimiterHistory('mark', '==', 'close');
  await checkDelimiterHistory('code', '`', 'close');

  await run(`(async () => {
    const a = window.__app;
    await a.openText('起始', 'live-trigger-history.md', null);
    a.editor.enter(0, { atStart: false });
  })()`);
  await sendChars('**实时加粗**');
  const liveFormatted = await richHistoryState('strong');
  await sendKey('Z', ['control']);
  const liveLiteral = await richHistoryState('strong');
  await sendKey('Z', ['control', 'shift']);
  const liveRedone = await richHistoryState('strong');
  rec('live bold trigger has a separate literal Markdown undo step',
    liveFormatted.formatted === '实时加粗' && liveLiteral.formatted === null && liveLiteral.text === '起始**实时加粗**' &&
    liveRedone.formatted === '实时加粗', { liveFormatted, liveLiteral, liveRedone });

  await run(`(async () => {
    const a = window.__app;
    await a.openText(${JSON.stringify('abcdef\n')}, 'rich-range-history.md', null);
    a.editor.enter(0, { caretOffset: 1 });
    const first = a.editor.activeView().querySelector('p').firstChild;
    const second = first.splitText(2);
    getSelection().setBaseAndExtent(second, 2, first, 1);
  })()`);
  await sendKey('B', ['control']);
  const rangeBold = await richHistoryState('strong,b');
  await sendKey('Z', ['control']);
  const rangeUndo = await run(`(() => {
    const a = window.__app, sel = getSelection();
    return { selected: sel.toString(), anchor: sel.anchorOffset, focus: sel.focusOffset,
      sameNode: sel.anchorNode === sel.focusNode, dirty: a.dirty };
  })()`);
  await sendKey('Z', ['control', 'shift']);
  const rangeRedo = await richHistoryState('strong,b');
  rec('rich history restores a backward selection spanning split text nodes',
    rangeBold.formatted === 'bcd' && rangeUndo.selected === 'bcd' && rangeUndo.sameNode &&
    rangeUndo.anchor === 4 && rangeUndo.focus === 1 && !rangeUndo.dirty && rangeRedo.formatted === 'bcd',
    { rangeBold, rangeUndo, rangeRedo });

  await run(`(async () => {
    const a = window.__app;
    await a.openText('', 'custom-delimiter-history.md', null);
    a.editor.enter(0, { atStart: true });
  })()`);
  await sendChars('__自定义__');
  await sendKey('Z', ['control']);
  await sendKey('Z', ['control', 'shift']);
  const customBold = await run(`(() => {
    const editor = window.__app.editor, owner = editor.activeView().querySelector('strong');
    if (!owner) return null;
    editor.placeCaretInInlineOwner(owner, true);
    const group = editor.inlineMarkerGroupFor(owner);
    return { body: owner.textContent, open: group.spans.open.textContent, close: group.spans.close.textContent };
  })()`);
  rec('rich history keeps custom inline delimiter attributes',
    customBold && customBold.body === '自定义' && customBold.open === '__' && customBold.close === '__', customBold);

  await run(`(async () => {
    const a = window.__app;
    await a.openText('', 'rich-ime-history.md', null);
    a.editor.enter(0, { atStart: true });
  })()`);
  await sendChars('a');
  const debug = win.webContents.debugger;
  debug.attach('1.3');
  try {
    await debug.sendCommand('Input.imeSetComposition', { text: 'sh', selectionStart: 2, selectionEnd: 2 });
    await debug.sendCommand('Input.imeSetComposition', { text: 'shuju', selectionStart: 5, selectionEnd: 5 });
    await debug.sendCommand('Input.insertText', { text: '数据' });
  } finally {
    debug.detach();
  }
  await sendChars('b');
  const imeTyped = await richHistoryState('p');
  await sendKey('Z', ['control']);
  const imeUndoTyping = await richHistoryState('p');
  await sendKey('Z', ['control']);
  const imeUndoCommit = await richHistoryState('p');
  await sendKey('Z', ['control', 'shift']);
  const imeRedoCommit = await richHistoryState('p');
  rec('rich IME composition is one undo step between ordinary input',
    imeTyped.text === 'a数据b' && imeUndoTyping.text === 'a数据' && imeUndoCommit.text === 'a' &&
    imeRedoCommit.text === 'a数据', { imeTyped, imeUndoTyping, imeUndoCommit, imeRedoCommit });

  async function sendBeforeInputHistory(inputType) {
    return run(`(() => {
      const view = window.__app.editor.activeView();
      const event = new InputEvent('beforeinput', { inputType: ${JSON.stringify(inputType)}, bubbles: true, cancelable: true });
      view.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
  }
  await run(`(async () => {
    const a = window.__app;
    await a.openText('', 'heading-trigger-history.md', null);
    a.editor.enter(0, { atStart: true });
  })()`);
  await sendChars('# ');
  const headingFormatted = await richHistoryState('h1');
  const caughtUndo = await sendBeforeInputHistory('historyUndo');
  const headingLiteral = await richHistoryState('h1');
  const caughtRedo = await sendBeforeInputHistory('historyRedo');
  const headingRedone = await richHistoryState('h1');
  rec('beforeinput undo and redo restore literal heading prefixes and their formatted blocks',
    headingFormatted.formatted !== null && caughtUndo && headingLiteral.formatted === null &&
    headingLiteral.text.replace(/\u00a0/g, ' ') === '# ' && caughtRedo && headingRedone.formatted !== null,
    { headingFormatted, headingLiteral, headingRedone, caughtUndo, caughtRedo });

  const splitSource = '第一段第二段\n';
  await run(`(async () => {
    const a = window.__app;
    await a.openText(${JSON.stringify(splitSource)}, 'rich-split-history.md', null);
    a.editor.enter(0, { caretOffset: 3 });
  })()`);
  await sendKey('Return');
  const splitRich = await richHistoryState('p');
  await sendChars('新增');
  const typedRich = await richHistoryState('p');
  await sendKey('Z', ['control']);
  const localUndo = await richHistoryState('p');
  await sendKey('Z', ['control']);
  const splitUndo = await run('({ raw: window.__app.serialize(), dirty: window.__app.dirty, editing: window.__app.editor.editing })');
  await run('window.__app.editor.enter(0, { atStart: true })');
  const splitCanRedo = await richHistoryState('p');
  await sendKey('Y', ['control']);
  const splitRedo = await run('({ raw: window.__app.serialize(), dirty: window.__app.dirty, editing: window.__app.editor.editing })');
  rec('rich history falls through to document undo and redo for an Enter split',
    splitRich.editing === 2 && splitRich.text === '第二段' && typedRich.text === '新增第二段' &&
    localUndo.editing === 2 && localUndo.text === '第二段' && localUndo.dirty && !localUndo.changed &&
    splitUndo.raw === splitSource && !splitUndo.dirty && splitUndo.editing === -1 &&
    !splitCanRedo.redoDisabled && splitRedo.raw === '第一段\n\n第二段\n' && splitRedo.dirty && splitRedo.editing === -1,
    { splitRich, typedRich, localUndo, splitUndo, splitCanRedo, splitRedo });

  const quoteSource = '> 第一层\n> > 内层\n> >\n> >\n> > 尾段\n';
  await run(`(async () => {
    const a = window.__app;
    await a.openText(${JSON.stringify(quoteSource)}, 'rich-quote-history.md', null);
    a.editor.enter(0, { atStart: false });
  })()`);
  const quoteState = () => run(`(() => {
    const a = window.__app, view = a.editor.activeView();
    return {
      raw: MF.viewToMarkdown(view, { hadNewline: true }),
      markers: Array.from(view.querySelectorAll('.mf-quote-marker'), m => [m.textContent, m.contentEditable]),
      nested: view.querySelectorAll('blockquote blockquote').length,
      empty: view.querySelectorAll('blockquote p > br').length, dirty: a.dirty
    };
  })()`);
  const quoteBefore = await quoteState();
  await sendKey('Return');
  const quoteEdited = await quoteState();
  await sendKey('Z', ['control']);
  const quoteUndo = await quoteState();
  await sendKey('Z', ['control', 'shift']);
  const quoteRedo = await quoteState();
  await sendKey('Z', ['control']);
  rec('rich history preserves nested quote depth, editable markers and empty lines',
    quoteBefore.nested > 0 && quoteBefore.empty > 0 && quoteEdited.raw !== quoteBefore.raw &&
    JSON.stringify(quoteUndo) === JSON.stringify(quoteBefore) && JSON.stringify(quoteRedo) === JSON.stringify(quoteEdited) &&
    await run('window.__app.serialize()') === quoteSource, { quoteBefore, quoteEdited, quoteUndo, quoteRedo });

  await run(`(async () => {
    const a = window.__app;
    await a.openText(${JSON.stringify('start\n')}, 'raw-history-bridge.md', null);
    a.setMode('source');
    a.applyEdit(0, ${JSON.stringify('baseline\n')});
    a.editor.enter(0, { atStart: false });
  })()`);
  await sendChars('X');
  await sendKey('Z', ['control']);
  const rawUndo = await run(`(() => {
    const a = window.__app;
    return { value: document.querySelector('.mf-src').value, changed: a.editor.changed, dirty: a.dirty };
  })()`);
  await sendKey('Y', ['control']);
  const rawRedo = await run("document.querySelector('.mf-src').value");
  await sendKey('Z', ['control']);
  await sendKey('Z', ['control']);
  const rawDocumentUndo = await run(`(() => {
    const a = window.__app;
    const state = { editing: a.editor.editing, dirty: a.dirty, raw: a.serialize() };
    a.setMode('live');
    return state;
  })()`);
  rec('source textarea native history restores its baseline and falls through to document undo',
    rawUndo.value === 'baseline' && !rawUndo.changed && rawUndo.dirty && rawRedo === 'baselineX' &&
    rawDocumentUndo.raw === 'start\n' && !rawDocumentUndo.dirty && rawDocumentUndo.editing === -1,
    { rawUndo, rawRedo, rawDocumentUndo });

  const selMd = [
    '第一段文字：这是一段用于测试跨段落拖拽选择的正文，含[链接测试](https://example.com)与脚注[^1]。',
    '',
    '第二段文字：从已进入编辑态的段落向下或向上拖选，应流畅跨越段落边界。',
    '',
    '第三段文字：继续跨越多个段落依然完整选中。',
    '',
    '[^1]: 示例脚注定义。',
    ''
  ].join('\n');
  await run('window.__app.openText(' + JSON.stringify(selMd) + ', "cross-select.md", null)');
  await wait(120);
  const selCoords = await run('(function(){ var out=[]; document.querySelectorAll("#write .mf-block").forEach(function(b){ var p=b.querySelector(".mf-p"); if(!p)return; var r=p.getBoundingClientRect(); out.push({idx:Number(b.getAttribute("data-idx")),x:Math.round(r.left+40),y:Math.round(r.top+r.height/2),left:Math.round(r.left)}); }); return out; })()');
  await sendMouseClick(selCoords[0].x, selCoords[0].y);
  const crossDown = await sendMouseDrag(selCoords[0].x + 70, selCoords[0].y, selCoords[0].x + 70, selCoords[1].y, false);
  await run('window.__app.hideFloatingBar(); window.getSelection().removeAllRanges();');
  await sendMouseClick(selCoords[0].x, selCoords[0].y);
  const crossMulti = await sendMouseDrag(selCoords[0].x, selCoords[0].y, selCoords[2].x + 120, selCoords[2].y, false);
  await run('window.__app.hideFloatingBar(); window.getSelection().removeAllRanges();');
  await sendMouseClick(selCoords[1].x, selCoords[1].y);
  const crossUp = await sendMouseDrag(selCoords[1].x + 120, selCoords[1].y, selCoords[0].x, selCoords[0].y, false);
  await run('window.__app.hideFloatingBar(); window.getSelection().removeAllRanges();');
  await sendMouseClick(selCoords[0].x, selCoords[0].y);
  await run('document.execCommand("insertText", false, "新字"); window.__app.editor.markChanged();');
  await wait(20);
  const crossDirty = await sendMouseDrag(selCoords[0].x, selCoords[0].y, selCoords[1].x + 120, selCoords[1].y, false);
  const crossDirtyRaw = await run('window.__app.serialize()');
  await run('window.__app.editor.commit(false); window.getSelection().removeAllRanges();');
  await wait(25);
  const linkPt = await run('(function(){ var a=document.querySelector("#write a.mf-link"); var r=a.getBoundingClientRect(); return {x:Math.round(r.left+10),y:Math.round(r.top+r.height/2)}; })()');
  const crossFromLink = await sendMouseDrag(linkPt.x, linkPt.y, selCoords[1].x + 120, selCoords[1].y, true);
  const fnPt = await run('(function(){ var f=document.querySelector("#write .mf-fnref"); var r=f.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()');
  const crossFromFn = await sendMouseDrag(fnPt.x, fnPt.y, selCoords[1].x + 120, selCoords[1].y, true);
  rec('cross-paragraph mouse drag from active editing block selects across paragraphs (down, multi, up, dirty, link, fnref)',
    !crossDown.collapsed && crossDown.text.indexOf('第二段') >= 0 &&
    crossMulti.text.indexOf('第二段') >= 0 && crossMulti.text.indexOf('第三段') >= 0 &&
    crossUp.text.indexOf('跨段落') >= 0 && crossUp.text.indexOf('第二段') >= 0 &&
    crossDirty.text.indexOf('第二段') >= 0 && crossDirtyRaw.indexOf('新字') >= 0 &&
    crossFromLink.text.indexOf('第二段') >= 0 &&
    crossFromFn.text.indexOf('第二段') >= 0,
    { down: crossDown.text.length, multi: crossMulti.text.length, up: crossUp.text.length, dirty: crossDirty.text.length, fromLink: crossFromLink.text.length, fromFn: crossFromFn.text.length });

  async function paragraphPoint(label, edge) {
    return run(`(() => {
      const p = Array.from(document.querySelectorAll('#write .mf-p')).find(p => p.textContent.startsWith(${JSON.stringify(label)}));
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      const edge = ${JSON.stringify(edge)};
      const node = edge === 'end' ? nodes[nodes.length - 1] : nodes[0];
      const offset = edge === 'end' ? node.length : edge;
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      const adjust = edge === 'end' ? 2 : (offset === 0 ? -1 : 0);
      return { x: Math.round(rect.left + adjust), y: Math.round(rect.top + rect.height / 2) };
    })()`);
  }
  async function clickParagraph(label, edge, modifiers) {
    const pt = await paragraphPoint(label, edge);
    await sendMouseClick(pt.x, pt.y, modifiers);
  }
  const docSelectionState = () => run(`(() => {
    const a = window.__app, e = a.editor, s = getSelection();
    return { bounds: e.getDocSelectionBounds(), anchor: e._selAnchor, editing: e.editing,
      collapsed: s.isCollapsed, text: s.toString().slice(0, 90), nodes: a.virt.nodes.size };
  })()`);
  const readClipboardText = () => clipboard.readText().replace(/\r\n/g, '\n');
  const previousClipboardText = clipboard.readText(), previousClipboardHtml = clipboard.readHTML();
  try {
    const shiftMd = 'Alpha start\n\nBravo anchor\n\nCharlie middle\n\nDelta final\n';
    await run(`window.__app.settings.clickMode = "single"; window.__app.openText(${JSON.stringify(shiftMd)}, "shift-click.md", null)`);
    await clickParagraph('Bravo', 6);
    const originalAnchor = await docSelectionState();
    await clickParagraph('Bravo', 'end', ['shift']);
    const withinBlock = await docSelectionState();
    await clickParagraph('Charlie', 'end', ['shift']);
    const forward = await docSelectionState();
    win.webContents.copy();
    await wait(60);
    const forwardCopy = readClipboardText();
    await clickParagraph('Delta', 'end', ['shift']);
    const expanded = await docSelectionState();
    await clickParagraph('Charlie', 'end', ['shift']);
    const shrunk = await docSelectionState();
    await clickParagraph('Alpha', 0, ['shift']);
    const reversed = await docSelectionState();
    win.webContents.copy();
    await wait(60);
    const reverseCopy = readClipboardText();
    rec('real Shift+Click preserves rich single-block selection and extends, shrinks and reverses a cross-block selection',
      originalAnchor.editing >= 0 && withinBlock.editing === originalAnchor.editing && withinBlock.text === 'anchor' &&
      !forward.collapsed && forward.editing === -1 && forwardCopy === 'anchor\n\nCharlie middle' &&
      expanded.bounds?.end.blockIdx > forward.bounds?.end.blockIdx &&
      shrunk.bounds?.end.blockIdx === forward.bounds?.end.blockIdx &&
      !reversed.collapsed && reversed.editing === -1 && reversed.bounds?.reversed &&
      reverseCopy === 'Alpha start\n\nBravo ',
      { originalAnchor, withinBlock, forward, expanded, shrunk, reversed, forwardCopy, reverseCopy });

    const filler = ' A belief asks for reasons, and our reasons in turn invite new questions about what we know.'.repeat(6);
    const book = [];
    const paragraphIndex = [];
    const label = n => 'P' + String(n).padStart(4, '0') + ':';
    for (let n = 1; n <= 660; n++) {
      if (n % 25 === 0) {
        book.push(
          { md: '## Chapter ' + n, plain: 'Chapter ' + n },
          { md: '> **Question:** What makes a belief justified?', plain: 'Question: What makes a belief justified?' },
          { md: '- **Testimony**\n- [x] Evidence', plain: 'Testimony\nEvidence' },
          { md: '```js\nconst evidence = true;\n```', plain: 'const evidence = true;' },
          { md: '| Claim | Reason |\n|---|---|\n| true | _test_ |', plain: 'Claim\tReason\ntrue\ttest' },
          { md: '$$\nx^2 + y^2\n$$', plain: 'x^2 + y^2' }
        );
      }
      paragraphIndex[n] = book.length;
      book.push({
        md: label(n) + ' The **argument** and its *premises*.' + filler,
        plain: label(n) + ' The argument and its premises.' + filler
      });
    }
    const markdownThrough = n => book.slice(0, paragraphIndex[n] + 1).map(({ md }) => md + '\n').join('\n\n');
    const plainThrough = n => book.slice(0, paragraphIndex[n] + 1).map(({ plain }) => plain).join('\n\n');
    const bookMd = markdownThrough(660);
    const bookBlocks = await run(`(async () => {
      const a = window.__app;
      await a.openText(${JSON.stringify(bookMd)}, 'long-selection.md', null);
      return { total: a.blocks.length, mounted: a.virt.nodes.size };
    })()`);
    async function scrollToParagraph(n) {
      await run(`(() => {
        const a = window.__app;
        const idx = a.blocks.findIndex(b => b.type === 'paragraph' && MF.blockText(a.li, b).startsWith(${JSON.stringify(label(n))}));
        a.virt.scrollToIndex(idx, 'start');
      })()`);
      await wait(70);
    }
    await clickParagraph(label(1), 7);
    const bookAnchor = await docSelectionState();
    const bar = await run(`(() => {
      const el = window.__app.dom.scroller, r = el.getBoundingClientRect();
      return { x: Math.floor(r.right - 3), y: Math.round(r.top + 7),
        farY: Math.round(r.top + r.height * 0.62), width: el.offsetWidth - el.clientWidth };
    })()`);
    await sendMouseDrag(bar.x, bar.y, bar.x, bar.farY, false);
    const scrollbarMoved = await run('window.__app.dom.scroller.scrollTop > 10000 && !window.__app.editor.mouseSelecting');
    await scrollToParagraph(400);
    const anchorRecycled = await run('!window.__app.virt.nodes.has(0)');
    await clickParagraph(label(400), 'end', ['shift']);
    const bookSelected = await docSelectionState();
    await scrollToParagraph(200);
    const bookMiddle = await docSelectionState();
    const expectedBookText = plainThrough(400).slice(7);
    const expectedBookMd = markdownThrough(400).slice(7);
    clipboard.clear();
    win.webContents.copy();
    await wait(100);
    const copiedBook = readClipboardText();
    const copiedBookHtml = clipboard.readHTML();
    rec('scrollbar drag preserves the anchor and Shift+Click selects 400 paragraphs across recycled blocks',
      Buffer.byteLength(bookMd) > 300000 && bookBlocks.total > 600 && bookBlocks.mounted < 80 &&
      bar.width > 0 && scrollbarMoved && bookAnchor.anchor?.charOffset === 7 && anchorRecycled &&
      !bookSelected.collapsed && bookSelected.editing === -1 && bookSelected.nodes < 80 &&
      !bookMiddle.collapsed && bookMiddle.nodes < 80 && copiedBook === expectedBookText &&
      copiedBookHtml.includes('<pre><code>const evidence = true;') && !copiedBookHtml.includes('mf-code-bar'),
      { bookBlocks, bar, scrollbarMoved, bookAnchor, anchorRecycled, bookSelected, bookMiddle,
        plainLen: copiedBook.length, expectedLen: expectedBookText.length, firstDifference: [...expectedBookText].findIndex((c, i) => c !== copiedBook[i]) });

    await scrollToParagraph(640);
    const bookOffscreen = await docSelectionState();
    clipboard.clear();
    await sendKey('C', ['control']);
    await wait(100);
    const copiedOffscreen = readClipboardText();
    await sendKey('X', ['control']);
    await wait(100);
    const cutOffscreen = await run('window.__app.serialize()');
    rec('offscreen Ctrl+X deletes across recycled blocks and keeps the unselected prefix and suffix',
      cutOffscreen === 'P0001: \n' + bookMd.slice(expectedBookMd.length + 7) && readClipboardText() === expectedBookText,
      { remainingLength: cutOffscreen.length, prefix: cutOffscreen.slice(0, 80) });
    await run('window.__app.newFile()');
    await wait(75);
    win.webContents.paste();
    await wait(160);
    const pastedBook = await run('window.__app.serialize()');
    rec('offscreen Ctrl+C preserves the entire clipboard payload and native Paste restores Markdown in a new file',
      bookOffscreen.collapsed && bookOffscreen.bounds?.start.blockIdx === 0 &&
      copiedOffscreen === expectedBookText && pastedBook === expectedBookMd,
      { bookOffscreen, copiedLength: copiedOffscreen.length, pastedLength: pastedBook.length,
        expectedLength: expectedBookMd.length, firstDifference: [...expectedBookMd].findIndex((c, i) => c !== pastedBook[i]) });

    await run(`window.__app.openText(${JSON.stringify(bookMd)}, 'long-drag.md', null)`);
    const dragStart = await paragraphPoint(label(1), 0);
    win.webContents.sendInputEvent({ type: 'mouseDown', ...dragStart, button: 'left', clickCount: 1 });
    await wait(25);
    win.webContents.sendInputEvent({ type: 'mouseWheel', ...dragStart, deltaY: -41000, deltaX: 0, modifiers: ['leftButtonDown'] });
    await wait(180); // Let Chromium finish the synthetic wheel gesture before moving the pointer.
    let wheelDrag;
    for (let i = 0; i < 60; i++) {
      await wait(30);
      wheelDrag = await docSelectionState();
      if (wheelDrag.bounds?.end.blockIdx > 120) break;
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      await scrollToParagraph(300);
      if (await run(`Array.from(document.querySelectorAll('#write .mf-p')).some(p => p.textContent.startsWith(${JSON.stringify(label(300))}))`)) break;
    }
    const dragTail = await paragraphPoint(label(300), 'end');
    win.webContents.sendInputEvent({ type: 'mouseMove', ...dragTail, modifiers: ['leftButtonDown'] });
    await wait(30);
    win.webContents.sendInputEvent({ type: 'mouseUp', ...dragTail, button: 'left', clickCount: 1 });
    await wait(60);
    const dragSelection = await docSelectionState();
    clipboard.clear();
    win.webContents.copy();
    await wait(80);
    const dragCopy = readClipboardText();
    win.focus();
    win.webContents.focus();
    await sendKey('C', ['control', 'shift']);
    await wait(80);
    const dragMarkdown = readClipboardText();
    rec('held left-button wheel drag crosses virtual windows and copies complete text and Markdown',
      wheelDrag.bounds?.end.blockIdx > 120 && dragSelection.bounds?.end.blockIdx > 120 &&
      !dragSelection.collapsed && dragSelection.editing === -1 && dragSelection.nodes < 80 &&
      dragCopy === plainThrough(300) && dragMarkdown === markdownThrough(300),
      { wheelDrag, dragSelection, plainLength: dragCopy.length, markdownLength: dragMarkdown.length });

    await run('window.__app.setMode("source")');
    await sendKey('A', ['control']);
    const sourceSelection = await docSelectionState();
    clipboard.clear();
    win.webContents.cut();
    await wait(100);
    const sourceCut = readClipboardText();
    const sourceAfterCut = await run('window.__app.serialize()');
    await run('window.__app.editor.commit(false); window.__app.undo()');
    const sourceAfterUndo = await run('window.__app.serialize()');
    rec('source-mode Ctrl+A cuts the full virtual document and document undo restores the exact source',
      sourceSelection.bounds?.start.blockIdx === 0 && sourceSelection.nodes < 80 &&
      sourceCut === bookMd && sourceAfterCut === '' && sourceAfterUndo === bookMd,
      { sourceSelection, cutLength: sourceCut.length, restoredLength: sourceAfterUndo.length });
    await run('window.__app.setMode("live")');

    const replaceMd = 'beforeLEFT\n\ncenter\n\nRIGHTafter\n';
    const pasteMd = '## Pasted\n\n\n\n**body**\n\n> End';
    await run(`window.__app.openText(${JSON.stringify(replaceMd)}, 'replace-selection.md', null)`);
    await clickParagraph('beforeLEFT', 6);
    await clickParagraph('RIGHTafter', 5, ['shift']);
    clipboard.writeText(pasteMd);
    win.webContents.paste();
    await wait(75);
    const replaced = await run('window.__app.serialize()');
    rec('native Paste replaces a cross-block selection and preserves internal blank lines',
      replaced === 'before\n\n' + pasteMd + '\n\nafter\n', replaced);
  } finally {
    if (previousClipboardHtml) clipboard.write({ text: previousClipboardText, html: previousClipboardHtml });
    else if (previousClipboardText) clipboard.writeText(previousClipboardText);
    else clipboard.clear();
  }

  // Footnote reference: unescaped [] typing, live [^6], editable [^ / ] delimiters, toolbar button & Ctrl+Click jump
  const liveMdExpr = '(window.__app.editor.syncMarkerState(), MF.viewToMarkdown(window.__app.editor.activeView(), {hadNewline:true}).trim())';
  await run('window.__app.openText("测试正文"+String.fromCharCode(10),"fn-literal.md",null)');
  await wait(40);
  await run('window.__app.editor.enter(0,{atStart:false})');
  await sendChars('[说明]与[^6]');
  await wait(30);
  const fnLiveTyped = await run('({raw:' + liveMdExpr + ',refs:document.querySelectorAll("#write .mf-fnref").length,fnId:document.querySelector("#write .mf-fnref")&&document.querySelector("#write .mf-fnref").getAttribute("data-fn-id")})');
  await sendKey('Backspace');
  const fnAfterBs1 = await run(liveMdExpr);
  await sendKey('Backspace');
  await sendKey('Backspace');
  await sendKey('Backspace');
  const fnAfterBs4 = await run('({live:' + liveMdExpr + ',refs:document.querySelectorAll("#write .mf-fnref").length,raw:window.__app.serialize().trim()})');

  await run('window.__app.openText("测试正文"+String.fromCharCode(10),"fn-toolbar.md",null)');
  await wait(40);
  await run('window.__app.editor.enter(0,{atStart:false}); document.querySelector("#toolbar [data-act=footnote]").click();');
  await wait(30);
  const fnBtnState = await run('(function(){ var open=document.querySelector("#write .mf-delimiter-open"),close=document.querySelector("#write .mf-delimiter-close"),s=window.getSelection(),anc=s&&s.anchorNode&&(s.anchorNode.nodeType===1?s.anchorNode:s.anchorNode.parentElement); return {open:open&&open.textContent,close:close&&close.textContent,openCe:open&&open.contentEditable,closeCe:close&&close.contentEditable,inFn:!!(anc&&anc.closest(".mf-fnref")),active:document.querySelector("#toolbar [data-act=footnote]").classList.contains("active")}; })()');
  await sendChars('6');
  await wait(40);
  await shot('28-footnote-inline-edit');
  await sendKey('Enter');
  await sendChars('后续');
  const fnToolbarAfter = await run('({delims:document.querySelectorAll("#write .mf-delimiter").length,raw:window.__app.serialize().trim()})');

  const fnParts = ['这是一段包含脚注引用的正文[^6]。'];
  for (let fi = 0; fi < 45; fi++) fnParts.push('脚注测试填充段落 ' + fi + ' 用于验证单击编辑不跳转与 Ctrl+单击精准跳转。');
  fnParts.push('[^6]: 第 6 号脚注说明。\n[^9]: 第 9 号脚注说明。\n[^10]: 第 10 号脚注说明。');
  await run('window.__app.openText(' + JSON.stringify(fnParts.join('\n\n') + '\n') + ', "fn-jump.md", null)');
  await wait(100);
  const fn6Pt = await run('(function(){ var el=document.querySelector("#write .mf-fnref"); var r=el.getBoundingClientRect(); return {x:Math.round(r.right-2),y:Math.round(r.top+r.height/2)}; })()');
  await sendMouseClick(fn6Pt.x, fn6Pt.y);
  const fnPlainClick = await run('(function(){ var s=window.getSelection(),anc=s&&s.anchorNode&&(s.anchorNode.nodeType===1?s.anchorNode:s.anchorNode.parentElement),open=document.querySelector("#write .mf-delimiter-open"),close=document.querySelector("#write .mf-delimiter-close"); return {scrollTop:Math.round(window.__app.dom.scroller.scrollTop),inFn:!!(anc&&anc.closest(".mf-fnref")),open:open&&open.textContent,close:close&&close.textContent}; })()');
  await sendKey('Backspace');
  await sendChars('9');
  const fnInlineEdited = await run('window.__app.serialize().split("\\n")[0]');
  await run('window.__app.dom.scroller.scrollTop=0; window.__app.virt.render(true,true);');
  await wait(40);
  const fn9Pt = await run('(function(){ var el=document.querySelector("#write .mf-fnref"); var r=el.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()');
  await sendMouseClick(fn9Pt.x, fn9Pt.y, ['control']);
  await wait(80);
  const fnCtrlJump = await run('(function(){ var a=window.__app,def=document.getElementById("fn-9"),r=def&&def.getBoundingClientRect(),sr=a.dom.scroller.getBoundingClientRect(),defs=Array.from(document.querySelectorAll("#write .mf-footnote-def")); return {scrollTop:Math.round(a.dom.scroller.scrollTop),found:!!def,inView:!!(r&&r.top>=sr.top-4&&r.bottom<=sr.bottom+4),defIds:defs.map(function(d){return d.id;}),noStrayRef:defs.every(function(d){return !d.querySelector(".mf-fnref");})}; })()');
  const fnBackPt = await run('(function(){ var b=document.querySelector("#fn-9 .mf-fn-back"); var r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()');
  await sendMouseClick(fnBackPt.x, fnBackPt.y);
  await wait(60);
  const fnBackJump = await run('({scrollTop:Math.round(window.__app.dom.scroller.scrollTop),refFound:!!document.getElementById("fnref-9")})');

  // Cursor touching [6] reveals delimiters; editing/deleting [^ or ] persists verbatim and unwraps cleanly
  await run('window.__app.openText("测试[^6]结束"+String.fromCharCode(10),"fn-delim-edit.md",null)');
  await wait(40);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:true}); var p=document.querySelector("#write .mf-p"); var t=Array.from(p.childNodes).find(function(n){return n.nodeType===3&&n.nodeValue.indexOf("测试")>=0;}); var r=document.createRange(); r.setStart(t,t.nodeValue.length); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); a.editor.updateContext(); })()');
  const fnTouchReveal = await run('({open:document.querySelector("#write .mf-delimiter-open")&&document.querySelector("#write .mf-delimiter-open").textContent,close:document.querySelector("#write .mf-delimiter-close")&&document.querySelector("#write .mf-delimiter-close").textContent})');
  // Walk right into [^6] -> ^ -> 6, then delete ^ to turn [^6] into literal [6]
  await sendKey('Right');
  await sendKey('Right');
  await sendKey('Backspace');
  const fnCaretEditedOpen = await run(liveMdExpr);
  await run('window.__app.editor.placeCaret(window.__app.editor.activeView(), true); window.__app.editor.updateContext();');
  const fnUnwrappedOpen = await run('({refs:document.querySelectorAll("#write .mf-fnref").length,text:document.querySelector("#write .mf-p").textContent.replace(/\\u200b/g,""),raw:window.__app.serialize().trim()})');

  await run('window.__app.openText("右界定符[^6]结束"+String.fromCharCode(10),"fn-delim-close.md",null)');
  await wait(40);
  const fnClosePt = await run('(function(){ var el=document.querySelector("#write .mf-fnref"); var r=el.getBoundingClientRect(); return {x:Math.round(r.right-2),y:Math.round(r.top+r.height/2)}; })()');
  await sendMouseClick(fnClosePt.x, fnClosePt.y);
  await sendKey('Delete');
  const fnDeletedClose = await run(liveMdExpr);
  await run('window.__app.editor.commit(false)');
  const fnUnwrappedClose = await run('({refs:document.querySelectorAll("#write .mf-fnref").length,raw:window.__app.serialize().trim()})');

  await run('window.__app.openText("正文12结束"+String.fromCharCode(10),"fn-sel.md",null)');
  await wait(30);
  await run('var v=window.__app.dom.content.querySelector(".mf-view"); window.__app.editor.selectText(v,"12"); document.querySelector("#float-bar [data-act=footnote]").click();');
  await wait(25);
  const fnFromSel = await run('window.__app.serialize().trim()');

  await run('window.__app.openText("源码段落"+String.fromCharCode(10),"fn-src.md",null); window.__app.setMode("source"); window.__app.editor.enter(0,{atStart:false}); document.querySelector("#toolbar [data-act=footnote]").click();');
  await wait(25);
  const fnSource = await run('(function(){ var ta=document.querySelector("#write .mf-src"); return {val:ta&&ta.value,s:ta&&ta.selectionStart,e:ta&&ta.selectionEnd}; })()');
  await run('window.__app.setMode("live")');

  rec('brackets stay unescaped, live [^6] renders & backspaces char-by-char, and toolbar inserts editable delimiters',
    fnLiveTyped.raw === '测试正文[说明]与[^6]' && fnLiveTyped.refs === 1 && fnLiveTyped.fnId === '6' &&
    fnAfterBs1 === '测试正文[说明]与[^6' &&
    fnAfterBs4.live === '测试正文[说明]与' && fnAfterBs4.raw === '测试正文[说明]与' && fnAfterBs4.refs === 0 &&
    fnBtnState.open === '[^' && fnBtnState.close === ']' && fnBtnState.openCe === 'true' && fnBtnState.closeCe === 'true' && fnBtnState.inFn && fnBtnState.active &&
    fnToolbarAfter.raw === '测试正文[^6]后续' && fnToolbarAfter.delims === 0 &&
    fnFromSel === '正文[^12]结束' &&
    fnSource.val === '源码段落[^]' && fnSource.s === 6 && fnSource.e === 6,
    { fnLiveTyped, fnAfterBs1, fnAfterBs4, fnBtnState, fnToolbarAfter, fnFromSel, fnSource });

  rec('touching or clicking [6] reveals editable [^ / ] delimiters without jumping; Ctrl+click jumps to consecutive footnote defs and back',
    fnPlainClick.scrollTop === 0 && fnPlainClick.inFn && fnPlainClick.open === '[^' && fnPlainClick.close === ']' &&
    fnInlineEdited === '这是一段包含脚注引用的正文[^9]。' &&
    fnCtrlJump.scrollTop > 300 && fnCtrlJump.found && fnCtrlJump.inView &&
    fnCtrlJump.defIds.join(',') === 'fn-6,fn-9,fn-10' && fnCtrlJump.noStrayRef &&
    fnBackJump.scrollTop < 120 && fnBackJump.refFound &&
    fnTouchReveal.open === '[^' && fnTouchReveal.close === ']' &&
    fnCaretEditedOpen === '测试[6]结束' &&
    fnUnwrappedOpen.refs === 0 && fnUnwrappedOpen.text === '测试[6]结束' && fnUnwrappedOpen.raw === '测试[6]结束' &&
    fnDeletedClose === '右界定符[^6结束' &&
    fnUnwrappedClose.refs === 0 && fnUnwrappedClose.raw === '右界定符[^6结束',
    { fnPlainClick, fnInlineEdited, fnCtrlJump, fnBackJump, fnTouchReveal, fnCaretEditedOpen, fnUnwrappedOpen, fnDeletedClose, fnUnwrappedClose });

  /* ============ Empty-doc top breathing margin, select-all Backspace & empty-line navigation (v2.1.4) ============ */
  await run('window.__app.newFile()');
  await wait(120);
  await shot('29-empty-doc');
  const emptyLayout = await run('(function(){ var a=window.__app,sc=a.dom.scroller.getBoundingClientRect(),b0=a.virt.nodes.get(0),b0r=b0.getBoundingClientRect(),v0=b0.querySelector(".mf-view"),sel=getSelection(),rr=sel.rangeCount?sel.getRangeAt(0).getBoundingClientRect():null; return { deltaTop:Math.round(b0r.top-sc.top), caretDelta:rr?Math.round(rr.top-sc.top):0, b0H:Math.round(b0r.height), hasEmpty:b0.classList.contains("mf-empty-block"), hasPlaceholder:getComputedStyle(v0,"::before").content!=="none", editing:a.editor.editing, dirty:a.dirty }; })()');
  // Pressing Backspace on untouched empty doc stays clean and does not mark dirty
  await sendKey('Backspace');
  const bsOnUntouched = await run('({ dirty: window.__app.dirty, editing: window.__app.editor.editing, hasEmpty: window.__app.virt.nodes.get(0).classList.contains("mf-empty-block") })');
  // IME compositionstart immediately hides placeholder; cancelled composition restores it
  const imeEmpty = await run('(function(){ var a=window.__app,b0=a.virt.nodes.get(0),v0=b0.querySelector(".mf-view"); v0.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true})); var hiddenDuring=!b0.classList.contains("mf-empty-block"); v0.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:""})); a.editor.syncEmptyBlockState(0,v0); var restoredAfter=b0.classList.contains("mf-empty-block"); return { hiddenDuring:hiddenDuring, restoredAfter:restoredAfter }; })()');
  // Typing immediately hides placeholder
  await sendChars('顶部首行内容');
  const emptyTyped = await run('(function(){ var a=window.__app,b0=a.virt.nodes.get(0),v0=b0.querySelector(".mf-view"); return { hasEmpty:b0.classList.contains("mf-empty-block"), placeholderGone:getComputedStyle(v0,"::before").content==="none", text:v0.textContent.replace(/\\u200b/g,"") }; })()');
  // Clicking in the 48px top margin after blur re-enters block 0
  await run('window.__app.editor.commit(false)');
  await wait(30);
  const topMarginPt = await run('(function(){ var sc=window.__app.dom.scroller.getBoundingClientRect(); return { x:Math.round(sc.left+260), y:Math.round(sc.top+16) }; })()');
  await sendMouseClick(topMarginPt.x, topMarginPt.y);
  const topMarginClick = await run('({ editing: window.__app.editor.editing, rich: window.__app.editor.rich })');
  rec('empty document has comfortable top breathing margin, clean placeholder toggle & top-margin click focus',
    emptyLayout.deltaTop >= 40 && emptyLayout.caretDelta >= 40 && emptyLayout.b0H <= 48 &&
    emptyLayout.hasEmpty && emptyLayout.hasPlaceholder && emptyLayout.editing === 0 && !emptyLayout.dirty &&
    !bsOnUntouched.dirty && bsOnUntouched.editing === 0 && bsOnUntouched.hasEmpty &&
    imeEmpty.hiddenDuring && imeEmpty.restoredAfter &&
    !emptyTyped.hasEmpty && emptyTyped.placeholderGone && emptyTyped.text === '顶部首行内容' &&
    topMarginClick.editing === 0 && topMarginClick.rich,
    { emptyLayout, bsOnUntouched, imeEmpty, emptyTyped, topMarginClick });

  // Bug 2: Select-all + Backspace via Ctrl+A, footnote-bearing line, drag-below, drag-above, drag-from-margin, blurred selectAll, and cross-paragraph drag
  await run('window.__app.newFile()');
  await wait(80);
  await sendChars('全选删除测试[^1]');
  win.webContents.selectAll();
  await wait(30);
  await sendKey('Backspace');
  const delCtrlA = await run('(function(){ var a=window.__app,b0=a.virt.nodes.get(0),v0=b0.querySelector(".mf-view"); return { text:v0.textContent.replace(/\\u200b/g,""), hasEmpty:b0.classList.contains("mf-empty-block"), editing:a.editor.editing }; })()');

  await sendChars('向下微偏拖选删除');
  const topBox = await run('(function(){ var r=window.__app.virt.nodes.get(0).querySelector(".mf-view").getBoundingClientRect(); return { left:Math.round(r.left), top:Math.round(r.top), bottom:Math.round(r.bottom) }; })()');
  await sendMouseDrag(topBox.left + 200, topBox.top + 14, topBox.left - 10, topBox.bottom + 14, false);
  await sendKey('Backspace');
  const delDragBelow = await run('(function(){ var a=window.__app,b0=a.virt.nodes.get(0),v0=b0.querySelector(".mf-view"); return { text:v0.textContent.replace(/\\u200b/g,""), hasEmpty:b0.classList.contains("mf-empty-block"), editing:a.editor.editing }; })()');

  await sendChars('向上微偏拖选删除');
  await sendMouseDrag(topBox.left + 200, topBox.top + 14, topBox.left - 10, topBox.top - 14, false);
  await sendKey('Backspace');
  const delDragAbove = await run('(function(){ var a=window.__app,b0=a.virt.nodes.get(0),v0=b0.querySelector(".mf-view"); return { text:v0.textContent.replace(/\\u200b/g,""), hasEmpty:b0.classList.contains("mf-empty-block"), editing:a.editor.editing }; })()');

  await sendChars('从留白起手拖选删除');
  await sendMouseDrag(topBox.left - 32, topBox.top + 14, topBox.left + 220, topBox.top + 14, false);
  await sendKey('Backspace');
  const delDragMargin = await run('(function(){ var a=window.__app,b0=a.virt.nodes.get(0),v0=b0.querySelector(".mf-view"); return { text:v0.textContent.replace(/\\u200b/g,""), hasEmpty:b0.classList.contains("mf-empty-block"), editing:a.editor.editing }; })()');

  await sendChars('失焦全选后删除');
  await run('window.__app.editor.commit(false)');
  await wait(25);
  win.webContents.selectAll();
  await wait(30);
  await sendKey('Backspace');
  const delBlurred = await run('(function(){ var a=window.__app; var ed=a.editor.editing; a.editor.commit(false); return { ed:ed, type:a.blocks[0].type, empty:!!a.blocks[0].empty, raw:a.serialize() }; })()');

  await run('window.__app.openText("第一段前半 后半\\n\\n第二段中间\\n\\n第三段前半 保留尾巴\\n","multi-del.md",null)');
  await wait(60);
  const mCoords = await run('(function(){ var out=[]; document.querySelectorAll("#write .mf-block .mf-p").forEach(function(p){ var r=p.getBoundingClientRect(); out.push({ left:Math.round(r.left), midY:Math.round(r.top+r.height/2) }); }); return out; })()');
  await sendMouseDrag(mCoords[0].left + 64, mCoords[0].midY, mCoords[2].left + 80, mCoords[2].midY, true);
  await sendKey('Backspace');
  const delMulti = await run('(function(){ var a=window.__app,raw=a.serialize(); a.undo(); var undone=a.serialize(); return { raw:raw, undone:undone }; })()');

  rec('top-line select-all (Ctrl+A, drag above/below/margin, blurred) and multi-block drag delete cleanly with Backspace',
    delCtrlA.text === '' && delCtrlA.hasEmpty && delCtrlA.editing === 0 &&
    delDragBelow.text === '' && delDragBelow.hasEmpty && delDragBelow.editing === 0 &&
    delDragAbove.text === '' && delDragAbove.hasEmpty && delDragAbove.editing === 0 &&
    delDragMargin.text === '' && delDragMargin.hasEmpty && delDragMargin.editing === 0 &&
    delBlurred.ed === 0 && delBlurred.type === 'paragraph' && delBlurred.empty && delBlurred.raw === '' &&
    delMulti.raw === '第一段前 保留尾巴\n' && delMulti.undone.indexOf('第二段中间') >= 0,
    { delCtrlA, delDragBelow, delDragAbove, delDragMargin, delBlurred, delMulti });

  // Bug 3: Empty top line + Enter x3 -> ArrowUp and Backspace both return all the way to line 1 cleanly
  await run('window.__app.newFile()');
  await wait(80);
  const caretProbeExpr = '(function(){ var a=window.__app,s=getSelection(),r=s.rangeCount?s.getRangeAt(0):null,rects=r?r.getClientRects():[],rr=rects.length?rects[0]:(r?r.getBoundingClientRect():null); return { editing:a.editor.editing, rich:a.editor.rich, blocks:a.blocks.length, top:rr?Math.round(rr.top):null, b0H:Math.round(a.virt.heights.get(0)), hasEmpty:!!(a.virt.nodes.get(0)&&a.virt.nodes.get(0).classList.contains("mf-empty-block")) }; })()';
  const navInit = await run(caretProbeExpr);
  await sendKey('Return');
  await sendKey('Return');
  await sendKey('Return');
  const navDown = await run(caretProbeExpr);
  await sendKey('Up');
  const navUp1 = await run(caretProbeExpr);
  await sendKey('Up');
  const navUp2 = await run(caretProbeExpr);
  await sendKey('Up');
  const navUp3 = await run(caretProbeExpr);
  await sendKey('Up');
  const navUp4 = await run(caretProbeExpr);
  await sendChars('顶行输入');
  const navTyped = await run('({ raw: window.__app.serialize(), b0H: Math.round(window.__app.virt.heights.get(0)) })');

  await run('window.__app.newFile()');
  await wait(80);
  const bsInit = await run(caretProbeExpr);
  await sendKey('Return');
  await sendKey('Return');
  await sendKey('Return');
  await sendKey('Backspace');
  const bsStep1 = await run(caretProbeExpr);
  await sendKey('Backspace');
  const bsStep2 = await run(caretProbeExpr);
  await sendKey('Backspace');
  const bsStep3 = await run(caretProbeExpr);
  await sendKey('Backspace');
  const bsStep4 = await run(caretProbeExpr);
  await sendChars('退格回顶行');
  const bsTyped = await run('window.__app.serialize()');

  rec('empty lines created via Enter navigate all the way back to line 1 via ArrowUp and Backspace without trapping on line 2',
    navDown.editing === 6 && navUp1.editing === 4 && navUp2.editing === 2 &&
    navUp3.editing === 0 && navUp3.top === navInit.top && navUp3.b0H === navInit.b0H &&
    navUp4.editing === 0 && navUp4.top === navInit.top &&
    navTyped.raw === '顶行输入\n\n\n\n' && navTyped.b0H === navInit.b0H &&
    bsStep1.editing === 4 && bsStep1.rich && bsStep2.editing === 2 && bsStep2.rich &&
    bsStep3.editing === 0 && bsStep3.rich && bsStep3.blocks === 1 && bsStep3.top === bsInit.top && bsStep3.hasEmpty &&
    bsStep4.editing === 0 && bsStep4.top === bsInit.top &&
    bsTyped === '退格回顶行',
    { navInit, navDown, navUp1, navUp2, navUp3, navUp4, navTyped, bsInit, bsStep1, bsStep2, bsStep3, bsStep4, bsTyped });

  // Connected blockquote Enter continuation (> abc + Enter + d => > abc\n>\n> d) + nested + exit + Backspace merge
  async function sendEnterKey() {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await wait(40);
  }
  await run('window.__app.newFile()');
  await wait(80);
  await sendChars('> abc');
  await sendEnterKey();
  await sendChars('d');
  const qNewDoc = await run('({ raw: window.__app.serialize(), bqCount: document.querySelectorAll("#write blockquote").length, pCount: document.querySelectorAll("#write blockquote p").length })');

  await run('window.__app.openText("> abc\\n","q-multi.md",null)');
  await wait(50);
  await run('window.__app.editor.enter(0,{atStart:false})');
  await sendEnterKey();
  await sendChars('d');
  await sendEnterKey();
  await sendChars('e');
  const qThreeP = await run('window.__app.serialize()');

  await run('window.__app.openText("> > abc\\n","q-nested.md",null)');
  await wait(50);
  await run('window.__app.editor.enter(0,{atStart:false})');
  await sendEnterKey();
  await sendChars('d');
  const qNested = await run('window.__app.serialize()');

  await run('window.__app.openText("> > abc\\n","q-stepout.md",null)');
  await wait(50);
  await run('window.__app.editor.enter(0,{atStart:false})');
  await sendEnterKey();
  await sendEnterKey();
  await sendChars('outer');
  const qStepOut = await run('window.__app.serialize()');

  await run('window.__app.openText("> abc\\n","q-exit.md",null)');
  await wait(50);
  await run('window.__app.editor.enter(0,{atStart:false})');
  await sendEnterKey();
  await sendEnterKey();
  await sendChars('outside');
  const qExit = await run('window.__app.serialize()');

  await run('window.__app.openText("> abc\\n>\\n> d\\n","q-merge.md",null)');
  await wait(50);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:false}); var p2=document.querySelectorAll("#write blockquote p")[1]; a.editor.placeCaretInQuoteParagraph(p2, true); })()');
  await sendKey('Backspace');
  const qMerge = await run('window.__app.serialize()');

  rec('Enter inside blockquote keeps paragraphs connected via > lines, supports nested step-out, double-Enter exit & Backspace merge',
    qNewDoc.raw === '> abc\n>\n> d' && qNewDoc.bqCount === 1 && qNewDoc.pCount === 2 &&
    qThreeP === '> abc\n>\n> d\n>\n> e\n' &&
    qNested === '> > abc\n> >\n> > d\n' &&
    qStepOut === '> > abc\n>\n> outer\n' &&
    qExit === '> abc\n\noutside\n' &&
    qMerge === '> abcd\n',
    { qNewDoc, qThreeP, qNested, qStepOut, qExit, qMerge });

  /* ============ Structural Typography Spacing & Immediate Bold Delimiter Unwrapping ============ */
  const structuredDoc = [
    '# 提纲', '',
    '- 第一条纲要说明',
    '- 第二条纲要说明',
    '- 第三条纲要说明', '',
    '# 正文', '',
    '## 第一节标题', '',
    '这是第一段正文内容，用来验证段落与段落之间的合理留白，以及二级标题紧随一级标题时的从属间距关系。', '',
    '这是第二段正文内容，紧接着会引出一段较长的学术引文，用以区分正文段落和引用块之间的层次。', '',
    '> 这是一段独立引用块。引用块前后应当拥有略大于普通段间距的呼吸空间，使引文在视觉上与正文清晰区隔。', '',
    '其要点可列举如下：', '',
    '- 列表第一项',
    '- 列表第二项',
    '- 列表第三项', '',
    '## 第二节标题', '',
    '新小节正文。二级标题上方应有明显大于下方的段前留白，体现格式塔邻近原则。', '',
    '# 笔记', '',
    '新章节正文。一级标题上方应有更宽阔的章节分隔留白。', ''
  ].join('\n');
  await run('window.__app.openText(' + JSON.stringify(structuredDoc) + ', "spacing-check.md", null)');
  await wait(120);
  await run('window.__app.dom.toast.classList.remove("show"); true');
  await wait(40);
  await shot('30-structural-spacing');
  const spacingMetrics = await run(`(function(){
    var a = window.__app;
    var nodes = Array.from(a.virt.nodes.entries())
      .filter(function(x){ return a.blocks[x[0]].type !== 'blank'; })
      .sort(function(x,y){ return x[0] - y[0]; });
    var items = nodes.map(function(entry){
      var el = entry[1], inner = el.querySelector('.mf-view > *');
      var br = el.getBoundingClientRect(), ir = inner.getBoundingClientRect();
      return { idx: entry[0], tag: inner.tagName, text: inner.textContent.trim().slice(0, 12), br: br, ir: ir, inner: inner };
    });
    var overlaps = 0;
    for (var i = 1; i < items.length; i++) {
      if (items[i].br.top < items[i - 1].br.bottom - 1) overlaps++;
    }
    function gap(i) { return Math.round(items[i].ir.top - items[i - 1].ir.bottom); }
    var firstH1Mt = parseFloat(getComputedStyle(items[0].inner).marginTop);
    var liPs = items[1].inner.querySelectorAll('.mf-li > .mf-p');
    var tightLiPMargin = Array.from(liPs).every(function(p){
      var cs = getComputedStyle(p);
      return parseFloat(cs.marginTop) === 0 && parseFloat(cs.marginBottom) === 0;
    });
    var lis = items[1].inner.querySelectorAll('.mf-li');
    var liGap = Math.round(lis[1].getBoundingClientRect().top - lis[0].getBoundingClientRect().bottom);
    return {
      overlaps: overlaps,
      firstH1Mt: firstH1Mt,
      tightLiPMargin: tightLiPMargin,
      liGap: liGap,
      h1ToUl: gap(1),
      ulToH1: gap(2),
      h1ToH2: gap(3),
      h2ToP: gap(4),
      pToP: gap(5),
      pToQuote: gap(6),
      quoteToP: gap(7),
      pToUl: gap(8),
      ulToH2: gap(9),
      h2ToP2: gap(10),
      pToH1: gap(11),
      h1ToP: gap(12)
    };
  })()`);
  rec('structural spacing hierarchy clearly separates chapters, headings, quotes, lists & paragraphs with zero overlap',
    spacingMetrics.overlaps === 0 &&
    spacingMetrics.firstH1Mt === 0 &&
    spacingMetrics.tightLiPMargin &&
    spacingMetrics.liGap < spacingMetrics.pToP &&
    spacingMetrics.pToP >= 13 && spacingMetrics.pToP <= 20 &&
    spacingMetrics.pToQuote > spacingMetrics.pToP &&
    spacingMetrics.quoteToP > spacingMetrics.pToP &&
    spacingMetrics.ulToH2 >= 30 && spacingMetrics.ulToH2 >= spacingMetrics.h2ToP2 * 1.8 &&
    spacingMetrics.ulToH1 >= 38 && spacingMetrics.ulToH1 > spacingMetrics.ulToH2 &&
    spacingMetrics.pToH1 >= 38 && spacingMetrics.pToH1 >= spacingMetrics.h1ToP * 1.8 &&
    spacingMetrics.h1ToH2 < spacingMetrics.ulToH2,
    spacingMetrics);

  // Manual deletion of ** around **XXX** immediately un-bolds from every caret entry point
  // 1) Delete closing ** from close delimiter span, then opening **
  await run('window.__app.openText("前面 **加粗文字** 后面\\n", "unbold-1.md", null)');
  await wait(40);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:false}); var v=a.editor.activeView(), st=v.querySelector("strong"); var r=document.createRange(); r.setStart(st.firstChild,1); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); a.editor.updateContext(); var cl=v.querySelector(".mf-delimiter-close"); a.editor.placeCaretInSpan(cl, cl.textContent.length); })()');
  await sendKey('Backspace');
  const ub1After1 = await run('(function(){ var v=window.__app.editor.activeView(); return { strongs:v.querySelectorAll("strong,b").length, boldBtn:document.querySelector("[data-act=bold]").classList.contains("active"), text:v.textContent.replace(/\\u200b/g,"") }; })()');
  await sendKey('Backspace');
  await run('(function(){ var v=window.__app.editor.activeView(), t=v.querySelector("p").firstChild; var idx=t.nodeValue.indexOf("**")+2; var r=document.createRange(); r.setStart(t,idx); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); })()');
  await sendKey('Backspace');
  await sendKey('Backspace');
  const ub1Done = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong,b").length, raw:window.__app.serialize() })');

  // 2) Backspace right at start of <strong> (**|XXX**) immediately un-bolds, then delete trailing **
  await run('window.__app.openText("前缀 **XXX** 后缀\\n", "unbold-2.md", null)');
  await wait(40);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:true}); var v=a.editor.activeView(), st=v.querySelector("strong"); var r=document.createRange(); r.setStart(st.firstChild,0); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); a.editor.updateContext(); })()');
  await sendKey('Backspace');
  const ub2After1 = await run('(function(){ var v=window.__app.editor.activeView(); return { strongs:v.querySelectorAll("strong,b").length, text:v.textContent.replace(/\\u200b/g,"") }; })()');
  await sendKey('Backspace');
  await run('(function(){ var v=window.__app.editor.activeView(), t=v.querySelector("p").firstChild; var idx=t.nodeValue.indexOf("**")+2; var r=document.createRange(); r.setStart(t,idx); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); })()');
  await sendKey('Backspace');
  await sendKey('Backspace');
  const ub2Done = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong,b").length, raw:window.__app.serialize() })');

  // 3) Delete right at end of <strong> (**XXX|**) immediately un-bolds, then Delete opening **
  await run('window.__app.openText("前缀 **XXX** 后缀\\n", "unbold-3.md", null)');
  await wait(40);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:true}); var v=a.editor.activeView(), st=v.querySelector("strong"); var r=document.createRange(); r.setStart(st.firstChild,st.firstChild.nodeValue.length); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); a.editor.updateContext(); })()');
  await sendKey('Delete');
  const ub3After1 = await run('(function(){ var v=window.__app.editor.activeView(); return { strongs:v.querySelectorAll("strong,b").length, text:v.textContent.replace(/\\u200b/g,"") }; })()');
  await sendKey('Delete');
  await run('(function(){ var v=window.__app.editor.activeView(), t=v.querySelector("p").firstChild; var idx=t.nodeValue.indexOf("**"); var r=document.createRange(); r.setStart(t,idx); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); })()');
  await sendKey('Delete');
  await sendKey('Delete');
  const ub3Done = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong,b").length, raw:window.__app.serialize() })');

  // 4) Standalone **独立加粗** paragraph + live-typed **实时** immediate Backspace & re-close
  await run('window.__app.openText("**独立加粗**\\n", "unbold-4.md", null)');
  await wait(40);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:false}); var v=a.editor.activeView(), st=v.querySelector("strong"); var r=document.createRange(); r.setStart(st.firstChild,st.firstChild.nodeValue.length); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); a.editor.updateContext(); })()');
  await sendKey('Right');
  await sendKey('Right');
  await sendKey('Backspace');
  await sendKey('Backspace');
  await run('(function(){ var v=window.__app.editor.activeView(), t=v.querySelector("p").firstChild; var r=document.createRange(); r.setStart(t,2); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); })()');
  await sendKey('Backspace');
  await sendKey('Backspace');
  const ub4Standalone = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong,b").length, raw:window.__app.serialize() })');

  await run('window.__app.newFile()');
  await wait(60);
  await sendChars('**实时**');
  const ub5LiveBold = await run('window.__app.editor.activeView().querySelectorAll("strong").length');
  await sendKey('Backspace');
  const ub5AfterBs = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong").length, text:window.__app.editor.activeView().textContent.replace(/\\u200b/g,"") })');
  await sendChars('*');
  const ub5Reclosed = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong").length, raw:window.__app.serialize() })');

  // 5) Typing prose right at boundary of close delimiter spills outside without breaking bold; nested **a *b* c** preserves <em>
  await run('window.__app.openText("前面 **加粗** 后面\\n", "unbold-spill.md", null)');
  await wait(40);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:true}); var v=a.editor.activeView(), st=v.querySelector("strong"); var r=document.createRange(); r.setStart(st.firstChild,1); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); a.editor.updateContext(); var cl=v.querySelector(".mf-delimiter-close"); a.editor.placeCaretInSpan(cl, cl.textContent.length); })()');
  await sendChars('继续');
  const ub6Spill = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong").length, raw:window.__app.serialize() })');

  await run('window.__app.openText("**a *b* c**\\n", "unbold-nested.md", null)');
  await wait(40);
  await run('(function(){ var a=window.__app; a.editor.enter(0,{atStart:true}); var v=a.editor.activeView(), st=v.querySelector("strong"); var r=document.createRange(); r.setStart(st.firstChild,0); r.collapse(true); var s=getSelection(); s.removeAllRanges(); s.addRange(r); a.editor.updateContext(); })()');
  await sendKey('Backspace');
  const ub7Nested = await run('({ strongs:window.__app.editor.activeView().querySelectorAll("strong").length, ems:window.__app.editor.activeView().querySelectorAll("em").length, text:window.__app.editor.activeView().textContent.replace(/\\u200b/g,"") })');

  rec('manually deleting ** around **XXX** immediately un-bolds from every entry point, supports re-closing, boundary prose & nested emphasis',
    ub1After1.strongs === 0 && !ub1After1.boldBtn && ub1After1.text === '前面 **加粗文字* 后面' &&
    ub1Done.strongs === 0 && ub1Done.raw === '前面 加粗文字 后面\n' &&
    ub2After1.strongs === 0 && ub2After1.text === '前缀 *XXX** 后缀' &&
    ub2Done.strongs === 0 && ub2Done.raw === '前缀 XXX 后缀\n' &&
    ub3After1.strongs === 0 && ub3After1.text === '前缀 **XXX* 后缀' &&
    ub3Done.strongs === 0 && ub3Done.raw === '前缀 XXX 后缀\n' &&
    ub4Standalone.strongs === 0 && ub4Standalone.raw === '独立加粗\n' &&
    ub5LiveBold === 1 && ub5AfterBs.strongs === 0 && ub5AfterBs.text === '**实时*' &&
    ub5Reclosed.strongs === 1 && ub5Reclosed.raw === '**实时**' &&
    ub6Spill.strongs === 1 && ub6Spill.raw === '前面 **加粗**继续 后面\n' &&
    ub7Nested.strongs === 0 && ub7Nested.ems === 1 && ub7Nested.text === '*a b c**',
    { ub1After1, ub1Done, ub2After1, ub2Done, ub3After1, ub3Done, ub4Standalone, ub5LiveBold, ub5AfterBs, ub5Reclosed, ub6Spill, ub7Nested });

  /* ============ Blockquote Formatting on Bold+Text & Clean Copy/Cut/Paste with Visible Delimiters ============ */
  const boldPara = '**“神主”从器物与制度的实质层面而言，是华夏宗庙及祠堂祭祀体系中用以栖息、代表先祖（及部分社稷山川神祇）魂灵的物质凭依物**，亦即后世通称的“木主”“牌位”“灵位”。它通过一块规制严整的木质（早期亦或兼有石质）方牌，使“无形影”的祖先鬼神获得可依凭的实体，从而实现礼仪上的“象神”“妥灵”与伦理上的“以主系心”。';
  const boldDoc = '据说：\n\n' + boldPara + '\n\n结尾\n';
  await run('window.__app.openText(' + JSON.stringify(boldDoc) + ', "quote-bold.md", null)');
  await wait(60);
  const quoteBoldRes = await run(`(function(){
    var a = window.__app;
    var pi = a.blocks.findIndex(function(b){ return b.type === 'paragraph' && MF.blockText(a.li, b).indexOf('神主') >= 0; });
    a.editor.enter(pi, { atStart: false });
    a.action('quote');
    var v = a.editor.activeView();
    var hasBqP = !!(v && v.querySelector('blockquote > p'));
    var hasMarker = !!(v && v.querySelector('blockquote > p > .mf-quote-marker'));
    var afterSave = a.serialize();
    // Toggle quote back off
    a.editor.enter(pi, { atStart: false });
    a.action('quote');
    var afterUnquote = a.serialize();
    return { hasBqP: hasBqP, hasMarker: hasMarker, afterSave: afterSave, afterUnquote: afterUnquote };
  })()`);
  rec('quoting a paragraph with leading bold text wraps in <p>, adds quote marker, and saves as one single quoted paragraph',
    quoteBoldRes.hasBqP && quoteBoldRes.hasMarker &&
    quoteBoldRes.afterSave === ('据说：\n\n> ' + boldPara + '\n\n结尾\n') &&
    quoteBoldRes.afterUnquote === boldDoc,
    quoteBoldRes);

  const savedClipText = clipboard.readText();
  const savedClipHtml = clipboard.readHTML();
  let copyDelimRes = null;
  try {
    await run('window.__app.openText(' + JSON.stringify(boldDoc) + ', "copy-bold-delim.md", null)');
    await wait(60);
    await run(`(function(){
      var a = window.__app;
      var pi = a.blocks.findIndex(function(b){ return b.type === 'paragraph' && MF.blockText(a.li, b).indexOf('神主') >= 0; });
      a.editor.enter(pi, { atStart: true });
      var v = a.editor.activeView(), st = v.querySelector('strong');
      var r0 = document.createRange(); r0.setStart(st.firstChild, 0); r0.collapse(true);
      var s = getSelection(); s.removeAllRanges(); s.addRange(r0);
      a.editor.updateContext();
    })()`);
    win.webContents.selectAll();
    await wait(60);
    const delimCountBeforeCopy = await run('window.__app.editor.activeView().querySelectorAll(".mf-delimiter").length');
    clipboard.clear();
    win.webContents.copy();
    await wait(80);
    const copiedPlain = clipboard.readText();
    const copiedHtml = clipboard.readHTML();

    // Paste into a new paragraph after 结尾
    await run(`(function(){
      var a = window.__app;
      var li = a.blocks.findIndex(function(b){ return b.type === 'paragraph' && MF.blockText(a.li, b).indexOf('结尾') >= 0; });
      a.editor.enter(li, { atStart: false });
      a.editor.activeView().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await wait(60);
    win.webContents.paste();
    await wait(100);
    const pastedDoc = await run('window.__app.serialize()');

    // Cut with visible bold delimiters and paste elsewhere
    await run('window.__app.openText(' + JSON.stringify(boldDoc) + ', "cut-bold-delim.md", null)');
    await wait(60);
    await run(`(function(){
      var a = window.__app;
      var pi = a.blocks.findIndex(function(b){ return b.type === 'paragraph' && MF.blockText(a.li, b).indexOf('神主') >= 0; });
      a.editor.enter(pi, { atStart: true });
      var v = a.editor.activeView(), st = v.querySelector('strong');
      var r0 = document.createRange(); r0.setStart(st.firstChild, 0); r0.collapse(true);
      var s = getSelection(); s.removeAllRanges(); s.addRange(r0);
      a.editor.updateContext();
    })()`);
    win.webContents.selectAll();
    await wait(60);
    clipboard.clear();
    win.webContents.cut();
    await wait(80);
    const afterCutDoc = await run('window.__app.serialize()');
    await run(`(function(){
      var a = window.__app;
      var li = a.blocks.findIndex(function(b){ return b.type === 'paragraph' && MF.blockText(a.li, b).indexOf('结尾') >= 0; });
      a.editor.enter(li, { atStart: false });
      a.editor.activeView().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await wait(60);
    win.webContents.paste();
    await wait(100);
    const afterCutPasteDoc = await run('window.__app.serialize()');

    // Defense in depth: cleanPastedHtml directly drops .mf-delimiter & .mf-quote-marker & nested <b><strong>
    const cleanedDirect = await run(`(function(){
      var ed = window.__app.editor;
      return {
        delim: ed.cleanPastedHtml('<span class="mf-delimiter mf-delimiter-open">**</span><strong>加粗</strong><span class="mf-delimiter mf-delimiter-close">**</span>正文', '**加粗**正文', false),
        nested: ed.cleanPastedHtml('<b><strong>双重</strong></b>', '双重', false),
        quote: ed.cleanPastedHtml('<blockquote><p><span class="mf-quote-marker">&gt; </span>引用</p></blockquote>', '> 引用', false)
      };
    })()`);

    // Single-delimiter URL selection remains copyable
    await run('window.__app.openText("访问 [链接](https://example.com/ok) 测试\\n", "copy-url.md", null)');
    await wait(60);
    await run(`(function(){
      var a = window.__app;
      a.editor.enter(0, { atStart: true });
      var v = a.editor.activeView(), lnk = v.querySelector('a.mf-link');
      var r0 = document.createRange(); r0.setStart(lnk.firstChild, 0); r0.collapse(true);
      var s = getSelection(); s.removeAllRanges(); s.addRange(r0);
      a.editor.updateContext();
      var urlSp = v.querySelector('.mf-delimiter-url');
      var ru = document.createRange(); ru.selectNodeContents(urlSp);
      s.removeAllRanges(); s.addRange(ru);
    })()`);
    clipboard.clear();
    win.webContents.copy();
    await wait(80);
    const copiedUrl = clipboard.readText();

    copyDelimRes = {
      delimCountBeforeCopy,
      copiedPlainClean: copiedPlain.startsWith('“神主”') && copiedPlain.indexOf('**') < 0 && copiedPlain.indexOf('\u200b') < 0,
      copiedHtmlClean: copiedHtml.indexOf('mf-delimiter') < 0 && copiedHtml.indexOf('<strong>“神主”') >= 0,
      pastedExact: pastedDoc === ('据说：\n\n' + boldPara + '\n\n结尾\n\n' + boldPara + '\n'),
      cutCleared: afterCutDoc.indexOf('神主') < 0,
      cutPastedExact: afterCutPasteDoc.endsWith('结尾\n\n' + boldPara + '\n'),
      cleanedDirect,
      copiedUrl
    };
  } finally {
    if (savedClipHtml) clipboard.write({ text: savedClipText, html: savedClipHtml });
    else if (savedClipText) clipboard.writeText(savedClipText);
    else clipboard.clear();
  }
  rec('copy/cut/paste with visible bold delimiters never duplicates ** into **** while keeping delimiter URL copyable',
    !!copyDelimRes &&
    copyDelimRes.delimCountBeforeCopy === 2 &&
    copyDelimRes.copiedPlainClean &&
    copyDelimRes.copiedHtmlClean &&
    copyDelimRes.pastedExact &&
    copyDelimRes.cutCleared &&
    copyDelimRes.cutPastedExact &&
    copyDelimRes.cleanedDirect.delim === '<strong>加粗</strong>正文' &&
    copyDelimRes.cleanedDirect.nested === '<strong>双重</strong>' &&
    copyDelimRes.cleanedDirect.quote === '<blockquote><p>引用</p></blockquote>' &&
    copyDelimRes.copiedUrl === 'https://example.com/ok',
    copyDelimRes);

  /* ============ Blockquote Blank Lines Persistence (Visual + Source Round-Trip + Live Editing) ============ */
  const qBlankDoc = '> a\n>\n>\n>\n> b\n\noutside\n';
  await run('window.__app.openText(' + JSON.stringify(qBlankDoc) + ', "quote-blanks.md", null)');
  await wait(60);
  const qBlankOpen = await run(`(function(){
    var ps = document.querySelectorAll('#write blockquote > p');
    var heights = Array.prototype.map.call(ps, function(p){ return Math.round(p.getBoundingClientRect().height); });
    return { count: ps.length, heights: heights };
  })()`);
  // Enter quote, click outside onto "outside" block, and serialize -> blank lines must survive visually and in Markdown
  await run(`(function(){
    var a = window.__app;
    a.editor.enter(0, { atStart: false });
    a.editor.markChanged();
    var outIdx = a.blocks.findIndex(function(b){ return b.type === 'paragraph'; });
    a.editor.enter(outIdx, { atStart: true });
  })()`);
  await wait(50);
  const qBlankAfterBlur = await run(`(function(){
    var a = window.__app;
    var raw = a.serialize();
    var ps = document.querySelectorAll('#write blockquote > p');
    var heights = Array.prototype.map.call(ps, function(p){ return Math.round(p.getBoundingClientRect().height); });
    return { raw: raw, count: ps.length, heights: heights };
  })()`);
  // Create 2 blank lines interactively via Enter between a and b, then save/commit, then Backspace one blank line
  await run('window.__app.openText("> a\\n>\\n> b\\n", "quote-blanks-edit.md", null)');
  await wait(50);
  await run('(function(){ var a = window.__app; a.editor.enter(0, { atStart: true }); var p1 = document.querySelectorAll("#write blockquote p")[0]; a.editor.placeCaretInQuoteParagraph(p1, false); })()');
  await sendEnterKey();
  await sendEnterKey();
  const qBlankCreated = await run('({ raw: window.__app.serialize(), count: document.querySelectorAll("#write blockquote > p").length })');
  // Delete one blank line via Backspace on the second empty paragraph
  await run('(function(){ var a = window.__app; a.editor.enter(0, { atStart: true }); var ps = document.querySelectorAll("#write blockquote p"); a.editor.placeCaretInQuoteParagraph(ps[2], true); })()');
  await sendKey('Backspace');
  const qBlankAfterBs = await run('({ raw: window.__app.serialize(), count: document.querySelectorAll("#write blockquote > p").length })');
  // Type into remaining blank line
  await run('(function(){ var a = window.__app; a.editor.enter(0, { atStart: true }); var ps = document.querySelectorAll("#write blockquote p"); a.editor.placeCaretInQuoteParagraph(ps[1], true); })()');
  await sendChars('mid');
  const qBlankTyped = await run('window.__app.serialize()');
  rec('blockquote preserves blank lines visually and in Markdown across open, Enter, blur/save, Backspace and typing',
    qBlankOpen.count === 4 && qBlankOpen.heights.every(h => h > 10) &&
    qBlankAfterBlur.raw === qBlankDoc && qBlankAfterBlur.count === 4 && qBlankAfterBlur.heights.every(h => h > 10) &&
    qBlankCreated.raw === '> a\n>\n>\n>\n> b\n' && qBlankCreated.count === 4 &&
    qBlankAfterBs.raw === '> a\n>\n>\n> b\n' && qBlankAfterBs.count === 3 &&
    qBlankTyped === '> a\n>\n> mid\n>\n> b\n',
    { qBlankOpen, qBlankAfterBlur, qBlankCreated, qBlankAfterBs, qBlankTyped });

  /* ============ Exiting Tall Blockquote via Double-Enter Must Not Jump Viewport ============ */
  const tallQuoteDoc = [
    '# 标题一', '',
    Array(8).fill('前置段落内容，用来让引用块位于页面中部偏下位置，从而可以向下滚动越过引用块顶部。').join('\r\n\r\n'), '',
    '> 第一段引用文本。\r\n>\r\n>\r\n>\r\n> 第二段引用文本，包含较长的中文说明以撑高引用块高度，模拟真实长文场景下视窗顶部位于引用块内部的情况。\r\n>\r\n>\r\n>\r\n> 第三段引用文本末尾。', '',
    Array(15).fill('后续段落内容，用于验证双击回车退出引用时视窗不会异常跳到文档末尾。').join('\r\n\r\n'), ''
  ].join('\r\n');
  await run('window.__app.openText(' + JSON.stringify(tallQuoteDoc) + ', "quote-no-jump.md", null)');
  await wait(80);
  const qNoJumpInit = await run(`(function(){
    var a = window.__app, s = a.dom.scroller;
    var qi = a.blocks.findIndex(function(b){ return b.type === 'quote'; });
    a.virt.scrollToIndex(qi, 'start');
    var qTop = a.virt.topOf(qi);
    var qH = a.virt.heights.get(qi);
    s.scrollTop = qTop + Math.min(280, Math.max(80, Math.round(qH * 0.55)));
    a.virt.render(true, true);
    a.editor.enter(qi, { atStart: false });
    return { qi: qi, st: Math.round(s.scrollTop), qTop: Math.round(qTop), qH: Math.round(qH), max: Math.round(s.scrollHeight - s.clientHeight) };
  })()`);
  await sendEnterKey();
  await sendEnterKey();
  await wait(120);
  const qNoJumpAfter = await run(`(function(){
    var a = window.__app, s = a.dom.scroller;
    var edIdx = a.editor.editing;
    var edTop = a.virt.topOffset() + a.virt.topOf(edIdx);
    var st = Math.round(s.scrollTop);
    return {
      st: st,
      delta: st - ${qNoJumpInit.st},
      edIdx: edIdx,
      edType: a.blocks[edIdx] && a.blocks[edIdx].type,
      inView: edTop >= st && edTop <= st + s.clientHeight - 20
    };
  })()`);
  rec('exiting a tall blockquote via double-Enter opens a non-quoted paragraph without jumping the viewport',
    qNoJumpAfter.edType === 'paragraph' &&
    qNoJumpAfter.edIdx === qNoJumpInit.qi + 2 &&
    Math.abs(qNoJumpAfter.delta) <= 4 &&
    qNoJumpAfter.inView,
    { qNoJumpInit, qNoJumpAfter });

  /* ============ Find/Replace & Sidebar Fonts Follow Active Theme ============ */
  const themeFontRes = await run(`(async function(){
    var a = window.__app;
    await a.openText('# 标题“示例”\\n\\n正文“引文”内容。\\n', 'theme-fonts.md', null);
    var prevTheme = a.settings.theme;
    var wasHidden = a.dom.outline.classList.contains('hidden');
    if (wasHidden) a.toggleOutline();
    a.openFind(true);
    function snap() {
      var view = a.dom.content.querySelector('.mf-view');
      var olItem = a.dom.outlineList.querySelector('.ol-item');
      return {
        prose: getComputedStyle(view).fontFamily,
        find: getComputedStyle(a.dom.findInput).fontFamily,
        replace: getComputedStyle(a.dom.replaceInput).fontFamily,
        sidebar: getComputedStyle(a.dom.outline).fontFamily,
        olFilter: getComputedStyle(document.getElementById('outline-filter')).fontFamily,
        filesFilter: getComputedStyle(document.getElementById('files-filter')).fontFamily,
        olItem: olItem ? getComputedStyle(olItem).fontFamily : ''
      };
    }
    a.setTheme('paper');
    var paper = snap();
    a.setTheme('terminal');
    var terminal = snap();
    a.closeFind();
    if (wasHidden) a.toggleOutline();
    a.setTheme(prevTheme);
    return { paper: paper, terminal: terminal };
  })()`);
  const allMatch = s => s && s.prose && s.find === s.prose && s.replace === s.prose && s.sidebar === s.prose && s.olFilter === s.prose && s.filesFilter === s.prose && s.olItem === s.prose;
  rec('find/replace inputs and sidebar fonts follow the active theme prose font',
    allMatch(themeFontRes.paper) && allMatch(themeFontRes.terminal) &&
    /Georgia|serif/i.test(themeFontRes.paper.find) &&
    /Cascadia|Consolas|monospace/i.test(themeFontRes.terminal.find) &&
    themeFontRes.paper.find !== themeFontRes.terminal.find,
    themeFontRes);

  /* ============ Top-Level Blank Lines Between Headings Persist Across Save & Reopen ============ */
  const hBlankInitDoc = '### 神主不是什么\r\n\r\n### 神主是什么\r\n';
  await run('window.__app.openText(' + JSON.stringify(hBlankInitDoc) + ', "heading-blanks.md", null)');
  await wait(60);
  const hGapBefore = await run(`(function(){
    var hs = document.querySelectorAll('#write h3');
    return Math.round(hs[1].getBoundingClientRect().top - hs[0].getBoundingClientRect().bottom);
  })()`);
  await run('window.__app.editor.enter(0, { atStart: false })');
  await sendEnterKey();
  await sendEnterKey();
  const hSavedMd = await run('window.__app.serialize()');
  // Reopen the saved Markdown and verify both blank lines survive visually, editably, and in source mode
  await run('window.__app.openText(' + JSON.stringify(hSavedMd) + ', "heading-blanks-reopen.md", null)');
  await wait(60);
  const hAfterReopen = await run(`(function(){
    var a = window.__app;
    var hs = document.querySelectorAll('#write h3');
    var empties = a.blocks.filter(function(b){ return b.empty; });
    var emptyHeights = [];
    for (var i = 0; i < a.blocks.length; i++) {
      if (a.blocks[i].empty) {
        var el = a.virt.nodes.get(i);
        emptyHeights.push(el ? Math.round(el.getBoundingClientRect().height) : 0);
      }
    }
    var gap = Math.round(hs[1].getBoundingClientRect().top - hs[0].getBoundingClientRect().bottom);
    a.setMode('source');
    var srcVisibleLines = Array.from(document.querySelectorAll('#write .mf-src-row')).length;
    a.setMode('live');
    return {
      emptyCount: empties.length,
      emptyHeights: emptyHeights,
      gap: gap,
      srcVisibleLines: srcVisibleLines,
      roundTrip: a.serialize() === ${JSON.stringify(hSavedMd)}
    };
  })()`);
  // Backspace deletes one blank line, Ctrl+Z restores it, Delete removes a blank line before heading
  await run('var i = window.__app.blocks.findIndex(function(b){ return b.empty; }); window.__app.editor.enter(i, { atStart: true });');
  await sendKey('Backspace');
  const hAfterBs = await run('window.__app.blocks.filter(function(b){ return b.empty; }).length');
  await run('window.__app.editor.commit(false); window.__app.undo();');
  const hAfterUndo = await run('window.__app.blocks.filter(function(b){ return b.empty; }).length');
  await run('var idx = window.__app.blocks.map(function(b,i){ return b.empty ? i : -1; }).filter(function(i){ return i >= 0; }).pop(); window.__app.editor.enter(idx, { atStart: true });');
  await sendKey('Delete');
  const hAfterDel = await run('window.__app.blocks.filter(function(b){ return b.empty; }).length');
  rec('blank lines between headings persist across save and reopen visually, in Markdown, and in source mode',
    hSavedMd === '### 神主不是什么\r\n\r\n\r\n\r\n### 神主是什么\r\n' &&
    hAfterReopen.emptyCount === 2 &&
    hAfterReopen.emptyHeights.every(h => h > 20) &&
    hAfterReopen.gap > hGapBefore + 40 &&
    hAfterReopen.srcVisibleLines === 6 &&
    hAfterReopen.roundTrip &&
    hAfterBs === 1 &&
    hAfterUndo === 2 &&
    hAfterDel === 1,
    { hGapBefore, hSavedMd, hAfterReopen, hAfterBs, hAfterUndo, hAfterDel });

  const largeSplit = await run('(async()=>{var a=window.__app;await a.openText(' + JSON.stringify(makeDoc(5 * 1048576)) + ',"big5m.md",null);var pIdx=a.blocks.findIndex(b=>b.type==="paragraph");a.editor.enter(pIdx,{atStart:false});var t0=performance.now();a.editor.activeView().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));var dt=performance.now()-t0;var nodes=a.virt.domNodes();a.editor.commit(false);return {dt,nodes,blocks:a.blocks.length};})()');
  rec('5MB live Enter paragraph split stays < 80ms and keeps DOM tiny', largeSplit.dt < 80 && largeSplit.nodes < 80, largeSplit);
  const largeClipboard = await run(`(async () => {
    const a = window.__app, editor = a.editor;
    editor.selectDocument();
    const payload = editor.extractDocSelectionPayload();
    const exact = payload.markdown === a.serialize();
    const beforeNodes = a.virt.nodes.size;
    await a.openText('', 'large-clipboard-target.md', null);
    a.editor.enter(0, { atStart: true });
    a.editor.pasteMarkdownBlocks(payload.markdown);
    return { exact, textLength: payload.text.length, mdLength: payload.markdown.length,
      htmlLength: payload.html.length, beforeNodes, pastedNodes: a.virt.nodes.size,
      pastedExact: a.serialize() === payload.markdown };
  })()`);
  rec('5MB selection omits HTML but retains complete Markdown and can be inserted as virtual blocks',
    largeClipboard.exact && largeClipboard.textLength > 3 * 1048576 &&
    largeClipboard.mdLength >= 5 * 1048576 && largeClipboard.htmlLength === 0 &&
    largeClipboard.beforeNodes < 80 && largeClipboard.pastedNodes < 80 && largeClipboard.pastedExact,
    largeClipboard);

  const saveIsolation = await run(String.raw`(async () => {
    const a = window.__app, pf = window.PF, editor = a.editor;
    const originals = { save: pf.save, saveAs: pf.saveAs, setTitle: pf.setTitle, listFolder: pf.listFolder };
    const showDialog = a.showDialog;
    const saves = [], copies = [], conflicts = [], titles = [], folders = [];
    const hold = (arr, args) => new Promise(resolve => arr.push({ args, resolve }));
    const install = (name, mtime) => a.openDoc({ path: 'C:/save-test/' + name, name, mtime, text: 'Original\n' });
    const state = () => JSON.stringify([a._docId, a.filePath, a.fileName, a.baseUrl, a.fileMtime,
      a._revision, a._savedRevision, a.dirty, titles.length, folders.length]);
    const results = {};
    pf.save = (...args) => hold(saves, args);
    pf.saveAs = (...args) => hold(copies, args);
    pf.setTitle = title => titles.push(title);
    pf.listFolder = async path => { folders.push(path); return null; };
    a.showDialog = opts => hold(conflicts, opts.title);
    try {
      await install('same.md', 10);
      a.applyEdit(0, 'Old draft\n');
      const oldId = a._docId;
      const oldSave = a.save();
      results.failedInstallKeepsIdentity = !await a.openDoc({ error: 'fixture' }) && a._docId === oldId;
      await install('same.md', 20);
      results.reopenHasNewIdentity = a._docId !== oldId;
      a.setMode('source');
      editor.enter(0);
      const firstDraft = a.virt.getMountedElement(0).querySelector('.mf-src');
      editor.replaceRawSelection(firstDraft, 'New draft', 0, firstDraft.value.length);
      const newSave = a.save();
      results.saveCommitsDraft = !editor.hasUncommittedChanges() && !editor.isEditing() &&
        saves[1].args[1] === 'New draft\n';
      const newState = state();
      saves[0].resolve({ path: 'C:/stale/old.md', name: 'old.md', mtime: 11 });
      results.staleSave = !await oldSave && state() === newState && a._savePromise === newSave;

      editor.enter(0, { atStart: false });
      const source = a.virt.getMountedElement(0).querySelector('.mf-src');
      editor.replaceRawSelection(source, 'More typing', source.value.length, source.value.length);
      const draftPending = editor.hasUncommittedChanges() && a.dirty;
      saves[1].resolve({ mtime: 21 });
      results.typingSurvives = draftPending && await newSave && editor.isEditing() && editor.hasUncommittedChanges() && a.dirty &&
        a._savedRevision === a.doc.revision && titles.at(-1).startsWith('• ') &&
        source.value === 'New draftMore typing' && saves[1].args[1] === 'New draft\n' && a.fileMtime === 21;
      results.cancelAfterSave = editor.commit(true) && !editor.hasUncommittedChanges() && !a.dirty &&
        !titles.at(-1).startsWith('• ') && a.doc.serialize() === 'New draft\n';
      a.setMode('live');

      a.applyEdit(0, 'Copy snapshot\n');
      const staleCopy = a.saveAs();
      await install('next.md', 30);
      a.applyEdit(0, 'Next draft\n');
      const copyState = state();
      copies[0].resolve({ path: 'C:/stale/copy.md', name: 'copy.md', mtime: 22 });
      results.staleSaveAs = !await staleCopy && state() === copyState &&
        copies[0].args.slice(0, 3).join('|') === 'same.md|Copy snapshot\n|C:/save-test/same.md' &&
        copies[0].args[3].sourcePath === 'C:/save-test/same.md';

      const staleSilent = a.save({ silent: true });
      await install('conflict.md', 40);
      const silentState = state();
      saves[2].resolve({ mtime: 31 });
      results.staleAutosave = !await staleSilent && state() === silentState;

      const staleConflict = a.save();
      await install('conflict.md', 50);
      saves[3].resolve({ code: 'external-modified', error: 'fixture' });
      results.staleConflict = !await staleConflict && conflicts.length === 0;

      const staleChoice = a.save();
      saves[4].resolve({ code: 'external-modified', error: 'fixture' });
      await Promise.resolve();
      await install('overwrite.md', 60);
      conflicts[0].resolve('overwrite');
      results.staleOverwriteChoice = !await staleChoice && saves.length === 5;

      a.applyEdit(0, 'Overwrite snapshot\n');
      const staleOverwrite = a.save();
      saves[5].resolve({ code: 'external-modified', error: 'fixture' });
      await Promise.resolve();
      a.applyEdit(0, 'Edited while confirming\n');
      conflicts[1].resolve('overwrite');
      await Promise.resolve();
      const forced = saves[6];
      await install('final.md', 70);
      const overwriteState = state();
      forced.resolve({ path: 'C:/stale/forced.md', name: 'forced.md', mtime: 61 });
      results.staleOverwrite = !await staleOverwrite && state() === overwriteState &&
        forced.args.slice(0, 4).join('|') === 'C:/save-test/overwrite.md|Overwrite snapshot\n|60|true' &&
        forced.args[4].sourcePath === 'C:/save-test/overwrite.md';
      return results;
    } finally {
      Object.assign(pf, originals);
      a.showDialog = showDialog;
    }
  })()`);
  rec('document identity changes on a successful same-path reinstall', saveIsolation.failedInstallKeepsIdentity && saveIsolation.reopenHasNewIdentity, saveIsolation);
  rec('late save, Save As, and autosave results leave the new document and its save alone',
    saveIsolation.staleSave && saveIsolation.staleSaveAs && saveIsolation.staleAutosave, saveIsolation);
  rec('typing during a save stays editable and cancel returns to the just-saved revision',
    saveIsolation.saveCommitsDraft && saveIsolation.typingSurvives && saveIsolation.cancelAfterSave, saveIsolation);
  rec('overwrite uses its original snapshot and ignores a stale conflict, choice, or write response',
    saveIsolation.staleConflict && saveIsolation.staleOverwriteChoice && saveIsolation.staleOverwrite, saveIsolation);
  await checkSaveRequests();

  const asyncDocumentWork = await run(String.raw`(async () => {
    const a = window.__app, pf = window.PF, editor = a.editor;
    const originalList = pf.listFolder, originalImage = pf.saveImage, OriginalReader = window.FileReader;
    const lists = [], images = [], reads = [];
    const install = name => a.openDoc({ path: 'C:/' + name + '/doc.md', name: 'doc.md', text: 'First\n\nSecond\n' });
    const folder = name => ({ name, root: name, files: [] });
    const copyImage = () => editor.pasteImageFile(new File(['fixture'], 'image.png', { type: 'image/png' }));
    const finishRead = async () => {
      const reader = reads.shift();
      reader.result = 'data:image/png;base64,AAAA';
      reader.onload();
      await Promise.resolve();
    };
    const results = {};
    pf.listFolder = path => new Promise(resolve => lists.push({ path, resolve }));
    pf.saveImage = (...args) => new Promise(resolve => images.push({ args, resolve }));
    window.FileReader = class { readAsDataURL() { reads.push(this); } };
    try {
      await install('old');
      editor.enter(0, { atStart: true });
      const reading = copyImage();
      await install('new');
      await finishRead();
      results.staleRead = !await reading && images.length === 0;

      const latest = a.loadFolderForPath(a.filePath);
      lists[2].resolve(folder('latest folder'));
      await latest;
      lists[1].resolve(folder('outdated request'));
      lists[0].resolve(folder('outdated document'));
      await Promise.resolve();
      results.latestFolder = a.folderData.name === 'latest folder' && a.dom.folderName.textContent === 'latest folder';

      editor.enter(0, { atStart: true });
      const reopening = copyImage();
      await finishRead();
      editor.commit(false);
      editor.enter(0, { atStart: true });
      const view = editor.activeView();
      images[0].resolve({ src: 'doc.assets/stale.png' });
      results.staleEditor = !await reopening && !view.querySelector('img') && !editor.changed;

      const switching = copyImage();
      await finishRead();
      editor.enter(2, { atStart: true });
      images[1].resolve({ src: 'doc.assets/other-block.png' });
      results.staleBlock = !await switching && !editor.activeView().querySelector('img') && !editor.changed;

      const current = copyImage();
      await finishRead();
      images[2].resolve({ src: 'doc.assets/current.png' });
      results.currentPaste = await current && images[2].args.join('|') === 'C:/new/doc.md|AAAA|png' &&
        a.serialize().includes('![图片](doc.assets/current.png)');
      await install('selection');
      a.dom.content.focus();
      editor.selectDocument();
      const before = a.doc.serialize();
      const pasteSelection = () => editor.pasteImageFile(new File(['fixture'], 'image.png', { type: 'image/png' }),
        editor.activeDocSelectionBounds());
      const failed = pasteSelection();
      await finishRead();
      images[3].resolve({ error: 'fixture' });
      results.failedImage = !await failed && a.doc.serialize() === before && editor.hasDocSelection() && !a.dirty;
      const accepted = pasteSelection();
      await finishRead();
      images[4].resolve({ src: '.assets/selection.png' });
      results.imageUndo = await accepted && a.serialize().trim() === '![图片](.assets/selection.png)' &&
        a.undo() && a.doc.serialize() === before && !a.dirty;
      return results;
    } finally {
      pf.listFolder = originalList;
      pf.saveImage = originalImage;
      window.FileReader = OriginalReader;
    }
  })()`);
  rec('folder list ignores earlier requests and previous documents', asyncDocumentWork.latestFolder, asyncDocumentWork);
  rec('cross-block image paste preserves a failed selection and undoes in one step',
    asyncDocumentWork.failedImage && asyncDocumentWork.imageUndo, asyncDocumentWork);
  rec('image paste checks the document, editor session, and block across both asynchronous steps',
    asyncDocumentWork.staleRead && asyncDocumentWork.staleEditor && asyncDocumentWork.staleBlock && asyncDocumentWork.currentPaste,
    asyncDocumentWork);

  const autoSaveCatchup = await run(String.raw`(async () => {
    const a = window.__app, pf = window.PF, editor = a.editor;
    const originalSave = pf.save, originalList = pf.listFolder;
    const originalTimeout = window.setTimeout, originalClear = window.clearTimeout;
    const wasEnabled = a.settings.autoSave;
    const timers = new Map(), writes = [];
    let timerId = 0;
    const advance = () => {
      for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
    };
    const turn = () => new Promise(resolve => originalTimeout(resolve, 0));
    const results = {};
    window.setTimeout = (fn, delay, ...args) => {
      if (delay !== 1800) return originalTimeout(fn, delay, ...args);
      timers.set(--timerId, fn);
      return timerId;
    };
    window.clearTimeout = id => id < 0 ? timers.delete(id) : originalClear(id);
    pf.listFolder = async () => null;
    pf.save = (path, text) => new Promise(resolve => writes.push({ path, text, resolve }));
    try {
      await a.openDoc({ path: 'C:/autosave/doc.md', name: 'doc.md', mtime: 1, text: 'Original\n' });
      a.settings.autoSave = true;
      a.applyEdit(0, 'First snapshot\n');
      const first = a.save();
      a.applyEdit(0, 'After save began\n');
      advance();
      await turn();
      results.waitsForSave = writes.length === 1 && timers.size === 0;
      writes[0].resolve({ mtime: 2 });
      await first;
      await turn();
      results.catchesAfterSave = writes.length === 2 && writes[1].text === 'After save began\n';
      writes[1].resolve({ mtime: 3 });
      await a._savePromise;

      a.applyEdit(0, 'Behind modal\n');
      const modal = a.showDialog({ title: 'Autosave fixture' });
      advance();
      await turn();
      results.waitsForModal = writes.length === 2 && timers.size === 0;
      a.closeDialog('cancel');
      await modal;
      await turn();
      results.catchesAfterModal = writes.length === 3 && writes[2].text === 'Behind modal\n';
      writes[2].resolve({ mtime: 4 });
      await a._savePromise;

      a.setMode('source');
      editor.enter(0, { atStart: false });
      const source = a.virt.nodes.get(0).querySelector('.mf-src');
      editor.replaceRawSelection(source, 'Draft in editor', 0, source.value.length);
      advance();
      await turn();
      results.waitsForEditor = writes.length === 3 && timers.size === 0 && editor.isEditing();
      editor.commit(false);
      await turn();
      results.catchesAfterCommit = writes.length === 4 && writes[3].text === 'Draft in editor\n';
      writes[3].resolve({ code: 'external-modified', error: 'fixture' });
      await a._savePromise;
      await turn();
      results.noConflictRetry = writes.length === 4 && timers.size === 0 && a.dirty && !a._modalResolve;

      a.scheduleAutoSave();
      results.pauseVisible = timers.size === 0 && a._saveWarning && !a._saveWarning.hidden;
      const retry = a.save();
      writes[4].resolve({ mtime: 4.5 });
      results.resumed = await retry && a._saveWarning.hidden;
      a.applyEdit(0, 'After manual save\n');
      a.scheduleAutoSave();
      editor.enter(0, { atStart: true });
      advance();
      await turn();
      editor.commit(false);
      await turn();
      results.catchesAfterUnchangedEditor = writes.length === 6 && writes[5].text === 'After manual save\n';
      writes[5].resolve({ mtime: 5 });
      await a._savePromise;

      a.applyEdit(0, 'Pending in old document\n');
      editor.enter(0, { atStart: true });
      advance();
      await turn();
      await a.openDoc({ path: 'C:/autosave/doc.md', name: 'doc.md', mtime: 6, text: 'Reopened\n' });
      await turn();
      results.reinstallClearsPending = writes.length === 6 && timers.size === 0 && !a.dirty;

      a.applyEdit(0, 'Discard on close\n');
      const closing = a.confirmWindowClose();
      for (let attempt = 0; !a._modalResolve && attempt < 100; attempt++) await turn();
      if (!a._modalResolve) throw new Error('Close confirmation did not appear');
      advance();
      await turn();
      a.closeDialog('discard');
      results.discardSkipsPending = await closing === 'discard';
      await turn();
      results.discardSkipsPending &&= writes.length === 6 && timers.size === 0;
      a.setMode('live');
      return results;
    } finally {
      a.settings.autoSave = wasEnabled;
      a.scheduleAutoSave();
      pf.save = originalSave;
      pf.listFolder = originalList;
      window.setTimeout = originalTimeout;
      window.clearTimeout = originalClear;
    }
  })()`);
  rec('autosave waits without polling and catches up after a save, modal dismissal, or editor commit',
    Object.values(autoSaveCatchup).every(Boolean), autoSaveCatchup);

  /* ---- Stage 3 hot-path regressions: zero-raw-bloat huge copy & O(1) outline active cache ---- */
  const hotPathCheck = await run(`(async () => {
    const a = window.__app;
    const lines = [];
    for (let i = 0; i < 400; i++) lines.push('## Heading ' + i + '\\n\\nParagraph body ' + i + ' with **bold** text.\\n');
    await a.openText(lines.join('\\n'), 'hot-path.md', null);
    const rawBefore = a.blocks.filter(b => b.raw != null).length;
    const payload = a.editor.extractDocSelectionPayload({
      start: { blockIdx: 0, charOffset: 0 },
      end: { blockIdx: a.blocks.length - 1, charOffset: 999999 }
    }, true);
    const rawAfter = a.blocks.filter(b => b.raw != null).length;
    const copyZeroBloat = payload.markdown === a.originalText && rawAfter === rawBefore;

    // Outline active button O(1) sync: hidden sidebar skips, visible sidebar updates cleanly
    a.dom.outline.classList.add('hidden');
    a.updateOutlineActive(a.outline[10].idx);
    const skippedWhileHidden = a._activeOutlineBtn === null;
    a.showSidebarTab('outline');
    a.updateOutlineActive(a.outline[10].idx);
    const active10 = a._activeOutlineBtn && +a._activeOutlineBtn.getAttribute('data-id') === a.outline[10].id;
    a.updateOutlineActive(a.outline[50].idx);
    const active50 = a._activeOutlineBtn && +a._activeOutlineBtn.getAttribute('data-id') === a.outline[50].id;
    const onlyOneActive = a.dom.outlineList.querySelectorAll('.ol-item.active').length === 1;
    a.toggleOutline();
    return { rawBefore, rawAfter, copyZeroBloat, skippedWhileHidden, active10, active50, onlyOneActive };
  })()`);
  rec('huge selection copy avoids materializing b.raw and outline active tracking updates in O(1)',
    hotPathCheck.copyZeroBloat && hotPathCheck.skippedWhileHidden && hotPathCheck.active10 &&
    hotPathCheck.active50 && hotPathCheck.onlyOneActive, hotPathCheck);
  await run('window.__app.openDemo()'); await wait(200);

  const failed = results.filter(r => !r.ok);
  console.log('\n  SMOKE PASS ' + (results.length - failed.length) + '  FAIL ' + failed.length);
  fs.writeFileSync(path.join(SHOTS, 'results.json'), JSON.stringify({ pass: results.length - failed.length, fail: failed.length, results }, null, 2));
  await wait(200);
  process.exitCode = failed.length ? 1 : 0;
  app.quit();
}

module.exports = {
  run: function () {
    runSmoke().catch(e => {
      console.error('SMOKE ERROR', e);
      try { fs.writeFileSync(path.join(SHOTS, 'error.txt'), String(e && e.stack || e)); } catch (_) {}
      process.exitCode = 2;
      app.quit();
    });
  }
};
