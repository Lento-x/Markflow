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
        Promise.all(Array.from(cohort, ([w, entry]) => validate(w, id, entry.epoch, entry.permit, controller.signal))),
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

module.exports = { createQuitCoordinator };
