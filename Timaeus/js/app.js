/* Timaeus - application controller.
 * Wires the block lexer, Fenwick virtualizer and Typora-grade WYSIWYG editor.
 * The document model is a list of blocks over an immutable original text:
 * untouched blocks index the original, edited blocks carry their own raw
 * source, so edits are O(block) and 10MB+ documents stay instant. */
(function (global) {
  'use strict';
  var MF = global.MF;
  var PF = global.PF;
  function byId(id) { return document.getElementById(id); }

  var DEFAULTS = {
    fontSize: 16, lineWidth: 860, clickMode: 'single',
    recovery: false, autoSave: false, focusMode: false, typewriter: false, showToolbar: true,
    tables: true, tasks: true, strike: true, autolink: true,
    mark: true, footnotes: true, math: true, frontmatter: true, html: true, sanitize: true,
    theme: 'light'
  };
  var EXTENSION_PRESETS = {
    extCM: { tables: false, tasks: false, strike: false, autolink: false, mark: false, footnotes: false, math: false, frontmatter: false, html: true },
    extGFM: { tables: true, tasks: true, strike: true, autolink: true, mark: false, footnotes: true, math: false, frontmatter: false, html: true },
    extAll: { tables: true, tasks: true, strike: true, autolink: true, mark: true, footnotes: true, math: true, frontmatter: true, html: true }
  };
  var THEME_NAMES = { light: '浅色', dark: '深色', sepia: '护眼', paper: '学术纸面', terminal: '终端', newsprint: '报纸', pastel: '柔彩', nord: '冷灰', ink: '高对比' };
  var BT = String.fromCharCode(96); var FENCE = BT + BT + BT;


  function App() {
    this.doc = new MF.DocumentModel();
    this.filePath = null;
    this.fileName = '未命名.md';
    this.fileMtime = null;
    this.baseUrl = '';
    this._imageBases = new Set();
    this.folderData = null;
    this.sidebarTab = 'outline';
    this.dirty = false;
    this._savedRevision = 0;
    this._docId = 0;
    this._openToken = 0;
    this._countsToken = 0;
    this._folderRequest = 0;
    this._recentRequest = 0;
    this._mermaidSeq = 0;
    this._savePromise = null;
    this._activeSave = null;
    this._saveQueue = [];
    this._autoSaveT = null;
    this._autoSavePending = false;
    this._transitioning = false;
    this._modalResolve = null;
    this.mode = 'live';
    this.settings = Object.assign({}, DEFAULTS);
    this.finder = null;
    this._nativePrompt = global.prompt;
    this.outline = [];
    this._outlineBtnById = null;
    this._activeOutlineBtn = null;
    this.outlineQuery = '';
    this.filesQuery = '';
    this.helpCat = 'all';
    this.helpQuery = '';
    this.formatContext = {};
    this.openMenu = null;
    this._ctxTable = null;
    this._lastOpenMs = 0;
    this.dom = {};
    this.virt = null;
    this.editor = null;
  }

  // Existing editor and renderer callers share the live document arrays.
  var documentFields = {
    li: 'li', blocks: 'blocks', idIndex: 'idIndex', refs: 'refs', _sourceLines: 'sourceLines',
    undoStack: 'undoStack', redoStack: 'redoStack', _revision: 'revision', _changeSeq: 'changeSeq',
    _charCount: 'charCount', _wordCount: 'wordCount', _countsReady: 'countsReady'
  };
  Object.keys(documentFields).forEach(function (key) {
    var field = documentFields[key];
    Object.defineProperty(App.prototype, key, {
      get: function () { return this.doc[field]; }
    });
  });

  Object.defineProperty(App.prototype, 'originalText', {
    get: function () { return this.doc && this.doc.li ? this.doc.li.text : ''; }
  });

  App.prototype.init = function () {
    var self = this, d = this.dom;
    d.toolbar = byId('toolbar');
    d.scroller = byId('scroller'); d.content = byId('write'); d.welcome = byId('welcome');
    d.loading = byId('loading'); d.loadText = byId('load-text'); d.loadBar = byId('load-bar');
    d.outline = byId('outline'); d.outlineList = byId('outline-list'); d.outlineFilter = byId('outline-filter');
    d.paneOutline = byId('pane-outline'); d.paneFiles = byId('pane-files');
    d.tabOutline = byId('tab-btn-outline'); d.tabFiles = byId('tab-btn-files');
    d.folderName = byId('folder-name'); d.filesFilter = byId('files-filter'); d.filesList = byId('files-list');
    d.findbar = byId('findbar'); d.findInput = byId('find-input'); d.findCount = byId('find-count');
    d.replaceRow = byId('replace-row'); d.replaceInput = byId('replace-input');
    d.btnFindExpand = byId('btn-find-expand'); d.btnFindCase = byId('btn-find-case');
    d.btnFindWord = byId('btn-find-word'); d.btnFindRegex = byId('btn-find-regex');
    d.btnReplaceOne = byId('btn-replace-one'); d.btnReplaceAll = byId('btn-replace-all');
    d.settings = byId('settings'); d.toast = byId('toast');
    d.floatBar = byId('float-bar'); d.ctxMenu = byId('ctx-menu'); d.statsPopover = byId('stats-popover');
    d.ctxTableSection = byId('ctx-table-section'); d.ctxBlockSection = byId('ctx-block-section'); d.ctxTblDim = byId('ctx-tbl-dim');
    d.helpModal = byId('help-modal'); d.helpFilter = byId('help-filter'); d.helpBody = byId('help-body');
    d.stFile = byId('st-file'); d.stPath = byId('st-path'); d.stMode = byId('st-mode');
    d.stBlocks = byId('st-blocks'); d.stChars = byId('st-chars'); d.stWords = byId('st-words');
    d.stRead = byId('st-read'); d.stScroll = byId('st-scroll'); d.dirtyDot = byId('dirty-dot');
    d.btnSource = byId('btn-source'); d.recentWrap = byId('recent-wrap'); d.recentList = byId('recent-list');
    d.btnUndo = byId('btn-undo'); d.btnRedo = byId('btn-redo'); d.btnFind = byId('btn-find'); d.btnReplace = byId('btn-replace');
    d.btnOutline = byId('btn-outline'); d.btnTheme = byId('btn-theme'); d.btnSettings = byId('btn-settings');
    d.btnSave = byId('btn-save');
    d.findPrev = d.findbar.querySelector('[data-act="findPrev"]');
    d.findNext = d.findbar.querySelector('[data-act="findNext"]');

    this.content = d.content;
    this.loadSettings();
    this.doc.setSyntax(this.settings);
    this.applySettings();
    this.applyTheme(this.settings.theme);

    this.virt = new MF.Virtualizer({
      scroller: d.scroller, content: d.content,
      estimate: function (b, k) { return self.estimate(b, k); },
      create: function (b, i, el) { self.createBlock(b, i, el); },
      onRange: function (first) { self.updateScrollStatus(); self.updateOutlineActive(first); },
      hasDocSelection: function () { return self.editor && self.editor.hasDocSelection(); },
      onRender: function (first, last) {
        if (self.finder && self.finder.isOpen()) self.finder.paintHighlights();
        if (self.editor) {
          self.editor.syncSelectionAfterRender(first, last);
          self.editor.scheduleFloatingTableTools();
        }
      },
      overscanTop: 8, overscanBottom: 12
    });
    this.editor = new MF.Editor({
      doc: {
        getDocId: function () { return self._docId; },
        getRevision: function () { return self.doc.revision; },
        getChangeSeq: function () { return self.doc.changeSeq; },
        getLi: function () { return self.doc.li; },
        getPartitionEpoch: function () { return self.doc.partitionEpoch; },
        blockCount: function () { return self.doc.blockCount(); },
        getBlock: function (idx) { return self.doc.getBlock(idx); },
        getBlockText: function (blockOrIdx) {
          var block = typeof blockOrIdx === 'number' ? self.doc.getBlock(blockOrIdx) : blockOrIdx;
          return MF.blockText(self.doc.li, block);
        },
        indexOfId: function (id) { return self.doc.indexOfId(id); },
        applyEdit: function (idx, newRaw) { return self.applyEdit(idx, newRaw); },
        splitBlockIntoTwo: function (idx, leftMd, rightMd, splitOpts) { return self.splitBlockIntoTwo(idx, leftMd, rightMd, splitOpts); },
        appendEmptyParagraphAfter: function (idx, ephemeral) { return self.appendEmptyParagraphAfter(idx, ephemeral); },
        insertEmptyParagraphBefore: function (idx) { return self.insertEmptyParagraphBefore(idx); },
        convertBlockToEmptyParagraph: function (idx) { return self.convertBlockToEmptyParagraph(idx); },
        removeEmptyBlockAt: function (idx) { return self.removeEmptyBlockAt(idx); },
        mergeBlocks: function (firstIdx, lastIdx, mergedRaw) { return self.mergeBlocks(firstIdx, lastIdx, mergedRaw); },
        canUndo: function () { return self.doc.canUndo(); },
        canRedo: function () { return self.doc.canRedo(); },
        undo: function () { return self.undo(); },
        redo: function () { return self.redo(); }
      },
      viewport: {
        getScroller: function () { return d.scroller; },
        scrollBy: function (deltaY) { return self.virt.scrollBy(deltaY); },
        getScrollTop: function () { return self.virt.getScrollTop(); },
        getContent: function () { return d.content; },
        getMountedElement: function (idx) { return self.virt.getMountedElement(idx); },
        forEachMounted: function (fn) { self.virt.forEachMounted(fn); },
        invalidate: function (idx) { self.virt.invalidate(idx); },
        invalidateAll: function () { self.virt.invalidateAll(); },
        scrollToIndex: function (idx, align) { return self.virt.scrollToIndex(idx, align); },
        render: function (force, skipReanchor) { self.virt.render(force, skipReanchor); },
        isRendering: function () { return self.virt.isRendering(); },
        scrollToAnchor: function (href) { return self.scrollToAnchor(href); },
        renderMermaid: function (el, block, idx) { self.renderMermaid(el, block, idx); },
        nextMermaidId: function () { return ++self._mermaidSeq; }
      },
      ui: {
        getMode: function () { return self.mode; },
        getRenderOpts: function () { return self.renderOpts(); },
        getSettings: function () { return self.settings; },
        getBaseUrl: function () { return self.baseUrl; },
        isDocumentOpen: function () { return d.welcome.classList.contains('hidden'); },
        isModalOpen: function () { return !!self._modalResolve; },
        isMenuOpen: function () { return !!self.openMenu; },
        toast: function (msg, type) { self.toast(msg, type); },
        promptInput: function (opts) { return self.promptInput(opts); },
        updateChrome: function () { self.updateChrome(); },
        updateTitle: function () { self.updateTitle(); },
        updateFormatButtons: function (formats) { self.updateFormatButtons(formats); },
        updateFloatingBar: function (sel, view) { self.updateFloatingBar(sel, view); },
        hideFloatingBar: function () { self.hideFloatingBar(); }
      },
      window: {
        saveImage: async function (path, data, ext) {
          var id = self._docId, saved = await PF.saveImage(path, data, ext);
          if (id === self._docId && saved && saved.assetBase) self._imageBases.add(saved.assetBase);
          return saved;
        },
        getFilePath: function () { return self.filePath; },
        isCurrentEditor: function (editor) { return self.editor === editor; },
        onDirtyChange: function () { self.syncDirty(); self.updateTitle(); },
        scheduleAutoSave: function () { self.scheduleAutoSave(); },
        resumeAutoSave: function () { self._resumeAutoSave(); }
      }
    });
    this.finder = new MF.FindReplace({
      doc: {
        getDocId: function () { return self._docId; },
        getRevision: function () { return self.doc.revision; },
        getPartitionEpoch: function () { return self.doc.partitionEpoch; },
        blockCount: function () { return self.doc.blockCount(); },
        getBlock: function (idx) { return self.doc.getBlock(idx); },
        getBlockText: function (blockOrIdx) {
          var block = typeof blockOrIdx === 'number' ? self.doc.getBlock(blockOrIdx) : blockOrIdx;
          return MF.blockText(self.doc.li, block);
        },
        getBlockCharLen: function (block) { return MF.blockCharLen(self.doc.li, block); },
        indexOfId: function (id) { return self.doc.indexOfId(id); },
        applyEdit: function (idx, newRaw) { return self.applyEdit(idx, newRaw); },
        applyBatchReplace: function (replaceBlock) { return self.applyBatchReplace(replaceBlock); }
      },
      viewport: {
        getScroller: function () { return d.scroller; },
        scrollBy: function (deltaY) { return self.virt.scrollBy(deltaY); },
        getScrollTop: function () { return self.virt.getScrollTop(); },
        getVisibleRange: function () { return self.virt.visibleRange(); },
        scrollToIndex: function (idx, align) { return self.virt.scrollToIndex(idx, align); },
        invalidate: function (idx) { self.virt.invalidate(idx); },
        render: function (force, skipReanchor) { self.virt.render(force, skipReanchor); },
        forEachMounted: function (fn) { self.virt.forEachMounted(fn); }
      },
      editor: {
        isEditing: function () { return self.editor.isEditing(); },
        getEditingIndex: function () { return self.editor.isEditing() ? self.editor.editing : -1; },
        commit: function () { return self.commitActiveEdit(); },
        setLastIndex: function (idx) { self.editor.lastIndex = idx; },
        focusActive: function () {
          var el = self.virt.getMountedElement(self.editor.editing);
          var target = el && (el.querySelector('.mf-code-area') || el.querySelector('.mf-math-area') ||
            el.querySelector('.mf-src') || el.querySelector('.mf-view'));
          if (target) target.focus({ preventScroll: true });
        }
      },
      ui: {
        dom: {
          findbar: d.findbar, findInput: d.findInput, replaceRow: d.replaceRow, replaceInput: d.replaceInput,
          findCount: d.findCount, findPrev: d.findPrev, findNext: d.findNext, btnFindCase: d.btnFindCase,
          btnFindWord: d.btnFindWord, btnFindRegex: d.btnFindRegex, btnFindExpand: d.btnFindExpand,
          btnReplace: d.btnReplace, btnReplaceOne: d.btnReplaceOne, btnReplaceAll: d.btnReplaceAll
        },
        getMode: function () { return self.mode; },
        prepareOpen: function () { self.closeMenus(); self.closeSettings(); },
        updateChrome: function () { self.updateChrome(); },
        toast: function (msg, type) { self.toast(msg, type); }
      }
    });

    this.bindDialog(); this.bindHelp(); this.bindToolbar(); this.bindMenus(); this.bindContextMenu();
    this.bindKeys(); this.bindDrop(); this.bindFind(); this.bindSidebar(); this.bindZoom();
    this.bindSettings(); this.bindPlatform();

    d.scroller.addEventListener('scroll', function () {
      self.updateScrollStatus();
      if (d.floatBar && !d.floatBar.classList.contains('hidden')) d.floatBar.classList.add('hidden');
      if (self.editor) self.editor.scheduleFloatingTableTools();
      self.saveScrollPosition();
    }, { passive: true });

    d.recentList.addEventListener('click', function (e) {
      var newWinBtn = e.target.closest('[data-recent-newwin]');
      if (newWinBtn) {
        e.stopPropagation();
        self.newWindow(newWinBtn.getAttribute('data-recent-newwin'));
        return;
      }
      var li = e.target.closest('li[data-path]');
      if (!li) return;
      var p = li.getAttribute('data-path');
      if (e.ctrlKey || e.metaKey || e.shiftKey) self.newWindow(p);
      else self.openPath(p);
    });
    d.recentList.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return;
      var li = e.target.closest('li[data-path]');
      if (li) { e.preventDefault(); self.newWindow(li.getAttribute('data-path')); }
    });
    if (d.stPath) {
      d.stPath.addEventListener('click', function () { if (self.filePath) self.revealInFolder(); });
    }

    this.buildThemeMenu();
    this.syncSettingsUI();
    this.loadTyporaThemes();
    this.refreshRecent();
    this.updateStatus();
    this.updateTitle();
    global.__app = this;
    this.initRecovery?.();
  };

  /* ---------------- rendering ---------------- */
  App.prototype.renderOpts = function () {
    return { baseUrl: this.baseUrl, imageBases: this._imageBases, refs: this.refs, katex: this.settings.math && !!global.katex, sanitize: this.settings.sanitize !== false, tables: this.settings.tables !== false, tasks: this.settings.tasks !== false, strike: this.settings.strike !== false, autolink: this.settings.autolink !== false, mark: this.settings.mark !== false, footnotes: this.settings.footnotes !== false, math: this.settings.math !== false, frontmatter: this.settings.frontmatter !== false, html: this.settings.html !== false };
  };

  App.prototype.createBlock = function (b, i, el) {
    el.classList.toggle('mf-empty-block', !!b.empty);
    el.classList.toggle('mf-src-data-row', this.mode === 'source' && b.type === 'refdef' && b.isDataImg);
    if (this.mode === 'source') {
      if (b.empty && !b.raw && this.blocks.length > 1) { el.innerHTML = ''; return; }
      var srcText = b.empty ? '' : MF.blockText(this.li, b).replace(/\r?\n$/, '');
      var srcLines = srcText.split('\n');
      el.innerHTML =
        '<div class="mf-src-row">' +
          '<div class="mf-src-gutter" aria-hidden="true">' + this._sourceGutter(i, srcLines.length) + '</div>' +
          '<pre class="mf-source cm-s-typora-default">' + (MF.highlightSource(srcText) || '\n') + '</pre>' +
        '</div>';
      return;
    }
    if (b.type === 'blank') { el.innerHTML = ''; return; }
    var html = b.empty ? '<p class="mf-p"><br></p>' : MF.renderBlock(this.li, b, this.renderOpts(), 0);
    el.innerHTML = '<div class="mf-view">' + html + '</div>';
    if (b.type === 'code' && b.lang === 'mermaid') this.renderMermaid(el, b, i);
  };

  App.prototype.renderMermaid = function (el, b, i) {
    var self = this;
    var box = el.querySelector('.mf-mermaid'); if (!box || !global.mermaid) return;
    var lines = MF.blockLinesT(this.li, b);
    var end = lines.length; if (b.closed && end > 1) end--;
    var body = lines.slice(1, end).join('\n');
    var renderId = 'mmd-' + b.id + '-' + (++this._mermaidSeq);
    Promise.resolve().then(function () { return global.mermaid.render(renderId, body); }).then(function (r) {
      if (self.virt.getMountedElement(i) !== el || !self.blocks[i] || self.blocks[i].id !== b.id) return;
      box.innerHTML = r.svg; self.virt.invalidate(i);
    }).catch(function () {
      if (self.virt.getMountedElement(i) !== el || !self.blocks[i] || self.blocks[i].id !== b.id) return;
      if (!box.querySelector('.mf-diagram-error')) {
        var note = document.createElement('div'); note.className = 'mf-diagram-error';
        note.textContent = '图表暂时无法渲染，请点击检查 Mermaid 源码。'; box.appendChild(note);
      }
      self.virt.invalidate(i);
    });
  };

  App.prototype.estimate = function (b) {
    if (b.type === 'blank') {
      if (this.mode === 'source') {
        var blankLines = Math.max(1, (b.end || 1) - (b.start || 0));
        return blankLines * (this.settings.fontSize * 0.9 * 1.65) + 4;
      }
      return 0;
    }
    if (b.empty) return (this.mode === 'source' && this.blocks.length > 1) ? 0 : (this.settings.fontSize * 1.75 + 16);
    var fs = this.settings.fontSize, lh = fs * 1.75;
    var cpl = Math.max(20, Math.floor(Math.max(200, this.settings.lineWidth) / (fs * 0.52)));
    var len = MF.blockCharLen(this.li, b);
    var lines = Math.max(1, Math.ceil(len / cpl));
    if (this.mode === 'source') {
      var rawLines = Math.max(lines, (b.end || 1) - (b.start || 0));
      var sourceHeight = rawLines * (fs * 0.9 * 1.65) + 4;
      return b.type === 'refdef' && b.isDataImg ? Math.min(116, sourceHeight) : sourceHeight;
    }
    switch (b.type) {
      case 'refdef': return b.isDataImg ? 44 : 30;
      case 'paragraph':
        if (len > 4000 && /data:image\//i.test(MF.blockText(this.li, b))) return 280;
        return lines * lh + fs;
      case 'heading': {
        var lvl = b.level || 1;
        var hScale = lvl === 1 ? 4.8 : lvl === 2 ? 3.8 : lvl === 3 ? 3.0 : 2.5;
        return fs * hScale;
      }
      case 'hr': return fs * 2.9;
      case 'code': { var n = b.raw ? b.raw.split('\n').length : lines; return Math.max(48, n * (fs * 0.87 * 1.62) + 52); }
      case 'table': return lines * lh + 42;
      case 'math': return lines * lh + 32;
      case 'list': {
        var lLines = Math.max(lines, b.raw ? b.raw.split('\n').length : ((b.end || 1) - (b.start || 0)));
        return lLines * lh + 20;
      }
      case 'quote': {
        var qLines = Math.max(lines, b.raw ? b.raw.split('\n').length : ((b.end || 1) - (b.start || 0)));
        return qLines * lh + 28;
      }
      default: return lines * lh + fs;
    }
  };


  App.prototype.action = function (act, opts) {
    switch (act) {
      case 'open': return this.openFileDialog();
      case 'openInNewWindow': return this.openFileDialog({ alwaysNewWindow: true });
      case 'newWindow': return this.newWindow();
      case 'closeWindow': return this.closeWindow();
      case 'openFolder': return this.openFolderDialog();
      case 'save': return this.save();
      case 'saveAs': return this.saveAs();
      case 'undo': return this.undo();
      case 'redo': return this.redo();
      case 'find': return this.openFind(false);
      case 'replace': return this.openFind(true);
      case 'toggleReplaceRow': return this.toggleReplaceRow();
      case 'toggleFindCase': return this.toggleFindCase();
      case 'toggleFindWord': return this.toggleFindWord();
      case 'toggleFindRegex': return this.toggleFindRegex();
      case 'replaceOne': return this.replaceOne();
      case 'replaceAll': return this.replaceAll();
      case 'findNext': return this.findNext();
      case 'findPrev': return this.findPrev();
      case 'findClose': return this.closeFind();
      case 'outline': case 'toggleOutline': return this.toggleOutline();
      case 'outlineTab': return this.showSidebarTab('outline');
      case 'filesTab': return this.showSidebarTab('files');
      case 'source': case 'toggleSource': return this.toggleSource();
      case 'toggleFocus': return this.toggleFocusMode();
      case 'toggleTypewriter': return this.toggleTypewriter();
      case 'toggleToolbar': return this.toggleToolbar();
      case 'toggleStats': return this.toggleStatsPopover();
      case 'theme': return this.toggleTheme(this.dom.btnTheme);
      case 'toggleTheme': return this.toggleTheme();
      case 'settings': return this.toggleSettings();
      case 'settingsClose': return this.closeSettings();
      case 'copyMarkdown': return this.copySelectionAsMarkdown();
      case 'pastePlain': return this.pasteAsPlainText();
      case 'insertLocalImage': return this.insertLocalImage();
      case 'revealInFolder': return this.revealInFolder();
      case 'ctxCut':
      case 'ctxCopy':
        var cut = act === 'ctxCut';
        if (this.editor.activeDocSelectionBounds() && global.getSelection().isCollapsed) return this.editor.copyDocSelectionDirect(cut);
        document.execCommand(cut ? 'cut' : 'copy');
        return true;
      case 'ctxPaste': return this.pasteAsPlainText();
      case 'extCM':
      case 'extGFM':
      case 'extAll': return this.setExtensions(EXTENSION_PRESETS[act]);
      case 'settingsReset': return this.resetSettings();
      case 'export': return this.toggleMenu('export-menu');
      case 'exportHtml': return this.exportHtml();
      case 'exportPdf': return this.exportPdf();
      case 'print': return this.print();
      case 'new': return this.newFile();
      case 'zoomIn': return this.zoomText(1);
      case 'zoomOut': return this.zoomText(-1);
      case 'zoomReset': this.settings.fontSize = 16; this.applySettings(); this.saveSettings(); this.syncSettingsUI(); this.virt.invalidateAll(); return true;
      case 'demo': return this.openDemo(opts);
      case 'largeDemo': return this.openLargeDemo(opts);
      case 'clearRecent': var self = this; return PF.clearRecent().then(function (result) {
        if (result && result.error) { self.toast(result.error, 'error'); return false; }
        self.refreshRecent(); self.toast('已清空最近打开'); return true; });
      case 'reload': return this.replaceDocument(function () { global.location.reload(); return true; });
      case 'about': return this.about();
      case 'aboutLarge': return this.aboutLarge();
      case 'help': case 'shortcuts': return this.toggleHelp();
      case 'helpClose': return this.closeHelp();
      default:
        if (act && act.indexOf('tbl:') === 0) return this.runTableAction(act.slice(4));
        if (MF.Editor && MF.Editor.prototype.FORMAT_ACTION.test(act)) return this.fmt(act);
    }
  };
  App.prototype.dispatch = function (act, opts) {
    var self = this;
    if (this.dom.ctxMenu) this.dom.ctxMenu.classList.add('hidden');
    try {
      return Promise.resolve(this.action(act, opts)).catch(function (err) { self.toast('操作未完成：' + (err && err.message || err), 'error'); return false; });
    } catch (err) { this.toast('操作未完成：' + (err && err.message || err), 'error'); return Promise.resolve(false); }
  };


  App.prototype.keymap = function () {
    var self = this;
    var mod = function (e) { return e.ctrlKey || e.metaKey; };
    var low = function (e) { return (e.key || '').toLowerCase(); };
    var byCode = function (c, shift) { return function (e) { return mod(e) && e.code === c && !!e.shiftKey === !!shift; }; };
    var byKey = function (ch, shift) { return function (e) { return mod(e) && low(e) === ch && !!e.shiftKey === !!shift; }; };
    var fmt = function (n) { return function () { self.dispatch(n); }; };
    var editing = function () { return self.editor.isEditing(); };
    var jump = function (idx) { return function () { if (!self.commitActiveEdit()) return; self.virt.scrollToIndex(typeof idx === 'function' ? idx() : idx); }; };
    return [
      [byKey('f'), function () { self.dispatch('find'); }],
      [byKey('h'), function () { self.dispatch('replace'); }],
      [byKey(','), function () { self.dispatch('settings'); }],
      [function (e) { return e.key === 'F1' || (mod(e) && e.shiftKey && (e.key === '?' || e.key === '/' || e.code === 'Slash')); }, function () { self.toggleHelp(); }],
      [byKey('l', true), function () { self.toggleTheme(); }],
      [byKey('n', true), function () { self.dispatch('newWindow'); }],
      [byKey('n'), function () { self.dispatch('new'); }],
      [byKey('w'), function () { self.dispatch('closeWindow'); }],
      [byKey('s', true), function () { self.dispatch('saveAs'); }],
      [byKey('s'), function () { self.dispatch('save'); }],
      [byKey('o', true), function () { self.dispatch('openFolder'); }],
      [byKey('o'), function () { self.dispatch('open'); }],
      [byKey('f', true), fmt('footnote')],
      [byKey('p'), function () { self.dispatch('print'); }],
      [byKey('k'), fmt('link')],
      [byKey('c', true), function () { self.dispatch('copyMarkdown'); }],
      [function (e) { return mod(e) && e.key === '\\'; }, function () { self.toggleOutline(); }],
      [function (e) { return mod(e) && !e.shiftKey && e.key === '/'; }, function () { self.toggleSource(); }],
      [function (e) { return e.key === 'F8'; }, function () { self.toggleFocusMode(); }],
      [function (e) { return e.key === 'F9'; }, function () { self.toggleTypewriter(); }],
      [function (e) { return mod(e) && !e.shiftKey && low(e) === 'b'; }, fmt('bold')],
      [function (e) { return mod(e) && !e.shiftKey && low(e) === 'i'; }, fmt('italic')],
      [function (e) { return mod(e) && !e.shiftKey && low(e) === 'u'; }, fmt('underline')],
      [function (e) { return mod(e) && !e.altKey && !e.shiftKey && low(e) === 'z' && !editing(); }, function () { self.undo(); }],
      [function (e) { return mod(e) && !e.altKey && ((!e.shiftKey && low(e) === 'y') || (e.shiftKey && low(e) === 'z')) && !editing(); }, function () { self.redo(); }],
      [byCode('KeyT'), fmt('table')],
      [byCode('KeyK', true), fmt('codeblock')],
      [byCode('KeyQ', true), fmt('quote')],
      [byCode('KeyI', true), fmt('image')],
      [byCode('KeyM', true), fmt('mathblock')],
      [byCode('KeyH', true), fmt('mark')],
      [byCode('BracketRight', true), fmt('list')],
      [byCode('BracketLeft', true), fmt('olist')],
      [byCode('Backquote', true), fmt('code')],
      [function (e) { return e.altKey && e.shiftKey && e.code === 'Digit5'; }, fmt('strike')],
      [function (e) { return mod(e) && !e.shiftKey && /^Digit[1-6]$/.test(e.code); }, function (e) { self.dispatch('h' + e.code.slice(5)); }],
      [byCode('Digit1', true), function () { self.showSidebarTab('outline'); }],
      [byCode('Digit2', true), function () { self.showSidebarTab('files'); }],
      [function (e) { return e.key === 'F3'; }, function (e) { if (e.shiftKey) self.findPrev(); else self.findNext(); }],
      [function (e) { return mod(e) && e.code === 'KeyG'; }, function (e) { if (e.shiftKey) self.findPrev(); else self.findNext(); }],
      [function (e) { return mod(e) && e.key === 'Home'; }, jump(0)],
      [function (e) { return mod(e) && e.key === 'End'; }, jump(function () { return self.blocks.length - 1; })],
      [function (e) { return mod(e) && e.code === 'Equal'; }, function () { self.zoomText(1); }],
      [function (e) { return mod(e) && e.code === 'Minus'; }, function () { self.zoomText(-1); }],
      [function (e) { return mod(e) && e.code === 'Digit0'; }, function () { self.action('zoomReset'); }],
      [function (e) { return e.key === 'Escape'; }, function () {
        if (self.openMenu) self.closeMenus(true);
        else if (self.dom.helpModal && !self.dom.helpModal.classList.contains('hidden')) self.closeHelp();
        else if (self.dom.ctxMenu && !self.dom.ctxMenu.classList.contains('hidden')) self.dom.ctxMenu.classList.add('hidden');
        else if (self.dom.statsPopover && !self.dom.statsPopover.classList.contains('hidden')) self.dom.statsPopover.classList.add('hidden');
        else if (!self.dom.findbar.classList.contains('hidden')) self.closeFind();
        else self.closeSettings();
      }, true]
    ];
  };

  App.prototype.bindKeys = function () {
    var self = this, map = this.keymap();
    document.addEventListener('keydown', function (e) {
      if (e.defaultPrevented || self._modalResolve || e.isComposing) return;
      var target = e.target, tag = target && target.tagName;
      var isEditorTextarea = target && target.classList && (target.classList.contains('mf-src') || target.classList.contains('mf-code-area') || target.classList.contains('mf-math-area'));
      var formInput = /^(INPUT|SELECT|TEXTAREA)$/.test(tag) && !isEditorTextarea;
      var settingsOpen = self.isSettingsOpen();
      if (formInput && !settingsOpen) {
        var mod = e.ctrlKey || e.metaKey, key = (e.key || '').toLowerCase();
        if (!(e.key === 'F1' || e.key === 'F3' || e.key === 'Escape' ||
              (mod && (/^(f|h|g|o|s|,)$/.test(key) || (e.shiftKey && key === 'l'))))) return;
      }
      for (var i = 0; i < map.length; i++) {
        if (map[i][0](e)) { if (!map[i][2]) e.preventDefault(); map[i][1](e); return; }
      }
    });
  };

  App.prototype.bindDrop = function () {
    var self = this, depth = 0;
    function hasFiles(e) { return !!(e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0); }
    document.addEventListener('dragenter', function (e) {
      if (!hasFiles(e)) return; e.preventDefault(); depth++; document.body.classList.add('dragging-file');
    });
    document.addEventListener('dragover', function (e) {
      if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    document.addEventListener('dragleave', function (e) { if (hasFiles(e)) { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dragging-file'); } });
    document.addEventListener('drop', async function (e) {
      var files = e.dataTransfer && e.dataTransfer.files; if (!files || !files.length) return;
      e.preventDefault(); depth = 0; document.body.classList.remove('dragging-file');
      var f = files[0];
      if (files.length === 1 && /^image\//i.test(f.type || '') && self.blocks.length) {
        self.editor.pasteImageFile(f);
        return;
      }
      var mdFiles = Array.prototype.filter.call(files, function (item) {
        return /\.(md|markdown|mdown|mkd|mkdn|mdx|txt)$/i.test(item.name || '');
      });
      if (!mdFiles.length) { self.toast('请选择 Markdown、纯文本或图片文件。', 'error'); return; }
      try {
        if (PF.isElectron) {
          var paths = mdFiles.map(function (item) { return PF.pathForFile(item); }).filter(Boolean);
          if (!paths.length) return;
          if (PF.openInWindows) {
            await PF.openInWindows(paths, false);
          } else {
            await self.openPath(paths[0]);
          }
        } else {
          if (mdFiles.length > 1) self.toast('浏览器模式一次打开一个文件，已选择第一个。');
          await self.replaceDocument(async function () { var text = await mdFiles[0].text(); return self.openText(text, mdFiles[0].name, null); });
        }
      } catch (err) { self.toast('打开失败：' + (err && err.message || err), 'error'); }
    });
  };

  App.prototype.resolveLocalPath = function (href) {
    if (!PF.isElectron) return null;
    if (/^[a-zA-Z]:[\\/]/.test(href) || /^\\\\/.test(href)) return href;
    if (!this.baseUrl && !/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
    try {
      var url = new URL(href, this.baseUrl || 'file:///'); if (url.protocol !== 'file:') return null;
      var p = decodeURIComponent(url.pathname.replace(/%(?![0-9a-fA-F]{2})/g, '%25'));
      if (url.host) p = '//' + url.host + p;
      if (/^\/[a-zA-Z]:\//.test(p)) p = p.slice(1);
      return p;
    } catch (e) { return null; }
  };

  App.prototype.bindPlatform = function () {
    var self = this;
    this._unsubs = this._unsubs || [];
    var unsubMenu = PF.onMenu(function (a) {
      if (!a || !a.action) return;
      self.dispatch(a.action, a.inNewWindow ? { inCurrentWindow: true } : undefined);
    });
    var unsubOpen = PF.onOpenPath(function (p) { self.openPath(p, { skipFocusOther: true }).catch(function (err) { self.toast('打开失败：' + (err && err.message || err), 'error'); }); });
    if (typeof unsubMenu === 'function') this._unsubs.push(unsubMenu);
    if (typeof unsubOpen === 'function') this._unsubs.push(unsubOpen);
    if (PF.onSettingsUpdated) this._unsubs.push(PF.onSettingsUpdated(function (receipt) { self.syncDesktopSettings(receipt); }));
    global.addEventListener('unload', function () { self.destroy(); });
    global.addEventListener('beforeunload', function (e) { if (!PF.isElectron && self.dirty) { e.preventDefault(); e.returnValue = ''; } });
    this.dom.content.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a.mf-link'); if (!a || (!e.ctrlKey && !e.metaKey)) return;
      var custom = a.getAttribute('data-mf-url');
      var href = custom !== null ? custom : (a.getAttribute('href') || '');
      if (!href) return;
      e.preventDefault();
      if (href.charAt(0) === '#') {
        self.scrollToAnchor(href.slice(1));
        return;
      }
      var local = self.resolveLocalPath(href);
      if (local && /\.(md|markdown|mdown|mkd|mkdn|mdx|txt)$/i.test(local)) {
        if (e.shiftKey && PF.newWindow) self.newWindow(local);
        else self.openPath(local).catch(function (err) { self.toast('打开失败：' + (err && err.message || err), 'error'); });
      } else {
        Promise.resolve(PF.openExternal(href)).then(function (r) { if (r && r.error) self.toast('无法打开链接：' + r.error, 'error'); }).catch(function () { self.toast('无法打开链接。', 'error'); });
      }
    });
  };


  App.prototype.destroy = function () {
    clearTimeout(this._autoSaveT); this._autoSaveT = null;
    clearTimeout(this._scrollSaveT); this._scrollSaveT = null;
    clearTimeout(this._olT); this._olT = null;
    clearTimeout(this._cntT); this._cntT = null;
    clearTimeout(this._toastT); this._toastT = null;
    if (this._unsubs) {
      for (var i = 0; i < this._unsubs.length; i++) { try { this._unsubs[i](); } catch (_) {} }
      this._unsubs.length = 0;
    }
    if (this.virt && this.virt.destroy) this.virt.destroy();
  };

  App._internal = {
    byId: byId,
    DEFAULTS: DEFAULTS,
    THEME_NAMES: THEME_NAMES,
    EXTENSION_PRESETS: EXTENSION_PRESETS,
    BT: BT,
    FENCE: FENCE
  };

  function boot() { var app = new App(); app.init(); return app; }
  App.boot = boot;
  MF.App = App;
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
    require('./document-model.js');
    require('./document-session.js');
    require('./app-document.js');
    require('./app-recovery.js');
    require('./app-chrome.js');
  }
})(typeof window !== 'undefined' ? window : globalThis);
