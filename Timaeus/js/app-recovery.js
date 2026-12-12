// Each open document owns a separate queue so a late write cannot outlive its cleanup.
(function (global) {
  'use strict';
  var App = global.MF.App, PF = global.PF;
  if (!PF?.recovery) return;

  async function request(op, data) {
    var result = await PF.recovery(op, data);
    if (result?.error) throw new Error(result.error);
    return result;
  }

  App.prototype.initRecovery = function () {
    var byId = App._internal.byId;
    byId('recovery-controls').classList.remove('hidden');
    byId('set-recovery').onchange = async event => {
      this.settings.recovery = event.target.checked;
      await this.saveSettings();
      this.scheduleRecovery();
    };
    var welcome = byId('recover-welcome');
    welcome.onclick = byId('manage-drafts').onclick = () => this.manageDrafts();
    this.refreshDrafts = async () => {
      var drafts = await request('list');
      welcome.textContent = '恢复草稿（' + drafts.length + '）';
      welcome.classList.toggle('hidden', !drafts.length);
      return drafts;
    };
    this.refreshDrafts().catch(() => this.toast('无法读取恢复目录', 'error'));
  };

  App.prototype.endRecovery = function () {
    var session = this._draft;
    if (!session) return;
    this._draft = null;
    clearTimeout(session.timer);
    return session.tail.then(async () => {
      if (session.id) await request('remove', { id: session.id });
    }).catch(() => this.toast('清理草稿失败，请检查恢复目录', 'error'));
  };

  App.prototype.scheduleRecovery = function () {
    if (!this.dirty) return this.endRecovery();
    if (!this.settings?.recovery) {
      clearTimeout(this._draft?.timer);
      return;
    }
    var session = this._draft || (this._draft = { tail: Promise.resolve() });
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      session.tail = session.tail.then(async () => {
        if (this._draft !== session || !this.dirty || !this.settings.recovery) return;
        if (this.doc.charCount > 8388608) throw new Error('草稿超过 8 MiB，未备份');
        var editing = this.editor.hasUncommittedChanges();
        var edit = editing && this.editor.snapshotEdit();
        if (editing && !edit) return;
        var text = this.doc.serializeDraft(edit);
        if (new Blob([text]).size > 8388608) throw new Error('草稿超过 8 MiB，未备份');
        var receipt = await request('write', { id: session.id, name: this.fileName,
          source: this.filePath, version: this.fileVersion, revision: this.doc.revision,
          documentId: this._docId, text: text });
        session.id = receipt.id;
        session.failed = false;
      }).catch(err => {
        if (!session.failed && this._draft === session) this.toast('草稿备份失败：' + err.message, 'error');
        session.failed = true;
      });
    }, 1200);
  };

  App.prototype.restoreDraft = async function (id) {
    return this.replaceDocument(async () => {
      var data = await request('read', { id: id });
      if (!await this.openDoc({ name: '恢复-' + data.name, text: data.text, assetBase: data.assetBase })) return false;
      this._savedRevision = -1;
      this.syncDirty();
      this.updateTitle();
      var warnings = [];
      if (data.sourceChanged) warnings.push('原件已变化或无法读取，已恢复为单独副本');
      if (data.imageWarning) warnings.push('部分图片无法恢复，请核对原目录');
      if (warnings.length) this.toast(warnings.join('。'), 'error');
      return true;
    });
  };

  App.prototype.manageDrafts = async function () {
    try {
      var drafts = await this.refreshDrafts(), i = 0;
      if (!drafts.length) return this.toast('暂无可恢复的草稿');
      while (drafts.length) {
        var item = drafts[i % drafts.length];
        var buttons = [{ id: 'delete', label: '删除', dangerGhost: true, splitLeft: true }];
        if (drafts.length > 1) buttons.push({ id: 'next', label: '下一份' });
        buttons.push({ id: 'cancel', label: '关闭', default: true });
        if (!item.damaged) buttons.push({ id: 'restore', label: '恢复为副本', primary: true });
        var choice = await this.showDialog({ title: '恢复草稿（' + (i % drafts.length + 1) + '/' + drafts.length + '）',
          message: item.name, detail: new Date(item.time).toLocaleString() + ' · ' + (item.source || '未命名') +
            '\n恢复后请另存副本。原文件不会被覆盖，历史草稿保留至手动删除。', buttons: buttons });
        if (choice === 'restore') return await this.restoreDraft(item.id);
        if (choice === 'next') { i++; continue; }
        if (choice !== 'delete') return;
        if (await this.showDialog({ title: '永久删除这份草稿？', message: item.name, buttons: [
          { id: 'cancel', label: '取消', default: true }, { id: 'delete', label: '永久删除', dangerGhost: true }
        ] }) === 'delete') {
          await request('remove', { id: item.id });
          drafts = await this.refreshDrafts();
        }
      }
    } catch (err) { this.toast('草稿操作失败：' + err.message, 'error'); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
