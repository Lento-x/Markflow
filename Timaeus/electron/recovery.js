'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

// Only IDs minted by this process can be updated. A restarted app can read
// old snapshots or explicitly delete them, never overwrite them in place.
function createRecovery(root, { disk = fs, limit = 64 * 1024 * 1024 } = {}) {
  const active = new Map();
  const valid = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
  const file = id => path.join(root, id + '.json');
  // The application owns the profile exclusively. A killed writer may have
  // left an unpublished plaintext snapshot behind.
  let tail = disk.readdir(root).then(names => Promise.all(names
    .filter(name => name.endsWith('.tmp') && valid(name.slice(0, -4)))
    .map(name => disk.unlink(path.join(root, name)).catch(() => {})))).catch(() => {});
  function enqueue(fn) {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  }
  async function entries() {
    let names;
    try { names = await disk.readdir(root); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
    const list = [];
    for (const name of names) {
      const id = name.slice(0, -5);
      if (!name.endsWith('.json') || !valid(id)) continue;
      const stat = await disk.lstat(file(id));
      if (stat.isFile()) list.push({ id, size: stat.size, time: stat.mtimeMs });
    }
    return list.sort((a, b) => b.time - a.time);
  }
  async function read(id) {
    const stat = await disk.lstat(file(id));
    if (!stat.isFile() || stat.size > limit) throw new Error('无法读取草稿');
    const data = JSON.parse(await disk.readFile(file(id), 'utf8'));
    if (data.id !== id || typeof data.text !== 'string' || typeof data.name !== 'string') throw new Error('草稿已损坏');
    return data;
  }
  return function request(owner, op, data = {}) {
    return enqueue(async () => {
      if (op === 'list') {
        const list = [];
        for (const { id, time } of await entries()) {
          if (active.has(id)) continue;
          try {
            const { name, source } = await read(id);
            list.push({ id, time, name, source });
          } catch { list.push({ id, time, name: '无法读取的草稿', damaged: true }); }
        }
        return list;
      }
      if (op === 'release' || op === 'discard') {
        for (const [id, current] of active) if (current === owner) {
          active.delete(id);
          if (op === 'discard') await disk.unlink(file(id));
        }
        return true;
      }
      if (op === 'write') {
        const id = data.id || randomUUID();
        if (data.id && active.get(id) !== owner) throw new Error('草稿已失效');
        if (typeof data.text !== 'string' || typeof data.name !== 'string' ||
            Buffer.byteLength(data.text) > 8 * 1024 * 1024) throw new Error('草稿超过 8 MiB，未备份');
        const bytes = JSON.stringify({ ...data, id });
        const used = (await entries()).reduce((sum, item) => sum + (item.id === id ? 0 : item.size), 0);
        if (used + Buffer.byteLength(bytes) > limit) throw new Error('恢复空间已满，请清理旧草稿');
        await disk.mkdir(root, { recursive: true });
        const tmp = path.join(root, randomUUID() + '.tmp');
        try {
          await disk.writeFile(tmp, bytes, { flag: 'wx', flush: true, mode: 0o600 });
          await disk.rename(tmp, file(id));
        } finally { await disk.unlink(tmp).catch(() => {}); }
        active.set(id, owner);
        return { id };
      }
      if (!valid(data.id) || (active.has(data.id) && active.get(data.id) !== owner)) throw new Error('草稿不可用');
      if (op === 'read') return read(data.id);
      if (op === 'remove') {
        await disk.unlink(file(data.id));
        active.delete(data.id);
        return true;
      }
      throw new Error('未知的恢复操作');
    });
  };
}
module.exports = { createRecovery };
