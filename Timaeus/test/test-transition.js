'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

globalThis.PF = { isElectron: false };
require('../js/lexer.js');
require('../js/height-map.js');
require('../js/app.js');

const { MF, PF } = globalThis;
const original = { path: '/docs/a.md', name: 'a.md', text: 'Original\n', mtime: 1 };
const next = { path: '/docs/b.md', name: 'b.md', text: 'Next\n', mtime: 2 };
const large = { ...next, text: 'Candidate '.repeat(50000) + '\n' };

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function holdMethod(t, target, name) {
  const entered = deferred();
  const result = deferred();
  t.mock.method(target, name, (...args) => {
    entered.resolve(args);
    return result.promise;
  });
  return { entered: entered.promise, ...result };
}

async function fixture() {
  const app = new MF.App();
  const noop = () => {};
  app.dom = {
    findbar: { classList: { contains: () => true } },
    welcome: { classList: { add: noop } }
  };
  app.virt = { replaceRange: noop, setDocument: noop, setScrollTop: noop };
  app.editor = {
    draft: null,
    isEditing() { return this.draft !== null || this.composing; },
    hasUncommittedChanges() { return this.draft !== null; },
    commit() {
      const draft = this.draft;
      this.draft = null;
      return app.applyEdit(0, draft);
    },
    hasDocSelection: () => false,
    clearDocSelection() { this.selection = null; },
    hideFloatingTableTools: noop
  };
  app.showLoading = () => { app.loading = true; };
  app.hideLoading = () => { app.loading = false; };
  app.setLoadProgress = noop;
  app.hideFloatingBar = app.buildOutline = app.refreshRecent = app.renderFilesList = noop;
  app.updateTitle = app.updateStatus = app.updateChrome = app.scheduleCounts = app.scheduleOutline = noop;
  app.messages = [];
  app.toast = message => app.messages.push(message);
  app.showDialog = async () => { assert.fail('Unexpected confirmation dialog'); };
  assert.equal(await app.openDoc(original), true);
  app.messages.length = 0;
  return app;
}

// Supply a default for the platform method so tests can mock individual reads.
PF.read = async () => next;
PF.save = async () => { assert.fail('Unexpected save'); };

test('an edit during a small file read cancels installation and keeps undo', async t => {
  const app = await fixture();
  const docId = app._docId;
  const read = holdMethod(t, PF, 'read');
  const opening = app.openPath(next.path);
  assert.deepEqual(await read.entered, [next.path]);
  assert.equal(app.loading, true);
  assert.equal(app.applyEdit(0, 'Typed during read\n'), true);
  read.resolve(next);

  assert.equal(await opening, false);
  assert.equal(app._docId, docId);
  assert.equal(app.filePath, original.path);
  assert.equal(app.fileMtime, original.mtime);
  assert.equal(app.doc.serialize(), 'Typed during read\n');
  assert.equal(app.dirty, true);
  assert.equal(app.loading, false);
  assert.equal(app._transitioning, false);
  assert.match(app.messages.at(-1), /已取消切换/);
  assert.equal(app.undo(), true);
  assert.equal(app.doc.serialize(), original.text);
});

test('discard approval only covers the text that was confirmed', async t => {
  const app = await fixture();
  app.applyEdit(0, 'Approved discard\n');
  app.showDialog = async () => 'discard';
  const read = holdMethod(t, PF, 'read');
  const opening = app.openPath(next.path);
  await read.entered;
  app.applyEdit(0, 'Still editing\n');
  read.resolve(next);
  assert.equal(await opening, false);
  assert.equal(app.doc.serialize(), 'Still editing\n');
  assert.equal(app.undo(), true);
  assert.equal(app.doc.serialize(), 'Approved discard\n');

  assert.equal(await app.openPath(next.path), true);
  assert.equal(app.doc.serialize(), next.text);
  assert.equal(app.dirty, false);
});

test('an edit while the confirmation is open invalidates the discard choice', async t => {
  const app = await fixture();
  app.applyEdit(0, 'Shown for confirmation\n');
  const dialog = holdMethod(t, app, 'showDialog');
  const read = t.mock.method(PF, 'read');
  const opening = app.openPath(next.path);
  await dialog.entered;
  app.applyEdit(0, 'Typed before confirming\n');
  dialog.resolve('discard');

  assert.equal(await opening, false);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(app.doc.serialize(), 'Typed before confirming\n');
  assert.equal(app.dirty, true);
});

test('a draft typed during a read is left in the editor', async t => {
  const app = await fixture();
  const read = holdMethod(t, PF, 'read');
  const opening = app.openPath(next.path);
  await read.entered;
  app.editor.draft = 'Uncommitted input\n';
  app.syncDirty();
  read.resolve(next);

  assert.equal(await opening, false);
  assert.equal(app.editor.draft, 'Uncommitted input\n');
  assert.equal(app.doc.serialize(), original.text);
  assert.equal(app.dirty, true);
  assert.equal(app.serialize(), 'Uncommitted input\n');
});

test('a composition during a direct chunked open remains active', async t => {
  const app = await fixture();
  const parse = holdMethod(t, MF, 'lexChunked');
  const opening = app.openDoc(large);
  const [text, , , , syntax] = await parse.entered;
  app.editor.composing = true;
  parse.resolve(MF.lex(text, syntax));

  assert.equal(await opening, false);
  assert.equal(app.editor.composing, true);
  assert.equal(app.filePath, original.path);
  assert.equal(app.doc.serialize(), original.text);
  assert.equal(app.loading, false);
});

test('undo during chunked parsing invalidates the approved version', async t => {
  const app = await fixture();
  app.applyEdit(0, 'Approved discard\n');
  app.showDialog = async () => 'discard';
  t.mock.method(PF, 'read', async () => large);
  const parse = holdMethod(t, MF, 'lexChunked');
  const opening = app.openPath(next.path);
  const [text, , , , syntax] = await parse.entered;
  assert.equal(app.undo(), true);
  parse.resolve(MF.lex(text, syntax));

  assert.equal(await opening, false);
  assert.equal(app.doc.serialize(), original.text);
  assert.equal(app.dirty, false);
  assert.equal(app.redo(), true);
  assert.equal(app.doc.serialize(), 'Approved discard\n');
});

test('a new edit followed by undo still invalidates the transition', async t => {
  const app = await fixture();
  const read = holdMethod(t, PF, 'read');
  const opening = app.openPath(next.path);
  await read.entered;
  const revision = app.doc.revision;
  app.applyEdit(0, 'New edit\n');
  app.undo();
  assert.equal(app.doc.revision, revision);
  read.resolve(next);

  assert.equal(await opening, false);
  assert.equal(app.doc.serialize(), original.text);
  assert.equal(app.redo(), true);
  assert.equal(app.doc.serialize(), 'New edit\n');
});

test('a syntax-only change restarts chunked parsing and installs the new partition', async t => {
  const app = await fixture();
  const candidate = { ...large, text: '| A | B |\n|---|---|\n| 1 | 2 |\n\n' + large.text };
  const first = deferred();
  const calls = [];
  t.mock.method(MF, 'lexChunked', (text, progress, chunkLines, shouldAbort, syntax) => {
    calls.push(syntax.tables);
    if (calls.length === 1) return first.promise.then(() => shouldAbort() ? null : MF.lex(text, syntax));
    return Promise.resolve(MF.lex(text, syntax));
  });
  const model = app.doc;
  const opening = app.openDoc(candidate);
  assert.deepEqual(calls, [true]);
  assert.equal(app.doc.setSyntax({ tables: false }), true);
  first.resolve();

  assert.equal(await opening, true);
  assert.deepEqual(calls, [true, false]);
  assert.equal(app.doc, model);
  assert.equal(app.doc.syntax.tables, false);
  assert.equal(app.doc.blocks.some(block => block.type === 'table'), false);
  assert.equal(app.doc.serialize(), candidate.text);
});

test('a superseded parser cannot hide the current request’s loading indicator', async t => {
  const app = await fixture();
  const first = deferred();
  const second = deferred();
  const newer = { ...large, path: '/docs/c.md', name: 'c.md' };
  const parse = t.mock.method(MF, 'lexChunked', () => first.promise);
  const olderOpen = app.openDoc(large);
  parse.mock.mockImplementation(() => second.promise);
  const newerOpen = app.openDoc(newer);
  first.resolve(MF.lex(large.text, app.doc.syntax));

  assert.equal(await olderOpen, false);
  assert.equal(app.loading, true);
  assert.equal(app.filePath, original.path);
  second.resolve(MF.lex(newer.text, app.doc.syntax));
  assert.equal(await newerOpen, true);
  assert.equal(app.filePath, newer.path);
  assert.equal(app.loading, false);
});

test('a rejected read or failed candidate preparation preserves state and permits retry', async t => {
  const app = await fixture();
  app.applyEdit(0, 'Keep me\n');
  app.showDialog = async () => 'discard';
  const selection = {};
  app.editor.selection = selection;
  const undo = app.doc.undoStack;
  const saveQueue = app._saveQueue;
  const activeSave = {};
  app._activeSave = activeSave;
  let abandoned = false;
  saveQueue.push({ resolve() { abandoned = true; } });
  const read = holdMethod(t, PF, 'read');
  const opening = app.openPath(next.path);
  await read.entered;
  read.reject(new Error('read failed'));
  assert.equal(await opening, false);
  assert.match(app.messages.at(-1), /read failed/);
  assert.equal(app.loading, false);
  t.mock.restoreAll();

  const prepare = t.mock.method(MF, 'collectRefDefs', () => { throw new Error('invalid candidate'); });
  assert.equal(await app.openPath(next.path), false);
  assert.match(app.messages.at(-1), /invalid candidate/);
  assert.equal(app.loading, false);
  assert.equal(app.editor.selection, selection);
  assert.equal(app.doc.undoStack, undo);
  assert.equal(app.doc.serialize(), 'Keep me\n');
  assert.equal(app.dirty, true);
  assert.equal(app._activeSave, activeSave);
  assert.equal(app._saveQueue, saveQueue);
  assert.equal(saveQueue.length, 1);
  assert.equal(abandoned, false);

  prepare.mock.restore();
  assert.equal(await app.openPath(next.path), true);
  assert.equal(app.doc.serialize(), next.text);
  assert.equal(abandoned, true);
  assert.equal(app.loading, false);
});

test('an edit during save-and-continue stays dirty and prevents reading', async t => {
  const app = await fixture();
  app.applyEdit(0, 'Saved version\n');
  app.showDialog = async () => 'save';
  const save = holdMethod(t, PF, 'save');
  const read = t.mock.method(PF, 'read');
  const opening = app.openPath(next.path);
  const [path, text] = await save.entered;
  assert.equal(path, original.path);
  assert.equal(text, 'Saved version\n');
  app.applyEdit(0, 'Newer version\n');
  save.resolve({ path, mtime: 3 });

  assert.equal(await opening, false);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(app.doc.serialize(), 'Newer version\n');
  assert.equal(app.dirty, true);
});

test('a committed edit remains dirty and undoable if the viewport fails', async () => {
  for (const rebuildFails of [false, true]) {
    const app = await fixture();
    let attempts = 0, dirtyAtRender;
    app.virt.replaceRange = () => {
      dirtyAtRender = app.dirty;
      throw new Error('incremental render');
    };
    app.virt.setDocument = () => {
      attempts++;
      if (rebuildFails) throw new Error('full render');
    };
    assert.equal(app.applyEdit(0, 'Changed\n'), true);
    assert.equal(dirtyAtRender, true);
    assert.equal(attempts, 1);
    assert.equal(app.messages.length, Number(rebuildFails));
    assert.equal(app.doc.serialize(), 'Changed\n');
    assert.equal(app.doc.undoStack.length, 1);
    app.virt.replaceRange = () => {};
    assert.equal(app.undo(), true);
    assert.equal(app.doc.serialize(), original.text);
    assert.equal(app.dirty, false);
  }
});

test('rejected model commits leave the document selection intact', async t => {
  const app = await fixture();
  app.editor.selection = 'selected';
  app.editor.hasDocSelection = () => !!app.editor.selection;
  t.mock.method(app.doc, '_record', () => { throw new Error('history'); });
  assert.throws(() => app.applyEdit(0, 'New'), /history/);
  assert.equal(app.editor.selection, 'selected');
  assert.equal(app.doc.serialize(), original.text);
  assert.equal(app.dirty, false);
});

test('source draft survives a rejected, throwing or composing commit', () => {
  require('../js/editor.js');
  for (const mode of ['rejected', 'throw', 'composing']) {
    const input = { value: 'Draft' };
    const el = { getAttribute: () => '7', querySelector: selector => selector === '.mf-src' ? input : null };
    let calls = 0;
    const editor = Object.assign(Object.create(MF.Editor.prototype), {
      editing: 0, rich: false, changed: true, composing: mode === 'composing',
      _rawHistoryStart: { value: 'Original' },
      ui: { toast() {} },
      viewport: { getMountedElement: () => el },
      doc: {
        getBlock: () => ({ id: 7 }), getBlockText: () => 'Original\n',
        applyEdit() {
          calls++;
          if (mode === 'throw') throw new Error('rejected');
          return false;
        }
      }
    });
    assert.equal(editor.commit(false), false);
    assert.equal(calls, mode === 'composing' ? 0 : 1);
    assert.equal(input.value, 'Draft');
    assert.equal(editor.editing, 0);
    assert.equal(editor.changed, true);
    assert.equal(editor._rawHistoryStart.value, 'Original');
  }
});

test('rejected widget drafts prevent whole-table deletion and trailing paragraph insertion', () => {
  require('../js/editor.js');
  require('../js/editor-widgets.js');
  let attempts = 0;
  const editor = Object.assign(Object.create(MF.Editor.prototype), {
    editing: 0, syncRichHistoryCaret() {},
    commit() { attempts++; return false; },
    doc: {
      blockCount: () => 1,
      applyEdit: () => assert.fail('table deleted'),
      appendEmptyParagraphAfter: () => assert.fail('paragraph inserted')
    }
  });
  const table = { rows: [{ cells: [{ parentElement: { rowIndex: 0 }, cellIndex: 0 }] }], tBodies: [{}] };
  const previous = globalThis.getSelection;
  try {
    globalThis.getSelection = () => null;
    editor.handleTableAction('colDel', { querySelector: () => table, closest: () => null });
  } finally {
    if (previous === undefined) delete globalThis.getSelection;
    else globalThis.getSelection = previous;
  }
  assert.equal(attempts, 1);
  editor.onWidgetKey({ key: 'ArrowDown', preventDefault() {} },
    { value: 'x', selectionStart: 1, selectionEnd: 1 }, true);
  assert.equal(attempts, 2);
});

test('ordinary save updates file size and time without rescanning or changing the sidebar root', async t => {
  const app = await fixture();
  const file = { path: original.path };
  app.folderData = { root: '/', files: [file] };
  t.mock.method(app, 'loadFolderForPath', () => assert.fail('unexpected scan'));
  t.mock.method(PF, 'save', async () => ({ path: original.path, bytes: 6, mtime: 77 }));
  app.applyEdit(0, 'saved\n');
  assert.equal(await app.save(), true);
  assert.deepEqual(file, { path: original.path, size: 6, mtime: 77 });
  assert.equal(app.folderData.root, '/');
});

test('settings acknowledgements keep newer edits and retry failed keys', async t => {
  const app = await fixture();
  const requests = [];
  PF.isElectron = true;
  PF.loadSettingsSync = () => ({ fontSize: 16 });
  PF.patchSettings = patch => {
    const next = deferred();
    requests.push({ patch, reply: (ok, version) => next.resolve({ ok, version, requestId: patch.requestId, settings: patch.data }) });
    return next.promise;
  };
  t.after(() => { PF.isElectron = false; delete PF.loadSettingsSync; delete PF.patchSettings; });
  app.loadSettings();
  app.settings.fontSize = 22;
  const first = app.saveSettings();
  app.settings.fontSize = 16;
  const second = app.saveSettings();
  requests[0].reply(true, 1);
  await first;
  assert.equal(app.settings.fontSize, 16);
  assert.equal(app._settingsPending.size, 1);
  requests[1].reply(true, 2);
  await second;
  app.syncDesktopSettings({ settings: { fontSize: 22 }, version: 1 });
  assert.equal(app.settings.fontSize, 16);
  app.settings.lineWidth = 1090;
  const failed = app.saveSettings();
  requests[2].reply(false);
  assert.equal(await failed, false);
  const flushed = app.flushSettings();
  assert.deepEqual(requests[3].patch.changedKeys, ['lineWidth']);
  requests[3].reply(true, 3);
  assert.equal(await flushed, true);
  assert.equal(app._settingsBaseline.lineWidth, 1090);
});
