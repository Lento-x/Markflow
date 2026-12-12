/* Timaeus - document disk storage, independent of Electron IPC. */
'use strict';
const { promises: diskFs } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { decodeText, encodeText, describeEol } = require('./text-codec');

const renameRetryCodes = new Set(['EPERM', 'EACCES', 'EBUSY']);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function sameStat(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function sameVersion(a, b) {
  if (!a || !b) return a === b;
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.digest === b.digest;
}

function conflict(snapshot) {
  const observedVersion = snapshot?.version ?? null;
  return {
    code: 'external-modified',
    error: observedVersion ? '文件已在其他程序中修改。' : '文件已被移动或删除。',
    ...(observedVersion && { mtime: observedVersion.mtimeMs }),
    observedVersion
  };
}

function createDocumentStore({ fsp = diskFs, wait = delay, platform = process.platform } = {}) {
  const destinationWrites = new Map();
  const renameRetryDelays = platform === 'win32' ? [15, 30, 60, 120] : [];

  const pathKey = p => platform === 'win32' ? path.toNamespacedPath(path.resolve(p)).toLowerCase() : path.resolve(p);

  async function readSnapshot(p) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const file = await fsp.open(p, 'r');
      try {
        const before = await file.stat();
        const bytes = await file.readFile();
        const after = await file.stat();
        if (bytes.length === before.size && sameStat(before, after) && sameStat(after, await fsp.stat(p))) {
          return { bytes, stat: after, version: { size: bytes.length, mtimeMs: after.mtimeMs, digest: digest(bytes) } };
        }
      } finally {
        await file.close();
      }
    }
    throw new Error('文件在读取期间持续变化，请重试。');
  }

  async function observe(p) {
    try { return await readSnapshot(p); }
    catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function readDoc(p) {
    const { bytes, version } = await readSnapshot(p);
    return { path: p, name: path.basename(p), ...decodeText(bytes), bytes: bytes.length, mtime: version.mtimeMs, version };
  }

  async function atomicWrite(destination, data, observed, canPublish, metrics) {
    const previousMtime = observed?.version.mtimeMs;
    const tmp = path.join(path.dirname(destination), '.timaeus-tmp-' + randomUUID());
    if (metrics) metrics.stage = 'temporary-write';
    const file = await fsp.open(tmp, 'wx');
    let renamed = false;
    try {
      try {
        await file.writeFile(data);
        if (previousMtime != null) {
          // Keep the published mtime distinguishable to older callers.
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
      const version = { size: st.size, mtimeMs: st.mtimeMs, digest: digest(data) };
      for (let attempt = 0; ; attempt++) {
        if (metrics) { metrics.stage = 'verify'; metrics.retries = attempt; }
        const current = await observe(destination);
        if (!sameVersion(observed?.version ?? null, current?.version ?? null)) return conflict(current);
        try {
          if (canPublish && !canPublish()) return { code: 'window-expired', error: '窗口已失效，写入已取消。' };
          if (metrics) metrics.stage = 'publish';
          await fsp.rename(tmp, destination);
          renamed = true;
          return { bytes: st.size, mtime: st.mtimeMs, version };
        } catch (err) {
          if (attempt === renameRetryDelays.length || !renameRetryCodes.has(err.code)) throw err;
          await wait(renameRetryDelays[attempt]);
        }
      }
    } finally {
      if (!renamed) await fsp.unlink(tmp).catch(() => {});
    }
  }

  async function writeDestination(filePath, data, expectedMtime, document) {
    const destination = path.resolve(filePath);
    const key = pathKey(destination);
    const previous = destinationWrites.get(key);
    const pending = (previous ? previous.catch(() => {}) : Promise.resolve()).then(async () => {
      if (document?.metrics) document.metrics.stage = 'observe';
      const observed = await observe(destination);
      if (document && Object.hasOwn(document, 'expectedVersion')) {
        if (!sameVersion(document.expectedVersion, observed?.version ?? null)) return conflict(observed);
      } else if (expectedMtime != null &&
          (!observed || Math.abs(observed.version.mtimeMs - expectedMtime) > 0.5)) {
        return conflict(observed);
      } else if (document?.confirmTarget) {
        return conflict(observed);
      }
      if (!document) return atomicWrite(destination, Buffer.isBuffer(data) ? data : Buffer.from(data), observed);

      const targetFormat = observed && decodeText(observed.bytes).format;
      const { format, convertedCopy, sourcePath } = document;
      if (convertedCopy && sourcePath) {
        const source = await fsp.stat(sourcePath).catch(err => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
        if (pathKey(sourcePath) === key || (observed && source?.ino &&
            source.ino === observed.stat.ino && source.dev === observed.stat.dev)) {
          return { code: 'lossy-encoding', error: '请选择与原文件不同的位置保存转换副本。' };
        }
      }
      if (targetFormat?.lossy || (format?.lossy && !convertedCopy)) {
        return { code: 'lossy-encoding', error: '原始字节无法无损解码，请另存为 UTF-8 副本。' };
      }

      const { encoding = 'utf8', bom = false } = convertedCopy ? {} : format || targetFormat || {};
      const output = encodeText(data, { encoding, bom });
      const saved = await atomicWrite(destination, output, observed, document.canPublish, document.metrics);
      if (saved.error) return saved;
      return { ...saved, format: { encoding, bom, ...describeEol(data), lossy: false } };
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

  return { readDoc, writeDestination, statDoc, pathKey };
}

module.exports = { createDocumentStore };
