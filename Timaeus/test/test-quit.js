'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { test } = require('node:test');
const { setImmediate: tick } = require('node:timers/promises');
const vm = require('node:vm');
const { createQuitCoordinator } = require('../electron/quit-coordinator');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function page(renderer) {
  const document = { body: { inert: false } };
  const events = new Map();
  const window = {
    __app: renderer,
    addEventListener: (type, listener) => events.set(type, listener),
    removeEventListener: type => events.delete(type)
  };
  return require('./desktop-page')({ document, window, events, clearTimeout() {} });
}

async function boot(t) {
  let manager, focused, exited = 0;
  const app = Object.assign(new EventEmitter(), {
    isReady: () => true, whenReady: async () => {}, requestSingleInstanceLock: () => true,
    getPath: () => '.', quit() {
      let prevented = false;
      this.emit('before-quit', { preventDefault() { prevented = true; } });
      if (!prevented) exited++;
      return prevented;
    }
  });
  const dialog = { showMessageBox: async () => ({ response: 2 }) };
  class MockWindow extends EventEmitter {
    static getFocusedWindow() { return focused; }

    constructor() {
      super();
      this.sent = [];
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => this.isDestroyed(),
        isCrashed: () => !!this.crashed,
        setWindowOpenHandler() {},
        send: (...args) => this.sent.push(args),
        executeJavaScript: async source => vm.runInNewContext(source, this.page)
      });
    }

    isDestroyed() { return !!this.destroyed; }
    isMinimized() { return false; }
    isMaximized() { return false; }
    getBounds() { return { x: 0, y: 0, width: 1240, height: 840 }; }
    show() {}
    focus() { focused = this; this.emit('focus'); }
    loadFile() {
      this.webContents.emit('did-start-navigation', {}, '', false, true);
      this.page = page();
      return Promise.resolve();
    }
    ready(renderer) {
      this.page.window.__app = renderer;
      this.webContents.emit('did-finish-load');
    }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      if (!prevented) this.destroy();
    }
    destroy() {
      this.destroyed = true;
      this.webContents.emit('destroyed');
      this.emit('closed');
      if (!manager.getWindows().length) app.emit('window-all-closed');
    }
  }

  const electron = {
    app, dialog, BrowserWindow: MockWindow, screen: { getDisplayMatching: () => null },
    Menu: { buildFromTemplate: items => items, setApplicationMenu() {} }
  };
  const dependencies = {
    electron,
    fs: { mkdirSync() {}, writeFileSync() {} },
    './handlers': { registerHandlers: opts => { manager = opts.windowManager; }, getRecent: () => [] },
    './quit-coordinator': require('../electron/quit-coordinator')
  };
  const mainSource = fs.readFileSync(require.resolve('../electron/main'), 'utf8');
  vm.runInNewContext(`(() => { ${mainSource}\n})()`, {
    require: name => dependencies[name] ?? require(name),
    __dirname: require('node:path').dirname(require.resolve('../electron/main')),
    global: {}, process, setTimeout, clearTimeout, AbortController
  });
  await tick();
  t.after(() => { for (const w of manager.getWindows()) w.destroy(); });
  return {
    app, dialog, manager, first: manager.getWindows()[0], exits: () => exited,
    add(renderer) {
      const w = manager.createWindow();
      w.ready(renderer);
      return w;
    }
  };
}

function renderer(dirty = false) {
  const prompt = deferred();
  const opened = deferred();
  return {
    dirty, prompt, opened, _docId: 1, _openToken: 1,
    filePath: dirty ? 'notes.md' : null, doc: { revision: 1, changeSeq: 1 },
    editor: { changed: false, composing: false },
    autosaveSchedules: 0, confirmCount: 0,
    commitActiveEdit() { this.editor.changed = false; this.dirty = true; return true; },
    scheduleAutoSave() { this.autosaveSchedules++; this._autoSaveT = 1; },
    async confirmWindowClose({ quitting }) {
      this.confirmCount++;
      this._modalResolve = prompt.resolve;
      opened.resolve(quitting);
      const outcome = await prompt.promise;
      this._modalResolve = null;
      if (outcome === 'discard') {
        this._autoSaveT = null;
        this._autoSavePending = false;
      }
      return outcome;
    },
    closeDialog(outcome) { this._modalResolve?.(outcome); }
  };
}

test('all authorizations are required, and duplicate quits and window close share one request', async t => {
  const { app, first, add, exits } = await boot(t);
  first.ready(renderer());
  const b = renderer(true);
  const peer = add(b);
  assert.equal(app.quit(), true);
  assert.equal(await b.opened.promise, true);
  assert.equal(first.page.document.body.inert, true);
  assert.ok(first.page.events.has('beforeinput'));
  assert.equal(peer.page.document.body.inert, false);
  first.close();
  peer.close();
  assert.equal(app.quit(), true);
  assert.equal(b.confirmCount, 1);
  assert.equal(first.isDestroyed(), false);
  b.prompt.resolve('discard');
  await tick();
  assert.equal(first.isDestroyed(), true);
  assert.equal(peer.isDestroyed(), true);
  assert.equal(exits(), 1);
});

test('a prior single-window confirmation keeps ownership of its window', async t => {
  const { app, first, add } = await boot(t);
  const a = renderer(true);
  first.ready(a);
  const peer = add(renderer());
  first.close();
  assert.equal(await a.opened.promise, false);
  assert.equal(app.quit(), true);
  a.prompt.resolve('discard');
  await tick();
  assert.equal(first.isDestroyed(), true);
  assert.equal(peer.isDestroyed(), false);
  assert.equal(a.confirmCount, 1);
});

test('cancel restores a discarded window and resumes both forms of pending autosave', async t => {
  const { app, first, add } = await boot(t);
  const a = renderer(true);
  const b = renderer(true);
  const c = renderer(true);
  a._autoSaveT = 1;
  b._autoSavePending = true;
  first.ready(a);
  const second = add(b);
  const third = add(c);
  app.quit();
  await a.opened.promise;
  a.prompt.resolve('discard');
  await b.opened.promise;
  b.prompt.resolve('discard');
  await c.opened.promise;
  assert.equal(first.page.document.body.inert, true);
  assert.equal(second.page.document.body.inert, true);
  assert.equal(a._autoSaveT, null);
  assert.equal(b._autoSavePending, false);
  c.prompt.resolve('cancel'); // Same outcome as canceling the Save As picker.
  await tick();
  assert.equal(a.autosaveSchedules, 1);
  assert.equal(b.autosaveSchedules, 1);
  for (const w of [first, second, third]) {
    assert.equal(w.isDestroyed(), false);
    assert.equal(w.page.document.body.inert, false);
    assert.equal(w.page.events.size, 0);
  }
  assert.equal(a.dirty, true);
  assert.equal(b.dirty, true);
});

test('A/B/C race aborts the old cohort and delivers the open request', async t => {
  const { app, first, add, manager, exits } = await boot(t);
  const a = renderer();
  first.ready(a);
  const b = renderer(true);
  const peer = add(b);
  app.quit();
  await b.opened.promise;
  a.dirty = true;
  a.doc.revision++;
  a.doc.changeSeq++;
  manager.setWindowFile(first, { name: 'A.md', dirty: true });
  const c = manager.openFileInWindow('C.md', { forceNewWindow: true });
  assert.equal(c.reused, false);
  assert.equal(manager.findWindowByFile('C.md'), c.window);
  b.prompt.resolve('discard');
  await tick();
  assert.deepEqual(Array.from(manager.getWindows()), [first, peer, c.window]);
  assert.equal(first.page.document.body.inert, false);
  assert.equal(exits(), 0);
});

test('an external open alone cancels quit and is delivered once', async t => {
  const { app, first, add, manager } = await boot(t);
  first.ready(renderer());
  const b = renderer(true);
  const peer = add(b);
  manager.setWindowFile(first, { path: 'first.md', dirty: false });
  manager.setWindowFile(peer, { path: 'notes.md', dirty: true });
  app.quit();
  await b.opened.promise;
  app.emit('open-file', { preventDefault() {} }, 'external.md');
  await tick();
  assert.equal(first.page.document.body.inert, false);
  assert.equal(peer.isDestroyed(), false);
  assert.ok(manager.findWindowByFile('external.md'));
  assert.equal(manager.getWindows().length, 3);
});

for (const lifecycle of ['reload', 'crash']) {
  test(`${lifecycle} during confirmation invalidates the transaction and releases other windows`, async t => {
    const { app, first, add, exits } = await boot(t);
    first.ready(renderer());
    const b = renderer(true);
    const peer = add(b);
    app.quit();
    await b.opened.promise;
    if (lifecycle === 'reload') {
      await peer.loadFile();
      peer.ready(renderer());
    } else {
      peer.crashed = true;
      peer.webContents.emit('render-process-gone');
    }
    b.prompt.resolve('discard');
    await tick();
    assert.equal(first.page.document.body.inert, false);
    assert.equal(first.isDestroyed(), false);
    assert.equal(peer.isDestroyed(), false);
    assert.equal(exits(), 0);
  });
}

for (const lateChange of ['draft', 'undo then redo', 'replacement', 'composition']) {
  test(`a ${lateChange} after discard invalidates the renderer permit`, async t => {
    const { app, first, add } = await boot(t);
    const a = renderer(true);
    const b = renderer(true);
    first.ready(a);
    const peer = add(b);
    app.quit();
    await a.opened.promise;
    a.prompt.resolve('discard');
    await b.opened.promise;
    assert.equal(first.page.document.body.inert, true);
    if (lateChange === 'draft') a.editor.changed = true;
    if (lateChange === 'undo then redo') a.doc.changeSeq += 2;
    if (lateChange === 'replacement') a._docId++;
    if (lateChange === 'composition') a.editor.composing = true;
    b.prompt.resolve('discard');
    await tick();
    assert.equal(first.isDestroyed(), false);
    assert.equal(peer.isDestroyed(), false);
    assert.equal(first.page.document.body.inert, false);
  });
}

test('a dirty update during the final renderer checks cancels all permits', async t => {
  const { app, first, add, manager } = await boot(t);
  first.ready(renderer());
  const peer = add(renderer());
  const validationStarted = deferred();
  const allowValidation = deferred();
  const execute = peer.webContents.executeJavaScript;
  peer.webContents.executeJavaScript = async source => {
    const result = await execute(source);
    if (source.endsWith('("validate", 1)')) {
      validationStarted.resolve();
      await allowValidation.promise;
    }
    return result;
  };
  app.quit();
  await validationStarted.promise;
  manager.setWindowFile(first, { dirty: true });
  allowValidation.resolve();
  await tick();
  assert.equal(first.isDestroyed(), false);
  assert.equal(peer.isDestroyed(), false);
});

test('quit waits for queued disk writes and preserves an already successful save on cancellation', async t => {
  const { app, first, add } = await boot(t);
  const a = renderer(true);
  const b = renderer(true);
  const write = deferred();
  const nextWrite = deferred();
  a._savePromise = write.promise.then(() => {
    a._savePromise = nextWrite.promise.then(() => {
      a.dirty = false;
      a._savePromise = null;
    });
  });
  first.ready(a);
  add(b);
  app.quit();
  await tick();
  assert.equal(a.confirmCount, 0);
  assert.equal(b.confirmCount, 0);
  write.resolve();
  await tick();
  assert.equal(b.confirmCount, 0);
  nextWrite.resolve();
  await b.opened.promise;
  assert.equal(a.confirmCount, 0);
  b.prompt.resolve('cancel');
  await tick();
  assert.equal(first.isDestroyed(), false);
  assert.equal(first.page.document.body.inert, false);
  assert.equal(a.dirty, false);
  assert.equal(a.autosaveSchedules, 0);
});

test('native confirmation stays available when a renderer cannot confirm', async t => {
  const { app, dialog, first, exits } = await boot(t);
  first.ready(null);
  app.quit();
  await tick();
  assert.equal(first.isDestroyed(), false);
  dialog.showMessageBox = async (_w, options) => {
    assert.match(options.detail, /退出前/);
    assert.equal(options.cancelId, 2);
    return { response: 1 };
  };
  app.quit();
  await tick();
  assert.equal(first.isDestroyed(), true);
  assert.equal(exits(), 1);
});

test('timeout revokes permits and a late confirmation cannot affect a new request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = {}, b = {};
  const waiting = deferred();
  const entered = deferred();
  const releases = [];
  const finished = [];
  const quit = createQuitCoordinator({
    listWindows: () => [a, b], epoch: () => 1, focus() {}, timeoutMs: 10,
    async authorize(w, id) {
      if (w === b && id === 1) { entered.resolve(); return waiting.promise; }
      return { decision: 'clean' };
    },
    validate: () => true,
    release: (window, id) => releases.push([window, id]),
    finish: cohort => finished.push(cohort)
  });
  quit.start();
  await entered.promise;
  t.mock.timers.tick(10);
  assert.deepEqual(releases, [[a, 1], [b, 1]]);
  quit.start();
  await tick();
  assert.deepEqual(finished, [[a, b]]);
  waiting.resolve({ decision: 'discard' });
  await tick();
  assert.deepEqual(finished, [[a, b]]);
});

test('pending preferences keep clean documents in both window and application close checks', async t => {
  const { app, first, exits } = await boot(t);
  for (const quitting of [false, true]) {
    const a = renderer(false);
    a.hasPendingSettings = () => true;
    first.ready(a);
    if (quitting) app.quit(); else first.close();
    assert.equal(await a.opened.promise, quitting);
    a.prompt.resolve('cancel');
    await tick();
    assert.equal(first.isDestroyed(), false);
    assert.equal(exits(), 0);
  }
});
