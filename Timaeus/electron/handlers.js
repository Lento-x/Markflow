/* Timaeus - main-process IPC handlers (shared by app and smoke test).
 * File reading has NO size ceiling: a 50 MB file is read like a 5 KB one.
 * Writes are atomic (temp + rename) so a crash mid-save cannot corrupt a doc. */
'use strict';
const { ipcMain, dialog, shell, app, BrowserWindow } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { randomUUID } = require('crypto');
const { setTimeout: delay } = require('timers/promises');

let onRecentChange = null;
let trackRecent = true;
let windowManager = null;
let katexCssPromise = null;
const destinationWrites = new Map();
const renameRetryCodes = new Set(['EPERM', 'EACCES', 'EBUSY']);
const renameRetryDelays = process.platform === 'win32' ? [15, 30, 60, 120] : [];

const MD_FILTERS = [
  { name: 'Markdown 文档', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdx', 'txt'] },
  { name: '所有文件', extensions: ['*'] }
];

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
      await delay(renameRetryDelays[attempt]);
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
  const key = process.platform === 'win32' ? path.toNamespacedPath(destination).toLowerCase() : destination;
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

const RECENT_LIMIT = 12;

function recentPathKey(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function parseRecent(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const recent = [];
  for (const entry of value) {
    const filePath = entry?.path;
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) continue;
    const basename = path.basename(filePath);
    if (!basename || basename === '.' || basename === '..') continue;
    const key = recentPathKey(filePath);
    if (seen.has(key)) continue;
    seen.add(key);
    const name = typeof entry.name === 'string' && entry.name.trim() && !entry.name.includes('\0')
      ? entry.name : basename;
    recent.push({ ...entry, name });
    if (recent.length === RECENT_LIMIT) break;
  }
  return recent;
}

function recentFile() { return path.join(app.getPath('userData'), 'recent.json'); }
function readRecent() {
  try {
    return parseRecent(JSON.parse(fs.readFileSync(recentFile(), 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return [];
    throw error;
  }
}
function getRecent() {
  try { return readRecent(); }
  catch (_) { return []; }
}
function addRecent(p) {
  if (typeof p !== 'string' || !p || !trackRecent) return;
  let current;
  // An unreadable list may still contain usable records.
  try { current = readRecent(); } catch (_) { return; }
  const recent = parseRecent([{ path: path.resolve(p), name: path.basename(p), at: Date.now() }, ...current]);
  try { fs.mkdirSync(path.dirname(recentFile()), { recursive: true }); fs.writeFileSync(recentFile(), JSON.stringify(recent)); } catch (_) {}
  if (onRecentChange) { try { onRecentChange(); } catch (_) {} }
}

function settingsFile() { return path.join(app.getPath('userData'), 'settings.json'); }

function isSettingsObject(value) {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && Object.keys(value).length > 0;
}

function loadPersistedSettings() {
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return isSettingsObject(settings) ? settings : null;
  } catch (_) { return null; }
}

function savePersistedSettings(settings) {
  if (!isSettingsObject(settings)) return false;
  let tmp;
  try {
    const destination = settingsFile();
    const dir = path.dirname(destination);
    fs.mkdirSync(dir, { recursive: true });
    tmp = path.join(dir, '.settings-tmp-' + randomUUID());
    fs.writeFileSync(tmp, JSON.stringify(settings), { encoding: 'utf8', flag: 'wx', flush: true });
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, destination);
        return true;
      } catch (err) {
        if (attempt === renameRetryDelays.length || !renameRetryCodes.has(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, renameRetryDelays[attempt]);
      }
    }
  } catch (_) {
    if (tmp) { try { fs.unlinkSync(tmp); } catch (_) {} }
    return false;
  }
}

function registerSettingsHandlers() {
  if (typeof ipcMain.on !== 'function') return;
  ipcMain.on('settings:getSync', event => { event.returnValue = loadPersistedSettings(); });
  ipcMain.on('settings:saveSync', (event, data, seed, changedKeys) => {
    if (!isSettingsObject(data)) { event.returnValue = false; return; }
    // Synchronous IPC serializes the read, merge and atomic write in the main process.
    const current = loadPersistedSettings();
    if (seed === true && current) {
      event.returnValue = true;
      return;
    }
    const updates = current && Array.isArray(changedKeys)
      ? Object.fromEntries(Object.entries(data).filter(([key]) => changedKeys.includes(key)))
      : data;
    const settings = { ...current, ...updates };
    const saved = savePersistedSettings(settings);
    event.returnValue = saved;
    if (!saved) return;
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed()) continue;
      const contents = w.webContents;
      if (contents === event.sender || contents.isDestroyed() || contents.isCrashed()) continue;
      try { contents.send('settings:updated', settings); } catch (_) {}
    }
  });
}

function win() { return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null; }
function senderWin(e) {
  const w = e && e.sender ? BrowserWindow.fromWebContents(e.sender) : null;
  return (w && !w.isDestroyed()) ? w : win();
}

async function prepareHtml(html) {
  if (!html || html.indexOf('<!-- MARKFLOW_KATEX -->') < 0) return html;
  if (!katexCssPromise) {
    katexCssPromise = (async () => {
      const base = path.join(__dirname, '..', 'node_modules', 'katex', 'dist');
      let css = await fsp.readFile(path.join(base, 'katex.min.css'), 'utf8');
      const matches = Array.from(css.matchAll(/url\((['"]?)(fonts\/[^)'"\s]+)\1\)/g));
      const seen = new Set();
      for (const m of matches) {
        if (seen.has(m[0])) continue;
        seen.add(m[0]);
        const data = await fsp.readFile(path.join(base, m[2]));
        const mime = /\.woff2$/i.test(m[2]) ? 'font/woff2' : /\.woff$/i.test(m[2]) ? 'font/woff' : 'font/ttf';
        css = css.split(m[0]).join('url(data:' + mime + ';base64,' + data.toString('base64') + ')');
      }
      return css;
    })().catch(e => { katexCssPromise = null; throw e; });
  }
  return html.replace('<!-- MARKFLOW_KATEX -->', '<style>' + await katexCssPromise + '</style>');
}

async function printHtml(html, title, toPdf, defaultName, parentWin) {
  let outputPath = null;
  if (toPdf) {
    const res = await dialog.showSaveDialog(parentWin || win(), {
      title: '导出 PDF', defaultPath: defaultName || (title || 'document') + '.pdf',
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
    });
    if (res.canceled || !res.filePath) return null;
    outputPath = res.filePath;
  }
  html = await prepareHtml(html);
  const tmp = path.join(os.tmpdir(), 'markflow-print-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2) + '.html');
  await fsp.writeFile(tmp, html, 'utf8');
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  try {
    await w.loadFile(tmp);
    await w.webContents.executeJavaScript("Promise.race([Promise.all(Array.from(document.images).map(function(img){return img.complete?Promise.resolve():new Promise(function(r){img.addEventListener('load',r,{once:true});img.addEventListener('error',r,{once:true});});})),new Promise(function(r){setTimeout(r,5000);})])");
    if (toPdf) {
      const data = await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
      const { bytes } = await writeDestination(outputPath, data);
      return { path: outputPath, name: path.basename(outputPath), bytes };
    }
    return await new Promise((resolve, reject) => {
      w.webContents.print({ printBackground: true }, (success, reason) => {
        if (success || /cancel/i.test(reason || '')) resolve({ printed: success, cancelled: !success });
        else reject(new Error(reason || '打印失败'));
      });
    });
  } finally {
    try { w.destroy(); } catch (_) {}
    try { await fsp.unlink(tmp); } catch (_) {}
  }
}

function registerHandlers(options) {
  onRecentChange = options && options.onRecentChange;
  trackRecent = !options || options.trackRecent !== false;
  windowManager = (options && options.windowManager) || null;
  registerSettingsHandlers();
  const handle = (ch, fn) => ipcMain.handle(ch, async (e, arg) => {
    try { return await fn(arg, e); }
    catch (err) { return { error: String(err && err.message || err) }; }
  });

  handle('doc:open', async (arg, e) => {
    const defaultPath = typeof arg === 'string' ? arg : (arg && arg.defaultPath);
    const alwaysNewWindow = !!(arg && typeof arg === 'object' && arg.alwaysNewWindow);
    const parent = senderWin(e);
    const r = await dialog.showOpenDialog(parent, {
      title: alwaysNewWindow ? '在新窗口中打开 Markdown' : '打开 Markdown',
      defaultPath,
      filters: MD_FILTERS,
      properties: ['openFile', 'multiSelections']
    });
    if (r.canceled || !r.filePaths || !r.filePaths.length) return null;
    if (windowManager) {
      if (alwaysNewWindow || !windowManager.isWindowBlank(parent) ||
          windowManager.findWindowByFile?.(r.filePaths[0], parent)) {
        windowManager.openFilesInWindows(r.filePaths, { forceNewWindow: alwaysNewWindow, parentWindow: parent });
        return { openedInWindows: r.filePaths.length, paths: r.filePaths };
      }
      if (r.filePaths.length > 1) {
        windowManager.openFilesInWindows(r.filePaths.slice(1), { forceNewWindow: true, parentWindow: parent });
      }
    }
    const doc = await readDoc(r.filePaths[0]); addRecent(doc.path); return doc;
  });
  handle('doc:read', async (p) => { const d = await readDoc(p); addRecent(p); return d; });
  handle('doc:save', async (a) => {
    const r = await writeDestination(a.path, a.text, a.force ? null : a.expectedMtime);
    if (r.error) return r;
    addRecent(a.path);
    return Object.assign({ ok: true, path: a.path }, r);
  });
  handle('doc:saveAs', async (a, e) => {
    const r = await dialog.showSaveDialog(senderWin(e), { title: '另存为', defaultPath: a.defaultPath || a.defaultName || 'Untitled.md', filters: MD_FILTERS });
    if (r.canceled || !r.filePath) return null;
    const w = await writeDestination(r.filePath, a.text); addRecent(r.filePath);
    return Object.assign({ path: r.filePath, name: path.basename(r.filePath) }, w);
  });
  handle('doc:export', async (a, e) => {
    const r = await dialog.showSaveDialog(senderWin(e), { title: '导出', defaultPath: a.defaultName || 'document.html', filters: a.filters || [{ name: 'HTML 网页', extensions: ['html'] }] });
    if (r.canceled || !r.filePath) return null;
    const html = await prepareHtml(a.text);
    const { bytes } = await writeDestination(r.filePath, html);
    return { path: r.filePath, name: path.basename(r.filePath), bytes };
  });
  handle('doc:print', async (a, e) => printHtml(a.html, a.title, false, null, senderWin(e)));
  handle('doc:pdf', async (a, e) => printHtml(a.html, a.title, true, a.defaultName, senderWin(e)));
  handle('doc:stat', async (p) => { try { const st = await fsp.stat(p); return { exists: true, size: st.size, mtime: st.mtimeMs }; } catch (_) { return { exists: false }; } });
  handle('recent:get', getRecent);
  handle('recent:clear', async () => { try { fs.unlinkSync(recentFile()); } catch (_) {} if (onRecentChange) onRecentChange(); return []; });
  handle('win:title', async (t, e) => { const w = senderWin(e); if (w) w.setTitle(t); return true; });
  handle('win:setFile', async (info, e) => {
    const source = e.sender && BrowserWindow.fromWebContents(e.sender);
    return windowManager && source ? windowManager.setWindowFile(source, info) : false;
  });
  handle('win:themeBg', async (color, e) => {
    const source = e.sender && BrowserWindow.fromWebContents(e.sender);
    if (source && windowManager && windowManager.setThemeBg) return windowManager.setThemeBg(color, source);
    return false;
  });
  handle('win:focusFile', async (filePath, e) => {
    if (windowManager && windowManager.focusWindowByFile && filePath) {
      return windowManager.focusWindowByFile(filePath, senderWin(e));
    }
    return false;
  });
  handle('win:new', async (opts, e) => {
    if (!windowManager) return false;
    const parent = senderWin(e);
    if (opts && opts.path) {
      windowManager.openFileInWindow(opts.path, { forceNewWindow: true, parentWindow: parent });
      return true;
    }
    if (opts && opts.action) {
      if (opts.forceNewWindow) {
        windowManager.createWindow({ initialAction: opts.action, parentWindow: parent });
      } else {
        windowManager.openActionInWindow(opts.action, { preferredWindow: parent, parentWindow: parent });
      }
      return true;
    }
    windowManager.createWindow({ parentWindow: parent });
    return true;
  });
  handle('win:openPaths', async (arg, e) => {
    if (!windowManager) return { opened: 0 };
    const parent = senderWin(e);
    const paths = Array.isArray(arg) ? arg : (arg && arg.paths) || [];
    const forceNewWindow = !!(arg && !Array.isArray(arg) && arg.forceNewWindow);
    const res = windowManager.openFilesInWindows(paths, {
      forceNewWindow,
      preferredWindow: forceNewWindow ? null : parent,
      parentWindow: parent
    });
    return { opened: res.length };
  });
  handle('win:close', async (_arg, e) => {
    const w = senderWin(e);
    if (w && !w.isDestroyed()) w.close();
    return true;
  });
  handle('win:count', async () => windowManager ? windowManager.getWindows().length : BrowserWindow.getAllWindows().length);
  handle('app:info', async () => ({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, platform: process.platform, version: app.getVersion() }));
  handle('app:dirty', async (_arg, e) => { const w = senderWin(e); if (!w) return false; try { return await w.webContents.executeJavaScript('!!(window.__app && window.__app.dirty)'); } catch (_) { return false; } });
  handle('typora:raw', async () => {
    const live = path.join(process.env.APPDATA || '', 'Typora', 'themes');
    const base = process.argv.includes('--smoke') || !fs.existsSync(live)
      ? path.join(__dirname, '..', 'assets', 'typora-themes') : live;
    const files = {};
    (function walk(dir, rel) {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of ents) {
        const p = path.join(dir, e.name); const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (e.name !== 'old-themes') walk(p, r); }
        else if (/\.css$/i.test(e.name)) { try { files[r] = fs.readFileSync(p, 'utf8'); } catch (_) {} }
      }
    })(base, '');
    return { base, files };
  });
const MD_EXT_RE = /\.(md|markdown|mdown|mkd|mkdn|mdx|txt)$/i;
const IGNORE_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'release', '.next', 'target', '__pycache__']);

async function scanMarkdownDir(rootDir) {
  const files = [];
  const MAX_FILES = 600;
  async function walk(dir, rel, depth) {
    if (depth > 4 || files.length >= MAX_FILES) return;
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    for (const e of ents) {
      if (files.length >= MAX_FILES) break;
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const full = path.join(dir, e.name);
      const relPath = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (!IGNORE_DIRS.has(e.name) && !/\.assets$/i.test(e.name)) await walk(full, relPath, depth + 1);
      } else if (MD_EXT_RE.test(e.name)) {
        let size = 0, mtime = 0;
        try { const st = await fsp.stat(full); size = st.size; mtime = st.mtimeMs; } catch (_) {}
        files.push({ name: e.name, path: full, rel: relPath, dir: rel || '', size, mtime });
      }
    }
  }
  await walk(rootDir, '', 0);
  return { root: rootDir, name: path.basename(rootDir) || rootDir, files, truncated: files.length >= MAX_FILES };
}

  handle('folder:open', async (defaultPath, e) => {
    const r = await dialog.showOpenDialog(senderWin(e), {
      title: '打开文件夹', defaultPath, properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return scanMarkdownDir(r.filePaths[0]);
  });
  handle('folder:list', async (dirPath) => {
    if (!dirPath) return null;
    const st = await fsp.stat(dirPath);
    const root = st.isDirectory() ? dirPath : path.dirname(dirPath);
    return scanMarkdownDir(root);
  });
  handle('doc:saveImage', async (a) => {
    const ext = String((a && a.ext) || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
    const buf = Buffer.from(String((a && a.dataBase64) || ''), 'base64');
    if (!buf.length) return { error: '空图片数据' };
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6);
    const fileName = 'image-' + stamp + '.' + ext;
    if (a && a.docPath) {
      const docDir = path.dirname(a.docPath);
      const assetFolder = '.assets';
      const targetDir = path.join(docDir, assetFolder);
      await fsp.mkdir(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, fileName);
      await writeDestination(targetPath, buf);
      return { src: encodeURI(assetFolder + '/' + fileName), path: targetPath };
    }
    const tmpDir = path.join(os.tmpdir(), 'markflow-assets');
    await fsp.mkdir(tmpDir, { recursive: true });
    const tmpPath = path.join(tmpDir, fileName);
    await writeDestination(tmpPath, buf);
    const fileUrl = 'file:///' + encodeURI(tmpPath.replace(/\\/g, '/').replace(/^\/+/, ''));
    return { src: fileUrl, path: tmpPath };
  });
  handle('doc:pickImage', async (docPath, e) => {
    const defaultDir = docPath ? path.dirname(docPath) : undefined;
    const r = await dialog.showOpenDialog(senderWin(e), {
      title: '选择图片', defaultPath: defaultDir,
      filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp'] }],
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const chosen = r.filePaths[0];
    if (docPath) {
      const rel = path.relative(path.dirname(docPath), chosen).replace(/\\/g, '/');
      if (rel && !rel.startsWith('..') && !/^[a-zA-Z]:/.test(rel)) {
        return { src: encodeURI(rel), path: chosen, name: path.basename(chosen) };
      }
    }
    const fileUrl = 'file:///' + encodeURI(chosen.replace(/\\/g, '/').replace(/^\/+/, ''));
    return { src: fileUrl, path: chosen, name: path.basename(chosen) };
  });
  handle('shell:open', async (u) => { if (/^(https?:|mailto:)/i.test(u)) await shell.openExternal(u); return true; });
  handle('shell:reveal', async (p) => {
    if (p && typeof p === 'string' && fs.existsSync(p)) { shell.showItemInFolder(p); return true; }
    return { error: '文件尚未保存到本地磁盘' };
  });
}

module.exports = { registerHandlers, getRecent };
