/* Timaeus - Electron main process (multi-window manager). */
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
const os = require('os');
const { registerHandlers, getRecent, clearRecent, writeProfileJson } = require('./handlers');
const { createQuitCoordinator, quitInRenderer } = require('./quit-coordinator');

const windows = new Set();
const windowMeta = new WeakMap();
let lastFocusedWin = null;
let cachedThemeBg = null;
let menuRebuildTimer = null;
const pendingOpenPaths = [];
const isMac = process.platform === 'darwin';
const isSmoke = process.argv.includes('--smoke');
const isBenchEdit = process.argv.includes('--bench-edit');
const isCheckReachability = process.argv.includes('--check-reachability');
const isIsolatedCheck = isBenchEdit || isCheckReachability;
const isolatedMode = isCheckReachability ? 'check-reachability' : isBenchEdit ? 'bench-edit' : isSmoke ? 'smoke' : null;
if (isolatedMode) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'timaeus-' + isolatedMode + '-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  if (isIsolatedCheck) process.exitCode = 1;
  else {
    app.commandLine.appendSwitch('no-sandbox');
    app.commandLine.appendSwitch('disable-gpu');
  }
  app.once('will-quit', (e) => {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
    } catch (_) {
      // Chromium may hold profile files open until the main process exits.
      const { spawn } = require('child_process');
      const cleanup = spawn(process.execPath, ['-e',
        'require("fs").rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 12, retryDelay: 80 })',
        '--', profile], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: 'ignore', detached: true, windowsHide: true
      });
      cleanup.on('error', err => console.error(isolatedMode + ' profile cleanup failed:', err.message));
      cleanup.unref();
    }
    // Electron's native quit path does not use Node's process.exitCode.
    if (isIsolatedCheck || process.exitCode) {
      e.preventDefault();
      app.exit(process.exitCode || 0);
    }
  });
}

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
function validHexColor(c) { return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim()) ? c.trim() : null; }
function loadWindowState() {
  const fallback = { width: 1240, height: 840, themeBg: cachedThemeBg || '#ffffff' };
  try {
    const s = JSON.parse(fs.readFileSync(winStateFile(), 'utf8'));
    if (!s || typeof s !== 'object') return fallback;
    const width = Math.max(720, Number(s.width) || 1240);
    const height = Math.max(480, Number(s.height) || 840);
    if (cachedThemeBg === null) cachedThemeBg = validHexColor(s.themeBg);
    const out = { width, height, maximized: !!s.maximized, themeBg: cachedThemeBg || '#ffffff' };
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
  if (!w || w.isDestroyed() || isolatedMode) return;
  try {
    const maximized = w.isMaximized();
    const b = maximized ? (w._normalBounds || w.getNormalBounds()) : w.getBounds();
    const themeBg = validHexColor(cachedThemeBg) || '#ffffff';
    writeProfileJson(winStateFile(), { x: b.x, y: b.y, width: b.width, height: b.height, maximized, themeBg });
  } catch (_) {}
}
function setThemeBg(color, source) {
  if (!source || source.isDestroyed()) return false;
  const valid = validHexColor(color);
  if (valid) {
    source.setBackgroundColor(valid);
    if (valid !== cachedThemeBg) {
      cachedThemeBg = valid;
      const fw = getFocusedWindow();
      if (fw) saveWindowState(fw);
    }
  }
  windowMeta.get(source)?.onThemeReady?.();
  return !!valid;
}
function scheduleMenuRebuild() {
  if (isolatedMode) return;
  clearTimeout(menuRebuildTimer);
  menuRebuildTimer = setTimeout(() => { try { buildMenu(); } catch (_) {} }, 50);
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
    m = {
      filePath: null, fileKey: '', fileName: '未命名.md', dirty: false,
      pendingOpen: null, pendingAction: null,
      isBlank: true, ready: false, rendererFailed: false, rendererEpoch: 0,
      fileVersion: 0,
      allowClose: false, closePending: false
    };
    windowMeta.set(w, m);
  }
  return m;
}

function setWindowFile(w, info) {
  if (!w || w.isDestroyed()) return false;
  const m = getMeta(w);
  const p = info && info.path ? String(info.path) : null;
  const nextKey = p ? normalizePathKey(p) : '';
  const nextName = (info && info.name) ? String(info.name) : (p ? path.basename(p) : '未命名.md');
  const nextDirty = !!(info && info.dirty);
  const nextBlank = !!(info && info.isBlank && !p && !nextDirty);
  const changed = m.fileKey !== nextKey || m.fileName !== nextName || m.dirty !== nextDirty;
  m.filePath = p;
  m.fileKey = nextKey;
  m.fileName = nextName;
  m.dirty = nextDirty;
  m.isBlank = nextBlank;
  if (changed || nextDirty) {
    m.fileVersion++;
    if (quitCoordinator.isLocked(w)) quitCoordinator.cancel();
  }
  if (changed) scheduleMenuRebuild();
  return true;
}

function isWindowBlank(w) {
  if (!w || w.isDestroyed()) return false;
  const m = getMeta(w);
  return m.isBlank && !m.fileKey && !m.pendingOpen && !m.pendingAction && !m.dirty &&
    !m.rendererFailed && !m.closePending && !quitCoordinator.isLocked(w) && !m.allowClose;
}

function findWindowByFile(filePath, excludeWin) {
  const key = normalizePathKey(filePath);
  if (!key) return null;
  for (const w of windows) {
    if (w.isDestroyed() || w === excludeWin) continue;
    const m = getMeta(w);
    if (!m.rendererFailed && (m.fileKey === key || m.pendingOpen?.key === key)) return w;
  }
  return null;
}

function focusWindowByFile(filePath, excludeWin) {
  const existing = findWindowByFile(filePath, excludeWin);
  if (existing) {
    quitCoordinator.cancel();
    focusWindow(existing);
    return true;
  }
  return false;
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
    const w = Math.max(720, Math.min(b.width, wa.width - 32));
    const h = Math.max(480, Math.min(b.height, wa.height - 32));
    let nx = b.x + step;
    let ny = b.y + step;
    if (nx + w > wa.x + wa.width - 20) nx = wa.x + 24;
    if (ny + h > wa.y + wa.height - 20) ny = wa.y + 24;
    out.width = Math.round(w);
    out.height = Math.round(h);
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

function rendererAvailable(w, meta) {
  return !w.isDestroyed() && meta.ready && !meta.rendererFailed && !w.webContents.isDestroyed() && !w.webContents.isCrashed();
}

async function runPendingOpen(w, meta) {
  const request = meta.pendingOpen;
  if (!request || request.started || !rendererAvailable(w, meta)) return;
  request.started = true;
  const argument = JSON.stringify(request.path).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  try {
    // Await the open itself so canceling before doc:read still releases the path.
    const result = await w.webContents.executeJavaScript(`(async () => {
      const a = window.__app;
      if (!a || typeof a.openPath !== 'function') return null;
      try {
        if (!await a.openPath(${argument}, { skipFocusOther: true })) return false;
        return { path: a.filePath, name: a.fileName, dirty: !!(a.dirty || a.editor?.changed) };
      } catch (err) {
        a.toast('打开失败：' + (err && err.message || err), 'error');
        return false;
      }
    })()`);
    if (meta.pendingOpen !== request || w.isDestroyed()) return;
    if (result === null) meta.rendererFailed = true;
    // Keep the successful path reserved if the renderer's win:setFile is still in flight.
    if (result && !meta.fileKey && normalizePathKey(result.path) === request.key) {
      setWindowFile(w, result);
    }
  } catch (_) {
    // The renderer can disappear while its promise is pending.
  } finally {
    if (meta.pendingOpen === request) {
      meta.pendingOpen = null;
      scheduleMenuRebuild();
    }
  }
}

function deliverOpenPath(w, filePath) {
  if (!w || w.isDestroyed() || !filePath) return;
  const meta = getMeta(w);
  const resolved = path.resolve(filePath);
  meta.pendingOpen = { path: resolved, key: normalizePathKey(resolved), started: false };
  runPendingOpen(w, meta);
}

function deliverAction(w, action) {
  if (!w || w.isDestroyed() || !action) return;
  const m = getMeta(w);
  m.isBlank = false;
  if (rendererAvailable(w, m)) {
    m.pendingAction = null;
    w.webContents.send('menu:action', { action, inNewWindow: true });
  } else {
    m.pendingAction = action;
  }
}

async function confirmCloseWindow(w, opts) {
  opts = opts || {};
  if (!w || w.isDestroyed()) return 'closed';
  const meta = getMeta(w);
  if (meta.allowClose) return 'allowed';
  let dirty = meta.dirty;
  let rendererAlive = false;
  const epoch = meta.rendererEpoch;
  const sameRenderer = () => rendererAvailable(w, meta) && meta.rendererEpoch === epoch;
  try {
    if (sameRenderer()) {
      const reported = await w.webContents.executeJavaScript(`(() => {
        const a = window.__app;
        return a && typeof a.dirty === 'boolean' ? !!(a.dirty || a.editor?.changed || a.hasPendingSettings?.()) : null;
      })()`);
      if (sameRenderer() && typeof reported === 'boolean') {
        dirty = reported;
        rendererAlive = true;
      }
    }
  } catch (_) {}
  if (w.isDestroyed()) return 'closed';
  if (rendererAlive && !dirty) return 'clean';

  focusWindow(w);
  if (rendererAlive) {
    try {
      const outcome = await w.webContents.executeJavaScript(
        'window.__app && window.__app.confirmWindowClose ? window.__app.confirmWindowClose(' + JSON.stringify({ quitting: !!opts.quitting }) + ') : "fallback"'
      );
      if (sameRenderer() && (outcome === 'saved' || outcome === 'discard' || outcome === 'cancel')) return outcome;
    } catch (_) {}
  }

  if (w.isDestroyed()) return 'closed';
  try {
    const r = await showNativeCloseDialog(w, dirty || meta.dirty, opts.quitting);
    if (r.response === 1) return 'discard';
    if (r.response === 0 && rendererAvailable(w, meta)) {
      const saveEpoch = meta.rendererEpoch;
      const saved = await w.webContents.executeJavaScript(`(async () => {
        const a = window.__app;
        if (!a || typeof a.save !== 'function') return false;
        const ok = await a.save();
        return ok === true && a === window.__app && a.dirty === false && !a.editor?.changed;
      })()`);
      if (saved === true && rendererAvailable(w, meta) && meta.rendererEpoch === saveEpoch) return 'saved';
    }
  } catch (_) {}
  return w.isDestroyed() ? 'closed' : 'cancel';
}

function showNativeCloseDialog(w, dirty, quitting, signal) {
  const docName = '“' + getMeta(w).fileName + '”';
  return dialog.showMessageBox(w, {
    type: 'warning', buttons: ['保存', '不保存', '取消'], defaultId: 0, cancelId: 2,
    message: dirty ? docName + '有未保存的修改。' : '无法确认' + docName + '中的修改是否已保存。',
    detail: quitting ? '退出前是否保存？' : '关闭前是否保存？',
    ...(signal ? { signal } : {})
  });
}

const quitRendererSource = quitInRenderer.toString();
function runQuitOperation(w, operation, id) {
  return w.webContents.executeJavaScript(`(${quitRendererSource})(${JSON.stringify(operation)}, ${id})`);
}

async function authorizeQuit(w, id, epoch, signal) {
  const meta = getMeta(w);
  const available = rendererAvailable(w, meta);
  const current = () => !signal.aborted && !w.isDestroyed() && meta.rendererEpoch === epoch &&
    available === rendererAvailable(w, meta);
  const fileVersion = meta.fileVersion;
  let outcome = available ? await runQuitOperation(w, 'prepare', id) : 'unavailable';
  if (!current()) return null;
  if (outcome === 'confirm') {
    focusWindow(w);
    outcome = await runQuitOperation(w, 'confirm', id);
  }
  if (!current()) return null;
  if (outcome === 'native' || outcome === 'missing' || outcome === 'unavailable') {
    focusWindow(w);
    const { response } = await showNativeCloseDialog(w, outcome === 'native' || meta.dirty, true, signal);
    if (!current()) return null;
    if (outcome !== 'native') {
      return response === 1 && meta.fileVersion === fileVersion ? { kind: outcome, fileVersion } : null;
    }
    if (response !== 0 && response !== 1) return null;
    outcome = await runQuitOperation(w, response === 0 ? 'save' : 'discard', id);
  }
  return current() && ['clean', 'discard', 'saved'].includes(outcome) ? { kind: 'renderer' } : null;
}

const quitCoordinator = createQuitCoordinator({
  listWindows: () => Array.from(windows).filter(w => !w.isDestroyed()),
  epoch: w => getMeta(w).rendererEpoch,
  focus: focusWindow,
  authorize: authorizeQuit,
  validate(w, id, epoch, permit) {
    const meta = getMeta(w);
    if (w.isDestroyed() || meta.rendererEpoch !== epoch) return false;
    if (permit.kind === 'unavailable') return !rendererAvailable(w, meta) && permit.fileVersion === meta.fileVersion;
    if (!rendererAvailable(w, meta)) return false;
    if (permit.kind === 'missing' && permit.fileVersion !== meta.fileVersion) return false;
    return runQuitOperation(w, permit.kind === 'missing' ? 'missing' : 'validate', id);
  },
  release(w, id, epoch) {
    if (!w.isDestroyed() && getMeta(w).rendererEpoch === epoch && rendererAvailable(w, getMeta(w))) {
      void runQuitOperation(w, 'release', id).catch(() => {});
    }
  },
  finish(cohort) {
    for (const w of cohort) {
      saveWindowState(w);
      getMeta(w).allowClose = true;
    }
    for (const w of cohort) w.destroy();
    app.quit();
  }
});

function createWindow(opts) {
  quitCoordinator.cancel();
  opts = opts || {};
  const state = isIsolatedCheck ? { width: 1240, height: 840, themeBg: '#ffffff' } : loadWindowState();
  const refWin = opts.parentWindow || getFocusedWindow();
  const isFirst = windows.size === 0;
  const bounds = isFirst ? state : cascadeBounds(state, refWin);

  const winOpts = {
    width: bounds.width, height: bounds.height, minWidth: 720, minHeight: 480,
    backgroundColor: state.themeBg || '#ffffff', title: 'Timaeus', show: false,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false,
      ...(isIsolatedCheck ? { backgroundThrottling: false } : {})
    }
  };
  if (bounds.x !== undefined && bounds.y !== undefined) { winOpts.x = bounds.x; winOpts.y = bounds.y; }

  const w = new BrowserWindow(winOpts);
  windows.add(w);
  const meta = getMeta(w);
  if (opts.initialPath) {
    deliverOpenPath(w, opts.initialPath);
  } else if (opts.initialAction) {
    meta.isBlank = false;
    meta.pendingAction = opts.initialAction;
    if (opts.initialAction === 'largeDemo') meta.fileName = 'stress-5MB.md';
    else if (opts.initialAction === 'demo') meta.fileName = 'demo.md';
  }

  let saveStateTimer = null;
  const scheduleStateSave = () => {
    if (!w || w.isDestroyed() || isIsolatedCheck) return;
    if (!w.isMaximized() && !w.isMinimized()) w._normalBounds = w.getBounds();
    clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(() => saveWindowState(w), 250);
  };

  w.on('focus', () => { lastFocusedWin = w; scheduleMenuRebuild(); });
  w.on('resize', scheduleStateSave);
  w.on('move', scheduleStateSave);
  w.on('maximize', scheduleStateSave);
  w.on('unmaximize', scheduleStateSave);

  let painted = false, themeReady = false, shown = false;
  const showInitialWindow = () => {
    if (shown || w.isDestroyed()) return;
    shown = true;
    clearTimeout(showFallback);
    delete meta.onThemeReady;
    if (isFirst && state.maximized && !isSmoke) w.maximize();
    w.show();
  };
  const showFallback = setTimeout(showInitialWindow, 4000);
  meta.onThemeReady = () => {
    themeReady = true;
    if (painted) showInitialWindow();
  };
  w.once('ready-to-show', () => {
    painted = true;
    if (themeReady) showInitialWindow();
  });
  const rendererFailed = () => {
    meta.ready = false;
    meta.rendererFailed = true;
    meta.rendererEpoch++;
    meta.pendingOpen = null;
    meta.pendingAction = null;
    quitCoordinator.cancel();
    scheduleMenuRebuild();
  };
  w.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return;
    themeReady = false;
    meta.ready = false;
    meta.rendererEpoch++;
    quitCoordinator.cancel();
    if (meta.pendingOpen?.started) {
      meta.pendingOpen = null;
      scheduleMenuRebuild();
    }
  });
  w.webContents.on('did-fail-load', (_e, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) rendererFailed();
  });
  w.webContents.on('render-process-gone', rendererFailed);
  w.webContents.on('destroyed', rendererFailed);
  w.webContents.on('did-finish-load', () => {
    if (!meta.ready) quitCoordinator.cancel();
    meta.ready = true;
    meta.rendererFailed = false;
    if (w.isDestroyed()) return;
    if (meta.pendingOpen) {
      runPendingOpen(w, meta);
    } else if (meta.pendingAction) {
      const act = meta.pendingAction;
      meta.pendingAction = null;
      w.webContents.send('menu:action', { action: act, inNewWindow: true });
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
  w.on('close', (e) => {
    saveWindowState(w);
    if (!w || w.isDestroyed() || meta.allowClose || isIsolatedCheck) return;
    e.preventDefault();
    void quitCoordinator.closeWindow(w, async () => {
      meta.closePending = true;
      try {
        const outcome = await confirmCloseWindow(w, { quitting: false });
        if (outcome === 'clean' || outcome === 'saved' || outcome === 'discard' || outcome === 'allowed') {
          meta.allowClose = true;
          if (!w.isDestroyed()) w.destroy();
        }
      } finally {
        meta.closePending = false;
      }
    });
  });
  w.on('closed', () => {
    clearTimeout(showFallback);
    clearTimeout(saveStateTimer);
    meta.pendingOpen = null;
    windows.delete(w);
    quitCoordinator.cancel();
    if (lastFocusedWin === w) lastFocusedWin = getFocusedWindow();
    scheduleMenuRebuild();
  });

  lastFocusedWin = w;
  const loading = w.loadFile(path.join(__dirname, '..', 'index.html'));
  const loadEpoch = meta.rendererEpoch;
  loading.catch(() => {
    if (!w.isDestroyed() && !meta.ready && meta.rendererEpoch === loadEpoch) rendererFailed();
  });
  scheduleMenuRebuild();
  return w;
}

function openActionInWindow(action, opts) {
  opts = opts || {};
  if (!action) return null;
  quitCoordinator.cancel();
  if (!opts.forceNewWindow) {
    const blank = findBlankWindow(opts.preferredWindow || null);
    if (blank) {
      deliverAction(blank, action);
      focusWindow(blank);
      return { window: blank, reused: true };
    }
  }
  const nw = createWindow({ initialAction: action, parentWindow: opts.parentWindow || opts.preferredWindow || null });
  return { window: nw, reused: false };
}

function cycleWindow(step) {
  const list = Array.from(windows).filter(w => !w.isDestroyed());
  if (list.length < 2) return false;
  const cur = getFocusedWindow();
  const idx = Math.max(0, list.indexOf(cur));
  const next = list[(idx + (step || 1) + list.length) % list.length];
  if (next) focusWindow(next);
  return true;
}

function bringAllToFront() {
  const list = Array.from(windows).filter(w => !w.isDestroyed());
  const cur = getFocusedWindow();
  for (const w of list) {
    if (w !== cur) {
      if (w.isMinimized()) w.restore();
      w.showInactive ? w.showInactive() : w.show();
    }
  }
  if (cur) focusWindow(cur);
}

function openFileInWindow(filePath, opts) {
  opts = opts || {};
  if (!filePath || typeof filePath !== 'string') return null;
  quitCoordinator.cancel();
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
  isDocumentWindow: w => windows.has(w) || (isSmoke && BrowserWindow.getAllWindows().includes(w)),
  closingNormally: w => !!getMeta(w).allowClose,
  rendererEpoch: w => getMeta(w).rendererEpoch,
  createWindow,
  openFileInWindow,
  openFilesInWindows,
  openActionInWindow,
  setWindowFile,
  setThemeBg,
  isWindowBlank,
  findWindowByFile,
  focusWindowByFile,
  findBlankWindow,
  getFocusedWindow,
  cycleWindow,
  bringAllToFront,
  getWindows: () => Array.from(windows).filter(w => !w.isDestroyed()),
  normalizePathKey,
  resolveArgPaths
};

app.on('open-file', (e, filePath) => {
  e.preventDefault();
  if (isIsolatedCheck) return;
  if (app.isReady()) {
    openFileInWindow(filePath);
  } else {
    pendingOpenPaths.push(filePath);
  }
});

const gotLock = !!isolatedMode || app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); }
else {
  app.on('second-instance', (_e, argv, workingDir) => {
    quitCoordinator.cancel();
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
    registerHandlers({ onRecentChange: isIsolatedCheck ? undefined : buildMenu, trackRecent: !isolatedMode, windowManager });
    if (isIsolatedCheck) {
      Menu.setApplicationMenu(null);
      require(isCheckReachability ? '../test/check-reachability' : '../test/bench-edit').run(createWindow);
      return;
    }
    buildMenu();
    if (isSmoke) { require('../test/smoke').run(); return; }
    const initialFiles = pendingOpenPaths.splice(0).concat(resolveArgPaths(process.argv, process.cwd()));
    if (initialFiles.length) openFilesInWindows(initialFiles);
    else createWindow();
    app.on('activate', () => { if (windows.size === 0) createWindow(); });
  });
}

app.on('before-quit', (e) => {
  if (isolatedMode) {
    for (const w of windows) getMeta(w).allowClose = true;
    return;
  }
  if (quitCoordinator.isFinalizing() || !windowManager.getWindows().length) return;
  e.preventDefault();
  quitCoordinator.start();
});

app.on('window-all-closed', () => {
  if (!quitCoordinator.isFinalizing() && !isMac && !isIsolatedCheck) app.quit();
});

function send(action) {
  const w = getFocusedWindow();
  if (!w || w.isDestroyed()) return;
  if (['new', 'open', 'openInNewWindow', 'openFolder', 'reload'].includes(action)) quitCoordinator.cancel();
  if (!quitCoordinator.isLocked(w)) w.webContents.send('menu:action', { action });
}

function buildMenu() {
  try {
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate()));
  } catch (error) {
    console.log('MENU_FALLBACK ' + error.message);
    try {
      Menu.setApplicationMenu(Menu.buildFromTemplate([{
        label: '文件(&F)', submenu: [
          { label: '打开…', click: () => send('open') },
          { label: '保存', click: () => send('save') },
          { label: '退出', click: () => { app.quit(); } }
        ]
      }]));
    } catch (fallbackError) {
      console.log('MENU_FALLBACK_FAILED ' + fallbackError.message);
    }
  }
}

function buildMenuTemplate() {
  const recent = getRecent();
  const recentSub = recent.length
    ? recent.map(r => ({ label: r.name, click: () => { openFileInWindow(r.path, { preferredWindow: getFocusedWindow() }); } }))
        .concat([{ type: 'separator' }, { label: '清空最近', click: () => { const result = clearRecent(); if (result.error) dialog.showErrorBox('最近文件', result.error); } }])
    : [{ label: '无最近文件', enabled: false }];

  return [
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
      label: '窗口(&W)', submenu: (() => {
        const list = Array.from(windows).filter(w => !w.isDestroyed());
        const focused = getFocusedWindow();
        const items = [
          { label: '新建窗口', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow({ parentWindow: focused }) },
          { label: '下一个窗口', accelerator: 'CmdOrCtrl+F6', enabled: list.length > 1, click: () => cycleWindow(1) },
          { label: '上一个窗口', accelerator: 'CmdOrCtrl+Shift+F6', enabled: list.length > 1, click: () => cycleWindow(-1) },
          { label: '全部置于前端', enabled: list.length > 1, click: () => bringAllToFront() }
        ];
        if (list.length) {
          items.push({ type: 'separator' });
          list.forEach((w, idx) => {
            const m = getMeta(w);
            const name = !m.fileKey && m.pendingOpen ? path.basename(m.pendingOpen.path) : m.fileName;
            const label = (idx + 1) + '. ' + (m.dirty ? '• ' : '') + name;
            items.push({ label, type: 'checkbox', checked: w === focused, click: () => focusWindow(w) });
          });
        }
        return items;
      })()
    },
    {
      label: '帮助(&H)', submenu: [
        { label: '操作指南与快捷键…', accelerator: 'F1', click: () => send('help') },
        { type: 'separator' },
        { label: '打开演示', click: () => openActionInWindow('demo', { preferredWindow: getFocusedWindow() }) },
        { label: '大文件压力测试（5MB）', click: () => openActionInWindow('largeDemo', { preferredWindow: getFocusedWindow() }) },
        { type: 'separator' },
        { label: '关于 Timaeus', click: () => send('about') },
        { label: '大文件设计说明', click: () => send('aboutLarge') }
      ]
    }
  ];
}
