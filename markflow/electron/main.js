/* MarkFlow - Electron main process (multi-window manager). */
'use strict';
if (process.env.ELECTRON_RUN_AS_NODE) {
  const { spawn } = require('child_process');
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', env });
  child.on('exit', (code) => process.exit(code == null ? 0 : code));
  return;
}
const { app, BrowserWindow, Menu, shell, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { registerHandlers, getRecent } = require('./handlers');

const windows = new Set();
const windowMeta = new WeakMap();
let lastFocusedWin = null;
const pendingOpenPaths = [];
const isMac = process.platform === 'darwin';
const isSmoke = process.argv.includes('--smoke');
if (isSmoke) { app.commandLine.appendSwitch('no-sandbox'); app.commandLine.appendSwitch('disable-gpu'); }

const MD_ARG_RE = /\.(md|markdown|mdown|mkd|mkdn|mdx|txt)$/i;

function normalizePathKey(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  let resolved = filePath;
  try { resolved = path.resolve(filePath); } catch (_) {}
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveArgPaths(argv, cwd) {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(argv) ? argv.slice(1) : [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a || a.startsWith('-') || !MD_ARG_RE.test(a)) continue;
    let resolved = a;
    try { resolved = path.isAbsolute(a) ? path.normalize(a) : path.resolve(cwd || process.cwd(), a); } catch (_) {}
    const key = normalizePathKey(resolved);
    if (!seen.has(key)) { seen.add(key); out.push(resolved); }
  }
  return out;
}

function winStateFile() { return path.join(app.getPath('userData'), 'window-state.json'); }
function loadWindowState() {
  const fallback = { width: 1240, height: 840 };
  try {
    const s = JSON.parse(fs.readFileSync(winStateFile(), 'utf8'));
    if (!s || typeof s !== 'object') return fallback;
    const width = Math.max(720, Number(s.width) || 1240);
    const height = Math.max(480, Number(s.height) || 840);
    const out = { width, height, maximized: !!s.maximized };
    if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
      const displays = screen.getAllDisplays();
      const visible = displays.some(d => {
        const b = d.workArea || d.bounds;
        return s.x + width > b.x + 40 && s.x < b.x + b.width - 40 && s.y + height > b.y + 40 && s.y < b.y + b.height - 40;
      });
      if (visible) { out.x = Math.round(s.x); out.y = Math.round(s.y); }
    }
    return out;
  } catch (_) { return fallback; }
}
function saveWindowState(w) {
  if (!w || w.isDestroyed() || isSmoke) return;
  try {
    const maximized = w.isMaximized();
    const b = maximized ? (w._normalBounds || w.getNormalBounds()) : w.getBounds();
    fs.mkdirSync(path.dirname(winStateFile()), { recursive: true });
    fs.writeFileSync(winStateFile(), JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized }));
  } catch (_) {}
}

function getFocusedWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed() && windows.has(focused)) return focused;
  if (lastFocusedWin && !lastFocusedWin.isDestroyed() && windows.has(lastFocusedWin)) return lastFocusedWin;
  for (const w of windows) {
    if (!w.isDestroyed()) return w;
  }
  return null;
}

function focusWindow(w) {
  if (!w || w.isDestroyed()) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

function getMeta(w) {
  let m = windowMeta.get(w);
  if (!m) {
    m = { filePath: null, fileKey: '', pendingPath: null, pendingKey: '', isBlank: true, ready: false };
    windowMeta.set(w, m);
  }
  return m;
}

function setWindowFile(w, info) {
  if (!w || w.isDestroyed()) return false;
  const m = getMeta(w);
  const p = info && info.path ? String(info.path) : null;
  m.filePath = p;
  m.fileKey = p ? normalizePathKey(p) : '';
  m.isBlank = !!(info && info.isBlank && !p);
  if (p && m.pendingKey === m.fileKey) {
    m.pendingPath = null;
    m.pendingKey = '';
  }
  return true;
}

function isWindowBlank(w) {
  if (!w || w.isDestroyed()) return false;
  const m = getMeta(w);
  return !!m.isBlank && !m.fileKey && !m.pendingKey;
}

function findWindowByFile(filePath) {
  const key = normalizePathKey(filePath);
  if (!key) return null;
  for (const w of windows) {
    if (w.isDestroyed()) continue;
    const m = getMeta(w);
    if (m.fileKey === key || m.pendingKey === key) return w;
  }
  return null;
}

function findBlankWindow(preferred) {
  if (preferred && isWindowBlank(preferred)) return preferred;
  const focused = getFocusedWindow();
  if (focused && isWindowBlank(focused)) return focused;
  for (const w of windows) {
    if (isWindowBlank(w)) return w;
  }
  return null;
}

function cascadeBounds(state, refWin) {
  const out = { width: state.width, height: state.height };
  if (refWin && !refWin.isDestroyed()) {
    const b = refWin.isMaximized() ? (refWin._normalBounds || refWin.getNormalBounds()) : refWin.getBounds();
    const disp = screen.getDisplayMatching(b);
    const wa = (disp && (disp.workArea || disp.bounds)) || { x: 0, y: 0, width: 1920, height: 1080 };
    const step = 28;
    let nx = b.x + step;
    let ny = b.y + step;
    if (nx + b.width > wa.x + wa.width - 20) nx = wa.x + 24;
    if (ny + b.height > wa.y + wa.height - 20) ny = wa.y + 24;
    out.width = b.width;
    out.height = b.height;
    out.x = Math.round(nx);
    out.y = Math.round(ny);
    return out;
  }
  if (state.x !== undefined && state.y !== undefined) {
    out.x = state.x;
    out.y = state.y;
  }
  return out;
}

function deliverOpenPath(w, filePath) {
  if (!w || w.isDestroyed() || !filePath) return;
  const m = getMeta(w);
  const resolved = path.resolve(filePath);
  m.isBlank = false;
  m.pendingPath = resolved;
  m.pendingKey = normalizePathKey(resolved);
  if (m.ready && !w.webContents.isLoading()) {
    w.webContents.send('open-path', resolved);
  }
}

function createWindow(opts) {
  opts = opts || {};
  const state = loadWindowState();
  const refWin = opts.parentWindow || getFocusedWindow();
  const isFirst = windows.size === 0;
  const bounds = isFirst ? state : cascadeBounds(state, refWin);

  const winOpts = {
    width: bounds.width, height: bounds.height, minWidth: 720, minHeight: 480,
    backgroundColor: '#ffffff', title: 'MarkFlow', show: false,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false
    }
  };
  if (bounds.x !== undefined && bounds.y !== undefined) { winOpts.x = bounds.x; winOpts.y = bounds.y; }

  const w = new BrowserWindow(winOpts);
  windows.add(w);
  const meta = getMeta(w);
  if (opts.initialPath) {
    const resolved = path.resolve(opts.initialPath);
    meta.isBlank = false;
    meta.pendingPath = resolved;
    meta.pendingKey = normalizePathKey(resolved);
  }

  let allowClose = false, closePending = false, saveStateTimer = null;
  const scheduleStateSave = () => {
    if (!w || w.isDestroyed()) return;
    if (!w.isMaximized() && !w.isMinimized()) w._normalBounds = w.getBounds();
    clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(() => saveWindowState(w), 250);
  };

  w.on('focus', () => { lastFocusedWin = w; });
  w.on('resize', scheduleStateSave);
  w.on('move', scheduleStateSave);
  w.on('maximize', scheduleStateSave);
  w.on('unmaximize', scheduleStateSave);

  w.loadFile(path.join(__dirname, '..', 'index.html'));
  w.once('ready-to-show', () => {
    if (isFirst && state.maximized && !isSmoke) w.maximize();
    w.show();
  });
  w.webContents.once('did-finish-load', () => {
    meta.ready = true;
    if (meta.pendingPath && !w.isDestroyed()) {
      w.webContents.send('open-path', meta.pendingPath);
    }
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    const current = !w.isDestroyed() && w.webContents.getURL().split('#')[0];
    if (current && url.split('#')[0] === current) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  w.on('close', async (e) => {
    saveWindowState(w);
    if (!w || w.isDestroyed() || allowClose) return;
    e.preventDefault();
    if (closePending) return;
    closePending = true;
    try {
      let dirty = false;
      try { dirty = await w.webContents.executeJavaScript('!!(window.__app && window.__app.dirty)'); } catch (_) {}
      if (!dirty) { allowClose = true; w.destroy(); return; }
      const r = await dialog.showMessageBox(w, {
        type: 'warning', buttons: ['保存', '放弃', '取消'], defaultId: 0, cancelId: 2,
        message: '文档有未保存的修改。', detail: '关闭前是否保存？'
      });
      if (r.response === 0) {
        const ok = await w.webContents.executeJavaScript('window.__app.save().then(ok=>ok===true,()=>false)');
        if (ok) {
          const dirtyAfterSave = await w.webContents.executeJavaScript('!!window.__app.dirty');
          if (!dirtyAfterSave) { allowClose = true; w.destroy(); }
        }
      } else if (r.response === 1) {
        allowClose = true;
        w.destroy();
      }
    } finally { closePending = false; }
  });
  w.on('closed', () => {
    clearTimeout(saveStateTimer);
    windows.delete(w);
    if (lastFocusedWin === w) lastFocusedWin = getFocusedWindow();
  });

  lastFocusedWin = w;
  return w;
}

function openFileInWindow(filePath, opts) {
  opts = opts || {};
  if (!filePath || typeof filePath !== 'string') return null;
  const resolved = path.resolve(filePath);
  const existing = findWindowByFile(resolved);
  if (existing) {
    focusWindow(existing);
    return { window: existing, reused: true, focusedExisting: true };
  }
  if (!opts.forceNewWindow) {
    const blank = findBlankWindow(opts.preferredWindow || null);
    if (blank) {
      deliverOpenPath(blank, resolved);
      focusWindow(blank);
      return { window: blank, reused: true, focusedExisting: false };
    }
  }
  const nw = createWindow({ initialPath: resolved, parentWindow: opts.parentWindow || opts.preferredWindow || null });
  return { window: nw, reused: false, focusedExisting: false };
}

function openFilesInWindows(filePaths, opts) {
  opts = opts || {};
  const list = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
  const results = [];
  let prevWin = opts.parentWindow || opts.preferredWindow || null;
  for (let i = 0; i < list.length; i++) {
    const res = openFileInWindow(list[i], {
      forceNewWindow: !!opts.forceNewWindow,
      preferredWindow: i === 0 ? (opts.preferredWindow || null) : null,
      parentWindow: prevWin
    });
    if (res) {
      results.push(res);
      prevWin = res.window;
    }
  }
  return results;
}

const windowManager = {
  createWindow,
  openFileInWindow,
  openFilesInWindows,
  setWindowFile,
  isWindowBlank,
  findWindowByFile,
  findBlankWindow,
  getFocusedWindow,
  getWindows: () => Array.from(windows).filter(w => !w.isDestroyed()),
  normalizePathKey,
  resolveArgPaths
};

app.on('open-file', (e, filePath) => {
  e.preventDefault();
  if (app.isReady()) {
    openFileInWindow(filePath);
  } else {
    pendingOpenPaths.push(filePath);
  }
});

const gotLock = isSmoke ? true : app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); }
else {
  app.on('second-instance', (_e, argv, workingDir) => {
    const files = resolveArgPaths(argv, workingDir);
    if (files.length) {
      openFilesInWindows(files);
    } else {
      const blank = findBlankWindow();
      if (blank) focusWindow(blank);
      else createWindow();
    }
  });

  app.whenReady().then(() => {
    global.__markflowWindows = windowManager;
    registerHandlers({ onRecentChange: buildMenu, trackRecent: !isSmoke, windowManager });
    buildMenu();
    if (isSmoke) { require('../test/smoke').run(); return; }
    const initialFiles = pendingOpenPaths.splice(0).concat(resolveArgPaths(process.argv, process.cwd()));
    if (initialFiles.length) openFilesInWindows(initialFiles);
    else createWindow();
    app.on('activate', () => { if (windows.size === 0) createWindow(); });
  });
}

app.on('window-all-closed', () => { if (!isMac) app.quit(); });

function send(action) {
  const w = getFocusedWindow();
  if (w && !w.isDestroyed()) w.webContents.send('menu:action', { action });
}

function buildMenu() {
  const recent = getRecent();
  const recentSub = recent.length
    ? recent.map(r => ({ label: r.name, click: () => { openFileInWindow(r.path, { preferredWindow: getFocusedWindow() }); } }))
        .concat([{ type: 'separator' }, { label: '清空最近', click: () => { try { fs.unlinkSync(path.join(app.getPath('userData'), 'recent.json')); } catch (_) {} buildMenu(); } }])
    : [{ label: '无最近文件', enabled: false }];

  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '文件(&F)', submenu: [
        { label: '新建', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: '新建窗口', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow({ parentWindow: getFocusedWindow() }) },
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: '在新窗口中打开…', click: () => send('openInNewWindow') },
        { label: '打开文件夹…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('openFolder') },
        { label: '最近打开', submenu: recentSub },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('saveAs') },
        { label: '在文件夹中显示', click: () => send('revealInFolder') },
        { type: 'separator' },
        { label: '导出 HTML…', click: () => send('exportHtml') },
        { label: '导出 PDF…', click: () => send('exportPdf') },
        { label: '打印…', accelerator: 'CmdOrCtrl+P', click: () => send('print') },
        { label: '偏好设置…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { label: '打开演示', click: () => send('demo') },
        { label: '大文件压力测试（5MB）', click: () => send('largeDemo') },
        { type: 'separator' },
        { label: '关闭窗口', accelerator: 'CmdOrCtrl+W', click: () => { const w = getFocusedWindow(); if (w) w.close(); } },
        ...(isMac ? [] : [{ label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => { app.quit(); } }])
      ]
    },
    {
      label: '编辑(&E)', submenu: [
        { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => send('undo') },
        { label: '重做', accelerator: 'CmdOrCtrl+Shift+Z', click: () => send('redo') },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '复制为 Markdown', accelerator: 'CmdOrCtrl+Shift+C', click: () => send('copyMarkdown') },
        { label: '粘贴', role: 'paste' },
        { label: '粘贴为纯文本', accelerator: 'CmdOrCtrl+Shift+V', click: () => send('pastePlain') },
        { label: '全选', role: 'selectAll' },
        { type: 'separator' },
        { label: '查找…', accelerator: 'CmdOrCtrl+F', click: () => send('find') },
        { label: '替换…', accelerator: 'CmdOrCtrl+H', click: () => send('replace') }
      ]
    },
    {
      label: '段落(&P)', submenu: [
        { label: '一级标题', accelerator: 'CmdOrCtrl+1', click: () => send('h1') },
        { label: '二级标题', accelerator: 'CmdOrCtrl+2', click: () => send('h2') },
        { label: '三级标题', accelerator: 'CmdOrCtrl+3', click: () => send('h3') },
        { label: '四级标题', accelerator: 'CmdOrCtrl+4', click: () => send('h4') },
        { label: '五级标题', accelerator: 'CmdOrCtrl+5', click: () => send('h5') },
        { label: '六级标题', accelerator: 'CmdOrCtrl+6', click: () => send('h6') },
        { label: '普通段落', click: () => send('paragraph') },
        { type: 'separator' },
        { label: '表格', accelerator: 'CmdOrCtrl+T', click: () => send('table') },
        { label: '代码块', accelerator: 'CmdOrCtrl+Shift+K', click: () => send('codeblock') },
        { label: '数学公式块', accelerator: 'CmdOrCtrl+Shift+M', click: () => send('mathblock') },
        { label: '引用', accelerator: 'CmdOrCtrl+Shift+Q', click: () => send('quote') },
        { type: 'separator' },
        { label: '有序列表', accelerator: 'CmdOrCtrl+Shift+[', click: () => send('olist') },
        { label: '无序列表', accelerator: 'CmdOrCtrl+Shift+]', click: () => send('list') },
        { label: '任务列表', click: () => send('tasklist') },
        { type: 'separator' },
        { label: '水平分割线', click: () => send('hr') }
      ]
    },
    {
      label: '格式(&O)', submenu: [
        { label: '加粗', accelerator: 'CmdOrCtrl+B', click: () => send('bold') },
        { label: '斜体', accelerator: 'CmdOrCtrl+I', click: () => send('italic') },
        { label: '下划线', accelerator: 'CmdOrCtrl+U', click: () => send('underline') },
        { label: '行内代码', accelerator: 'CmdOrCtrl+Shift+`', click: () => send('code') },
        { label: '删除线', accelerator: 'Alt+Shift+5', click: () => send('strike') },
        { label: '高亮', accelerator: 'CmdOrCtrl+Shift+H', click: () => send('mark') },
        { type: 'separator' },
        { label: '超链接', accelerator: 'CmdOrCtrl+K', click: () => send('link') },
        { label: '脚注引用', accelerator: 'CmdOrCtrl+Shift+F', click: () => send('footnote') },
        { label: '图像', accelerator: 'CmdOrCtrl+Shift+I', click: () => send('image') }
      ]
    },
    {
      label: '视图(&V)', submenu: [
        { label: '显示 / 隐藏侧边栏', accelerator: 'CmdOrCtrl+\\', click: () => send('toggleOutline') },
        { label: '大纲视图', accelerator: 'CmdOrCtrl+Shift+1', click: () => send('outlineTab') },
        { label: '文件列表视图', accelerator: 'CmdOrCtrl+Shift+2', click: () => send('filesTab') },
        { label: '显示 / 隐藏顶部工具栏', click: () => send('toggleToolbar') },
        { type: 'separator' },
        { label: '源代码模式', accelerator: 'CmdOrCtrl+/', click: () => send('toggleSource') },
        { label: '专注模式', accelerator: 'F8', click: () => send('toggleFocus') },
        { label: '打字机模式', accelerator: 'F9', click: () => send('toggleTypewriter') },
        { type: 'separator' },
        { label: '选择主题…', accelerator: 'CmdOrCtrl+Shift+L', click: () => send('toggleTheme') },
        { label: '放大', accelerator: 'CmdOrCtrl+Plus', click: () => send('zoomIn') },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => send('zoomOut') },
        { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: () => send('zoomReset') },
        { type: 'separator' },
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', click: () => send('reload') },
        { label: '开发者工具', role: 'toggleDevTools' }
      ]
    },
    {
      label: '帮助(&H)', submenu: [
        { label: '操作指南与快捷键…', accelerator: 'F1', click: () => send('help') },
        { type: 'separator' },
        { label: '关于 MarkFlow', click: () => send('about') },
        { label: '大文件设计说明', click: () => send('aboutLarge') }
      ]
    }
  ];
  try { Menu.setApplicationMenu(Menu.buildFromTemplate(template)); }
  catch (e) { console.log('MENU_FALLBACK ' + e.message); Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '文件(&F)', submenu: [{ label: '打开…', click: () => send('open') }, { label: '保存', click: () => send('save') }, { label: '退出', click: () => { app.quit(); } }] }])); }
}
