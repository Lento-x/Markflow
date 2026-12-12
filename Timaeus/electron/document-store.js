/* Timaeus - document disk storage, independent of Electron IPC. */
'use strict';
const { promises: diskFs } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const renameRetryCodes = new Set(['EPERM', 'EACCES', 'EBUSY']);

function decodeBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const b = buf.slice(2); const sw = Buffer.alloc(b.length - (b.length % 2));
    for (let i = 0; i + 1 < b.length; i += 2) { sw[i] = b[i + 1]; sw[i + 1] = b[i]; }
    return sw.toString('utf16le');
  }
  return buf.toString('utf8');
}

function createDocumentStore({ fsp = diskFs, wait = delay, platform = process.platform } = {}) {
  const destinationWrites = new Map();
  const renameRetryDelays = platform === 'win32' ? [15, 30, 60, 120] : [];

  async function readDoc(p) {
    const file = await fsp.open(p, 'r');
    try {
      // Read the revision and bytes from the same file even if a save replaces the path.
      const st = await file.stat();
      const buf = await file.readFile();
      return { path: p, name: path.basename(p), text: decodeBuffer(buf), bytes: buf.length, mtime: st.mtimeMs };
    } finally {
      await file.close();
    }
  }

  async function renameDestination(tmp, destination) {
    for (let attempt = 0; ; attempt++) {
      try {
        await fsp.rename(tmp, destination);
        return;
      } catch (err) {
        if (attempt === renameRetryDelays.length || !renameRetryCodes.has(err.code)) throw err;
        await wait(renameRetryDelays[attempt]);
      }
    }
  }

  async function atomicWrite(destination, data, previousMtime) {
    const tmp = path.join(path.dirname(destination), '.timaeus-tmp-' + randomUUID());
    const file = await fsp.open(tmp, 'wx');
    let renamed = false;
    try {
      try {
        await file.writeFile(data, 'utf8');
        if (previousMtime != null) {
          // Leave room for the conflict check's tolerance even on a same-tick save.
          const stat = await file.stat();
          if (stat.mtimeMs <= previousMtime + 1) {
            await file.utimes(stat.atime, (previousMtime + 2) / 1000);
            if ((await file.stat()).mtimeMs <= previousMtime + 1) {
              await file.utimes(stat.atime, (previousMtime + 2000) / 1000);
            }
          }
        }
        await file.sync();
      } finally {
        await file.close();
      }
      const st = await fsp.stat(tmp);
      if (previousMtime != null && st.mtimeMs <= previousMtime + 1) {
        throw new Error('无法更新时间戳。');
      }
      await renameDestination(tmp, destination);
      renamed = true;
      return { bytes: st.size, mtime: st.mtimeMs };
    } finally {
      if (!renamed) await fsp.unlink(tmp).catch(() => {});
    }
  }

  async function writeDestination(filePath, data, expectedMtime) {
    const destination = path.resolve(filePath);
    const key = platform === 'win32' ? path.toNamespacedPath(destination).toLowerCase() : destination;
    const previous = destinationWrites.get(key);
    const pending = (previous ? previous.catch(() => {}) : Promise.resolve()).then(async () => {
      let previousMtime = null;
      try {
        previousMtime = (await fsp.stat(destination)).mtimeMs;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (expectedMtime != null) {
        if (previousMtime == null) return { code: 'external-modified', error: '文件已被移动或删除。' };
        if (Math.abs(previousMtime - expectedMtime) > 0.5) {
          return { code: 'external-modified', error: '文件已在其他程序中修改。', mtime: previousMtime };
        }
      }
      return atomicWrite(destination, data, previousMtime);
    });
    destinationWrites.set(key, pending);
    try {
      return await pending;
    } finally {
      if (destinationWrites.get(key) === pending) destinationWrites.delete(key);
    }
  }

  async function statDoc(p) {
    try {
      const st = await fsp.stat(p);
      return { exists: true, size: st.size, mtime: st.mtimeMs };
    } catch (_) {
      return { exists: false };
    }
  }

  return { readDoc, writeDestination, statDoc };
}

module.exports = { createDocumentStore };
