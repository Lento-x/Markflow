'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = fs.promises;
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setImmediate: tick, setTimeout: wait } = require('node:timers/promises');

const ipc = new Map();
const app = Object.assign(new EventEmitter(), {
  whenReady: async () => {}, requestSingleInstanceLock: () => true,
  isReady: () => true, quit() {}
});
const dialog = { async showOpenDialog() {}, async showSaveDialog() {}, async showMessageBox() {} };
let focused;

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class MockWindow extends EventEmitter {
  static getFocusedWindow() { return focused; }
  static getAllWindows() { return global.__markflowWindows.getWindows(); }
  static fromWebContents(contents) { return contents.window; }

  constructor({ width, height, backgroundColor }) {
    super();
    this.backgroundColor = backgroundColor;
    this.bounds = { width, height, x: 0, y: 0 };
    this.page = {};
    this.sent = [];
    this.webContents = Object.assign(new EventEmitter(), {
      window: this, mainFrame: {},
      isDestroyed: () => this.isDestroyed(),
      isCrashed: () => !!this.crashed,
      setWindowOpenHandler() {},
      send: (...args) => this.sent.push(args)
    });
    require('./desktop-page')({ window: this.page }, this.webContents, (channel, ...args) => ipc.get(channel)(...args));
  }

  getBounds() { return this.bounds; }
  isDestroyed() { return !!this.destroyed; }
  isMinimized() { return false; }
  isMaximized() { return false; }
  setBackgroundColor(color) { this.backgroundColor = color; }
  show() { this.visible = true; }
  focus() { focused = this; this.emit('focus'); }

  loadFile() {
    this.webContents.emit('did-start-navigation', {}, '', false, true);
    this.loading = deferred();
    return this.loading.promise;
  }

  finishLoad(renderer) {
    this.page.__app = renderer;
    this.webContents.emit('did-finish-load');
    this.loading.resolve();
  }

  close() {
    let canceled = false;
    this.emit('close', { preventDefault() { canceled = true; } });
    if (!canceled) this.destroy();
  }

  destroy() {
    this.destroyed = true;
    this.webContents.emit('destroyed');
    this.emit('closed');
  }
}

function bootMain(userData, menu) {
  app.getPath = () => userData;
  const electron = {
    app, dialog, BrowserWindow: MockWindow,
    ipcMain: {
      handle: (name, handler) => ipc.set(name, handler),
      on: (name, handler) => ipc.set(name, handler)
    },
    Menu: menu,
    screen: { getDisplayMatching: () => null }
  };
  const load = Module._load;
  Module._load = function (name, ...args) {
    return name === 'electron' ? electron : load.call(this, name, ...args);
  };
  try {
    require('../electron/main');
  } finally {
    Module._load = load;
  }
}

function invoke(name, arg, window = global.__markflowWindows.getWindows()[0]) {
  return ipc.get(name)({ sender: window?.webContents, senderFrame: window?.webContents.mainFrame }, arg);
}

function invokeSync(name, arg, window, ...options) {
  let reply;
  const event = {
    sender: window?.webContents, senderFrame: window?.webContents.mainFrame,
    set returnValue(value) {
      assert.equal(reply, undefined, 'a synchronous IPC can only reply once');
      reply = value;
    }
  };
  ipc.get(name)(event, arg, ...options);
  return reply;
}

function save(file, text, expectedMtime, force) {
  return invoke('doc:save', { path: file, text, expectedMtime, force });
}

const alias = destination => path.dirname(destination) + '/./' +
  (process.platform === 'win32' ? path.basename(destination).toUpperCase() : path.basename(destination));

test('disk persistence and window lifecycle through Electron IPC', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'timaeus-persistence-'));
  const profile = path.join(dir, 'profile');
  const stateFile = path.join(profile, 'window-state.json');
  const settingsFile = path.join(profile, 'settings.json');
  const recentFile = path.join(profile, 'recent.json');
  const first = { path: path.join(dir, 'first.md'), name: '原有名称', at: 100 };
  const second = { path: path.join(dir, 'offline.md'), name: 'offline.md' };
  const third = { path: path.join(dir, 'third.md'), name: 'third.md' };
  const extra = Array.from({ length: 10 }, (_, i) => ({ path: path.join(dir, `${i}.md`), name: `${i}.md` }));
  const expectedRecent = [first, second, third, ...extra.slice(0, 9)];
  const mixedRecent = JSON.stringify([
    null, {}, 'text', { path: 7 }, { path: ' ' }, { path: 'invalid\0path.md' }, first,
    { path: alias(first.path), name: 'duplicate' }, { path: second.path }, { ...third, name: 42 }, ...extra
  ]);
  await fsp.mkdir(profile);
  await fsp.writeFile(stateFile, JSON.stringify({ width: 1250, height: 850, themeBg: '#363B40' }));
  await fsp.writeFile(first.path, 'original');
  await fsp.writeFile(recentFile, mixedRecent);
  const menuAttempts = [];
  let applicationMenu;
  bootMain(profile, {
    buildFromTemplate(items) {
      menuAttempts.push(items);
      if (menuAttempts.length === 1) throw new Error('simulated native menu failure');
      return items;
    },
    setApplicationMenu(items) { applicationMenu = items; }
  });
  await tick();
  const manager = global.__markflowWindows;
  const blank = manager.getWindows()[0];
  t.after(async () => {
    for (const w of manager.getWindows()) w.destroy();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  await t.test('draft IPC rejects disabled writes, isolates windows and distinguishes crash from clean close', async () => {
    const draft = (op, data, w = blank) => invoke('draft:request', { op, data }, w);
    const payload = { name: 'draft.md', text: 'private' };
    assert.ok((await draft('write', payload)).error);
    await fsp.writeFile(settingsFile, JSON.stringify({ recovery: true }));
    const peer = manager.createWindow();
    peer.finishLoad({ dirty: false });
    const { id } = await draft('write', payload, peer);
    assert.ok(id);
    assert.ok((await draft('read', { id })).error);
    assert.deepEqual(await draft('list'), []);
    peer.webContents.emit('render-process-gone');
    peer.destroy();
    assert.equal((await draft('list'))[0].id, id);
    assert.equal((await draft('read', { id })).text, payload.text);
    await draft('remove', { id });
    const normal = manager.createWindow();
    normal.finishLoad({ dirty: false });
    assert.ok((await draft('write', payload, normal)).id);
    normal.close();
    await tick();
    assert.ok(normal.isDestroyed());
    assert.deepEqual(await draft('list'), []);
    await fsp.unlink(settingsFile);
  });

  const recentLabels = menu => menu.find(item => item.label === '文件(&F)').submenu
    .find(item => item.label === '最近打开').submenu.slice(0, -2).map(item => item.label);

  await t.test('mixed recent data preserves healthy entries and a failed menu cannot block the first window', async () => {
    assert.ok(blank);
    assert.deepEqual(recentLabels(menuAttempts[0]), expectedRecent.map(entry => entry.name));
    assert.deepEqual(applicationMenu[0].submenu.map(item => item.label), ['打开…', '保存', '退出']);
    assert.deepEqual(await invoke('recent:get'), expectedRecent);
    assert.equal(await fsp.readFile(recentFile, 'utf8'), mixedRecent);

    for (const invalid of ['[', 'null', '{}', '[null]']) {
      await fsp.writeFile(recentFile, invalid);
      assert.deepEqual(await invoke('recent:get'), []);
      assert.equal(await fsp.readFile(recentFile, 'utf8'), invalid);
    }
    await fsp.writeFile(recentFile, mixedRecent);
  });

  await t.test('a recent list update preserves usable records and a profile write failure leaves the document save successful', async t => {
    const mkdir = fs.mkdirSync;
    const denied = t.mock.method(fs, 'mkdirSync', (name, ...options) => {
      if (name === profile) throw Object.assign(new Error('read-only profile'), { code: 'EACCES' });
      return mkdir(name, ...options);
    });
    const file = path.join(dir, 'new.md');
    t.mock.method(dialog, 'showSaveDialog', async () => ({ filePath: file, canceled: false }));
    assert.equal((await invoke('doc:saveAs', { text: 'saved' })).path, file);
    assert.equal(await fsp.readFile(file, 'utf8'), 'saved');
    assert.equal(await fsp.readFile(recentFile, 'utf8'), mixedRecent);
    assert.deepEqual(recentLabels(applicationMenu), expectedRecent.map(entry => entry.name));

    denied.mock.restore();
    const readFile = fs.readFileSync;
    const unreadable = t.mock.method(fs, 'readFileSync', (name, ...options) => {
      if (name === recentFile) throw Object.assign(new Error('unreadable recent list'), { code: 'EACCES' });
      return readFile(name, ...options);
    });
    assert.deepEqual(await invoke('recent:get'), []);
    assert.equal((await invoke('doc:read', file)).text, 'saved');
    assert.equal(await fsp.readFile(recentFile, 'utf8'), mixedRecent);

    unreadable.mock.restore();
    assert.equal((await invoke('doc:read', file)).text, 'saved');
    const recent = await invoke('recent:get');
    assert.equal(recent[0].path, file);
    assert.deepEqual(recent.slice(1), expectedRecent.slice(0, 11));
    assert.deepEqual(JSON.parse(await fsp.readFile(recentFile, 'utf8')), recent);
    assert.deepEqual(recentLabels(applicationMenu), recent.map(entry => entry.name));
  });

  await t.test('failed recent-list deletion reports failure and retains entries', async t => {
    const before = await invoke('recent:get');
    t.mock.method(fs, 'unlinkSync', () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }); });
    assert.ok((await invoke('recent:clear')).error);
    assert.deepEqual(await invoke('recent:get'), before);
  });

  await t.test('directory scans share reads and distinguish inaccessible roots from empty roots', async t => {
    const root = path.join(dir, 'sidebar');
    await fsp.mkdir(root);
    const other = manager.createWindow();
    const readdir = t.mock.method(fsp, 'readdir', async () => { await wait(35); return []; });
    try {
      const [one, two] = await Promise.all([invoke('folder:list', root, blank), invoke('folder:list', root, other)]);
      assert.equal(readdir.mock.callCount(), 1);
      assert.deepEqual(one, two);
      assert.equal(one.partial, false);
      readdir.mock.mockImplementation(async () => { throw new Error('denied'); });
      assert.equal((await invoke('folder:list', root, blank)).partial, true);
    } finally { other.destroy(); }
  });

  await t.test('saved native background survives resize and close before the renderer reports', async t => {
    assert.equal(blank.backgroundColor, '#363B40');
    blank.bounds.width++;
    blank.emit('resize');
    await wait(300);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).themeBg, '#363B40');
    const child = manager.createWindow();
    t.mock.method(dialog, 'showMessageBox', async () => ({ response: 1 }));
    child.close();
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).themeBg, '#363B40');
    await tick();
    assert.ok(child.isDestroyed());

    const themed = manager.createWindow();
    themed.emit('ready-to-show');
    assert.equal(themed.visible, undefined);
    await invoke('win:themeBg', '#363B40', themed);
    assert.equal(themed.visible, true);
    assert.equal(themed.backgroundColor, '#363B40');
    themed.destroy();
  });

  await t.test('settings IPC reads and atomically merges preferences and notifies peers', async t => {
    const other = manager.createWindow();
    const destroyed = new MockWindow({});
    destroyed.destroy();
    const crashed = new MockWindow({});
    crashed.crashed = true;
    const disconnected = new MockWindow({});
    disconnected.webContents.isDestroyed = () => true;
    t.mock.method(MockWindow, 'getAllWindows', () => [blank, other, destroyed, crashed, disconnected]);
    t.after(() => { other.destroy(); blank.sent.length = 0; });
    const get = () => invokeSync('settings:getSync', undefined, blank);
    let seq = 0;
    const persist = async (data, w = blank, seed, changedKeys) => {
      const requestId = ++seq;
      const receipt = await invoke('settings:patch', { data, requestId, seed, changedKeys }, w);
      assert.equal(receipt.requestId, requestId);
      return receipt.ok;
    };
    const disk = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.equal(get(), null);
    for (const invalid of ['broken', 'null', '[]', '"dark"', '42', '{}']) {
      fs.writeFileSync(settingsFile, invalid, 'utf8');
      assert.equal(get(), null);
    }
    for (const invalid of [null, [], 'dark', {}, new Date()]) assert.equal(await persist(invalid), false);

    const rename = fsp.rename;
    const transient = process.platform === 'win32' ? ['EPERM', 'EACCES', 'EBUSY'] : [];
    const observed = [];
    let blocked = false;
    const renameMock = t.mock.method(fsp, 'rename', async (tmp, destination) => {
      assert.equal(path.dirname(tmp), profile);
      assert.match(path.basename(tmp), /^\.settings-tmp-[\da-f-]{36}$/);
      assert.equal(destination, settingsFile);
      observed.push(JSON.parse(fs.readFileSync(tmp, 'utf8')));
      if (blocked) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      if (transient.length) throw Object.assign(new Error('locked'), { code: transient.shift() });
      await rename(tmp, destination);
    });
    const dark = { theme: 'dark' };
    assert.equal(await persist(dark), true);
    assert.equal(renameMock.mock.callCount(), process.platform === 'win32' ? 4 : 1);
    assert.deepEqual(get(), dark);
    assert.deepEqual(disk(), dark);
    assert.equal(await persist({ theme: 'light', fontSize: 16 }, other, true), true);
    assert.deepEqual(disk(), dark);
    const night = { theme: 'typora:night' };
    assert.equal(await persist(night), true);
    assert.deepEqual(get(), night);
    assert.deepEqual(disk(), night);
    assert.equal(await persist({ theme: 'dark', fontSize: 22 }, other, false, ['fontSize']), true);
    const merged = { ...night, fontSize: 22 };
    assert.deepEqual(get(), merged);
    assert.deepEqual(disk(), merged);
    assert.deepEqual(observed.at(-1), merged);
    assert.deepEqual(blank.sent.map(([channel, r]) => [channel, r.settings]), [['settings:updated', merged]]);
    assert.deepEqual(other.sent.map(([channel, r]) => [channel, r.settings]), [['settings:updated', dark], ['settings:updated', night]]);
    for (const window of [destroyed, crashed, disconnected]) assert.deepEqual(window.sent, []);

    const receipts = await Promise.all([
      invoke('settings:patch', { data: { fontSize: 25 }, changedKeys: ['fontSize'] }, blank),
      invoke('settings:patch', { data: { theme: 'paper' }, changedKeys: ['theme'] }, other)
    ]);
    assert.ok(receipts[1].version > receipts[0].version);
    assert.deepEqual(disk(), { fontSize: 25, theme: 'paper' });
    blocked = true;
    assert.equal(await persist({ theme: 'light' }), false);
    assert.deepEqual(disk(), { fontSize: 25, theme: 'paper' });
    assert.equal(other.sent.length, 3);
    assert.ok(fs.readdirSync(profile).every(name => !name.startsWith('.settings-tmp-')));
  });

  await t.test('file writes require the opening window, its current main frame and a live target', async t => {
    const file = path.join(dir, 'ownership.md');
    await fsp.writeFile(file, 'before');
    const owner = manager.createWindow();
    const foreign = manager.createWindow();
    const payload = { path: file, text: 'after' };
    try {
      assert.equal((await invoke('doc:read', null, owner)).code, 'invalid-request');
      await invoke('doc:read', { path: file, preview: true }, owner);
      assert.equal((await invoke('doc:save', payload, owner)).code, 'target-denied');
      await invoke('doc:read', file, owner);
      assert.equal((await invoke('doc:save', payload, foreign)).code, 'target-denied');
      const frame = { sender: owner.webContents, senderFrame: {} };
      assert.equal((await ipc.get('doc:save')(frame, payload)).code, 'window-expired');
      assert.equal(await ipc.get('win:close')(frame), false);
      assert.equal(await ipc.get('win:new')(frame, {}), false);
      assert.equal((await ipc.get('folder:list')(frame, dir)).code, 'window-expired');
      assert.equal((await ipc.get('settings:patch')(frame, { data: { theme: 'dark' } })).ok, false);
      assert.equal((await invoke('doc:save', { ...payload, text: [] }, owner)).code, 'invalid-request');
      owner.webContents.emit('did-start-navigation', {}, '', false, true);
      assert.equal((await invoke('doc:save', payload, owner)).code, 'target-denied');
      t.mock.method(dialog, 'showSaveDialog', async () => {
        owner.destroy();
        return { filePath: file, canceled: false };
      });
      assert.equal((await invoke('doc:saveAs', payload, owner)).code, 'window-expired');
      assert.equal(await fsp.readFile(file, 'utf8'), 'before');
    } finally { if (!owner.isDestroyed()) owner.destroy(); foreign.destroy(); }
  });

  await t.test('only one concurrent save can use the same mtime, even on the same tick', async t => {
    const file = path.join(dir, 'same-tick.md');
    await fsp.writeFile(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('原文\r\n', 'utf16le')]));
    const timestamp = new Date('2024-01-01T00:00:00Z');
    await fsp.utimes(file, timestamp, timestamp);
    const original = await invoke('doc:read', file);
    assert.equal(original.text, '原文\r\n');

    const open = fsp.open;
    let synced = false;
    let closed = false;
    t.mock.method(fsp, 'open', async (name, flags) => {
      const handle = await open(name, flags);
      if (flags !== 'wx') return handle;
      assert.equal(path.dirname(name), dir);
      const writeFile = handle.writeFile.bind(handle);
      const sync = handle.sync.bind(handle);
      const close = handle.close.bind(handle);
      handle.writeFile = async (...args) => {
        await writeFile(...args);
        await handle.utimes(timestamp, timestamp);
      };
      handle.sync = async () => { await sync(); synced = true; };
      handle.close = async () => { await close(); closed = true; };
      return handle;
    });
    const rename = fsp.rename;
    t.mock.method(fsp, 'rename', async (tmp, destination) => {
      assert.ok(synced && closed);
      await rename(tmp, destination);
    });

    const winnerText = '保存成功\r\n';
    const [winner, stale] = await Promise.all([
      save(file, winnerText, original.mtime),
      save(alias(file), 'stale edit', original.mtime)
    ]);
    const encoded = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(winnerText, 'utf16le')]);
    assert.deepEqual(winner, { ok: true, path: file, bytes: encoded.length, mtime: (await fsp.stat(file)).mtimeMs });
    assert.ok(winner.mtime - original.mtime > 0.5);
    assert.equal(stale.code, 'external-modified');
    assert.equal(stale.mtime, winner.mtime);
    assert.deepEqual(await fsp.readFile(file), encoded);
    assert.equal((await save(file, 'fresh', winner.mtime)).ok, true);
  });

  await t.test('Save As and export serialize with saves to the same destination', { timeout: 3000 }, async t => {
    const file = path.join(dir, 'destination.md');
    await fsp.writeFile(file, 'original');
    t.mock.method(dialog, 'showSaveDialog', async () => ({ filePath: file, canceled: false }));
    const rename = fsp.rename;
    for (const [channel, contents] of [['doc:saveAs', 'save as contents'], ['doc:export', '<p>export</p>']]) {
      const previous = (await invoke('doc:stat', file)).mtime;
      const atRename = deferred();
      const release = deferred();
      const renameMock = t.mock.method(fsp, 'rename', async (tmp, destination) => {
        atRename.resolve();
        await release.promise;
        await rename(tmp, destination);
      });
      const writing = invoke(channel, { text: contents });
      await Promise.race([atRename.promise, writing.then(result => assert.fail(JSON.stringify(result)))]);
      const staleSave = save(alias(file), 'stale', previous);
      await tick();
      release.resolve();
      assert.equal((await writing).path, file);
      assert.equal((await staleSave).code, 'external-modified');
      assert.equal(await fsp.readFile(file, 'utf8'), contents);
      renameMock.mock.restore();
    }
  });

  await t.test('blocked rename preserves the original and a later save can retry', async t => {
    const file = path.join(dir, 'locked.md');
    await fsp.writeFile(file, 'original');
    const expected = (await invoke('doc:read', file)).mtime;
    const rename = fsp.rename;
    let locked = true;
    const renameMock = t.mock.method(fsp, 'rename', async (...args) => {
      if (locked) throw Object.assign(new Error('rename blocked'), { code: 'EBUSY' });
      return rename(...args);
    });
    const fail = await save(file, 'must not replace original', expected);
    assert.deepEqual(fail, { code: 'busy', error: 'rename blocked' });
    const entries = await invoke('doc:diagnostics');
    assert.equal(entries.at(-1).code, 'busy');
    assert.equal(entries.at(-1).stage, 'publish');
    assert.equal(entries.at(-1).retries, process.platform === 'win32' ? 4 : 0);
    assert.ok(!JSON.stringify(entries).includes('locked.md'));
    assert.ok(!JSON.stringify(entries).includes('must not replace original'));
    assert.equal(renameMock.mock.callCount(), process.platform === 'win32' ? 5 : 1);
    assert.equal(await fsp.readFile(file, 'utf8'), 'original');
    assert.equal((await fsp.stat(file)).mtimeMs, expected);
    assert.ok(!(await fsp.readdir(dir)).some(name => name.startsWith('.timaeus-tmp-')));

    locked = false;
    assert.equal((await save(file, 'retry', expected)).ok, true);
    assert.equal(await fsp.readFile(file, 'utf8'), 'retry');
    assert.ok(!(await fsp.readdir(dir)).some(name => name.startsWith('.timaeus-tmp-')));
  });

  await t.test('Windows saves recover from transient rename errors', { skip: process.platform !== 'win32' }, async t => {
    const file = path.join(dir, 'transient.md');
    await fsp.writeFile(file, 'original');
    const rename = fsp.rename;
    await invoke('doc:read', file);
    const errors = ['EPERM', 'EACCES', 'EBUSY'];
    const renameMock = t.mock.method(fsp, 'rename', async (...args) => {
      if (errors.length) throw Object.assign(new Error('temporarily blocked'), { code: errors.shift() });
      return rename(...args);
    });
    assert.equal((await save(file, 'replacement')).ok, true);
    assert.equal(renameMock.mock.callCount(), 4);
    assert.equal(await fsp.readFile(file, 'utf8'), 'replacement');
  });

  await t.test('routed opens release paths on cancel and error and deduplicate success', async t => {
    const file = path.join(dir, "quo'te\u2028.md");
    let launches = 0;
    const first = deferred();
    const renderer = {
      dirty: false,
      async openPath(p, opts) {
        assert.equal(p, file);
        assert.equal(opts.skipFocusOther, true);
        launches++;
        if (launches === 1) return first.promise;
        if (launches === 2) throw new Error('open failed');
        this.filePath = p;
        this.fileName = path.basename(p);
        return true;
      },
      toast(message) { assert.match(message, /open failed/); }
    };
    assert.deepEqual(await invoke('win:openPaths', { paths: [file] }, blank), { opened: 1 });
    assert.equal(manager.findWindowByFile(file), blank);
    blank.finishLoad(renderer);
    assert.equal(manager.openFileInWindow(file).focusedExisting, true);
    first.resolve(false);
    await tick();
    assert.equal(manager.findWindowByFile(file), null);
    assert.equal(manager.isWindowBlank(blank), true);
    assert.equal(manager.openFileInWindow(file).window, blank);
    await tick();
    assert.equal(manager.findWindowByFile(file), null);
    assert.equal(manager.openFileInWindow(file).window, blank);
    await tick();
    assert.equal(manager.openFileInWindow(file).focusedExisting, true);
    assert.equal(launches, 3);
    assert.deepEqual(blank.sent, []);

    const other = manager.createWindow();
    t.mock.method(dialog, 'showOpenDialog', async () => ({ filePaths: [file] }));
    assert.deepEqual(await invoke('doc:open', undefined, other), { openedInWindows: 1, paths: [file] });
    assert.equal(manager.isWindowBlank(other), true);
    assert.equal(manager.getFocusedWindow(), blank);
    other.destroy();
  });

  await t.test('load failure and crash release routes without clearing a newer request', async () => {
    const file = path.join(dir, 'load-fail.md');
    const failed = manager.openFileInWindow(file).window;
    failed.loading.reject(new Error('load failed'));
    await tick();
    assert.equal(manager.findWindowByFile(file), null);

    const retry = manager.openFileInWindow(file).window;
    assert.notEqual(retry, failed);
    const old = deferred();
    retry.finishLoad({ openPath: () => old.promise });
    retry.crashed = true;
    retry.webContents.emit('render-process-gone');
    assert.equal(manager.findWindowByFile(file), null);

    retry.crashed = false;
    retry.loadFile();
    const current = deferred();
    retry.finishLoad({ openPath: () => current.promise });
    assert.equal(manager.openFileInWindow(file, { preferredWindow: retry }).window, retry);
    old.resolve(false);
    await tick();
    assert.equal(manager.findWindowByFile(file), retry);
    current.resolve(false);
    await tick();
    assert.equal(manager.findWindowByFile(file), null);
    failed.destroy();
    retry.destroy();
  });

  await t.test('missing, loading and crashed renderers cannot clear dirty window state', async t => {
    const native = t.mock.method(dialog, 'showMessageBox', async () => ({ response: 2 }));
    for (const state of ['missing', 'loading', 'crashed']) {
      const w = manager.createWindow();
      await invoke('win:setFile', { name: state + '.md', dirty: true }, w);
      if (state !== 'loading') w.finishLoad(state === 'missing' ? null : { dirty: true });
      if (state === 'crashed') {
        w.crashed = true;
        w.webContents.emit('render-process-gone');
      }
      w.close();
      await tick();
      assert.equal(w.isDestroyed(), false);
      const [, options] = native.mock.calls.at(-1).arguments;
      assert.match(options.message, new RegExp(state + '\\.md.*未保存'));
      w.destroy();
    }
    assert.equal(native.mock.callCount(), 3);
    const w = manager.createWindow();
    w.finishLoad({ dirty: false, editor: { changed: true }, confirmWindowClose: async () => 'cancel' });
    w.close();
    await tick();
    assert.equal(w.isDestroyed(), false);
    w.page.__app.editor.changed = false;
    w.close();
    await tick();
    assert.equal(w.isDestroyed(), true);
    assert.equal(native.mock.callCount(), 3);
  });

  await t.test('recovery detects external changes without touching the source file', async () => {
    const file = path.join(dir, 'recover.md');
    await fsp.writeFile(file, 'original');
    await fsp.writeFile(settingsFile, JSON.stringify({ recovery: true }));
    const w = manager.createWindow();
    w.finishLoad({ dirty: false });
    const { version } = await invoke('doc:read', file, w);
    const data = { name: 'recover.md', text: 'unsaved', source: file, version, revision: 2 };
    const { id } = await invoke('draft:request', { op: 'write', data }, w);
    w.destroy();
    const read = () => invoke('draft:request', { op: 'read', data: { id } }, blank);
    assert.equal((await read()).sourceChanged, false);
    await fsp.writeFile(file, 'external');
    const copy = await read();
    assert.equal(copy.sourceChanged, true);
    assert.equal(copy.text, data.text);
    assert.equal(await fsp.readFile(file, 'utf8'), 'external');
  });
});
