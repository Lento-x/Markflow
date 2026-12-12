/* Document IPC owns window-bound targets and transient, content-free diagnostics. */
'use strict';
const path = require('node:path');
const MD_FILTERS = [
  { name: 'Markdown 文档', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdx', 'txt'] },
  { name: '所有文件', extensions: ['*'] }
];

function registerDocumentIPC({ recovery, recoveryEnabled, images, handle, BrowserWindow, dialog, windowManager, store, addRecent }) {
  const { readDoc, writeDestination, pathKey } = store;
  const grants = new WeakMap();
  function documentRequest(event) {
    const sender = event.sender;
    const owner = sender && BrowserWindow.fromWebContents(sender);
    if (!owner || owner.isDestroyed() || owner.webContents !== sender ||
        sender.isDestroyed() || sender.isCrashed() || event.senderFrame !== sender.mainFrame ||
        !windowManager?.isDocumentWindow(owner)) return null;
    const frame = sender.mainFrame;
    const epoch = windowManager.rendererEpoch(owner);
    const valid = () => !owner.isDestroyed() && !sender.isDestroyed() && !sender.isCrashed() &&
      sender.mainFrame === frame && windowManager.rendererEpoch(owner) === epoch;
    let state = grants.get(sender);
    if (!state || state.epoch !== epoch || state.frame !== frame) {
      state = { epoch, frame, targets: new Set() };
      if (state && recovery) recovery(state, 'release');
      grants.set(sender, state);
    }
    return {
      owner, valid, session: state,
      approve(file) {
        if (!valid()) return;
        const key = pathKey(file);
        state.targets.delete(key);
        state.targets.add(key);
        // Pending reads and cancelled copy dialogs must not grow without bound.
        if (state.targets.size > 8) state.targets.delete(state.targets.values().next().value);
      },
      activate(file) {
        const key = file && pathKey(file);
        if (state.active !== key) {
          state.active = key && state.targets.has(key) ? key : null;
          if (state.active || !key) state.targets.clear();
          if (state.active) state.targets.add(state.active);
        }
      },
      mayWrite(file) { return valid() && (state.active === pathKey(file) || state.targets.has(pathKey(file))); }
    };
  }
  const expired = { code: 'window-expired', error: '文档窗口已失效，请重新打开文件。' };
  const invalid = { code: 'invalid-request', error: '文档参数无效。' };
  const validPath = file => typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0');
  function validWrite(a) {
    return typeof a?.text === 'string' && (a.sourcePath == null || validPath(a.sourcePath)) &&
      (a.expectedMtime == null || Number.isFinite(a.expectedMtime)) &&
      (a.force == null || typeof a.force === 'boolean') &&
      (a.expectedVersion == null || (typeof a.expectedVersion.digest === 'string' &&
        Number.isFinite(a.expectedVersion.mtimeMs) && Number.isSafeInteger(a.expectedVersion.size))) &&
      (!a.format || ['utf8', 'utf16le', 'utf16be'].includes(a.format.encoding));
  }
  const diagnostics = [];
  let sequence = 0;
  const errorCodes = { EACCES: 'permission', EPERM: 'permission', ENOSPC: 'disk-full', EBUSY: 'busy', ENOENT: 'missing' };
  const documentHandle = (channel, fn) => handle(channel, async (arg, event) => {
    const started = performance.now();
    const entry = { id: ++sequence, channel, stage: 'validate', retries: 0 };
    let result;
    try {
      const request = documentRequest(event);
      result = request ? await fn(arg, request, entry) : expired;
      return result;
    } catch (error) {
      result = { code: errorCodes[error.code] || 'io-error', error: String(error.message || error) };
      return result;
    } finally {
      entry.code = result?.code || (result?.error ? 'io-error' : result ? 'ok' : 'cancelled');
      entry.bytes = result?.bytes || 0;
      entry.elapsedMs = Math.round(performance.now() - started);
      diagnostics.push(entry);
      if (diagnostics.length > 64) diagnostics.shift();
    }
  });
  handle('doc:diagnostics', (_arg, event) => documentRequest(event) ? diagnostics.slice() : []);
  handle('doc:open', async (arg, e) => {
    const request = documentRequest(e);
    if (!request) return expired;
    const defaultPath = typeof arg === 'string' ? arg : (arg && arg.defaultPath);
    const alwaysNewWindow = !!(arg && typeof arg === 'object' && arg.alwaysNewWindow);
    const parent = request.owner;
    const r = await dialog.showOpenDialog(parent, {
      title: alwaysNewWindow ? '在新窗口中打开 Markdown' : '打开 Markdown',
      defaultPath,
      filters: MD_FILTERS,
      properties: ['openFile', 'multiSelections']
    });
    if (!request.valid()) return expired;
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
    const doc = await readDoc(r.filePaths[0]);
    if (!request.valid()) return expired;
    request.approve(doc.path);
    addRecent(doc.path);
    return doc;
  });
  documentHandle('doc:read', async (arg, request, entry) => {
    const preview = arg?.preview === true;
    const file = preview ? arg.path : arg;
    if (!validPath(file)) return invalid;
    entry.stage = 'read';
    const doc = await readDoc(file);
    if (!request.valid()) return expired;
    if (!preview) {
      request.approve(file);
      addRecent(file);
    }
    return doc;
  });
  documentHandle('draft:request', async (arg, request) => {
    const { op, data } = arg || {};
    if (!['write', 'read', 'remove', 'list'].includes(op)) return invalid;
    const session = request.session;
    if (op === 'write') {
      if (!data || !await recoveryEnabled()) return invalid;
      if (!request.valid()) return expired;
      if (data.source != null && (!validPath(data.source) || !request.mayWrite(data.source))) return invalid;
      if (!session.watching) {
        session.watching = true;
        const sender = request.owner.webContents;
        const finish = (event, url, inPlace, main) => {
          if (typeof main === 'boolean' && (!main || inPlace)) return;
          for (const name of events) sender.removeListener(name, finish);
          const discard = windowManager.closingNormally(request.owner);
          recovery(session, discard ? 'discard' : 'release').catch(err => console.warn('Recovery cleanup:', err.code));
        };
        const events = ['destroyed', 'render-process-gone', 'did-start-navigation'];
        for (const name of events) sender.on(name, finish);
      }
    }
    const result = await recovery(session, op, data);
    if (op === 'read') {
      result.assetBase = images.cacheBase;
      if (result.source) {
        if (result.version) {
          try {
            const stat = await store.statDoc(result.source);
            result.sourceChanged = !stat.exists || stat.size !== result.version.size ||
              stat.mtime !== result.version.mtimeMs || (await readDoc(result.source)).version.digest !== result.version.digest;
          } catch { result.sourceChanged = true; }
        }
        try { await images.prepare(result.source, null, result.text); }
        catch { result.imageWarning = true; }
      }
    }
    return result;
  });
  documentHandle('doc:saveImage', async (a, request) => {
    if (!a || typeof a.dataBase64 !== 'string' || (a.docPath && (!validPath(a.docPath) || !request.mayWrite(a.docPath)))) return invalid;
    return images.paste(a.docPath, Buffer.from(a.dataBase64, 'base64'), a.ext || 'png');
  });
  async function prepareImages(a, target, request, entry) {
    if (a.sourcePath && !request.mayWrite(a.sourcePath)) return invalid;
    entry.stage = 'images';
    await images.prepare(a.sourcePath, target, a.text);
    return request.valid() ? null : expired;
  }
  documentHandle('doc:save', async (a, request, entry) => {
    if (!validWrite(a) || !validPath(a.path)) return invalid;
    if (!request.mayWrite(a.path)) return { code: 'target-denied', error: '请先打开目标文件，或使用另存为。' };
    const document = { format: a.format, convertedCopy: a.convertedCopy, sourcePath: a.sourcePath,
      metrics: entry, canPublish: () => request.mayWrite(a.path) };
    if (a.sourcePath && a.sourcePath !== a.path || !a.sourcePath && a.force) {
      const failure = await prepareImages(a, a.path, request, entry);
      if (failure) return failure;
    }
    const versioned = Object.hasOwn(a, 'expectedVersion');
    if (versioned) document.expectedVersion = a.expectedVersion;
    const r = await writeDestination(a.path, a.text, a.force ? null : a.expectedMtime, document);
    if (r.error) return r;
    addRecent(a.path);
    const receipt = versioned || a.format || a.convertedCopy ? r : { bytes: r.bytes, mtime: r.mtime };
    return { ok: true, path: a.path, ...receipt };
  });
  documentHandle('doc:saveAs', async (a, request, entry) => {
    if (!validWrite(a)) return invalid;
    entry.stage = 'choose';
    const parent = request.owner;
    const r = await dialog.showSaveDialog(parent, {
      title: a.convertedCopy ? '另存为 UTF-8 副本' : '另存为',
      defaultPath: a.defaultPath || a.defaultName || 'Untitled.md', filters: MD_FILTERS
    });
    if (r.canceled || !r.filePath) return null;
    if (!request.valid()) return expired;
    const target = r.filePath;
    request.approve(target);
    const document = {
      metrics: entry, canPublish: () => request.mayWrite(target),
      format: a.format, convertedCopy: a.convertedCopy, sourcePath: a.sourcePath,
      confirmTarget: !!windowManager?.findWindowByFile?.(target, parent)
    };
    const sameTarget = a.sourcePath && pathKey(a.sourcePath) === pathKey(target);
    if (sameTarget && Object.hasOwn(a, 'expectedVersion')) document.expectedVersion = a.expectedVersion;
    const failure = await prepareImages(a, target, request, entry);
    if (failure) return failure;
    const w = await writeDestination(target, a.text, sameTarget ? a.expectedMtime : null, document);
    if (!w.error) addRecent(target);
    return { path: target, name: path.basename(target), ...w };
  });
  handle('win:setFile', async (info, e) => {
    const request = documentRequest(e);
    if (!request || (info?.path && !validPath(info.path))) return false;
    request.activate(info?.path || null);
    return windowManager.setWindowFile(request.owner, info);
  });
  handle('win:close', async (_arg, e) => {
    const w = documentRequest(e)?.owner;
    if (!w) return false;
    if (w && !w.isDestroyed()) w.close();
    return true;
  });
}

module.exports = { registerDocumentIPC };
