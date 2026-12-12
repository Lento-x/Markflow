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
  App.prototype._sourceGutter = function (idx, count) { return this.doc.sourceGutter(idx, count); };
  App.prototype.rebuildIdIndex = function () { this.doc.rebuildIndexes(); };
  App.prototype.indexOfId = function (id) { return this.doc.indexOfId(id); };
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
        map[self.filePath] = self.virt.getScrollTop();
        var keys = Object.keys(map);
        if (keys.length > 40) delete map[keys[0]];
        localStorage.setItem('markflow.scroll', JSON.stringify(map));
      } catch (e) {}
    }, 300);
  };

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
      !(app.editor && (app.editor.composing || app.editor.hasUncommittedChanges()));
  }

  function checkOpenSource(app, source) {
    if (isSourceCurrent(app, source)) return true;
    app.toast('当前文档又有修改，已取消切换。');
    return false;
  }

  function commitBeforeOpen(app) {
    if (app.editor && app.editor.composing) {
      app.toast('请先完成当前输入，再切换文档。');
      return false;
    }
    return app.commitActiveEdit();
  }

  App.prototype.openDoc = function (doc) { return this._openCandidate(doc); };

  App.prototype._openCandidate = async function (doc, pathToRead) {
    if (!pathToRead && !doc) return false;
    if (doc && doc.error) { this.toast('打开失败：' + doc.error, 'error'); return false; }
    var source = this._transitionSource;
    if (!source) {
      if (!commitBeforeOpen(this)) return false;
      source = sourceVersion(this);
    }
    if (!checkOpenSource(this, source)) return false;
    var self = this, ticket = ++this._openToken;
    var reading = !!pathToRead;
    try {
      if (reading) {
        this.showLoading('正在打开…', 0);
        doc = await PF.read(pathToRead);
        if (ticket !== this._openToken) return false;
        if (!doc || doc.error) {
          this.toast('无法打开：' + ((doc && doc.error) || pathToRead), 'error');
          return false;
        }
        if (!checkOpenSource(this, source)) return false;
        reading = false;
      }
      var text = doc.text || '';
      this.showLoading('正在打开 ' + (doc.name || '') + ' …', 0);
      var t0 = performance.now();
      var res, syntax;
      do {
        syntax = this.doc.syntax;
        if (text.length > 500000) {
          res = await MF.lexChunked(text, function (p) { if (ticket === self._openToken) self.setLoadProgress(p); }, 20000,
            function () { return ticket !== self._openToken || syntax !== self.doc.syntax; }, syntax);
        } else {
          res = MF.lex(text, syntax);
        }
        if (ticket !== this._openToken) return false;
        if (!checkOpenSource(this, source)) return false;
      } while (syntax !== this.doc.syntax);
      if (!res) return false;
      var candidate = new MF.DocumentModel(syntax);
      candidate.loadLexed(res.li, res.blocks, text);
      var filePath = doc.path || null;
      var baseUrl = this.computeBaseUrl(filePath);
      if (!this.commitActiveEdit() || !checkOpenSource(this, source)) return false;
      if (this.editor) this.editor.hideFloatingTableTools();
      if (!this.dom.findbar.classList.contains('hidden')) this.closeFind();
      this.hideFloatingBar();
      this.editor.clearDocSelection(false);
      // The editor and finder keep references to this model instance.
      this.endRecovery?.();
      Object.assign(this.doc, candidate);
      this._docId++;
      this._savePromise = null;
      this._activeSave = null;
      this._saveQueue.splice(0).forEach(function (request) { request.resolve(false); });
      clearTimeout(this._autoSaveT);
      this._autoSaveT = null;
      this._autoSavePending = false;
      this.filePath = filePath; this.fileName = doc.name || '未命名.md'; this.fileMtime = doc.mtime == null ? null : doc.mtime;
      this.fileVersion = doc.version || null;
      this.fileFormat = doc.format || null;
      this._setSavePause(this.fileFormat && this.fileFormat.lossy ? '编码无法无损保存，请另存副本' : '');
      this._imageBases = new Set(baseUrl ? [baseUrl] : []);
      if (doc.assetBase) this._imageBases.add(doc.assetBase);
      this.baseUrl = baseUrl;
      this._savedRevision = this.doc.revision;
      this.syncDirty();
      if (this.finder) this.finder.onDocumentReset();
      this.editor.lastIndex = -1;
      this._lastOpenMs = performance.now() - t0;
      this.virt.setScrollTop(0);
      this.virt.setDocument(this.li, this.blocks, true);
      if (this.filePath) {
        try {
          var scrollMap = JSON.parse(localStorage.getItem('markflow.scroll') || '{}') || {};
          var savedY = Number(scrollMap[this.filePath]);
          if (savedY > 0) {
            this.virt.setScrollTop(savedY);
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
      if (ticket === this._openToken) this.toast((reading ? '无法打开：' : '无法解析文档：') + (err && err.message || err), 'error');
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
      if (!commitBeforeOpen(this)) return false;
      var source = sourceVersion(this);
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
        if (!checkOpenSource(this, source)) return false;
        if (choice === 'save') {
          if (!await this.save()) return false;
          if (this.dirty || !isSourceCurrent(this, source)) { this.toast('保存期间又产生了修改，已暂停切换；请再次保存。'); return false; }
        }
      }
      this._transitionSource = source;
      return await task();
    } finally {
      this._transitionSource = null;
      this._transitioning = false;
      this._resumeAutoSave();
    }
  };

  App.prototype.confirmWindowClose = async function (opts) {
    var quitting = !!(opts && opts.quitting);
    var ask = dialog => {
      var result = this.showDialog(dialog);
      if (opts && opts.onModal) opts.onModal(this._modalResolve);
      return result;
    };
    if (this.hasPendingSettings() && !await this.flushSettings()) {
      if (opts && opts.current && !opts.current()) return 'cancel';
      var proceed = await ask({
        title: '偏好设置尚未保存', message: '设置写入失败或超时。取消关闭可重试，继续将放弃未写入的设置。',
        buttons: [{ id: 'cancel', label: '取消关闭' }, { id: 'continue', label: '继续关闭' }]
      });
      if (proceed !== 'continue') return 'cancel';
    }
    if (opts && opts.current && !opts.current()) return 'cancel';
    var isDirty = !!(this.dirty || (this.editor && this.editor.hasUncommittedChanges()));
    if (!isDirty) return 'discard';
    var choice = await ask({
      title: quitting ? '退出前保存更改？' : '关闭前保存更改？',
      tone: 'warning',
      icon: 'i-save',
      message: '文档“' + this.fileName + '”有尚未保存的修改。',
      detail: this.filePath
        ? ((PF.isElectron ? '文件位置：' + this.filePath + '\n' : '') + '如果不保存，自上次保存以来的修改将会丢失。')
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
      if (ok && !this.dirty && !(this.editor && this.editor.hasUncommittedChanges())) return 'saved';
      if (ok && this.dirty) this.toast('保存期间又产生了修改，已取消关闭；请再次保存。');
    }
    return 'cancel';
  };

  App.prototype.isBlankWindow = function () {
    if (this.dom.welcome && !this.dom.welcome.classList.contains('hidden')) return true;
    return !this.filePath && !this.dirty && !(this.editor && this.editor.hasUncommittedChanges()) && !this.li.text &&
      this.blocks.length <= 1 && (!this.blocks[0] || this.blocks[0].empty || !MF.blockText(this.li, this.blocks[0]).trim());
  };

  App.prototype.syncWindowMeta = function () {
    if (PF.setWindowFile) {
      PF.setWindowFile({
        path: this.filePath || null,
        name: this.fileName || '未命名.md',
        dirty: !!(this.dirty || (this.editor && this.editor.hasUncommittedChanges())),
        isBlank: this.isBlankWindow()
      });
    }
  };

  App.prototype.openFileDialog = async function (opts) {
    if (!commitBeforeOpen(this)) return false;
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
    if (!commitBeforeOpen(this)) return false;
    if (PF.isElectron && PF.focusWindowByFile && !(opts && opts.skipFocusOther)) {
      try {
        if (await PF.focusWindowByFile(p)) return true;
      } catch (e) {}
    }
    var self = this;
    return this.replaceDocument(function () { return self._openCandidate(null, p); });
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

  App.prototype.commitActiveEdit = function () {
    return !this.editor || !this.editor.isEditing() || this.editor.commit(false);
  };

  App.prototype.serialize = function () {
    if (!this.commitActiveEdit()) return null;
    return this.doc.serialize();
  };
  App.prototype.syncDirty = function () {
    this.dirty = this.doc.revision !== this._savedRevision || !!(this.editor && this.editor.hasUncommittedChanges());
    this.scheduleRecovery?.();
  };

  App.prototype.save = function (opts) {
    return this._saveDocument(false, !!(opts && opts.silent));
  };
  App.prototype.saveAs = function () {
    return this._saveDocument(true, false);
  };
  App.prototype._setSavePause = function (message) {
    this._savePause = message;
    if (message) {
      clearTimeout(this._autoSaveT);
      this._autoSaveT = null;
      this._autoSavePending = false;
    }
    var file = this.dom && this.dom.stFile;
    if (!this._saveWarning && message && file && file.parentNode) {
      this._saveWarning = document.createElement('span');
      this._saveWarning.className = 'st-item';
      this._saveWarning.setAttribute('role', 'status');
      file.after(this._saveWarning);
    }
    if (this._saveWarning) {
      this._saveWarning.textContent = message;
      this._saveWarning.hidden = !message;
    }
  };

  App.prototype._confirmConvertedCopy = function () {
    return this.showDialog({
      title: '另存为 UTF-8 副本？',
      tone: 'warning',
      message: '原文件含有无法解码的字节。副本会保存当前看到的文本，包括替换字符。',
      buttons: [
        { id: 'cancel', label: '取消', default: true },
        { id: 'copy', label: '另存转换副本', primary: true }
      ]
    });
  };

  App.prototype._compareSaveConflict = async function (target, text, isCurrent) {
    var disk = await PF.read(target, { preview: true });
    if (!isCurrent()) return;
    var detail = disk && disk.error;
    if (disk && typeof disk.text === 'string') {
      var offset = 0, limit = Math.min(disk.text.length, text.length);
      while (offset < limit && disk.text[offset] === text[offset]) offset++;
      if (disk.text === text) detail = '当前文本与磁盘文本一致。';
      else {
        var start = Math.max(0, offset - 40);
        detail = '磁盘版本片段：\n' + disk.text.slice(start, offset + 200) +
          '\n\n当前文本片段：\n' + text.slice(start, offset + 200);
      }
    }
    await this.showDialog({ title: '比较保存内容', detail: detail || '无法读取磁盘版本。' });
  };

  App.prototype._saveDocument = function (saveAs, silent) {
    if (silent && this._savePause) return Promise.resolve(false);
    if (!this.commitActiveEdit()) return Promise.resolve(false);
    var active = this._activeSave, queue = this._saveQueue;
    if (!saveAs) {
      // Merge only adjacent ordinary saves so Save As keeps its place in the queue.
      var tail = queue[queue.length - 1];
      if (tail && !tail.saveAs) {
        tail.silent = tail.silent && silent;
        return tail.promise;
      }
      if (!tail && active && !active.saveAs && sameTarget(this, active) &&
          active.revision === this.doc.revision &&
          !(this.editor && this.editor.hasUncommittedChanges())) {
        active.silent = active.silent && silent;
        return active.promise;
      }
    }
    var request = { docId: this._docId, saveAs: saveAs, silent: silent };
    request.promise = new Promise(function (resolve) { request.resolve = resolve; });
    if (active) queue.push(request);
    else this._startSave(request, false);
    return request.promise;
  };

  App.prototype._startSave = function (request, queued) {
    var self = this;
    this._activeSave = request;
    this._savePromise = request.promise;
    this.updateChrome();
    request.resolve(this._writeSave(request, queued).finally(function () {
      if (self._activeSave !== request) return;
      var next = self._saveQueue.shift();
      if (next) self._startSave(next, true);
      else {
        self._activeSave = null;
        self._savePromise = null;
        self.updateChrome();
        self._resumeAutoSave();
      }
    }));
  };

  App.prototype._writeSave = async function (request, queued) {
    if (request.docId !== this._docId || (queued && !this.commitActiveEdit())) return false;
    if (request.silent && this._savePause) return false;
    var self = this;
    if (!this.filePath) {
      request.saveAs = true;
      request.silent = false;
    }
    var saveAs = request.saveAs;
    var snapshot = Object.assign(request, {
      path: this.filePath, name: this.fileName, mtime: this.fileMtime,
      version: this.fileVersion, format: this.fileFormat,
      revision: this.doc.revision, text: this.doc.serialize()
    });
    function isCurrent() {
      return sameTarget(self, snapshot);
    }
    var r, convertedCopy = false;
    var options = { sourcePath: snapshot.path, format: snapshot.format, expectedMtime: snapshot.mtime };
    if (snapshot.version) options.expectedVersion = snapshot.version;
    function pickCopy() {
      // A copy receives its own disk version when the selected destination is saved.
      var name = snapshot.name;
      var defaultPath = snapshot.path || undefined;
      if (convertedCopy) {
        name = name.replace(/(\.[^./\\]+)?$/, function (ext) { return '-UTF-8' + ext; });
        if (defaultPath) defaultPath = defaultPath.slice(0, defaultPath.length - snapshot.name.length) + name;
      }
      return PF.saveAs(name, snapshot.text, defaultPath, Object.assign({}, options, { convertedCopy: convertedCopy }));
    }
    try {
      if (snapshot.format && snapshot.format.lossy) {
        if (await self._confirmConvertedCopy() !== 'copy' || !isCurrent()) return false;
        saveAs = convertedCopy = true;
      }
      r = saveAs ? await pickCopy() : await PF.save(snapshot.path, snapshot.text, snapshot.mtime, false, options);
      while (isCurrent() && r && r.code === 'external-modified') {
        var target = r.path || snapshot.path;
        var versioned = Object.prototype.hasOwnProperty.call(r, 'observedVersion');
        var deleted = versioned && r.observedVersion === null;
        var buttons = [{ id: 'overwrite', label: deleted ? '重新创建' : '覆盖保存', danger: true, splitLeft: true }];
        if (versioned) {
          buttons.push({ id: 'copy', label: '另存副本' });
          if (!deleted) buttons.push({ id: 'compare', label: '比较' });
        }
        buttons.push({ id: 'cancel', label: '取消', primary: true, default: true });
        if (!self._savePause) {
          self._setSavePause('保存冲突，自动保存已暂停');
          if (request.silent) self.toast('磁盘文件已变化，自动保存已暂停。请手动保存处理。', 'error');
        }
        if (request.silent) return false;
        var choice = await self.showDialog({
          title: deleted ? '磁盘文件已被移动或删除' : '文件已在其他程序中修改',
          tone: 'danger',
          icon: 'i-alert',
          message: deleted ? '可以在原位置重新创建文件，或另存副本。' : '直接保存将会覆盖磁盘上的版本。',
          detail: target,
          buttons: buttons
        });
        if (!isCurrent()) return false;
        if (choice === 'compare') {
          await self._compareSaveConflict(target, snapshot.text, isCurrent);
        } else if (choice === 'copy') {
          saveAs = true;
          r = await pickCopy();
        } else if (choice === 'overwrite') {
          var targetName = r.name;
          var approval = Object.assign({}, options, { convertedCopy: convertedCopy });
          if (versioned) approval.expectedVersion = r.observedVersion;
          r = await PF.save(target, snapshot.text, snapshot.mtime, true, approval);
          if (saveAs && r) r = Object.assign({ path: target, name: targetName }, r);
        } else return false;
      }
    } catch (err) {
      if (isCurrent() && (!err || err.name !== 'AbortError')) self.toast('保存失败：' + (err && err.message || err), 'error');
      return false;
    }
    if (!isCurrent()) return false;
    if (r && r.error) {
      if (r.code === 'lossy-encoding' && !saveAs) self._setSavePause('编码无法无损保存，请另存副本');
      self.toast('保存失败：' + r.error, 'error');
      return false;
    }
    if (!r) return false;
    self.filePath = r.path || snapshot.path; self.fileName = r.name || snapshot.name;
    self.baseUrl = self.computeBaseUrl(self.filePath);
    if (self.baseUrl) self._imageBases.add(self.baseUrl);
    self.fileMtime = r.mtime == null ? (saveAs ? null : snapshot.mtime) : r.mtime;
    self.fileVersion = r.version || (saveAs ? null : snapshot.version);
    self.fileFormat = r.format || (saveAs ? null : snapshot.format);
    self._setSavePause('');
    self._savedRevision = snapshot.revision;
    self.syncDirty();
    self.updateTitle(); self.updateStatus();
    if (saveAs) self.refreshRecent();
    if (self.filePath && (saveAs || snapshot.path !== self.filePath)) {
      self.loadFolderForPath(self.filePath);
    } else if (self.folderData && self.folderData.files) {
      var file = self.folderData.files.find(function (item) { return item.path === self.filePath; });
      if (file) {
        if (Number.isFinite(r.bytes)) file.size = r.bytes;
        file.mtime = self.fileMtime;
        self.renderFilesList();
      }
    }
    if (!request.silent) self.toast(self.dirty ? '已保存；此后的修改仍未保存' : '已保存 ' + self.fileName);
    return true;
  };

  /* ---------------- incremental editing & block operations ---------------- */
  App.prototype._makeEmptyParagraph = function (line, hadNl) { return MF.DocumentModel.createEmptyParagraph(line, hadNl); };
  App.prototype._rawRange = function (idx, count) { return this.doc.serialize(idx, count); };

  var DEFAULT_RECEIPT_OPTIONS = {};
  App.prototype._applyModelReceipt = function (receipt, options) {
    if (!receipt || !receipt.ok) return false;
    var opts = options || DEFAULT_RECEIPT_OPTIONS;
    ++this._countsToken;
    // From here on the model is committed. A view error must not retry the edit.
    if (!opts.stage) this.syncDirty();
    try {
      if (this.editor && this.editor.hasDocSelection()) this.editor.clearDocSelection(false);
      this._refreshEditedRange(receipt, opts);
    } catch (error) {
      this._outlineClean = false;
      try {
        this.virt.setDocument(this.li, this.blocks, true);
        if (opts.scrollTop != null) this.virt.setScrollTop(opts.scrollTop);
      } catch (rebuildError) {
        this.toast('修改已保留，但视图刷新失败。请另存副本后重新打开。', 'error');
      }
    }
    if (!opts.stage) {
      try {
        this.reportEdit(receipt.idx);
        if (opts.history) this.updateChrome();
      } catch (error) {
        // A notification failure must not turn a committed edit into a rejected draft.
        console.error('Edit notification failed', error);
        this.toast('修改已保留，状态栏更新失败。请手动保存。', 'error');
      }
    }
    return true;
  };

  App.prototype._refreshEditedRange = function (receipt, opts) {
    var idx = receipt.idx, count = receipt.removedCount, delta = receipt.delta;
    if (receipt.fullRefresh) {
      // Keep surviving headings positioned until the scheduled outline rebuild.
      for (var oi = 0; oi < this.outline.length; oi++) {
        var headingIndex = this.doc.indexOfId(this.outline[oi].id);
        if (headingIndex >= 0) this.outline[oi].idx = headingIndex;
      }
      this._outlineClean = false;
    } else {
      if (!receipt.anyHeading && delta) {
        for (var i = 0; i < this.outline.length; i++) {
          if (this.outline[i].idx >= idx + count) this.outline[i].idx += delta;
        }
      }
      this._outlineClean = !receipt.anyHeading;
    }

    if (!opts.silent) {
      if (receipt.fullRefresh || receipt.touchesRefs || !this.virt.replaceRange) this.virt.setDocument(this.li, this.blocks);
      else this.virt.replaceRange(this.blocks, idx, count, receipt.inserted);

      if (receipt.fullRefresh && opts.scrollTop != null && opts.scrollTop !== this.virt.getScrollTop()) {
        this.virt.setScrollTop(opts.scrollTop);
        this.virt.render(true);
      }
      if (this.mode === 'source' && receipt.lineDelta) {
        var self = this, end = idx + receipt.insertedCount;
        this.virt.forEachMounted(function (el, i) {
          if (i < end) return;
          var gutter = el.querySelector('.mf-src-gutter');
          if (gutter) gutter.textContent = self._sourceGutter(i, gutter.textContent.split('\n').length);
        });
      }
    }
  };

  App.prototype._replaceBlocks = function (idx, count, blocks, silent, exact) {
    var receipt = this.doc.replaceBlocks(idx, count, blocks, { stage: true, exact: exact });
    return this._applyModelReceipt(receipt, { stage: true, silent: silent }) ? receipt.inserted : null;
  };

  App.prototype.applyEdit = function (idx, newRaw) { return this._splice(idx, newRaw, true); };

  App.prototype._splice = function (idx, newRaw, record) {
    var receipt = this.doc.applyEdit(idx, newRaw, record ? undefined : { record: false });
    return this._applyModelReceipt(receipt);
  };

  App.prototype.splitBlockIntoTwo = function (idx, leftMd, rightMd, splitOpts) {
    var receipt = this.doc.splitBlockIntoTwo(idx, leftMd, rightMd, { emptyBeforeRight: !!(splitOpts && splitOpts.emptyBeforeRight) });
    return this._applyModelReceipt(receipt) ? receipt.focusIndex : -1;
  };

  App.prototype.appendEmptyParagraphAfter = function (idx, ephemeral) {
    var receipt = this.doc.appendEmptyParagraphAfter(idx, ephemeral);
    return this._applyModelReceipt(receipt) ? receipt.focusIndex : -1;
  };

  App.prototype.insertEmptyParagraphBefore = function (idx) {
    var receipt = this.doc.insertEmptyParagraphBefore(idx);
    return this._applyModelReceipt(receipt) ? receipt.focusIndex : -1;
  };

  App.prototype.convertBlockToEmptyParagraph = function (idx) {
    return this._applyModelReceipt(this.doc.convertBlockToEmptyParagraph(idx));
  };

  App.prototype.removeEmptyBlockAt = function (idx) {
    return this._applyModelReceipt(this.doc.removeEmptyBlockAt(idx));
  };

  App.prototype.mergeBlocks = function (firstIdx, lastIdx, mergedRaw) {
    var receipt = this.doc.mergeBlocks(firstIdx, lastIdx, mergedRaw);
    return this._applyModelReceipt(receipt) ? receipt.focusIndex : -1;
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

  App.prototype.applyBatchReplace = function (replaceBlock) {
    if (!this.blocks.length) return 0;
    var savedScroll = this.virt.getScrollTop();
    var receipt = this.doc.applyBatchReplace(replaceBlock);
    return this._applyModelReceipt(receipt, { scrollTop: savedScroll }) ? receipt.totalReplaced : 0;
  };

  App.prototype.scheduleAutoSave = function () {
    this.scheduleRecovery?.();
    clearTimeout(this._autoSaveT);
    this._autoSaveT = null;
    if (this._savePause || !this.settings.autoSave || !this.filePath || !this.dirty) {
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
      if (self._activeSave || self._saveQueue.length) return;
      if (self._savePause || !self.settings.autoSave || !self.filePath || !self.dirty) {
        self._autoSavePending = false;
        return;
      }
      if (self._modalResolve || self._transitioning || (self.editor && self.editor.isEditing())) return;
      self._autoSavePending = false;
      self.save({ silent: true });
    });
  };

  App.prototype._replayHistory = function (undo) {
    if (this.editor && this.editor.isEditing()) return this.editor.nativeHistory(undo ? 'undo' : 'redo');
    var receipt = undo ? this.doc.undo() : this.doc.redo();
    return this._applyModelReceipt(receipt, { history: true });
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
