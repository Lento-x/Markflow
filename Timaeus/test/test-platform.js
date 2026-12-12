'use strict';

const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

function source(name) {
  return fs.readFileSync(path.join(__dirname, '..', 'js', name), 'utf8');
}

const platform = source('platform.js');
const documentModule = source('app-document.js');

function browser(overrides = {}) {
  const state = { open: [], save: [], saveCalls: [] };
  const context = vm.createContext({
    Blob, TextEncoder, TextDecoder, crypto: webcrypto,
    showOpenFilePicker: async () => [state.open.shift()],
    showSaveFilePicker: async (options) => {
      state.saveCalls.push(options.suggestedName);
      return state.save.shift();
    },
    ...overrides
  });
  vm.runInContext(platform, context);
  return { PF: context.PF, state, context };
}

class Handle {
  constructor(text, name = 'note.md') {
    Object.assign(this, { name, text, mtime: 100, writes: [], opens: 0, aborts: 0 });
  }

  async getFile() {
    if (this.readError) throw this.readError;
    const file = new Blob([this.text]);
    return Object.assign(file, { name: this.name, lastModified: this.mtime });
  }

  async isSameEntry(other) { return this === other; }

  async createWritable() {
    if (this.writeError) throw this.writeError;
    this.opens++;
    let staged;
    return {
      write: async (bytes) => {
        staged = new TextDecoder().decode(bytes);
        if (this.onStage) await this.onStage();
      },
      close: async () => {
        if (this.closeError) throw this.closeError;
        this.text = staged;
        this.mtime++;
        this.writes.push(staged);
        if (this.onClose) this.onClose();
      },
      abort: async () => { this.aborts++; }
    };
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function appFor(context) {
  function App() {}
  App._internal = { FENCE: '```' };
  context.MF = { App };
  vm.runInContext(source('document-session.js'), context);
  vm.runInContext(documentModule, context);
  const app = Object.assign(new App(), {
    _docId: 0,
    _autoSaveT: null,
    doc: { revision: 0, serialize: () => app.text },
    commitActiveEdit: () => true,
    _resumeAutoSave() {},
    syncDirty() { this.dirty = this.doc.revision !== this._savedRevision; },
    updateTitle() { this.syncWindowMeta(); },
    isBlankWindow: () => false,
    updateStatus() {}, refreshRecent() {}, loadFolderForPath() {}, toast() {},
    showDialog: async () => app.choice,
    async openDoc(doc) {
      if (doc.error) return false;
      this._docId++;
      Object.assign(this, { filePath: doc.path, fileName: doc.name, fileMtime: doc.mtime, text: doc.text, dirty: false });
      this.updateTitle();
      return true;
    },
    save() { return this._writeSave({ docId: this._docId, saveAs: false, silent: false }, false); }
  });
  return app;
}

for (const choice of ['cancel', 'save']) {
  test(`same-name candidate with ${choice} keeps each write on its selected handle`, async () => {
    const { state, context } = browser();
    const a = new Handle('A');
    const b = new Handle('B');
    state.open.push(a, b);
    const app = appFor(context);
    assert.equal(await app.openFileDialog(), true);
    const originalPath = app.filePath;
    assert.notEqual(originalPath, a.name);
    app.text = 'edited A';
    app.doc.revision++;
    app.dirty = true;
    app.choice = choice;

    if (choice === 'cancel') {
      assert.equal(await app.openFileDialog(), false);
      assert.equal(app.filePath, originalPath);
      assert.equal(await app.save(), true);
    } else {
      assert.equal(await app.openFileDialog(), true);
      assert.notEqual(app.filePath, originalPath);
      assert.equal(app.text, 'B');
      app.text = 'edited B';
      app.doc.revision++;
      app.dirty = true;
      assert.equal(await app.save(), true);
    }
    assert.equal(app.fileName, 'note.md');
    assert.deepEqual(a.writes, ['edited A']);
    assert.deepEqual(b.writes, choice === 'save' ? ['edited B'] : []);
  });
}

test('checks content at the same mtime and limits overwrite to the observed version', async () => {
  const { PF, state } = browser();
  const file = new Handle('aaaa');
  state.open.push(file);
  const original = await PF.open();
  file.text = 'bbbb';
  assert.equal((await PF.save(original.path, 'mine', original.mtime)).code, 'external-modified');
  assert.equal(file.opens, 0);
  file.text = 'cccc';
  assert.equal((await PF.save(original.path, 'mine', original.mtime, true)).code, 'external-modified');
  assert.equal(file.text, 'cccc');
  const saved = await PF.save(original.path, '中文', original.mtime, true);
  assert.equal(saved.ok, true);
  assert.equal(saved.bytes, 6);
  assert.equal(saved.path, original.path);
  assert.equal((await PF.save(original.path, 'next', saved.mtime)).ok, true);
  assert.deepEqual(file.writes, ['中文', 'next']);
});

test('aborts a staged write if the target changes before close', async () => {
  const { PF, state } = browser();
  const file = new Handle('A');
  state.open.push(file);
  const original = await PF.open();
  file.onStage = () => { file.text = 'B'; };
  assert.equal((await PF.save(original.path, 'mine', original.mtime)).code, 'external-modified');
  assert.equal(file.text, 'B');
  assert.equal(file.aborts, 1);
  assert.deepEqual(file.writes, []);
});

test('does not adopt an external version that appears immediately after close', async () => {
  const { PF, state } = browser();
  const file = new Handle('A');
  state.open.push(file);
  const original = await PF.open();
  file.onClose = () => { file.text = 'external'; };
  assert.equal((await PF.save(original.path, 'mine', original.mtime)).code, 'external-modified');
  assert.equal(file.text, 'external');
  assert.equal((await PF.save(original.path, 'again', original.mtime)).code, 'external-modified');
  assert.deepEqual(file.writes, ['mine']);
});

test('denied permission and write failures leave the original handle usable', async () => {
  const { PF, state } = browser();
  const file = new Handle('A');
  state.open.push(file);
  const original = await PF.open();
  file.writeError = new DOMException('Permission denied', 'NotAllowedError');
  assert.match((await PF.save(original.path, 'mine', original.mtime)).error, /Permission denied/);
  file.writeError = null;
  file.closeError = new Error('Write failed');
  assert.match((await PF.save(original.path, 'mine', original.mtime)).error, /Write failed/);
  assert.equal(file.aborts, 1);
  assert.equal(file.text, 'A');
  file.closeError = null;
  assert.equal((await PF.save(original.path, 'mine', original.mtime)).ok, true);
  assert.deepEqual(file.writes, ['mine']);
  file.readError = new DOMException('Missing', 'NotFoundError');
  assert.equal((await PF.save(original.path, 'again')).code, 'external-modified');
  assert.deepEqual(file.writes, ['mine']);
});

test('save as issues a new ID only on success and checks the source if selected again', async () => {
  const { PF, state } = browser();
  const a = new Handle('A');
  const b = new Handle('B');
  state.open.push(a);
  state.save.push(a, b, b);
  const original = await PF.open();
  await PF.setWindowFile({ path: original.path });
  a.text = 'external';
  assert.equal((await PF.saveAs(original.name, 'mine', original.path)).code, 'external-modified');
  b.closeError = new Error('Write failed');
  assert.match((await PF.saveAs(original.name, 'mine', original.path)).error, /Write failed/);
  b.closeError = null;
  const copy = await PF.saveAs(original.name, 'copy', original.path);
  assert.equal(copy.ok, true);
  assert.notEqual(copy.path, original.path);
  assert.equal(copy.name, original.name);
  await PF.setWindowFile({ path: copy.path });
  assert.ok((await PF.save(original.path, 'stale')).error);
  assert.equal((await PF.save(copy.path, 'copy edit', copy.mtime)).ok, true);
  assert.deepEqual(a.writes, []);
  assert.deepEqual(b.writes, ['copy', 'copy edit']);
  assert.deepEqual(state.saveCalls, Array(3).fill('note.md'));
});

test('finishing a write after switching documents cannot apply the old receipt', async () => {
  const { state, context, PF } = browser();
  const a = new Handle('A');
  const b = new Handle('B');
  state.open.push(a, b);
  const app = appFor(context);
  await app.openFileDialog();
  const oldPath = app.filePath;
  const staged = deferred();
  const proceed = deferred();
  a.onStage = () => { staged.resolve(); return proceed.promise; };
  app.text = 'edited A';
  app.doc.revision++;
  const saving = app.save();
  await staged.promise;
  try {
    assert.equal(await app.openFileDialog(), true);
    assert.notEqual(app.filePath, oldPath);
  } finally { proceed.resolve(); }
  assert.equal(await saving, false);
  assert.equal(app.text, 'B');
  assert.equal(await app.save(), true);
  assert.ok((await PF.save(oldPath, 'stale')).error);
  assert.deepEqual(a.writes, ['edited A']);
  assert.deepEqual(b.writes, ['B']);
});

test('cleaning up an abandoned candidate leaves the installed handle alone', async () => {
  const registrations = new Map();
  let finalize;
  class ControlledFinalizer {
    constructor(callback) { finalize = callback; }
    register(receipt, id, entry) { registrations.set(entry, id); }
    unregister(entry) { registrations.delete(entry); }
  }
  const { PF, state } = browser({ FinalizationRegistry: ControlledFinalizer });
  state.open.push(new Handle('A'), new Handle('B'));
  const a = await PF.open();
  await PF.setWindowFile({ path: a.path });
  const b = await PF.open();
  assert.deepEqual([...registrations.values()], [b.path]);
  finalize(b.path);
  assert.ok((await PF.save(b.path, 'stale')).error);
  assert.equal((await PF.save(a.path, 'edited A', a.mtime)).ok, true);
});

test('picker cancellation and a download request do not mark the document as saved', async () => {
  const downloads = [];
  const cancelPicker = async () => { throw new DOMException('Cancelled', 'AbortError'); };
  const { PF, context } = browser({
    showOpenFilePicker: cancelPicker,
    showSaveFilePicker: cancelPicker,
    document: {
      createElement: () => ({ click() { downloads.push(this.download); }, remove() {} }),
      body: { appendChild() {} }
    },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    setTimeout: (fn) => fn()
  });
  assert.equal(await PF.open(), null);
  assert.equal(await PF.saveAs('draft.md', 'draft'), null);
  context.showSaveFilePicker = undefined;
  const app = appFor(context);
  Object.assign(app, { text: 'draft', fileName: 'draft.md', dirty: true });
  assert.equal(await app.save(), false);
  assert.equal(app.dirty, true);
  assert.equal(app.filePath, undefined);
  assert.deepEqual(downloads, ['draft.md']);
});
