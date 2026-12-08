/*!
 * Timaeus - document lifecycle, incremental block operations & history
 */
(function (global) {
  'use strict';

  var MF = global.MF;
  var PF = global.PF;
  var App = MF && MF.App;
  if (!App) return;
  var H = App._internal;
  var BT = H.BT;
  var FENCE = H.FENCE;

  var DEMO_MD = [
    '# Timaeus 演示文档', '',
    '一个 **所见即所得** 的 Markdown 阅读/编辑器，灵感源自 Typora，但 *不会* 因为文件变大而卡顿，也 **没有 2MB 打开上限**。', '',
    '> 点击普通文本即可在原排版中直接编辑，移开光标提交修改。试试点击这一段，或直接输入 `# `、`- [ ] `、`**文字**` 体验实时渲染。', '',
    '## 行内样式', '',
    '支持 **粗体**、*斜体*、***粗斜体***、~~删除线~~、==高亮==、' + BT + '行内代码' + BT + '，以及 [链接](https://example.com) 和自动链接 https://example.com 。', '',
    '## 列表与任务', '',
    '- 第一项', '- 第二项', '  - 嵌套项', '- [ ] 待办事项（点击复选框可切换）', '- [x] 已完成事项', '',
    '1. 有序一', '2. 有序二', '3. 有序三', '',
    '## 代码块', '',
    FENCE + 'js', 'const total = items.reduce((n, x) => n + x.value, 0);', 'function greet(name) { return name.toUpperCase(); }', FENCE, '',
    '## 表格', '',
    '| 功能 | Typora | Timaeus |', '|:-----|:------:|---------:|', '| 所见即所得 | 支持 | 支持 |', '| 1MB 文件 | 卡顿 | 流畅 |', '| 2MB+ 文件 | 禁止打开 | 正常打开 |', '',
    '## 数学公式', '', '$$', 'e^{i\\pi} + 1 = 0', '$$', '', '行内公式 $E = mc^2$ 也支持。', '',
    '## 引用与分隔', '', '> 单层引用', '> > 嵌套引用', '', '---', '',
    '结束。试着打开一个 5MB 甚至 10MB 的文件看看流畅度。', ''
  ].join('\n');


  /* ---------------- document lifecycle ---------------- */
  function newlineCount(li, b) {
    if (b.raw == null) return Math.min(b.end, li.count - 1) - b.start;
    var n = 0;
    for (var i = b.raw.indexOf('\n'); i >= 0; i = b.raw.indexOf('\n', i + 1)) n++;
    return n;
  }

  function dormantSeparator(blocks, idx) {
    var next = blocks[idx + 1];
    return blocks[idx].type === 'blank' && next && next.ephemeral && next.empty && !next.raw;
  }

  App.prototype._sourceGutter = function (idx, count) {
    var start = this._sourceLines.prefix(idx) + 1, numbers = [];
    for (var i = 0; i < count; i++) numbers.push(start + i);
    return numbers.join('\n');
  };

  App.prototype.rebuildIdIndex = function () {
    this.idIndex = new Map();
    for (var i = 0; i < this.blocks.length; i++) {
      this.idIndex.set(this.blocks[i].id, i);
      rememberEmpty(this.blocks[i]);
    }
    this._sourceLines = new MF.HeightMap(0);
    this._sourceLines.rebuild(this.blocks, (b, idx) => dormantSeparator(this.blocks, idx) ? 0 : newlineCount(this.li, b));
  };
  App.prototype.indexOfId = function (id) { var i = this.idIndex.get(id); return i === undefined ? -1 : i; };
  App.prototype.computeBaseUrl = function (p) {
    if (!p || !PF.isElectron) return '';
    var norm = p.replace(/\\/g, '/'); var idx = norm.lastIndexOf('/');
    var dir = idx >= 0 ? norm.slice(0, idx + 1) : '';
    return dir ? 'file:///' + encodeURI(dir.replace(/^\/+/, '')).replace(/#/g, '%23').replace(/\?/g, '%3F') : '';
  };

  App.prototype.saveScrollPosition = function () {
    if (!this.filePath) return;
    var self = this;
    clearTimeout(this._scrollSaveT);
    this._scrollSaveT = setTimeout(function () {
      if (!self.filePath) return;
      try {
        var map = JSON.parse(localStorage.getItem('markflow.scroll') || '{}') || {};
        map[self.filePath] = self.dom.scroller.scrollTop;
        var keys = Object.keys(map);
        if (keys.length > 40) delete map[keys[0]];
        localStorage.setItem('markflow.scroll', JSON.stringify(map));
      } catch (e) {}
    }, 300);
  };

  App.prototype.openDoc = async function (doc) {
    if (!doc) return false;
    if (doc.error) { this.hideLoading(); this.toast('打开失败：' + doc.error, 'error'); return false; }
    if (this.editor && this.editor.isEditing() && !this.editor.commit(false)) return false;
    if (this.editor) this.editor.hideFloatingTableTools();
    if (!this.dom.findbar.classList.contains('hidden')) this.closeFind();
    this.hideFloatingBar();
    var self = this, ticket = ++this._openToken;
    var text = doc.text || '';
    this.showLoading('正在打开 ' + (doc.name || '') + ' …', 0);
    var t0 = performance.now();
    try {
      var res;
      if (text.length > 500000) {
        res = await MF.lexChunked(text, function (p) { if (ticket === self._openToken) self.setLoadProgress(p); }, 20000, function () { return ticket !== self._openToken; });
      } else {
        res = MF.lex(text);
      }
      if (!res || ticket !== this._openToken) return false;
      if (this.editor.isEditing() && !this.editor.commit(false)) return false;
      this.editor.clearDocSelection(false);
      if (!text && res.blocks.length) {
        res.blocks[0].type = 'paragraph'; res.blocks[0].raw = ''; res.blocks[0].empty = true;
      } else if (MF.expandBlankBlocks) {
        res.blocks = MF.expandBlankBlocks(res.li, res.blocks);
      }
      var refs = MF.collectRefDefs(res.li, res.blocks);
      var filePath = doc.path || null;
      var baseUrl = this.computeBaseUrl(filePath);
      this._docId++;
      this._savePromise = null;
      clearTimeout(this._autoSaveT);
      this._autoSaveT = null;
      this._autoSavePending = false;
      this.originalText = text;
      this.li = res.li; this.blocks = res.blocks;
      this.refs = refs;
      this.rebuildIdIndex();
      this.filePath = filePath; this.fileName = doc.name || '未命名.md'; this.fileMtime = doc.mtime == null ? null : doc.mtime;
      this.baseUrl = baseUrl;
      this.dirty = false; this.undoStack = []; this.redoStack = [];
      this._revision = this._savedRevision = this._changeSeq = 0;
      this._countsReady = false;
      if (this.finder) this.finder.onDocumentReset();
      else { this.matches = []; this.matchPos = -1; }
      this.editor.lastIndex = -1;
      this._lastOpenMs = performance.now() - t0;
      this.dom.scroller.scrollTop = 0;
      this.virt.setDocument(this.li, this.blocks, true);
      if (this.filePath) {
        try {
          var scrollMap = JSON.parse(localStorage.getItem('markflow.scroll') || '{}') || {};
          var savedY = Number(scrollMap[this.filePath]);
          if (savedY > 0) {
            this.dom.scroller.scrollTop = savedY;
            this.virt.render(true);
          }
        } catch (e) {}
      }
      this.dom.welcome.classList.add('hidden');
      this.buildOutline();
      this.updateStatus(true);
      this.updateTitle();
      this.refreshRecent();
      this.renderFilesList();
      if (this.filePath) this.loadFolderForPath(this.filePath);
      if (!text) requestAnimationFrame(function () { if (ticket === self._openToken && self.blocks[0]) self.editor.enter(0, { atStart: true }); });
      if (text) this.toast('已打开 ' + this.fileName + ' · ' + this.blocks.length.toLocaleString() + ' 块 · ' + Math.round(this._lastOpenMs) + 'ms');
      return true;
    } catch (err) {
      if (ticket === this._openToken) this.toast('无法解析文档：' + (err && err.message || err), 'error');
      return false;
    } finally {
      if (ticket === this._openToken) this.hideLoading();
    }
  };
  App.prototype.openText = function (text, name, path) { return this.openDoc({ text: text, name: name || '未命名.md', path: path || null, bytes: (text || '').length, mtime: null }); };

  App.prototype.replaceDocument = async function (task) {
    if (this._transitioning) { this.toast('请先完成当前文档操作。'); return false; }
    this._transitioning = true;
    try {
      if (this.editor && this.editor.isEditing() && !this.editor.commit(false)) return false;
      if (this.dirty) {
        var choice = await this.showDialog({
          title: '保存未保存的修改？',
          tone: 'warning',
          icon: 'i-save',
          message: '文档“' + this.fileName + '”有尚未保存的修改。',
          detail: '保存后再继续，或选择不保存以放弃当前修改。放弃后将无法恢复。',
          buttons: [
            { id: 'discard', label: '不保存', dangerGhost: true, splitLeft: true },
            { id: 'cancel', label: '取消' },
            { id: 'save', label: '保存并继续', primary: true, default: true }
          ]
        });
        if (!choice || choice === 'cancel') return false;
        if (choice === 'save') {
          if (!await this.save()) return false;
          if (this.dirty) { this.toast('保存期间又产生了修改，已暂停切换；请再次保存。'); return false; }
        }
      }
      return await task();
    } finally {
      this._transitioning = false;
      this._resumeAutoSave();
    }
  };

  App.prototype.confirmWindowClose = async function (opts) {
    var quitting = !!(opts && opts.quitting);
    var isDirty = !!(this.dirty || (this.editor && this.editor.changed));
    if (!isDirty) return 'discard';
    var choice = await this.showDialog({
      title: quitting ? '退出前保存更改？' : '关闭前保存更改？',
      tone: 'warning',
      icon: 'i-save',
      message: '文档“' + this.fileName + '”有尚未保存的修改。',
      detail: this.filePath
        ? ('文件位置：' + this.filePath + '\n如果不保存，自上次保存以来的修改将会丢失。')
        : '该文档尚未保存到本地磁盘。如果不保存，当前内容将会丢失。',
      buttons: [
        { id: 'discard', label: '不保存', dangerGhost: true, splitLeft: true },
        { id: 'cancel', label: '取消' },
        { id: 'save', label: quitting ? '保存并退出' : '保存并关闭', primary: true, default: true }
      ]
    });
    if (choice === 'discard') {
      clearTimeout(this._autoSaveT);
      this._autoSaveT = null;
      this._autoSavePending = false;
      return 'discard';
    }
    if (choice === 'save') {
      var ok = await this.save();
      if (ok && !this.dirty && !(this.editor && this.editor.changed)) return 'saved';
      if (ok && this.dirty) this.toast('保存期间又产生了修改，已取消关闭；请再次保存。');
    }
    return 'cancel';
  };

  App.prototype.isBlankWindow = function () {
    if (this.dom.welcome && !this.dom.welcome.classList.contains('hidden')) return true;
    return !this.filePath && !this.dirty && !(this.editor && this.editor.changed) && !this.originalText &&
      this.blocks.length <= 1 && (!this.blocks[0] || this.blocks[0].empty || !MF.blockText(this.li, this.blocks[0]).trim());
  };

  App.prototype.syncWindowMeta = function () {
    if (PF.setWindowFile) {
      PF.setWindowFile({
        path: this.filePath || null,
        name: this.fileName || '未命名.md',
        dirty: !!(this.dirty || (this.editor && this.editor.changed)),
        isBlank: this.isBlankWindow()
      });
    }
  };

  App.prototype.openFileDialog = async function (opts) {
    var doc = await PF.open(this.filePath || undefined, opts);
    if (!doc) return false;
    if (doc.openedInWindows) return true;
    var self = this; return this.replaceDocument(function () { return self.openDoc(doc); });
  };

  App.prototype.newWindow = function (filePath) {
    if (PF.newWindow) return PF.newWindow(filePath ? { path: filePath } : undefined);
    return false;
  };

  App.prototype.closeWindow = function () {
    if (PF.closeWindow) return PF.closeWindow();
    return false;
  };

  App.prototype.openFolderDialog = async function () {
    if (!PF.isElectron || !PF.openFolder) {
      this.toast('桌面版支持打开本地文件夹工作区。');
      return false;
    }
    var docId = this._docId, filePath = this.filePath, request = ++this._folderRequest;
    var folder = await PF.openFolder(this.folderData && this.folderData.root || filePath || undefined);
    if (docId !== this._docId || filePath !== this.filePath || request !== this._folderRequest) return false;
    if (!folder) return false;
    if (folder.error) { this.toast('无法读取文件夹：' + folder.error, 'error'); return false; }
    this.folderData = folder;
    this.showSidebarTab('files');
    this.renderFilesList();
    if (folder.files && folder.files.length && this.dom.welcome && !this.dom.welcome.classList.contains('hidden')) {
      await this.openPath(folder.files[0].path);
    }
    return true;
  };

  App.prototype.loadFolderForPath = async function (filePath) {
    if (!PF.isElectron || !PF.listFolder || !filePath) return;
    var docId = this._docId, currentPath = this.filePath, request = ++this._folderRequest;
    try {
      var res = await PF.listFolder(filePath);
      if (docId === this._docId && currentPath === this.filePath && request === this._folderRequest && res && !res.error) {
        this.folderData = res;
        this.renderFilesList();
      }
    } catch (e) {}
  };

  App.prototype.openPath = async function (p, opts) {
    if (!p) return false;
    var normTarget = String(p).replace(/\//g, '\\').toLowerCase();
    var normCurrent = this.filePath ? String(this.filePath).replace(/\//g, '\\').toLowerCase() : '';
    if (normCurrent && normCurrent === normTarget && !(opts && opts.forceReload)) {
      return true;
    }
    if (PF.isElectron && PF.focusWindowByFile && !(opts && opts.skipFocusOther)) {
      try {
        if (await PF.focusWindowByFile(p)) return true;
      } catch (e) {}
    }
    var self = this;
    return this.replaceDocument(async function () {
      self.showLoading('正在打开…', 0);
      var doc = await PF.read(p);
      if (doc && !doc.error) return self.openDoc(doc);
      self.hideLoading(); self.toast('无法打开：' + ((doc && doc.error) || p), 'error'); return false;
    });
  };

  App.prototype.newFile = function () {
    var self = this;
    return this.replaceDocument(async function () {
      var ok = await self.openText('', '未命名.md', null);
      if (ok && self.blocks[0]) self.editor.enter(0, { atStart: true });
      return ok;
    });
  };

  App.prototype.zoomText = function (d) {
    var f = Math.min(32, Math.max(12, (this.settings.fontSize || 16) + d));
    if (f === this.settings.fontSize) return;
    this.settings.fontSize = f; this.applySettings(); this.saveSettings(); this.syncSettingsUI(); this.virt.invalidateAll();
  };
  App.prototype.bindZoom = function () {
    var self = this;
    document.addEventListener('wheel', function (e) {
      if (!e.ctrlKey || self._modalResolve) return;
      e.preventDefault(); self.zoomText(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
  };
  App.prototype.openDemo = function (opts) {
    if (PF.isElectron && opts && opts.preferNewWindow && !this.isBlankWindow() && PF.newWindow) {
      return PF.newWindow({ action: 'demo', forceNewWindow: true });
    }
    var self = this;
    return this.replaceDocument(function () { return self.openText(DEMO_MD, 'demo.md', null); });
  };
  App.prototype.openLargeDemo = function (opts) {
    if (PF.isElectron && !this.isBlankWindow() && !(opts && opts.inCurrentWindow) && PF.newWindow) {
      return PF.newWindow({ action: 'largeDemo', forceNewWindow: true });
    }
    var self = this;
    return this.replaceDocument(function () {
      var unit = ['## 章节标题', '', '这是一个 **压力测试** 段落，包含 [链接](https://example.com)、' + BT + '行内代码' + BT + ' 与一些中文文字，用来模拟真实文档的排版密度。', '',
        '- 列表项一', '- 列表项二', '  - 嵌套项', '', FENCE + 'js', 'const total = items.reduce((n, x) => n + x.value, 0);', FENCE, '',
        '| 列 A | 列 B |', '|---|---|', '| 值 | 值 |', '', '> 一条引用说明。', ''].join('\n');
      var target = 5 * 1048576, s = '';
      while (s.length < target) s += unit;
      return self.openText(s, 'stress-5MB.md', null);
    });
  };

  App.prototype.serialize = function () {
    if (this.editor && this.editor.isEditing() && !this.editor.commit(false)) return null;
    var out = [];
    for (var i = 0; i < this.blocks.length; i++) {
      var b = this.blocks[i];
      if (b.empty && !b.raw) continue;
      if (b.type === 'blank' && i + 1 < this.blocks.length && this.blocks[i + 1].ephemeral && this.blocks[i + 1].empty && !this.blocks[i + 1].raw) continue;
      out.push(MF.blockText(this.li, b));
    }
    return out.join('');
  };
  App.prototype.syncDirty = function () {
    this.dirty = this._revision !== this._savedRevision || !!(this.editor && this.editor.changed);
  };

  App.prototype.save = function (opts) {
    if (!this.filePath) return this.saveAs();
    return this._saveDocument(false, !!(opts && opts.silent));
  };
  App.prototype.saveAs = function () {
    return this._saveDocument(true, false);
  };
  App.prototype._saveDocument = function (saveAs, silent) {
    if (this._savePromise) return this._savePromise;
    var self = this;
    var text = this.serialize(); if (text === null) return Promise.resolve(false);
    var snapshot = {
      docId: this._docId, path: this.filePath, name: this.fileName,
      mtime: this.fileMtime, revision: this._revision, text: text
    };
    function isCurrent() {
      return self._docId === snapshot.docId && self.filePath === snapshot.path;
    }
    var pending = (async function () {
      var r;
      try {
        r = saveAs
          ? await PF.saveAs(snapshot.name, snapshot.text, snapshot.path || undefined)
          : await PF.save(snapshot.path, snapshot.text, snapshot.mtime, false);
        if (!isCurrent()) return false;
        if (!saveAs && r && r.code === 'external-modified') {
          if (silent) return false;
          var choice = await self.showDialog({
            title: '文件已在其他程序中修改',
            tone: 'danger',
            icon: 'i-alert',
            message: '直接保存将会覆盖磁盘上的新版本。',
            detail: '建议取消并使用“另存为”保留两个版本；也可以明确选择覆盖保存。',
            buttons: [
              { id: 'overwrite', label: '覆盖保存', danger: true, splitLeft: true },
              { id: 'cancel', label: '取消', primary: true, default: true }
            ]
          });
          if (choice !== 'overwrite' || !isCurrent()) return false;
          r = await PF.save(snapshot.path, snapshot.text, snapshot.mtime, true);
        }
      } catch (err) {
        if (isCurrent() && (!err || err.name !== 'AbortError')) self.toast('保存失败：' + (err && err.message || err), 'error');
        return false;
      }
      if (!isCurrent()) return false;
      if (r && r.error) { self.toast('保存失败：' + r.error, 'error'); return false; }
      if (!r) return false;
      self.filePath = r.path || snapshot.path; self.fileName = r.name || snapshot.name;
      self.baseUrl = self.computeBaseUrl(self.filePath);
      self.fileMtime = r.mtime == null ? (saveAs ? null : snapshot.mtime) : r.mtime;
      self._savedRevision = snapshot.revision;
      if (self.editor && self.editor.isEditing()) self.editor.dirtyBefore = self._revision !== self._savedRevision;
      self.syncDirty();
      self.updateTitle(); self.updateStatus();
      if (saveAs) self.refreshRecent();
      if (self.filePath) self.loadFolderForPath(self.filePath);
      if (!silent) self.toast(self.dirty ? '已保存；此后的修改仍未保存' : '已保存 ' + self.fileName);
      return true;
    })().finally(function () {
      if (self._savePromise !== pending) return;
      self._savePromise = null;
      self.updateChrome();
      self._resumeAutoSave();
    });
    this._savePromise = pending;
    this.updateChrome();
    return pending;
  };

  /* ---------------- incremental editing & block operations ---------------- */
  App.prototype._makeEmptyParagraph = function (line, hadNl) {
    return {
      id: MF.nextBlockId ? MF.nextBlockId() : Math.floor(Math.random() * 1e9),
      type: 'paragraph', start: line || 0, end: (line || 0) + 1,
      raw: '', empty: true, hadNl: !!hadNl, html: null, height: -1, level: 0, text: null
    };
  };
  App.prototype._makeBlankBlock = function (line) {
    return {
      id: MF.nextBlockId ? MF.nextBlockId() : Math.floor(Math.random() * 1e9),
      type: 'blank', start: line || 0, end: (line || 0) + 1,
      raw: '\n', html: null, height: -1, level: 0, text: null
    };
  };

  App.prototype._rawRange = function (idx, count, materializeAt) {
    var out = [];
    for (var i = idx; i < idx + count && i < this.blocks.length; i++) {
      var b = this.blocks[i];
      if (b.empty && !b.raw) continue;
      if (i + 1 !== materializeAt && dormantSeparator(this.blocks, i)) continue;
      out.push(MF.blockText(this.li, b));
    }
    return out.join('');
  };

  function isRefDef(b) { return b.type === 'refdef'; }

  App.prototype._measureDeltaStats = function (slice) {
    var chars = 0, words = 0, hasHeading = false;
    for (var i = 0; i < slice.length; i++) {
      var b = slice[i];
      if (!b || b.empty) continue;
      if (b.type === 'heading') hasHeading = true;
      chars += MF.blockCharLen(this.li, b);
      if (b.type !== 'blank' && !(b.type === 'refdef' && b.isDataImg)) words += MF.countWords(MF.blockText(this.li, b));
    }
    return { chars: chars, words: words, hasHeading: hasHeading };
  };

  function validRange(blocks, idx, count) {
    return Number.isInteger(idx) && Number.isInteger(count) && idx >= 0 && count > 0 && idx + count <= blocks.length;
  }

  function copyBlock(b) { return Object.assign({}, b); }

  // The rich editor clears these flags on the live object immediately before
  // applyEdit. Keep its committed placeholder state for the inverse operation.
  var emptyStates = new WeakMap();
  function rememberEmpty(b) {
    if (b.empty) emptyStates.set(b, copyBlock(b));
  }
  function snapshotBlock(b) { return copyBlock(emptyStates.get(b) || b); }

  function spliceIndexed(blocks, index, idx, count, nb) {
    for (var r = idx; r < idx + count; r++) index.delete(blocks[r].id);
    var delta = nb.length - count;
    if (nb.length < 16384) {
      blocks.splice(idx, count, ...nb);
    } else {
      // Large block pastes can exceed the JavaScript function argument limit.
      var oldLength = blocks.length;
      blocks.length = Math.max(oldLength, oldLength + delta);
      blocks.copyWithin(idx + nb.length, idx + count, oldLength);
      for (var insert = 0; insert < nb.length; insert++) blocks[idx + insert] = nb[insert];
      blocks.length = oldLength + delta;
    }
    var end = delta ? blocks.length : idx + nb.length;
    for (var i = idx; i < end; i++) index.set(blocks[i].id, i);
  }

  App.prototype._replaceBlocks = function (idx, count, insertedBlocks, silent, exact) {
    if (!validRange(this.blocks, idx, count)) return null;
    var removedSlice = this.blocks.slice(idx, idx + count);
    var nb = insertedBlocks.map(copyBlock);
    if (!nb.length) nb = [this._makeBlankBlock(removedSlice[0].start)];
    if (!exact) nb[0].id = removedSlice[0].id;
    var seen = new Set();
    for (var u = 0; u < nb.length; u++) {
      var id = nb[u].id, existing = this.indexOfId(id);
      if (id == null || seen.has(id) || (existing >= 0 && (existing < idx || existing >= idx + count))) {
        if (exact) return null;
        do { id = MF.nextBlockId(); } while (seen.has(id) || this.idIndex.has(id));
        nb[u].id = id;
      }
      seen.add(id);
      rememberEmpty(nb[u]);
    }
    if (this.editor && this.editor.hasDocSelection()) this.editor.clearDocSelection(false);
    var touchesRefs = removedSlice.some(isRefDef) || nb.some(isRefDef);
    var beforeStats = this._countsReady ? this._measureDeltaStats(removedSlice) : null;
    var afterStats = this._countsReady ? this._measureDeltaStats(nb) : null;
    var delta = nb.length - count, oldLines = this._sourceLines.total;
    spliceIndexed(this.blocks, this.idIndex, idx, count, nb);
    if (delta) this._sourceLines.splice(idx, count, nb, function () { return 0; });
    var firstLineUpdate = idx > 0 && this.blocks[idx - 1].type === 'blank' ? idx - 1 : idx;
    for (var k = firstLineUpdate; k < idx + nb.length; k++) {
      this._sourceLines.set(k, dormantSeparator(this.blocks, k) ? 0 : newlineCount(this.li, this.blocks[k]));
    }

    if (this._countsReady && beforeStats && afterStats) {
      this._charCount = Math.max(0, this._charCount - beforeStats.chars + afterStats.chars);
      this._wordCount = Math.max(0, this._wordCount - beforeStats.words + afterStats.words);
    }

    if (touchesRefs) this.refs = MF.collectRefDefs(this.li, this.blocks);

    // Incremental outline shift on huge documents when no headings changed
    var anyHeading = false;
    for (var h1 = 0; h1 < removedSlice.length; h1++) if (removedSlice[h1].type === 'heading') anyHeading = true;
    for (var h2 = 0; h2 < nb.length; h2++) if (nb[h2].type === 'heading') anyHeading = true;
    if (!anyHeading && delta !== 0) {
      for (var oi = 0; oi < this.outline.length; oi++) {
        if (this.outline[oi].idx >= idx + count) this.outline[oi].idx += delta;
      }
      this._outlineClean = true;
    } else {
      this._outlineClean = !anyHeading && delta === 0;
    }

    if (!silent) {
      if (!touchesRefs && this.virt.replaceRange) this.virt.replaceRange(this.blocks, idx, count, nb);
      else this.virt.setDocument(this.li, this.blocks);
      if (this.mode === 'source' && oldLines !== this._sourceLines.total && this.virt.nodes) {
        var self = this;
        this.virt.nodes.forEach(function (el, i) {
          if (i < idx + nb.length) return;
          var gutter = el.querySelector('.mf-src-gutter');
          if (gutter) gutter.textContent = self._sourceGutter(i, gutter.textContent.split('\n').length);
        });
      }
    }
    if (!exact) {
      var li = this.li;
      var change = {
        id: nb[0].id, beforeCount: count, afterCount: nb.length,
        prevId: idx ? this.blocks[idx - 1].id : null,
        nextId: idx + nb.length < this.blocks.length ? this.blocks[idx + nb.length].id : null,
        beforeBlocks: removedSlice.map(snapshotBlock), afterBlocks: nb.map(copyBlock),
        get before() { return this.beforeBlocks.map(function (b) { return MF.blockText(li, b); }).join(''); },
        get after() { return this.afterBlocks.map(function (b) { return MF.blockText(li, b); }).join(''); }
      };
      Object.defineProperty(nb, 'change', { value: change });
    }
    return nb;
  };

  function sameBlock(li, a, b) {
    return a.type === b.type && !!a.empty === !!b.empty && !!a.ephemeral === !!b.ephemeral &&
      !!a.hadNl === !!b.hadNl && a.end - a.start === b.end - b.start &&
      MF.blockText(li, a) === MF.blockText(li, b);
  }

  function unmatchedFrontmatter(app) {
    return app.blocks[0].type === 'hr' && /^ {0,3}---[ \t]*\r?\n?$/.test(MF.blockText(app.li, app.blocks[0]));
  }

  App.prototype._plainReplacement = function (idx, count, raw) {
    var blocks = this.blocks, n = blocks.length, end = idx + count;
    var old = blocks[idx];
    // A plain paragraph between separators cannot change either boundary.
    if (count === 1 && old.type === 'paragraph' && !old.empty && /^\S/.test(raw) &&
        (!idx || blocks[idx - 1].type === 'blank') && (end === n || (blocks[end].type === 'blank' && raw.endsWith('\n'))) &&
        raw.endsWith('\n') === MF.blockText(this.li, old).endsWith('\n') &&
        !(unmatchedFrontmatter(this) && /^ {0,3}(?:---|\.\.\.)[ \t]*\r?$/m.test(raw))) {
      var local = MF.relex(raw, this._sourceLines.prefix(idx), end === n);
      if (local.length === 1 && local[0].type === 'paragraph') return local;
    }
    return null;
  };

  App.prototype._parseReplacement = function (idx, count, raw) {
    var blocks = this.blocks, n = blocks.length, end = idx + count;
    // A previous list/indented block can look through an entire run of blank
    // lines. Reference definitions and table delimiters also look one line ahead.
    var left = idx, context = 0;
    while (left > 0 && context < 2) {
      var prev = blocks[--left];
      if (!prev.empty && prev.type !== 'blank') context++;
    }
    if (unmatchedFrontmatter(this)) left = 0;
    var prefix = this._rawRange(left, idx - left, raw ? idx : undefined) + raw;
    var right = Math.min(n, end + 4), parsed, suffix;
    var base = this._sourceLines.prefix(left);
    for (;;) {
      var text = prefix + this._rawRange(end, right - end);
      var eof = right === n;
      parsed = text ? MF.expandBlankBlocks(null, MF.relex(text, base, eof), {
        hasPrevOutside: left > 0, hasNextOutside: !eof
      }) : [this._makeEmptyParagraph(base)];
      suffix = 0;
      var real = 0;
      while (suffix < right - end && suffix < parsed.length &&
             sameBlock(this.li, blocks[right - 1 - suffix], parsed[parsed.length - 1 - suffix])) {
        var b = blocks[right - 1 - suffix++];
        if (!b.empty && b.type !== 'blank') real++;
      }
      // Two complete, unchanged nonblank blocks give the scanner its original
      // lookahead again. A leading YAML delimiter may still close anywhere.
      var openYaml = !base && /^ {0,3}---[ \t]*(?:\r?\n|$)/.test(text) && parsed[0].type !== 'frontmatter';
      if (eof || (real >= 2 && !openYaml)) break;
      right = Math.min(n, right + Math.max(4, right - end));
    }
    // Retain original objects (and immutable source slices) on both sides.
    // Keep an anchor even when deleting text coalesces both neighboring blocks.
    var skip = 0;
    while (left + skip < idx && skip + 1 < parsed.length &&
           sameBlock(this.li, blocks[left + skip], parsed[skip])) skip++;
    suffix = Math.min(suffix, parsed.length - skip - 1);
    return { idx: left + skip, count: right - suffix - left - skip,
      blocks: parsed.slice(skip, parsed.length - suffix) };
  };

  App.prototype._replaceRange = function (idx, count, newRaw, silent) {
    if (!validRange(this.blocks, idx, count)) return null;
    var plan, plain = this._plainReplacement(idx, count, newRaw);
    if (plain) {
      plan = { idx: idx, count: count, blocks: plain };
    } else if (silent) {
      // Replace All visits original blocks in order. Defer boundary merging
      // until the end of that pass so every original match is visited once.
      var base = this._sourceLines.prefix(idx);
      var local = newRaw ? MF.relex(newRaw, base) : [this._makeEmptyParagraph(base)];
      plan = { idx: idx, count: count, blocks: local };
    } else {
      plan = this._parseReplacement(idx, count, newRaw);
    }
    var nb = this._replaceBlocks(plan.idx, plan.count, plan.blocks, silent);
    if (silent && !plain && nb) nb.change.needsContext = true;
    return nb;
  };

  App.prototype._recordAndFinish = function (nb, beforeRevision, idx) {
    var afterRevision = ++this._changeSeq;
    this._revision = afterRevision;
    this.undoStack.push(Object.assign(nb.change, { beforeRevision: beforeRevision, afterRevision: afterRevision }));
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
    this.syncDirty();
    this.reportEdit(idx);
  };

  App.prototype.applyEdit = function (idx, newRaw) { return this._splice(idx, newRaw, true); };

  App.prototype._splice = function (idx, newRaw, record) {
    var old = this.blocks[idx]; if (!old) return false;
    var oldRaw = old.empty ? '' : MF.blockRaw(this.li, old);
    if (!old.empty && oldRaw === newRaw) return false;
    var beforeRevision = this._revision;
    var nb = this._replaceRange(idx, 1, newRaw);
    if (!nb) return false;
    if (record) {
      this._recordAndFinish(nb, beforeRevision, idx);
    } else {
      this._revision = ++this._changeSeq;
      this.syncDirty();
      this.reportEdit(idx);
    }
    return true;
  };

  /** Split block at idx into two blocks (e.g. pressing Enter in rich mode). Returns index of second block. */
  App.prototype.splitBlockIntoTwo = function (idx, leftMd, rightMd) {
    var old = this.blocks[idx];
    if (!old) return -1;
    var beforeRevision = this._revision;
    var beforeRaw = old.empty ? '' : MF.blockRaw(this.li, old);
    var baseLine = this._sourceLines.prefix(idx);
    var leftBlocks = leftMd ? MF.relex(leftMd + '\n', baseLine) : [this._makeEmptyParagraph(baseLine, true)];
    var blankSep = this._makeBlankBlock(baseLine + 1);
    var rightBlocks = rightMd ? MF.relex(rightMd + '\n', baseLine + 2) : [this._makeEmptyParagraph(baseLine + 2, /\n$/.test(beforeRaw))];
    var combined = leftBlocks.concat([blankSep], rightBlocks);
    var nb = this._replaceBlocks(idx, 1, combined);
    if (!nb) return -1;
    this._recordAndFinish(nb, beforeRevision, idx);
    return idx + leftBlocks.length + 1;
  };

  App.prototype.appendEmptyParagraphAfter = function (idx, ephemeral) {
    var old = this.blocks[idx];
    if (!old) return -1;
    var beforeRevision = this._revision;
    var beforeRaw = old.empty ? '' : MF.blockRaw(this.li, old);
    var oldClone = Object.assign({}, old, { raw: beforeRaw || '\n', empty: !!old.empty });
    if (!oldClone.empty && !/\n$/.test(oldClone.raw)) oldClone.raw += '\n';
    var blank = this._makeBlankBlock((old.end || 1));
    var emptyP = this._makeEmptyParagraph((old.end || 1) + 1, true);
    if (ephemeral) emptyP.ephemeral = true;
    var nb = this._replaceBlocks(idx, 1, [oldClone, blank, emptyP]);
    if (!nb) return -1;
    this._recordAndFinish(nb, beforeRevision, idx);
    return idx + 2;
  };

  App.prototype.insertEmptyParagraphBefore = function (idx) {
    var old = this.blocks[idx];
    if (!old) return -1;
    var beforeRevision = this._revision;
    var beforeRaw = old.empty ? '' : MF.blockRaw(this.li, old);
    var emptyP = this._makeEmptyParagraph(old.start || 0);
    var blank = this._makeBlankBlock((old.start || 0) + 1);
    var oldClone = Object.assign({}, old, { id: MF.nextBlockId(), raw: beforeRaw });
    var nb = this._replaceBlocks(idx, 1, [emptyP, blank, oldClone]);
    if (!nb) return -1;
    this._recordAndFinish(nb, beforeRevision, idx);
    return idx;
  };

  App.prototype.convertBlockToEmptyParagraph = function (idx) {
    var old = this.blocks[idx];
    if (!old) return false;
    var beforeRevision = this._revision;
    var emptyP = this._makeEmptyParagraph(old.start || 0);
    var nb = this._replaceBlocks(idx, 1, [emptyP]);
    if (!nb) return false;
    this._recordAndFinish(nb, beforeRevision, idx);
    return true;
  };

  App.prototype.removeEmptyBlockAt = function (idx) {
    if (idx <= 0 || idx >= this.blocks.length) return false;
    var startIdx = idx;
    if (idx - 1 >= 0 && this.blocks[idx - 1].type === 'blank') startIdx = idx - 1;
    if (startIdx > 0) startIdx--; // anchor onto preceding real block
    var count = idx - startIdx + 1;
    var beforeRevision = this._revision;
    var anchor = this.blocks[startIdx];
    var keepRaw = anchor.empty ? '' : MF.blockRaw(this.li, anchor);
    var nb = this._replaceRange(startIdx, count, keepRaw);
    if (!nb) return false;
    this._recordAndFinish(nb, beforeRevision, startIdx);
    return true;
  };

  App.prototype.mergeBlocks = function (firstIdx, lastIdx, mergedRaw) {
    if (firstIdx < 0 || lastIdx < firstIdx || lastIdx >= this.blocks.length) return -1;
    var count = lastIdx - firstIdx + 1;
    var beforeRevision = this._revision;
    var nb = this._replaceRange(firstIdx, count, mergedRaw);
    if (!nb) return -1;
    this._recordAndFinish(nb, beforeRevision, firstIdx);
    return this.indexOfId(nb[0].id);
  };

  App.prototype.reportEdit = function () {
    this.updateTitle();
    if (this._countsReady) this.updateStatus(false);
    else this.scheduleCounts();
    if (!this._outlineClean) this.scheduleOutline();
    this._outlineClean = false;
    if (this.finder) this.finder.onDocumentEdit();
    this.scheduleAutoSave();
  };

  App.prototype._finishRangeBatch = function (changes) {
    // The local splices run left to right and retain each original anchor.
    // Reparse the structural changes together so their boundaries can interact.
    var first = null, end = 0;
    for (var i = 0; i < changes.length; i++) {
      var change = changes[i];
      if (!change.needsContext) continue;
      var idx = this.indexOfId(change.id);
      if (first === null) first = idx;
      end = idx + change.afterCount;
    }
    if (first === null) return;
    var count = end - first;
    var plan = this._parseReplacement(first, count, this._rawRange(first, count));
    // Bytes did not change in this normalization pass. Align at byte offsets
    // to retain the IDs/source slices of unaffected blocks between matches.
    var old = plan.idx, oldEnd = old + plan.count, offset = 0, oldOffset = 0;
    for (var j = 0; j < plan.blocks.length; j++) {
      var b = plan.blocks[j];
      while (old < oldEnd && oldOffset < offset) oldOffset += MF.blockCharLen(this.li, this.blocks[old++]);
      if (old < oldEnd && offset === oldOffset && sameBlock(this.li, this.blocks[old], b)) {
        plan.blocks[j] = this.blocks[old++];
        oldOffset += MF.blockCharLen(this.li, b);
      }
      offset += MF.blockCharLen(this.li, b);
    }
    if (plan.count === plan.blocks.length &&
        plan.blocks.every(function (b, k) { return b === this.blocks[plan.idx + k]; }, this)) return;
    changes.push(this._replaceBlocks(plan.idx, plan.count, plan.blocks, true).change);
  };

  /**
   * Apply a batch of block-level replacements as one atomic undoable transaction.
   * Callback `replaceBlock(raw, block, idx)` returns `{ text, count }` when modified.
   */
  App.prototype.applyBatchReplace = function (replaceBlock) {
    var beforeRevision = this._revision;
    var savedScroll = this.dom.scroller ? this.dom.scroller.scrollTop : 0;
    var batch = [];
    var totalReplaced = 0;

    for (var i = 0; i < this.blocks.length; i++) {
      var b = this.blocks[i];
      if (!b || b.type === 'blank' || b.empty) continue;
      var raw = MF.blockText(this.li, b);
      var res = replaceBlock(raw, b, i);
      if (!res || !res.count) continue;
      var nb = this._replaceRange(i, 1, res.text, true);
      if (nb) {
        batch.push(nb.change);
        totalReplaced += res.count;
        i += nb.length - 1;
      }
    }

    if (!batch.length) return 0;

    this._finishRangeBatch(batch);
    var afterRevision = ++this._changeSeq;
    this.undoStack.push({ batch: batch, beforeRevision: beforeRevision, afterRevision: afterRevision });
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
    this._revision = afterRevision;
    this.syncDirty();
    this._outlineClean = false;

    this.virt.setDocument(this.li, this.blocks);
    if (this.dom.scroller) {
      var topOff = this.virt.topOffset ? this.virt.topOffset() : 0;
      this.dom.scroller.scrollTop = Math.min(savedScroll, Math.max(0, this.virt.heights.total + topOff - this.dom.scroller.clientHeight));
    }
    this.reportEdit(0);
    return totalReplaced;
  };

  App.prototype.scheduleAutoSave = function () {
    clearTimeout(this._autoSaveT);
    this._autoSaveT = null;
    if (!this.settings.autoSave || !this.filePath || !this.dirty) {
      this._autoSavePending = false;
      return;
    }
    if (this._autoSavePending) { this._resumeAutoSave(); return; }
    var self = this, docId = this._docId;
    this._autoSaveT = setTimeout(function () {
      if (docId !== self._docId) return;
      self._autoSaveT = null;
      self._autoSavePending = true;
      self._resumeAutoSave();
    }, 1800);
  };

  App.prototype._resumeAutoSave = function () {
    if (!this._autoSavePending) return;
    var self = this, docId = this._docId;
    // The editor can close its session before it finishes committing or canceling.
    queueMicrotask(function () {
      if (docId !== self._docId || !self._autoSavePending) return;
      if (!self.settings.autoSave || !self.filePath || !self.dirty) {
        self._autoSavePending = false;
        return;
      }
      if (self._savePromise || self._modalResolve || self._transitioning || (self.editor && self.editor.isEditing())) return;
      self._autoSavePending = false;
      self.save({ silent: true });
    });
  };

  function historyRange(li, blocks, index, op, undo) {
    if (!op || !Array.isArray(op.beforeBlocks) || !Array.isArray(op.afterBlocks)) return null;
    var from = undo ? op.afterBlocks : op.beforeBlocks, to = undo ? op.beforeBlocks : op.afterBlocks;
    var idx = index.get(op.id);
    if (!to.length || !validRange(blocks, idx, from.length) ||
        op.beforeCount !== op.beforeBlocks.length || op.afterCount !== op.afterBlocks.length ||
        !from[0] || !to[0] || from[0].id !== op.id || to[0].id !== op.id ||
        (idx ? blocks[idx - 1].id : null) !== op.prevId ||
        (blocks[idx + from.length] ? blocks[idx + from.length].id : null) !== op.nextId) return null;
    for (var k = 0; k < from.length; k++) {
      var live = blocks[idx + k];
      if (!from[k] || live.id !== from[k].id || index.get(live.id) !== idx + k || !sameBlock(li, live, from[k])) return null;
    }
    var ids = new Set();
    for (var j = 0; j < to.length; j++) {
      if (!to[j]) return null;
      var id = to[j].id, pos = index.get(id);
      if (id == null || ids.has(id) || (pos !== undefined && (pos < idx || pos >= idx + from.length))) return null;
      ids.add(id);
    }
    return { idx: idx, count: from.length, blocks: to };
  }

  App.prototype._replayHistory = function (undo) {
    if (this.editor.isEditing()) return this.editor.nativeHistory(undo ? 'undo' : 'redo');
    var stack = undo ? this.undoStack : this.redoStack, op = stack[stack.length - 1];
    if (!op || this._revision !== (undo ? op.afterRevision : op.beforeRevision)) return false;
    var plan;
    if (op.batch) {
      if (!op.batch.length) return false;
      // Validate overlapping edits against each intermediate state off-document.
      // Publish a single splice only after every inverse/forward range matches.
      var draft = this.blocks.slice(), index = new Map(this.idIndex);
      for (var i = 0; i < op.batch.length; i++) {
        var sub = op.batch[undo ? op.batch.length - 1 - i : i];
        plan = historyRange(this.li, draft, index, sub, undo);
        if (!plan) return false;
        spliceIndexed(draft, index, plan.idx, plan.count, plan.blocks);
      }
      var first = 0, tail = 0;
      while (first < draft.length && draft[first] === this.blocks[first]) first++;
      while (tail < draft.length - first && tail < this.blocks.length - first &&
             draft[draft.length - 1 - tail] === this.blocks[this.blocks.length - 1 - tail]) tail++;
      plan = { idx: first, count: this.blocks.length - first - tail, blocks: draft.slice(first, draft.length - tail) };
    } else {
      plan = historyRange(this.li, this.blocks, this.idIndex, op, undo);
    }
    if (!plan || !this._replaceBlocks(plan.idx, plan.count, plan.blocks, false, true)) return false;
    stack.pop();
    (undo ? this.redoStack : this.undoStack).push(op);
    this._revision = undo ? op.beforeRevision : op.afterRevision;
    this.syncDirty();
    this.reportEdit(plan.idx);
    this.updateChrome();
    return true;
  };

  App.prototype.undo = function () { return this._replayHistory(true); };
  App.prototype.redo = function () { return this._replayHistory(false); };

  App.prototype.insertBlock = function (raw) {
    if (!/\n$/.test(raw)) raw += '\n';
    if (!this.blocks.length) return false;
    var idx = this.blocks.length - 1, last = this.blocks[idx];
    if (last.empty && !last.raw) {
      if (!this._splice(idx, raw, true)) return false;
      var t0 = this.blocks.length - 1;
      while (t0 > 0 && this.blocks[t0].type === 'blank') t0--;
      this.virt.scrollToIndex(t0, 'center'); this.editor.enter(t0);
      return true;
    }
    var oldRaw = MF.blockText(this.li, last);
    var separator = last.type === 'blank' || /^\n/.test(raw) ? '' : (/\n$/.test(oldRaw) ? '\n' : '\n\n');
    if (!this._splice(idx, oldRaw + separator + raw, true)) return false;
    var target = this.blocks.length - 1;
    while (target > 0 && this.blocks[target].type === 'blank') target--;
    this.virt.scrollToIndex(target, 'center'); this.editor.enter(target);
    return true;
  };

  App.prototype.fmt = function (kind) {
    var self = this;
    if (!this.blocks.length) {
      this.newFile().then(function (ok) { if (ok) { self.editor.enter(0, { atStart: true }); self.fmt(kind); } });
      return;
    }
    if (this.editor.applyFormat(kind)) return;
    var T = {
      paragraph: '正文', bold: '**粗体**', italic: '*斜体*', underline: '<u>下划线</u>', strike: '~~删除线~~',
      code: BT + '代码' + BT, link: '[链接](https://example.com)', footnote: '[^1]',
      h1: '# 标题一', h2: '## 标题二', h3: '### 标题三', h4: '#### 标题四', h5: '##### 标题五', h6: '###### 标题六',
      mark: '==高亮==', list: '- 项目', olist: '1. 项目', tasklist: '- [ ] 待办事项', quote: '> 引用', mathblock: '$$\n\n$$',
      table: '| 列1 | 列2 |\n|---|---|\n| a | b |', codeblock: FENCE + 'js\n\n' + FENCE, image: '![描述](https://)', hr: '---'
    };
    if (T[kind] != null) this.insertBlock(T[kind]);
  };

})(typeof window !== 'undefined' ? window : globalThis);
