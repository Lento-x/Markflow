'use strict';

function createQuitCoordinator({ listWindows, epoch, focus, authorize, validate, release, finish, timeoutMs = 300000 }) {
  const closing = new Set();
  let active = null;
  let nextId = 0;
  let finalizing = false;

  function cancel() {
    const request = active;
    if (!request || finalizing) return;
    active = null;
    clearTimeout(request.timer);
    request.controller.abort();
    for (const [w, entry] of request.started) release(w, request.id, entry.epoch);
  }

  function current(request) {
    if (active !== request) return false;
    const live = listWindows();
    return live.length === request.cohort.size &&
      live.every(w => request.cohort.get(w)?.epoch === epoch(w));
  }

  async function collect(request) {
    const { id, cohort, controller } = request;
    const aborted = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(null), { once: true }));
    try {
      for (const [w, entry] of cohort) {
        if (!current(request)) return;
        request.started.set(w, entry);
        entry.permit = await Promise.race([authorize(w, id, entry.epoch, controller.signal), aborted]);
        if (!entry.permit) return;
      }
      if (!current(request)) return;
      const valid = await Promise.race([
        Promise.all(Array.from(cohort, ([w, entry]) => validate(w, id, entry.epoch, entry.permit))),
        aborted
      ]);
      if (!valid?.every(Boolean) || !current(request)) return;
      finalizing = true;
      active = null;
      clearTimeout(request.timer);
      finish(Array.from(cohort.keys()));
    } catch (_) {
      // Failed execution or validation leaves the original windows open.
    } finally {
      if (active === request) cancel();
    }
  }

  return {
    cancel,
    isFinalizing: () => finalizing,
    isLocked: w => !!active?.started.get(w)?.permit,
    start() {
      if (active || finalizing) return;
      if (closing.size) { focus(closing.values().next().value); return; }
      const cohort = new Map(listWindows().map(w => [w, { epoch: epoch(w), permit: null }]));
      const request = { id: ++nextId, cohort, started: new Map(), controller: new AbortController() };
      active = request;
      request.timer = setTimeout(cancel, timeoutMs);
      void collect(request);
    },
    async closeWindow(w, close) {
      if (active || closing.has(w)) { focus(w); return; }
      closing.add(w);
      try { await close(); } finally { closing.delete(w); }
    }
  };
}

// Runs in the page. Keep the existing confirmWindowClose outcomes and bind them
// to the document version that was presented to the user.
async function quitInRenderer(operation, id) {
  const key = '__markflowQuitRequest';
  const releasedKey = '__markflowReleasedQuitRequest';
  const inputEvents = ['keydown', 'beforeinput', 'paste', 'cut', 'drop'];
  const a = window.__app;
  let request = window[key];
  const pendingDraft = () => !!(a.editor?.composing ||
    (a.editor?.hasUncommittedChanges ? a.editor.hasUncommittedChanges() : a.editor?.changed));
  const busy = () => a._transitioning || a._modalResolve ||
    a.dom?.loading?.classList.contains('hidden') === false;
  const snapshot = () => ({
    docId: a._docId, revision: a.doc.revision, changeSeq: a.doc.changeSeq,
    openToken: a._openToken, path: a.filePath, dirty: a.dirty
  });
  function sameVersion(version, saved = false) {
    if (a !== window.__app || pendingDraft()) return false;
    const observed = snapshot();
    return Object.entries(version).every(([field, value]) =>
      (saved && (field === 'path' || field === 'dirty')) || observed[field] === value);
  }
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

module.exports = { createQuitCoordinator, quitInRenderer };
