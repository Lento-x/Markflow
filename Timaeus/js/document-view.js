// Public compatibility fields for the application shell. Only plain block
// records, nested list/table data, reference definitions and arrays use the
// lazy view. Stateful indexes and history expose explicit queries instead.
(function (global) {
  'use strict';
  const MF = global.MF;
  const views = new WeakMap();

  function deny() { throw new TypeError('Document view is read-only'); }
  const readOnly = {
    set: deny, deleteProperty: deny, defineProperty: deny,
    setPrototypeOf: deny, preventExtensions: deny,
    get(target, key, receiver) {
      return view(Reflect.get(target, key, receiver));
    },
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (descriptor && 'value' in descriptor) descriptor.value = view(descriptor.value);
      return descriptor;
    }
  };

  function view(value) {
    if (!value || typeof value !== 'object') return value;
    let result = views.get(value);
    if (!result) {
      result = new Proxy(value, readOnly);
      views.set(value, result);
    }
    return result;
  }

  function lines(index) {
    return {
      text: index.text, count: index.count,
      lineStart: i => index.lineStart(i), lineEnd: i => index.lineEnd(i),
      get: i => index.get(i), sliceLines: (a, b) => index.sliceLines(a, b)
    };
  }

  function positions(index) {
    return {
      get size() { return index.size; },
      get: id => index.get(id), has: id => index.has(id)
    };
  }

  function sourceLines(index) {
    return {
      get total() { return index.total; },
      get size() { return index.size; },
      get: i => index.get(i), prefix: i => index.prefix(i), indexAt: offset => index.indexAt(offset)
    };
  }

  function history(stack) {
    return { get length() { return stack.length; } };
  }

  function expose(name, field, make) {
    const cache = new WeakMap();
    Object.defineProperty(MF.App.prototype, name, {
      get() {
        const value = this.doc[field];
        if (!make || !value) return view(value);
        if (!cache.has(value)) cache.set(value, Object.freeze(make(value)));
        return cache.get(value);
      }
    });
  }

  expose('blocks', 'blocks');
  expose('refs', 'refs');
  expose('li', 'li', lines);
  expose('idIndex', 'idIndex', positions);
  expose('_sourceLines', 'sourceLines', sourceLines);
  expose('undoStack', 'undoStack', history);
  expose('redoStack', 'redoStack', history);
  MF.readDocumentData = view;
})(typeof window !== 'undefined' ? window : globalThis);
