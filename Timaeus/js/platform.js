/* Timaeus - renderer platform bridge.
 * Uses the Electron preload API when present; otherwise falls back to the
 * browser File System Access API so the same UI also runs in a Chromium tab. */
(function (global) {
  'use strict';
  var mf = global.markflow;

  if (mf && mf.isElectron) {
    global.PF = {
      isElectron: true,
      loadSettingsSync: mf.loadSettingsSync, patchSettings: mf.patchSettings, onSettingsUpdated: mf.onSettingsUpdated,
      open: mf.open, read: mf.read, save: mf.save, saveAs: mf.saveAs,
      export: mf.export, print: mf.print, pdf: mf.pdf, stat: mf.stat,
      recent: mf.recent, clearRecent: mf.clearRecent, setTitle: mf.setTitle,
      setWindowFile: mf.setWindowFile, setThemeBg: mf.setThemeBg, focusWindowByFile: mf.focusWindowByFile,
      newWindow: mf.newWindow, openInWindows: mf.openInWindows,
      closeWindow: mf.closeWindow, windowCount: mf.windowCount,
      info: mf.info, openExternal: mf.openExternal, revealInFolder: mf.revealInFolder, pathForFile: mf.pathForFile, typoraRaw: mf.typoraRaw,
      recovery: mf.recovery,
      openFolder: mf.openFolder, listFolder: mf.listFolder, saveImage: mf.saveImage, pickImage: mf.pickImage,
      onMenu: mf.onMenu, onOpenPath: mf.onOpenPath
    };
    return;
  }

  /* ---- Browser fallback (Chromium File System Access API) ---- */
  var handles = new Map();
  var activePath = null;
  // Uninstalled candidates live as long as their receipts. Window metadata pins installed files.
  var candidates = new FinalizationRegistry(function (path) { handles.delete(path); });
  var TYPES = [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.mdown', '.txt'] } }];
  function register(h, file, version, result) {
    var path = 'browser-file:' + global.crypto.randomUUID();
    var entry = { handle: h, version: version, pending: Promise.resolve() };
    var receipt = Object.assign({ path: path, name: file.name, bytes: version.size, mtime: version.mtime }, result);
    handles.set(path, entry);
    candidates.register(receipt, path, entry);
    return receipt;
  }

  function activate(path) {
    if (path === activePath) return;
    if (activePath) handles.delete(activePath);
    var entry = handles.get(path);
    activePath = entry ? path : null;
    if (entry) candidates.unregister(entry);
  }

  function queueWrite(entry, write) {
    // A queued write retains its entry even after a different document is installed.
    var pending = entry.pending.then(write);
    entry.pending = pending.catch(function () {});
    return pending;
  }

  async function digest(bytes) {
    var hash = await global.crypto.subtle.digest('SHA-256', bytes);
    return new Uint8Array(hash).join(',');
  }

  async function snapshot(h, includeText) {
    try {
      var file = await h.getFile();
      var bytes = await file.arrayBuffer();
      var version = { size: file.size, mtime: file.lastModified, digest: await digest(bytes) };
      return { file: file, version: version, text: includeText ? new TextDecoder().decode(bytes) : undefined };
    } catch (err) {
      if (err.name === 'NotFoundError') return null;
      throw err;
    }
  }

  function matches(current, version) {
    return current && version && current.version.size === version.size &&
      current.version.mtime === version.mtime && current.version.digest === version.digest;
  }

  function failure(err) {
    return err.name === 'AbortError' ? null : { error: err.message || String(err) };
  }

  function conflict(entry, current) {
    if (entry) entry.conflictVersion = current ? current.version : null;
    return { code: 'external-modified', error: current ? '文件已在其他程序中修改' : '文件已被移除' };
  }

  async function pickOpen() {
    if (typeof global.showOpenFilePicker !== 'function') { alert('当前浏览器不支持文件访问 API。请使用桌面版，或在 http(s) 下使用 Chromium 浏览器。'); return null; }
    try {
      var [h] = await global.showOpenFilePicker({ types: TYPES, multiple: false });
      var current = await snapshot(h, true);
      if (!current) return conflict(null, current);
      return register(h, current.file, current.version, { text: current.text });
    } catch (err) { return failure(err); }
  }

  async function commit(h, text, expected, entry) {
    var bytes = new TextEncoder().encode(text);
    var expectedDigest = await digest(bytes);
    var w = await h.createWritable();
    var closed = false;
    try {
      await w.write(bytes);
      var current = await snapshot(h);
      if (!matches(current, expected)) return conflict(entry, current);
      await w.close();
      closed = true;
    } finally {
      if (!closed) {
        try { await w.abort(); } catch (err) {}
      }
    }
    var saved = await snapshot(h);
    if (!saved || saved.version.digest !== expectedDigest) return conflict(entry, saved);
    if (entry) {
      entry.version = saved.version;
      entry.conflictVersion = null;
    }
    return saved;
  }

  async function save(path, text, expectedMtime, force) {
    var entry = handles.get(path);
    if (!entry) return { error: '文件句柄已失效，请重新打开文件或使用“另存为”' };
    try {
      return await queueWrite(entry, async function () {
        var expected = force ? entry.conflictVersion : entry.version;
        var current = await snapshot(entry.handle);
        if (!matches(current, expected) || (!force && expectedMtime != null && expectedMtime !== expected.mtime)) {
          return conflict(entry, current);
        }
        var saved = await commit(entry.handle, text, current.version, entry);
        if (saved.error) return saved;
        return { ok: true, path: path, name: saved.file.name, bytes: saved.version.size, mtime: saved.version.mtime };
      });
    } catch (err) { return failure(err); }
  }

  async function pickSave(name, text, sourcePath) {
    try {
      if (typeof global.showSaveFilePicker !== 'function') {
        downloadBlob(name, text);
        return { code: 'download-requested', error: '已请求下载，浏览器无法确认文件已写入' };
      }
      var source = handles.get(sourcePath);
      var h = await global.showSaveFilePicker({ suggestedName: name || 'Untitled.md', types: TYPES });
      async function write(entry) {
        var current = await snapshot(h);
        if (!current || (entry && !matches(current, entry.version))) return conflict(entry, current);
        var saved = await commit(h, text, current.version, entry);
        if (saved.error) return saved;
        return register(h, saved.file, saved.version, { ok: true });
      }
      if (source && await h.isSameEntry(source.handle)) {
        return await queueWrite(source, function () { return write(source); });
      }
      return await write(null);
    } catch (err) { return failure(err); }
  }
  function downloadBlob(name, text) {
    var blob = new Blob([text], { type: 'text/markdown' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name || 'document.md';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  global.PF = {
    isElectron: false,
    loadSettingsSync: function () { return null; },
    patchSettings: function () { return false; },
    onSettingsUpdated: function () { return function () {}; },
    open: pickOpen,
    read: async function () { return null; },
    save: save,
    saveAs: pickSave,
    export: async function (name, text) {
      if (typeof global.showSaveFilePicker !== 'function') { downloadBlob(name, text); return { path: name, name: name }; }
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
    setWindowFile: async function (info) { activate(info && info.path); return false; },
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
