'use strict';

// Electron supplies request correlation for renderer -> main via invoke/handle.
// The reverse direction needs an explicit reply bound to the sending frame.
const REQUEST = 'desktop:request';
const REPLY = 'desktop:reply';
const quitOps = new Set(['prepare', 'confirm', 'missing', 'validate', 'release', 'save', 'discard']);

function validRequest(method, args) {
  if (!Array.isArray(args)) return false;
  switch (method) {
    case 'pending': case 'save': return args.length === 0;
    case 'confirm': return args.length === 1 && typeof args[0]?.quitting === 'boolean';
    case 'open': return args.length === 1 && typeof args[0] === 'string' && !!args[0];
    case 'quit': return args.length === 2 && quitOps.has(args[0]) && Number.isSafeInteger(args[1]) && args[1] > 0;
    default: return false;
  }
}

function validResult(method, args, value) {
  switch (method) {
    case 'pending': return value === null || typeof value === 'boolean';
    case 'save': return typeof value === 'boolean';
    case 'open': return value === null || value === false ||
      (typeof value?.path === 'string' && typeof value.dirty === 'boolean');
    case 'confirm': return ['saved', 'discard', 'cancel', 'fallback'].includes(value);
    case 'quit':
      switch (args[0]) {
        case 'missing': case 'validate': return typeof value === 'boolean';
        case 'release': return value == null;
        case 'prepare': return ['clean', 'confirm', 'native', 'missing', 'cancel'].includes(value);
        case 'confirm': return ['saved', 'discard', 'native', 'cancel'].includes(value);
        case 'save': return value === 'saved' || value === 'cancel';
        case 'discard': return value === 'discard' || value === 'cancel';
      }
  }
}

// Preload owns the channel names and IDs. Page callbacks never receive an IPC event.
function bindDesktop(ipcRenderer, dispatch) {
  ipcRenderer.on(REQUEST, async (_event, packet) => {
    const { id, method, args } = packet || {};
    if (!Number.isSafeInteger(id) || !validRequest(method, args)) return;
    try {
      const value = await dispatch(method, args);
      ipcRenderer.send(REPLY, { id, ok: true, value });
    } catch {
      ipcRenderer.send(REPLY, { id, ok: false });
    }
  });
}

function createDesktopIPC(ipcMain, epoch, timeoutMs = 300000) {
  let sequence = 0;
  const pending = new Map();
  ipcMain.on(REPLY, (event, reply) => {
    const job = pending.get(reply?.id);
    if (!job || job.sender !== event.sender || job.frame !== event.senderFrame) return;
    if (job.sender.isDestroyed() || job.sender.isCrashed() || job.sender.mainFrame !== job.frame ||
        epoch(job.window) !== job.epoch) return job.fail('expired');
    if (reply.ok !== true || !validResult(job.method, job.args, reply.value)) return job.fail('invalid-reply');
    job.finish(reply.value);
  });

  function request(window, method, args = [], signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted || !validRequest(method, args) || window.isDestroyed()) throw new Error('Invalid desktop request');
      const sender = window.webContents;
      const frame = sender.mainFrame;
      if (!frame || sender.isDestroyed() || sender.isCrashed()) throw new Error('Renderer unavailable');
      const id = ++sequence;
      const abort = () => fail('cancelled');
      const timer = setTimeout(() => fail('timeout'), timeoutMs);
      function cleanup() {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        pending.delete(id);
      }
      function fail(code) {
        cleanup();
        reject(Object.assign(new Error('Desktop request failed: ' + code), { code }));
      }
      pending.set(id, { window, sender, frame, epoch: epoch(window), method, args, fail,
        finish(value) { cleanup(); resolve(value); } });
      signal?.addEventListener('abort', abort, { once: true });
      try { frame.send(REQUEST, { id, method, args }); }
      catch { fail('send-failed'); }
    });
  }

  function invalidate(window) {
    for (const job of pending.values()) if (job.window === window) job.fail('expired');
  }
  return { request, invalidate };
}

module.exports = { bindDesktop, createDesktopIPC };
