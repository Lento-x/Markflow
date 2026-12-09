/* Timaeus - renderer platform bridge.
 * Uses the Electron preload API when present; otherwise falls back to the
 * browser File System Access API so the same UI also runs in a Chromium tab. */
(function (global) {
  'use strict';
  var mf = global.markflow;

  if (mf && mf.isElectron) {
    global.PF = {
      isElectron: true,
      loadSettingsSync: mf.loadSettingsSync, saveSettingsSync: mf.saveSettingsSync, onSettingsUpdated: mf.onSettingsUpdated,
      open: mf.open, read: mf.read, save: mf.save, saveAs: mf.saveAs,
      export: mf.export, print: mf.print, pdf: mf.pdf, stat: mf.stat,
      recent: mf.recent, clearRecent: mf.clearRecent, setTitle: mf.setTitle,
      setWindowFile: mf.setWindowFile, setThemeBg: mf.setThemeBg, focusWindowByFile: mf.focusWindowByFile,
      newWindow: mf.newWindow, openInWindows: mf.openInWindows,
      closeWindow: mf.closeWindow, windowCount: mf.windowCount,
      info: mf.info, openExternal: mf.openExternal, revealInFolder: mf.revealInFolder, pathForFile: mf.pathForFile, typoraRaw: mf.typoraRaw,
      openFolder: mf.openFolder, listFolder: mf.listFolder, saveImage: mf.saveImage, pickImage: mf.pickImage,
      onMenu: mf.onMenu, onOpenPath: mf.onOpenPath
    };
    return;
  }

  /* ---- Browser fallback (Chromium File System Access API) ---- */
  var handles = Object.create(null);
  var TYPES = [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.mdown', '.txt'] } }];
  function supported() { return typeof global.showOpenFilePicker === 'function'; }

  async function pickOpen() {
    if (!supported()) { alert('当前浏览器不支持文件访问 API。请使用桌面版，或在 http(s) 下使用 Chromium 浏览器。'); return null; }
    var [h] = await global.showOpenFilePicker({ types: TYPES, multiple: false });
    var f = await h.getFile(); var text = await f.text();
    handles[f.name] = h;
    return { path: f.name, name: f.name, text: text, bytes: f.size, mtime: f.lastModified };
  }
  async function writeHandle(h, text) {
    var w = await h.createWritable(); await w.write(text); await w.close();
    var f = await h.getFile(); return { bytes: f.size, mtime: f.lastModified };
  }
  async function pickSave(name, text) {
    if (!supported()) { downloadBlob(name, text); return { path: name, name: name, bytes: text.length }; }
    var h = await global.showSaveFilePicker({ suggestedName: name || 'Untitled.md', types: TYPES });
    var r = await writeHandle(h, text); var f = await h.getFile(); handles[f.name] = h;
    return Object.assign({ path: f.name, name: f.name }, r);
  }
  function downloadBlob(name, text) {
    var blob = new Blob([text], { type: 'text/markdown' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name || 'document.md';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  global.PF = {
    isElectron: false,
    loadSettingsSync: function () { return null; },
    saveSettingsSync: function () { return false; },
    onSettingsUpdated: function () { return function () {}; },
    open: pickOpen,
    read: async function () { return null; },
    save: async function (p, text) {
      var h = handles[p];
      if (h) { var r = await writeHandle(h, text); return Object.assign({ ok: true, path: p }, r); }
      return pickSave(p, text);
    },
    saveAs: function (name, text) { return pickSave(name, text); },
    export: async function (name, text) {
      if (!supported()) { downloadBlob(name, text); return { path: name, name: name }; }
      var h = await global.showSaveFilePicker({ suggestedName: name });
      var w = await h.createWritable(); await w.write(text); await w.close();
      return { path: h.name, name: h.name };
    },
    print: async function (html) { var w = global.open('', '_blank'); w.document.write(html); w.document.close(); w.focus(); w.print(); return { printed: true }; },
    pdf: async function () { alert('PDF 导出需要桌面版。请使用打印并选择“另存为 PDF”。'); return null; },
    stat: async function () { return { exists: false }; },
    recent: async function () { return []; },
    clearRecent: async function () { return []; },
    setTitle: async function (t) { document.title = t; return true; },
    setWindowFile: async function () { return false; },
    setThemeBg: async function () { return false; },
    focusWindowByFile: async function () { return false; },
    newWindow: async function () { global.open(global.location.href, '_blank'); return true; },
    openInWindows: async function () { return { opened: 0 }; },
    closeWindow: async function () { global.close(); return true; },
    windowCount: async function () { return 1; },
    info: async function () { return { platform: 'browser', chrome: (navigator.userAgent.match(/Chrome\/(\d+)/) || [])[1] || '?' }; },
    typoraRaw: async function () {
      var names = ['github.css', 'newsprint.css', 'night.css', 'pixyll.css', 'whitey.css', 'codeblock.dark.css', 'mermaid.dark.css', 'sourcemode.dark.css'];
      var files = {};
      await Promise.all(names.map(async function (n) {
        try {
          var r = await fetch('assets/typora-themes/' + n);
          if (r.ok) files[n] = await r.text();
        } catch (e) {}
      }));
      return Object.keys(files).length ? { base: 'bundled', files: files } : null;
    },
    openExternal: async function (u) { global.open(u, '_blank', 'noopener'); return true; },
    revealInFolder: async function () { return { error: '仅桌面版支持在文件夹中显示' }; },
    openFolder: async function () { return null; },
    listFolder: async function () { return null; },
    saveImage: async function (_docPath, dataBase64, ext) {
      return { src: 'data:image/' + (ext || 'png') + ';base64,' + dataBase64 };
    },
    pickImage: async function () { return null; },
    pathForFile: function (f) { return f.name; },
    onMenu: function () { return function () {}; },
    onOpenPath: function () { return function () {}; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
