'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createDocumentStore } = require('../electron/document-store');
const { decodeText, encodeText } = require('../electron/text-codec');

async function fixture(t, data) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'timaeus-store-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'note.md');
  await fs.writeFile(file, data);
  return file;
}

test('format round trips preserve BOM, surrogate pairs and mixed line endings', async t => {
  const { readDoc, writeDestination } = createDocumentStore();
  const text = '甲😀\r\nB\nC';
  for (const encoding of ['utf8', 'utf16le', 'utf16be']) {
    for (const bom of encoding === 'utf8' ? [false, true] : [true]) {
      const bytes = encodeText(text, { encoding, bom });
      const file = await fixture(t, bytes);
      const doc = await readDoc(file);
      assert.equal(doc.text, text);
      assert.deepEqual(doc.format, { encoding, bom, lossy: false, dominantEol: '\r\n', mixedEol: true });
      const saved = await writeDestination(file, doc.text, doc.mtime, { expectedVersion: doc.version, format: doc.format });
      assert.deepEqual(saved.version, (await readDoc(file)).version);
      assert.deepEqual(await fs.readFile(file), bytes);
    }
  }
  for (const hex of ['', 'fffe', 'feff', 'efbbbf']) {
    const bytes = Buffer.from(hex, 'hex');
    const { text, format } = decodeText(bytes);
    assert.deepEqual(encodeText(text, format), bytes);
  }
});

test('invalid input can only be converted to a distinct copy', async t => {
  const store = createDocumentStore();
  for (const hex of ['41ff42', 'fffe41', 'feffd800']) {
    const bytes = Buffer.from(hex, 'hex');
    const file = await fixture(t, bytes);
    const { text, format } = await store.readDoc(file);
    assert.equal(format.lossy, true);
    const options = { sourcePath: file, format };
    assert.equal((await store.writeDestination(file, text, null, options)).code, 'lossy-encoding');
    options.convertedCopy = true;
    assert.equal((await store.writeDestination(file, text, null, options)).code, 'lossy-encoding');
    const copy = file + '.copy';
    const saved = await store.writeDestination(copy, text, null, options);
    assert.equal(saved.format.encoding, 'utf8');
    assert.deepEqual(await fs.readFile(file), bytes);
    assert.equal(await fs.readFile(copy, 'utf8'), text);
  }
});

test('same-time modifications and changes after overwrite approval conflict', async t => {
  const file = await fixture(t, 'aaaa');
  const store = createDocumentStore();
  const stamp = new Date(1700000000000);
  await fs.utimes(file, stamp, stamp);
  let { version } = await store.readDoc(file);
  for (const next of ['bbbb', 'cccc']) {
    await fs.writeFile(file, next);
    await fs.utimes(file, stamp, stamp);
    const result = await store.writeDestination(file, 'mine', null, { expectedVersion: version });
    assert.equal(result.code, 'external-modified');
    assert.equal(result.observedVersion.mtimeMs, version.mtimeMs);
    assert.equal(await fs.readFile(file, 'utf8'), next);
    version = result.observedVersion;
  }
});

for (const phase of ['sync', 'retry']) {
  test('rechecks target after ' + phase + ' and removes temporary file', async t => {
    const file = await fixture(t, 'original');
    const alter = () => fs.writeFile(file, 'external');
    const fsp = Object.create(fs);
    if (phase === 'sync') {
      fsp.open = async (p, mode) => {
        const handle = await fs.open(p, mode);
        if (mode === 'wx') {
          const sync = handle.sync.bind(handle);
          handle.sync = async () => { await sync(); await alter(); };
        }
        return handle;
      };
    } else {
      fsp.rename = async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
    }
    const store = createDocumentStore({ fsp, platform: 'win32', wait: alter });
    const { version } = await store.readDoc(file);
    const result = await store.writeDestination(file, 'mine', null, { expectedVersion: version });
    assert.equal(result.code, 'external-modified');
    assert.equal(await fs.readFile(file, 'utf8'), 'external');
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['note.md']);
  });
}

test('expired publisher leaves disk untouched and removes the temporary file', async t => {
  const file = await fixture(t, 'before');
  const result = await createDocumentStore().writeDestination(file, 'after', null, { canPublish: () => false });
  assert.equal(result.code, 'window-expired');
  assert.equal(await fs.readFile(file, 'utf8'), 'before');
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['note.md']);
});

test('pasted images survive first save and cross-directory copies without overwriting conflicts', async t => {
  const source = await fixture(t, '');
  const root = path.dirname(source);
  const images = require('../electron/managed-images').createManagedImages(path.join(root, 'cache'));
  const bytes = Buffer.from('test image');
  const image = await images.paste(null, bytes, 'png');
  const md = '![图片](' + image.src + ')\n![手写](.assets/other.png)';
  await images.prepare(null, source, md);
  const second = path.join(root, 'new', 'copy.md');
  await images.prepare(source, second, md);
  await images.prepare(source, second, md);
  const target = path.join(path.dirname(second), image.src);
  assert.deepEqual(await fs.readFile(target), bytes);
  await fs.writeFile(target, 'unrelated');
  await assert.rejects(images.prepare(source, second, md), /同名/);
  assert.equal(await fs.readFile(target, 'utf8'), 'unrelated');
  assert.deepEqual(await fs.readFile(image.path), bytes);
  assert.deepEqual(await fs.readFile(path.join(root, image.src)), bytes);
});
