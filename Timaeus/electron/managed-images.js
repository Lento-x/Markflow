'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const managed = /!\[(?:\\.|[^\]\\\n])*\]\(\s*\.assets\/(timaeus-([a-f0-9]{64})\.[a-z0-9]+)(?=[\s)])/g;

async function ensureDirectory(dir) {
  await fs.mkdir(dir, { recursive: true });
  if ((await fs.lstat(dir)).isSymbolicLink()) throw new Error('图片目录是链接，请选择其他保存位置。');
}

async function publish(dir, name, bytes) {
  await ensureDirectory(dir);
  const file = path.join(dir, name);
  const tmp = path.join(dir, '.image-' + randomUUID());
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx' });
    // A hard link publishes complete bytes without replacing an existing file.
    try { await fs.link(tmp, file); }
    catch (error) {
      if (['ENOTSUP', 'EPERM', 'ENOSYS', 'EINVAL'].includes(error.code)) {
        await fs.copyFile(tmp, file, fs.constants.COPYFILE_EXCL);
      } else throw error;
    }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await fs.lstat(file)).isFile() || !(await fs.readFile(file)).equals(bytes)) {
      throw new Error('目标目录已有不同内容的同名图片，已取消保存。');
    }
  } finally { await fs.unlink(tmp).catch(() => {}); }
  return file;
}

function createManagedImages(cache) {
  const folder = file => path.join(file ? path.dirname(file) : cache, '.assets');
  async function paste(file, bytes, extension) {
    if (!bytes.length || !/^(png|jpeg|jpg|gif|bmp|webp|avif|svg|svgxml|tiff|ico)$/i.test(extension)) {
      throw new Error('不支持的图片格式或图片为空。');
    }
    const name = 'timaeus-' + digest(bytes) + '.' + extension.toLowerCase().replace('svgxml', 'svg');
    const target = await publish(folder(file), name, bytes);
    return { src: '.assets/' + name, path: target, assetBase: pathToFileURL(path.dirname(folder(file)) + path.sep).href };
  }
  async function prepare(source, target, text) {
    const from = folder(source), to = folder(target);
    if (from === to || !text.includes('.assets/timaeus-')) return;
    const copied = new Set();
    for (const [, name, hash] of text.matchAll(managed)) {
      if (copied.has(name)) continue;
      const file = path.join(from, name);
      if (!(await fs.lstat(file)).isFile()) throw new Error('原图片不是普通文件，已取消保存。');
      const bytes = await fs.readFile(file);
      if (digest(bytes) !== hash) throw new Error('原图片内容已改变，请核对后重新插入。');
      await publish(to, name, bytes);
      copied.add(name);
    }
  }
  return { paste, prepare, cacheBase: pathToFileURL(cache + path.sep).href };
}
module.exports = { createManagedImages };
