// Only this renderer adapter knows how desktop requests map to the active app.
(function (window) {
  'use strict';
  const session = window.MF.DocumentSession;

  async function open(path) {
    const app = window.__app;
    if (!app || typeof app.openPath !== 'function') return null;
    try {
      if (!await app.openPath(path, { skipFocusOther: true })) return false;
      return { path: app.filePath, name: app.fileName, dirty: !!(app.dirty || session.hasDraft(app)) };
    } catch (err) {
      app.toast('打开失败：' + (err && err.message || err), 'error');
      return false;
    }
  }

  function pending() {
    const app = window.__app;
    return typeof app?.dirty === 'boolean' ? !!(app.dirty || session.hasDraft(app) || app.hasPendingSettings?.()) : null;
  }

  function confirm(options) {
    return window.__app?.confirmWindowClose?.(options) ?? 'fallback';
  }

  async function save() {
    const app = window.__app;
    return await app?.save?.() === true && app === window.__app && app.dirty === false && !session.hasDraft(app);
  }

  async function quitInRenderer(operation, id) {
    const key = '__markflowQuitRequest';
    const releasedKey = '__markflowReleasedQuitRequest';
    const inputEvents = ['keydown', 'beforeinput', 'paste', 'cut', 'drop'];
    const a = window.__app;
    let request = window[key];
    const pendingDraft = () => session.hasDraft(a);
    const busy = () => a._transitioning || a._modalResolve ||
      a.dom?.loading?.classList.contains('hidden') === false;
    const snapshot = () => session.closeVersion(a);
    const sameVersion = (version, saved) => a === window.__app && session.canClose(a, version, saved);
    const current = () => window[key] === request && a === window.__app;
    const pauseAutoSave = () => {
      request.resumeAutoSave ||= !!(a._autoSaveT || a._autoSavePending);
      clearTimeout(a._autoSaveT);
      a._autoSaveT = null;
      a._autoSavePending = false;
    };
    function freeze(version, decision) {
      if (!current() || busy() || a._savePromise || !sameVersion(version, decision === 'saved') ||
          (decision === 'saved' && a.dirty)) return 'cancel';
      pauseAutoSave();
      request.version = snapshot();
      request.body = document.body;
      request.wasInert = request.body.inert;
      request.blockInput = event => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      for (const event of inputEvents) window.addEventListener(event, request.blockInput, true);
      request.body.inert = true;
      return decision;
    }

    if (operation === 'release') {
      window[releasedKey] = Math.max(window[releasedKey] || 0, id);
      if (request?.id !== id) return;
      delete window[key];
      if (request.body) {
        request.body.inert = request.wasInert;
        for (const event of inputEvents) window.removeEventListener(event, request.blockInput, true);
      }
      const owner = request.app;
      if (request.modal && owner._modalResolve === request.modal) owner.closeDialog('cancel');
      if (request.resumeAutoSave && owner === a && a.dirty) a.scheduleAutoSave?.();
      return;
    }
    if (operation === 'missing') return !a;
    if (operation === 'prepare') {
      if (id <= (window[releasedKey] || 0)) return 'cancel';
      if (!a) return 'missing';
      if (request || !a.doc || typeof a.dirty !== 'boolean' ||
          !Number.isSafeInteger(a._docId) || !Number.isSafeInteger(a.doc.revision) ||
          !Number.isSafeInteger(a.doc.changeSeq)) return 'cancel';
      request = { id, app: a, modal: null, resumeAutoSave: false };
      window[key] = request;
      while (current() && a._savePromise) await a._savePromise;
      if (!current() || busy() || a.editor?.composing) return 'cancel';
      if (pendingDraft() && !a.commitActiveEdit?.()) return 'cancel';
      if (pendingDraft()) return 'cancel';
      const version = snapshot();
      if (!a.dirty && !a.hasPendingSettings?.()) return freeze(version, 'clean');
      pauseAutoSave();
      request.baseline = version;
      return typeof a.confirmWindowClose === 'function' ? 'confirm' : 'native';
    }
    if (request?.id !== id || request.app !== a || !current()) return false;
    if (operation === 'confirm') {
      const version = request.baseline;
      if (busy() || a._savePromise || !sameVersion(version)) return 'cancel';
      const confirmation = a.confirmWindowClose({ quitting: true, current,
        onModal: modal => { request.modal = modal; } });
      request.modal = a._modalResolve;
      const decision = await confirmation;
      request.modal = null;
      if (decision === 'discard' || decision === 'saved') return freeze(version, decision);
      return decision === 'fallback' ? 'native' : 'cancel';
    }
    if (operation === 'validate') {
      return !!request.version && request.body === document.body && request.body.inert &&
        !busy() && !a._savePromise && sameVersion(request.version);
    }
    if (busy() || a._savePromise || !sameVersion(request.baseline)) return 'cancel';
    if (operation === 'discard') return freeze(request.baseline, 'discard');
    if (operation === 'save' && await a.save?.()) return freeze(request.baseline, 'saved');
    return 'cancel';
  }

  const operations = Object.freeze({ open, pending, confirm, save, quit: quitInRenderer });
  window.PF?.registerDesktop?.((method, args) => {
    if (!Object.hasOwn(operations, method)) throw new Error('Unknown desktop request');
    return operations[method](...args);
  });
})(window);
