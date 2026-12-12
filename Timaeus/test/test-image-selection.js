'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

require('../js/lexer.js');
require('../js/inline.js');
require('../js/render.js');
require('../js/height-map.js');
require('../js/document-model.js');
require('../js/editor.js');

const { MF } = globalThis;
const image = { type: 'image/jpeg' };
const src = '.assets/pasted.jpg';
const original = 'alpha\n\nbeta\n\ngamma';

function fixture(t, mode = 'live', text = original) {
  const doc = new MF.DocumentModel();
  doc.load(text);
  const toasts = [], carets = [], saves = [];
  const host = { id: 1, path: 'D:/notes.md', mode, current: true };
  let reader, save;
  const reading = new Promise(resolve => { reader = resolve; });
  const saving = new Promise(resolve => { save = resolve; });
  t.mock.method(MF.Editor.prototype, 'bind', () => {});
  const editor = new MF.Editor({
    doc: {
      getDocId: () => host.id,
      getLi: () => doc.li,
      getRevision: () => doc.revision,
      getChangeSeq: () => doc.changeSeq,
      getBlock: i => doc.getBlock(i),
      getBlockText: block => MF.blockText(doc.li, block),
      blockCount: () => doc.blockCount(),
      indexOfId: id => doc.indexOfId(id),
      mergeBlocks: (first, last, raw) => doc.mergeBlocks(first, last, raw).focusIndex
    },
    viewport: { scrollToIndex() {} },
    ui: {
      getMode: () => host.mode,
      getRenderOpts: () => ({}),
      getSettings: () => ({}),
      isDocumentOpen: () => true,
      isModalOpen: () => false,
      toast: (...args) => toasts.push(args)
    },
    window: {
      saveImage: (...args) => globalThis.PF.saveImage(...args),
      getFilePath: () => host.path,
      isCurrentEditor: () => host.current,
      resumeAutoSave() {}
    }
  });
  const view = {};
  editor.enter = (idx, opts) => {
    editor.editing = idx;
    editor.rich = editor.isRichBlock(doc.getBlock(idx));
    carets.push(opts);
  };
  editor.activeView = () => view;
  editor.pointAtCharOffset = (node, offset) => ({ node, offset });
  const domSelection = {
    cleared: 0,
    removeAllRanges() { this.cleared++; },
    collapse(node, offset) { assert.equal(node, view); carets.push(offset); }
  };
  const stubs = {
    document: { activeElement: null },
    getSelection: () => domSelection,
    FileReader: class {
      readAsDataURL(file) { assert.equal(file, image); reader(this); }
    },
    PF: {
      saveImage(...args) {
        saves.push(args);
        return new Promise((resolve, reject) => save({ resolve, reject }));
      }
    }
  };
  for (const [name, value] of Object.entries(stubs)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  function select(first, start, last, end) {
    const point = (index, offset) => ({ blockIdx: index, blockId: doc.getBlock(index).id, charOffset: offset });
    editor._docSel = { anchor: point(first, start), focus: point(last, end) };
  }
  select(0, 0, doc.blockCount() - 1, Infinity);

  function paste() {
    const dispatch = t.mock.method(editor, 'pasteImageFile');
    let prevented = false;
    editor.onPaste({
      clipboardData: {
        items: [{ kind: 'file', type: image.type, getAsFile: () => image }],
        getData() { assert.fail('image payload should take precedence'); }
      },
      preventDefault() { prevented = true; }
    });
    assert.equal(prevented, true);
    assert.equal(dispatch.mock.callCount(), 1);
    return dispatch.mock.calls[0].result;
  }
  async function finishRead() {
    const pending = await reading;
    pending.result = 'data:image/jpeg;base64,AAAA';
    pending.onload();
  }
  function snapshot() {
    return {
      markdown: doc.serialize(), revision: doc.revision,
      undo: doc.undoStack.length, redo: doc.redoStack.length,
      selection: structuredClone(editor._docSel), cleared: domSelection.cleared,
      editing: editor.editing, changed: editor.changed
    };
  }
  return { doc, editor, host, domSelection, toasts, carets, saves, reading, saving, select, paste, finishRead, snapshot };
}

for (const outcome of ['read error', 'read abort', 'empty payload', 'save error', 'save rejection', 'empty receipt']) {
  test('cross-block paste preserves text, selection and history on ' + outcome, async t => {
    const f = fixture(t);
    const before = f.snapshot();
    const pending = f.paste();
    assert.deepEqual(f.snapshot(), before);
    if (outcome === 'read error') {
      const reader = await f.reading;
      reader.error = new Error('unreadable');
      reader.onerror();
    } else if (outcome === 'read abort') {
      (await f.reading).onabort();
    } else if (outcome === 'empty payload') {
      (await f.reading).onload();
    } else {
      await f.finishRead();
      const save = await f.saving;
      assert.deepEqual(f.snapshot(), before);
      if (outcome === 'save rejection') save.reject(new Error('disk full'));
      else save.resolve(outcome === 'empty receipt' ? {} : { error: 'disk full' });
    }
    assert.equal(await pending, false);
    assert.deepEqual(f.snapshot(), before);
    assert.deepEqual(f.saves, outcome.startsWith('read') || outcome === 'empty payload' ? [] : [['D:/notes.md', 'AAAA', 'jpg']]);
    assert.equal(f.toasts.length, outcome === 'read abort' || outcome === 'empty payload' ? 0 : 1);
  });
}

test('a document switch during the read prevents writing an image', async t => {
  const f = fixture(t);
  const pending = f.paste();
  f.host.id++;
  f.doc.load(original);
  f.select(0, 0, 4, Infinity);
  const afterSwitch = f.snapshot();
  await f.finishRead();
  assert.equal(await pending, false);
  assert.deepEqual(f.saves, []);
  assert.deepEqual(f.snapshot(), afterSwitch);
});

for (const change of ['selection', 'caret', 'revision', 'mode', 'path', 'editor']) {
  test('a change of ' + change + ' during save prevents insertion', async t => {
    const f = fixture(t);
    const pending = f.paste();
    await f.finishRead();
    const save = await f.saving;
    if (change === 'selection') f.editor._docSel.focus.charOffset = 1;
    if (change === 'caret') {
      f.editor.clearDocSelection(false);
      f.editor.editing = 2;
      f.editor._editSession++;
    }
    if (change === 'revision') f.doc.applyEdit(2, 'BETA\n');
    if (change === 'mode') f.host.mode = 'source';
    if (change === 'path') f.host.path = 'D:/moved/notes.md';
    if (change === 'editor') f.host.current = false;
    const afterChange = f.snapshot();
    save.resolve({ src, path: 'D:/.assets/pasted.jpg' });
    assert.equal(await pending, false);
    assert.deepEqual(f.snapshot(), afterChange);
    if (change === 'editor') assert.deepEqual(f.toasts, []);
    else assert.match(f.toasts[0][0], /D:\/\.assets\/pasted\.jpg$/);
  });
}

for (const mode of ['live', 'source']) {
  test(mode + ' paste makes one undoable edit and renders the image after reload', async t => {
    const text = mode === 'source' ? 'one\r\nalpha\r\n\r\nbeta\r\n' : 'alpha\n\nbeta';
    const f = fixture(t, mode, text);
    const marker = mode === 'source' ? '![](' + src + ')' : '![图片](' + src + ')';
    let expected = marker;
    if (mode === 'source') {
      // Backward selection keeps both partial endpoint blocks and their CRLF.
      f.select(2, 2, 0, 7);
      expected = 'one\r\nalp' + marker + 'ta\r\n';
    }
    const before = f.snapshot();
    const pending = f.paste();
    await f.finishRead();
    const save = await f.saving;
    assert.deepEqual(f.snapshot(), before);
    save.resolve({ src });
    assert.equal(await pending, true);
    assert.equal(f.doc.serialize(), expected);
    assert.equal(f.editor._docSel, null);
    assert.equal(f.doc.revision, before.revision + 1);
    assert.equal(f.doc.undoStack.length, 1);
    if (mode === 'source') assert.deepEqual(f.carets, [{ caretOffset: 7 + marker.length }]);
    else assert.deepEqual(f.carets, [{ atStart: true }, 2]);

    const reopened = new MF.DocumentModel();
    reopened.load(expected);
    assert.match(MF.renderBlock(reopened.li, reopened.getBlock(0), {}, 0), /<img[^>]*src="\.assets\/pasted\.jpg"/);
    assert.ok(f.doc.undo());
    assert.equal(f.doc.serialize(), text);
    assert.equal(f.doc.canUndo(), false);
    assert.ok(f.doc.redo());
    assert.equal(f.doc.serialize(), expected);
  });
}

test('direct image drop still inserts at the active raw caret', async t => {
  const f = fixture(t, 'source');
  assert.equal(await f.editor.pasteImageFile(image), false);
  const input = { selectionStart: 1, selectionEnd: 3 };
  const inserts = [];
  f.editor.clearDocSelection(false);
  f.editor.enter(0, { atStart: true });
  f.editor.viewport.getMountedElement = () => ({
    querySelector(selector) { assert.equal(selector, '.mf-src'); return input; }
  });
  f.editor.replaceRawSelection = (...args) => inserts.push(args);
  const pending = f.editor.pasteImageFile(image);
  await f.finishRead();
  (await f.saving).resolve({ src });
  assert.equal(await pending, true);
  assert.deepEqual(inserts, [[input, '![](' + src + ')', 1, 3]]);
  assert.equal(f.doc.serialize(), original);
  assert.equal(f.doc.canUndo(), false);
});

test('live paste preserves partial endpoint Markdown and puts the caret after the image', async t => {
  const f = fixture(t, 'live', '**alpha**\n\n_beta_\n\ngamma');
  f.select(0, 3, 2, 2);
  // Supply the rendered range fragments at the DOM boundary. The editor still
  // computes the replacement plan and applies it through the real model.
  f.editor.docBlockRoot = index => ({ index, childNodes: [] });
  f.editor.charOffsetAtPoint = root => root.index === 0 ? 5 : 4;
  f.editor.docBlockRange = (root, from, to) => [root.index, from, to];
  f.editor.markdownFromSelectionRange = range => {
    if (range[0] === 0) {
      assert.deepEqual(range, [0, 0, 3]);
      return '**alp**';
    }
    assert.deepEqual(range, [2, 2, Infinity]);
    return '_ta_';
  };
  const pending = f.paste();
  await f.finishRead();
  (await f.saving).resolve({ src });
  assert.equal(await pending, true);
  assert.equal(f.doc.serialize(), '**alp**![图片](' + src + ')_ta_\n\ngamma');
  assert.deepEqual(f.carets, [{ atStart: true }, 5]);
  assert.ok(f.doc.undo());
  assert.equal(f.doc.serialize(), '**alpha**\n\n_beta_\n\ngamma');
});

test('single-block live paste keeps the existing in-place insertion', async t => {
  const f = fixture(t);
  const inserts = [];
  f.editor.clearDocSelection(false);
  f.editor.enter(0, { atStart: true });
  f.editor.activeView().focus = () => {};
  f.editor.ensureViewSelection = () => {};
  f.editor.exec = (...args) => inserts.push(args);
  f.editor.markChanged = () => { f.editor.changed = true; };
  const pending = f.paste();
  await f.finishRead();
  (await f.saving).resolve({ src });
  assert.equal(await pending, true);
  assert.deepEqual(inserts, [['insertHTML', '<img class="mf-img" src="' + src + '" alt="图片">']]);
  assert.equal(f.editor.changed, true);
  assert.equal(f.doc.serialize(), original);
  assert.equal(f.doc.canUndo(), false);
});
