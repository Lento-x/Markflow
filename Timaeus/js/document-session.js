// Version checks shared by open, save and the multi-window quit handshake.
(function (global) {
  'use strict';

  function hasDraft(app) {
    var editor = app.editor;
    return !!(editor && (editor.composing || (editor.hasUncommittedChanges ? editor.hasUncommittedChanges() : editor.changed)));
  }

  // Saving may legitimately change a path without changing the source.
  // A write receipt, in contrast, must still belong to the original target.
  function sameTarget(app, snapshot) {
    return app._docId === snapshot.docId && app.filePath === snapshot.path;
  }

  function sourceVersion(app) {
    return { docId: app._docId, revision: app.doc.revision, changeSeq: app.doc.changeSeq };
  }

  function isSourceCurrent(app, source) {
    // Undo can revisit a revision. changeSeq still records intervening edits.
    // The baseline has no draft, so any pending draft or composition is newer.
    return app._docId === source.docId && app.doc.revision === source.revision &&
      app.doc.changeSeq === source.changeSeq &&
      !hasDraft(app);
  }

  function closeVersion(app) {
    return Object.assign(sourceVersion(app), { openToken: app._openToken, path: app.filePath, dirty: app.dirty });
  }

  function canClose(app, version, saved) {
    return !!version && isSourceCurrent(app, version) && app._openToken === version.openToken &&
      (saved ? !app.dirty : sameTarget(app, version) && app.dirty === version.dirty);
  }

  global.MF.DocumentSession = Object.freeze({ hasDraft, sameTarget, sourceVersion, isSourceCurrent, closeVersion, canClose });
})(typeof window !== 'undefined' ? window : globalThis);
