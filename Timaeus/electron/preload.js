/* Timaeus - preload: the only bridge between renderer and Node/Electron. */
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Keep the native background visible until the first renderer theme is ready.
let revealPage = () => {};
function hidePageUntilThemed() {
  const root = document.documentElement;
  if (!root) return false;
  root.style.opacity = '0';
  const fallback = setTimeout(() => revealPage(), 4000);
  revealPage = () => {
    clearTimeout(fallback);
    root.style.removeProperty('opacity');
    revealPage = () => {};
  };
  return true;
}
if (!hidePageUntilThemed()) {
  const observer = new MutationObserver(() => { if (hidePageUntilThemed()) observer.disconnect(); });
  observer.observe(document, { childList: true });
}

let registered = false;
function subscribe(channel, callback) {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('markflow', {
  isElectron: true,
  open: (defaultPath, opts) => ipcRenderer.invoke('doc:open', opts ? Object.assign({ defaultPath }, opts) : defaultPath),
  documentDiagnostics: () => ipcRenderer.invoke('doc:diagnostics'),
  read: (p, options) => ipcRenderer.invoke('doc:read', options?.preview ? { path: p, preview: true } : p),
  save: (p, text, expectedMtime, force, options) => ipcRenderer.invoke('doc:save', { ...options, path: p, text, expectedMtime, force }),
  saveAs: (defaultName, text, defaultPath, options) => ipcRenderer.invoke('doc:saveAs', { ...options, defaultName, text, defaultPath }),
  export: (defaultName, text, filters) => ipcRenderer.invoke('doc:export', { defaultName, text, filters }),
  print: (html, title) => ipcRenderer.invoke('doc:print', { html, title }),
  pdf: (html, title, defaultName) => ipcRenderer.invoke('doc:pdf', { html, title, defaultName }),
  stat: (p) => ipcRenderer.invoke('doc:stat', p),
  recent: () => ipcRenderer.invoke('recent:get'),
  clearRecent: () => ipcRenderer.invoke('recent:clear'),
  setTitle: (t) => ipcRenderer.invoke('win:title', t),
  setWindowFile: (info) => ipcRenderer.invoke('win:setFile', info),
  setThemeBg: (color) => { revealPage(); return ipcRenderer.invoke('win:themeBg', color); },
  loadSettingsSync: () => ipcRenderer.sendSync('settings:getSync'),
  patchSettings: patch => ipcRenderer.invoke('settings:patch', patch),
  onSettingsUpdated: cb => subscribe('settings:updated', cb),
  onMenu: cb => subscribe('menu:action', cb),
  registerDesktop: dispatch => {
    if (registered || typeof dispatch !== 'function') return;
    registered = true;
    require('./desktop-ipc').bindDesktop(ipcRenderer, dispatch);
  },
  focusWindowByFile: (p) => ipcRenderer.invoke('win:focusFile', p),
  newWindow: (opts) => ipcRenderer.invoke('win:new', opts),
  openInWindows: (paths, forceNewWindow) => ipcRenderer.invoke('win:openPaths', { paths, forceNewWindow: !!forceNewWindow }),
  closeWindow: () => ipcRenderer.invoke('win:close'),
  windowCount: () => ipcRenderer.invoke('win:count'),
  info: () => ipcRenderer.invoke('app:info'),
  openExternal: (u) => ipcRenderer.invoke('shell:open', u),
  revealInFolder: (p) => ipcRenderer.invoke('shell:reveal', p),
  typoraRaw: () => ipcRenderer.invoke('typora:raw'),
  openFolder: (defaultPath) => ipcRenderer.invoke('folder:open', defaultPath),
  listFolder: (dirPath) => ipcRenderer.invoke('folder:list', dirPath),
  recovery: (op, data) => ipcRenderer.invoke('draft:request', { op, data }),
  saveImage: (docPath, dataBase64, ext) => ipcRenderer.invoke('doc:saveImage', { docPath, dataBase64, ext }),
  pickImage: (docPath) => ipcRenderer.invoke('doc:pickImage', docPath),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } }
});
