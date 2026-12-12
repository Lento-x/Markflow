/* Timaeus - main-process IPC handlers (shared by app and smoke test). */
'use strict';
const { ipcMain, dialog, shell, app, BrowserWindow } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { randomUUID } = require('crypto');
const { createDocumentStore } = require('./document-store');
const { readDoc, writeDestination, statDoc, pathKey } = createDocumentStore();

let onRecentChange = null;
let trackRecent = true;
let windowManager = null;
let katexCssPromise = null;
const renameRetryCodes = new Set(['EPERM', 'EACCES', 'EBUSY']);
const renameRetryDelays = process.platform === 'win32' ? [15, 30, 60, 120] : [];

const MD_FILTERS = [
  { name: 'Markdown 文档', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdx', 'txt'] },
  { name: '所有文件', extensions: ['*'] }
];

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
function writeProfileJson(destination, data) {
  const dir = path.dirname(destination);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.profile-tmp-' + randomUUID());
  fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', flag: 'wx' });
  try { fs.renameSync(tmp, destination); }
  catch (error) { try { fs.unlinkSync(tmp); } catch (_) {} throw error; }
}
function clearRecent() {
  try { fs.unlinkSync(recentFile()); }
  catch (error) { if (error.code !== 'ENOENT') return { error: '清空最近文件失败，请检查配置目录权限。' }; }
  if (onRecentChange) { try { onRecentChange(); } catch (_) {} }
  return [];
}
function addRecent(p) {
  if (typeof p !== 'string' || !p || !trackRecent) return;
  let current;
  // An unreadable list may still contain usable records.
  try { current = readRecent(); } catch (_) { return; }
  const recent = parseRecent([{ path: path.resolve(p), name: path.basename(p), at: Date.now() }, ...current]);
  try { writeProfileJson(recentFile(), recent); } catch (_) { /* Rebuild the menu from the previous snapshot. */ }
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

async function savePersistedSettings(settings) {
  if (!isSettingsObject(settings)) return false;
  let tmp;
  try {
    const destination = settingsFile();
    const dir = path.dirname(destination);
    await fsp.mkdir(dir, { recursive: true });
    tmp = path.join(dir, '.settings-tmp-' + randomUUID());
    await fsp.writeFile(tmp, JSON.stringify(settings), { encoding: 'utf8', flag: 'wx', flush: true });
    for (let attempt = 0; ; attempt++) {
      try {
        await fsp.rename(tmp, destination);
        return true;
      } catch (err) {
        if (attempt === renameRetryDelays.length || !renameRetryCodes.has(err.code)) throw err;
        await new Promise(resolve => setTimeout(resolve, renameRetryDelays[attempt]));
      }
    }
  } catch (_) {
    if (tmp) { try { await fsp.unlink(tmp); } catch (_) {} }
    return false;
  }
}

function registerSettingsHandlers() {
  if (typeof ipcMain.on !== 'function') return;
  ipcMain.on('settings:getSync', event => { event.returnValue = loadPersistedSettings(); });
  let queue = Promise.resolve(), version = 0;
  ipcMain.handle('settings:patch', (event, patch) => {
    const write = async () => {
      const { data, seed, changedKeys, requestId } = patch || {};
      if (!isSettingsObject(data)) return { ok: false, requestId };
      let current;
      try {
        const raw = JSON.parse(await fsp.readFile(settingsFile(), 'utf8'));
        if (isSettingsObject(raw)) current = raw;
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      }
      if (seed && current) return { ok: true, version, requestId, settings: current };
      const updates = current && Array.isArray(changedKeys)
        ? Object.fromEntries(Object.entries(data).filter(([key]) => changedKeys.includes(key))) : data;
      const settings = { ...current, ...updates };
      if (!await savePersistedSettings(settings)) return { ok: false, requestId };
      const receipt = { ok: true, requestId, settings, version: ++version };
      for (const w of BrowserWindow.getAllWindows()) {
        if (w.isDestroyed()) continue;
        const contents = w.webContents;
        if (contents === event.sender || contents.isDestroyed() || contents.isCrashed()) continue;
        try { contents.send('settings:updated', receipt); } catch (_) {}
      }
      return receipt;
    };
    queue = queue.then(write).catch(() => ({ ok: false, requestId: patch?.requestId }));
    return queue;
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
      const result = await writeDestination(outputPath, data);
      if (result.error) return result;
      return { path: outputPath, name: path.basename(outputPath), bytes: result.bytes };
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
  handle('doc:read', async (arg) => {
    if (typeof arg === 'object' && arg.preview) return readDoc(arg.path);
    const doc = await readDoc(arg);
    addRecent(arg);
    return doc;
  });
  handle('doc:save', async (a) => {
    const document = { format: a.format, convertedCopy: a.convertedCopy, sourcePath: a.sourcePath };
    const versioned = Object.hasOwn(a, 'expectedVersion');
    if (versioned) document.expectedVersion = a.expectedVersion;
    const r = await writeDestination(a.path, a.text, a.force ? null : a.expectedMtime, document);
    if (r.error) return r;
    addRecent(a.path);
    const receipt = versioned || a.format || a.convertedCopy ? r : { bytes: r.bytes, mtime: r.mtime };
    return { ok: true, path: a.path, ...receipt };
  });
  handle('doc:saveAs', async (a, e) => {
    const parent = senderWin(e);
    const r = await dialog.showSaveDialog(parent, {
      title: a.convertedCopy ? '另存为 UTF-8 副本' : '另存为',
      defaultPath: a.defaultPath || a.defaultName || 'Untitled.md', filters: MD_FILTERS
    });
    if (r.canceled || !r.filePath) return null;
    const target = r.filePath;
    const document = {
      format: a.format, convertedCopy: a.convertedCopy, sourcePath: a.sourcePath,
      confirmTarget: !!windowManager?.findWindowByFile?.(target, parent)
    };
    const sameTarget = a.sourcePath && pathKey(a.sourcePath) === pathKey(target);
    if (sameTarget && Object.hasOwn(a, 'expectedVersion')) document.expectedVersion = a.expectedVersion;
    const w = await writeDestination(target, a.text, sameTarget ? a.expectedMtime : null, document);
    if (!w.error) addRecent(target);
    return { path: target, name: path.basename(target), ...w };
  });
  handle('doc:export', async (a, e) => {
    const r = await dialog.showSaveDialog(senderWin(e), { title: '导出', defaultPath: a.defaultName || 'document.html', filters: a.filters || [{ name: 'HTML 网页', extensions: ['html'] }] });
    if (r.canceled || !r.filePath) return null;
    const html = await prepareHtml(a.text);
    const result = await writeDestination(r.filePath, html);
    if (result.error) return result;
    return { path: r.filePath, name: path.basename(r.filePath), bytes: result.bytes };
  });
  handle('doc:print', async (a, e) => printHtml(a.html, a.title, false, null, senderWin(e)));
  handle('doc:pdf', async (a, e) => printHtml(a.html, a.title, true, a.defaultName, senderWin(e)));
  handle('doc:stat', statDoc);
  handle('recent:get', getRecent);
  handle('recent:clear', clearRecent);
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

const scans = new Map(), subscriptions = new WeakMap();
function listDirectory(root, sender) {
  const key = pathKey(root);
  let job = scans.get(key);
  if (!job) {
    job = { clients: new Set() };
    scans.set(key, job);
    job.result = Promise.resolve().then(() => scanMarkdownDir(root, () => job.clients.size === 0)).finally(() => {
      if (scans.get(key) === job) scans.delete(key);
    });
  }
  const prior = subscriptions.get(sender);
  if (prior?.job === job) return job.result;
  prior?.cancel();
  function cancel() {
    job.clients.delete(sender);
    subscriptions.delete(sender);
    sender.removeListener('destroyed', cancel);
    sender.removeListener('did-start-loading', cancel);
    if (!job.clients.size && scans.get(key) === job) scans.delete(key);
  }
  subscriptions.set(sender, { job, cancel });
  job.clients.add(sender);
  sender.once('destroyed', cancel);
  sender.once('did-start-loading', cancel);
  return job.result.finally(() => { if (subscriptions.get(sender)?.job === job) cancel(); });
}

async function scanMarkdownDir(rootDir, cancelled) {
  let partial = false, truncated = false;
  const files = [];
  const MAX_FILES = 600;
  async function walk(dir, rel, depth) {
    if (cancelled()) return;
    if (depth > 4 || files.length >= MAX_FILES) { truncated = true; return; }
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { partial = true; return; }
    ents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    for (const e of ents) {
      if (cancelled()) return;
      if (files.length >= MAX_FILES) { truncated = true; break; }
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const full = path.join(dir, e.name);
      const relPath = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (!IGNORE_DIRS.has(e.name) && !/\.assets$/i.test(e.name)) await walk(full, relPath, depth + 1);
      } else if (MD_EXT_RE.test(e.name)) {
        let size = 0, mtime = 0;
        try { const st = await fsp.stat(full); size = st.size; mtime = st.mtimeMs; } catch (_) { partial = true; }
        files.push({ name: e.name, path: full, rel: relPath, dir: rel || '', size, mtime });
      }
    }
  }
  await walk(rootDir, '', 0);
  return { root: rootDir, name: path.basename(rootDir) || rootDir, files, truncated, partial };
}

  handle('folder:open', async (defaultPath, e) => {
    const r = await dialog.showOpenDialog(senderWin(e), {
      title: '打开文件夹', defaultPath, properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return listDirectory(r.filePaths[0], e.sender);
  });
  handle('folder:list', async (dirPath, e) => {
    if (!dirPath) return null;
    const st = await fsp.stat(dirPath);
    const root = st.isDirectory() ? dirPath : path.dirname(dirPath);
    return listDirectory(root, e.sender);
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
      const saved = await writeDestination(targetPath, buf);
      if (saved.error) return saved;
      return { src: encodeURI(assetFolder + '/' + fileName), path: targetPath };
    }
    const tmpDir = path.join(os.tmpdir(), 'markflow-assets');
    await fsp.mkdir(tmpDir, { recursive: true });
    const tmpPath = path.join(tmpDir, fileName);
    const saved = await writeDestination(tmpPath, buf);
    if (saved.error) return saved;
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

module.exports = { registerHandlers, getRecent, clearRecent, writeProfileJson };
