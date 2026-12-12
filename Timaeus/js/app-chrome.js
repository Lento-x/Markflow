/*!
 * Timaeus - UI chrome, sidebar, settings, export, dialogs & menus
 */
(function (global) {
  'use strict';

  var MF = global.MF;
  var PF = global.PF;
  var App = MF && MF.App;
  if (!App) return;
  var H = App._internal;
  var byId = H.byId;
  var DEFAULTS = H.DEFAULTS;
  var THEME_NAMES = H.THEME_NAMES;
  var TYPORA_THEME_NAMES = { github: 'GitHub', newsprint: 'Newsprint', night: 'Night', pixyll: 'Pixyll', whitey: 'Whitey' };

  var EXPORT_CSS = 'body{font-family:var(--prose-font);font-size:var(--font-size);line-height:var(--line-height);color:var(--fg);background-color:var(--bg);background-image:var(--bg-image);max-width:var(--line-width);margin:40px auto;padding:0 24px}body>*:first-child{margin-top:0}p{margin:0 0 1em}h1,h2,h3,h4,h5,h6{font-family:var(--heading-font);line-height:1.34;margin:1.7em 0 .6em}h1,h2{border-bottom:var(--heading-rule)}h1{font-size:var(--h1-size);padding-bottom:.28em;margin:calc(2.65 * var(--font-size)) 0 calc(1.1 * var(--font-size))}h2{font-size:var(--h2-size);padding-bottom:.22em;margin:calc(2.2 * var(--font-size)) 0 calc(1 * var(--font-size))}h3{font-size:var(--h3-size);margin:calc(1.85 * var(--font-size)) 0 calc(.8 * var(--font-size))}h4{font-size:var(--h4-size);margin:calc(1.65 * var(--font-size)) 0 calc(.72 * var(--font-size))}h5,h6{margin:calc(1.5 * var(--font-size)) 0 calc(.65 * var(--font-size))}h5{font-size:var(--h5-size)}h6{font-size:var(--h6-size);color:var(--muted)}h1+h2,h1+h3,h2+h3,h3+h4{margin-top:calc(1.15 * var(--font-size))}ul,ol{margin:1em 0 1.15em;padding-left:1.7em}li{margin:.36em 0}.mf-tight .mf-li{margin:.24em 0}.mf-tight .mf-li>.mf-p{margin:0}.mf-li>*:first-child{margin-top:0}.mf-li>*:last-child{margin-bottom:0}.mf-li-task{list-style:none;margin-left:-1.4em}.mf-li-task>p:first-of-type{display:inline;margin:0}code{font-family:var(--mono-font);background:var(--code-bg);border:1px solid var(--border);padding:.1em .38em;border-radius:5px;font-size:.88em}pre{background:var(--code-bg);border:1px solid var(--border);border-radius:var(--code-radius);padding:13px 15px;overflow:auto;margin:1.25em 0}pre code{background:none;border:none;padding:0}blockquote{border-left:var(--quote-border-w) solid color-mix(in srgb,var(--muted) 34%,transparent);margin:1.25em 0 1.25em .75em;padding:.22em 0 .22em 1.05em;color:inherit}blockquote>*:first-child{margin-top:0}blockquote>*:last-child{margin-bottom:0}blockquote>p{margin:.55em 0}table{border-collapse:collapse;width:100%;margin:1.25em 0}th,td{border:var(--table-border-w) solid var(--border);padding:7px 13px;min-width:3em;height:calc(1lh + 14px + var(--table-border-w))}thead tr{background:var(--table-head-bg,color-mix(in srgb,var(--fg) 7.5%,transparent))}th{background:transparent;font-weight:650}tbody tr:nth-child(odd){background:transparent}tbody tr:nth-child(even){background:var(--table-stripe,color-mix(in srgb,var(--fg) 5.5%,transparent))}img{max-width:100%}hr{border:none;border-top:2px solid var(--border);margin:1.85em 0}a{color:var(--accent);text-decoration:var(--link-underline)}mark{background:var(--mark)}.mf-code-bar,.mf-table-tools{display:none}.mf-hash{display:none}.mf-task{margin-right:.5em}.mf-fnref{font-size:.75em;line-height:0}.mf-fnref a{text-decoration:none}.mf-fnref a::before{content:"["}.mf-fnref a::after{content:"]"}.t-k{color:var(--tok-k);font-weight:600}.t-s{color:var(--tok-s)}.t-c{color:var(--tok-c);font-style:italic}.t-n{color:var(--tok-n)}.t-f{color:var(--tok-f)}.t-t{color:var(--tok-t)}.t-b{color:var(--tok-b)}.t-a{color:var(--tok-a)}.t-v{color:var(--tok-v)}.t-d{color:var(--tok-d)}.t-h{color:var(--tok-h);font-weight:600}.mf-frontmatter pre{white-space:pre-wrap}.mf-math-raw{font-family:var(--mono-font);text-align:left}@media print{body{margin:0;max-width:none}pre,blockquote,table{break-inside:avoid}}';

  var HELP_GROUPS = [
    {
      cat: 'shortcuts', title: '文件与工作区',
      items: [
        { label: '新建文档', keys: ['Ctrl', 'N'] },
        { label: '新建独立窗口（同时编辑多个文档）', keys: ['Ctrl', 'Shift', 'N'] },
        { label: '在已打开的多个窗口间切换', keys: ['Ctrl', 'F6'], altKeys: ['Ctrl', 'Shift', 'F6'] },
        { label: '打开本地文件（支持多选并在新窗口同时打开）', keys: ['Ctrl', 'O'] },
        { label: '打开文件夹工作区', keys: ['Ctrl', 'Shift', 'O'] },
        { label: '保存当前文档', keys: ['Ctrl', 'S'] },
        { label: '另存为', keys: ['Ctrl', 'Shift', 'S'] },
        { label: '打印文档', keys: ['Ctrl', 'P'] },
        { label: '打开偏好设置', keys: ['Ctrl', ','] },
        { label: '操作指南与快捷键', keys: ['F1'], altKeys: ['Ctrl', '?'] },
        { label: '关闭当前窗口', keys: ['Ctrl', 'W'] },
        { label: '退出程序', keys: ['Ctrl', 'Q'] }
      ]
    },
    {
      cat: 'shortcuts', title: '编辑与查找替换',
      items: [
        { label: '撤销（含跨块拆分/合并/全篇替换）', keys: ['Ctrl', 'Z'] },
        { label: '重做', keys: ['Ctrl', 'Shift', 'Z'], altKeys: ['Ctrl', 'Y'] },
        { label: '查找文本（大小写 Alt+C · 全字 Alt+W · 正则 Alt+R）', keys: ['Ctrl', 'F'] },
        { label: '查找并替换（Enter 替换单处 · Ctrl+Enter 全部替换）', keys: ['Ctrl', 'H'] },
        { label: '跳至下一处 / 上一处匹配', keys: ['F3'], altKeys: ['Shift', 'F3'] },
        { label: '复制选区为 Markdown 源码', keys: ['Ctrl', 'Shift', 'C'] },
        { label: '粘贴为纯文本', keys: ['Ctrl', 'Shift', 'V'] },
        { label: '段落内硬换行（不新建段落）', keys: ['Shift', 'Enter'] },
        { label: '完成代码块/公式块编辑并续写新段', keys: ['Ctrl', 'Enter'] }
      ]
    },
    {
      cat: 'shortcuts', title: '段落与块级结构',
      items: [
        { label: '一级至六级标题（再按退回正文）', keys: ['Ctrl', '1…6'] },
        { label: '插入 / 转换表格', keys: ['Ctrl', 'T'] },
        { label: '插入代码块', keys: ['Ctrl', 'Shift', 'K'] },
        { label: '插入数学公式块', keys: ['Ctrl', 'Shift', 'M'] },
        { label: '引用块（再按取消引用）', keys: ['Ctrl', 'Shift', 'Q'] },
        { label: '无序列表', keys: ['Ctrl', 'Shift', ']'] },
        { label: '有序列表', keys: ['Ctrl', 'Shift', '['] },
        { label: '列表 / 代码缩进与反缩进', keys: ['Tab'], altKeys: ['Shift', 'Tab'] }
      ]
    },
    {
      cat: 'shortcuts', title: '行内格式与多媒体',
      items: [
        { label: '加粗', keys: ['Ctrl', 'B'] },
        { label: '斜体', keys: ['Ctrl', 'I'] },
        { label: '下划线', keys: ['Ctrl', 'U'] },
        { label: '行内代码', keys: ['Ctrl', 'Shift', '`'] },
        { label: '删除线', keys: ['Alt', 'Shift', '5'] },
        { label: '高亮标记', keys: ['Ctrl', 'Shift', 'H'] },
        { label: '插入或编辑超链接', keys: ['Ctrl', 'K'] },
        { label: '插入脚注引用（光标触及时展开 [^ 和 ] 界定符）', keys: ['Ctrl', 'Shift', 'F'] },
        { label: '插入图片地址', keys: ['Ctrl', 'Shift', 'I'] }
      ]
    },
    {
      cat: 'shortcuts', title: '视图、主题与阅读模式',
      items: [
        { label: '切换实时预览 / 源代码模式', keys: ['Ctrl', '/'] },
        { label: '显示 / 隐藏侧边栏', keys: ['Ctrl', '\\'] },
        { label: '侧边栏：切换至「大纲」视图', keys: ['Ctrl', 'Shift', '1'] },
        { label: '侧边栏：切换至「文件」树视图', keys: ['Ctrl', 'Shift', '2'] },
        { label: '专注模式（弱化非当前段落）', keys: ['F8'] },
        { label: '打字机模式（光标保持纵向居中）', keys: ['F9'] },
        { label: '选择外观主题面板', keys: ['Ctrl', 'Shift', 'L'] },
        { label: '放大 / 缩小 / 重置正文字号', keys: ['Ctrl', '+ / - / 0'], note: '亦支持按住 Ctrl 滚动鼠标滚轮缩放' },
        { label: '跳至文档顶部 / 底部', keys: ['Ctrl', 'Home / End'] }
      ]
    },
    {
      cat: 'syntax', title: '块级实时语法触发（行首输入即转换）',
      items: [
        { label: '一至六级标题', code: '# 空格 ～ ###### 空格' },
        { label: '无序列表', code: '- 空格 / * 空格 / + 空格' },
        { label: '有序列表', code: '1. 空格' },
        { label: '可勾选任务列表', code: '- [ ] 空格 / - [x] 空格' },
        { label: '引用块', code: '> 空格' },
        { label: '交互式语法高亮代码块', code: '```语言 + 回车' },
        { label: 'Mermaid 实时流程图', code: '```mermaid + 回车' },
        { label: 'KaTeX 数学公式块（双栏实时预览）', code: '$$ + 回车' },
        { label: '快速生成表格', code: '| 列1 | 列2 | + 回车' },
        { label: '水平分割线（兼容中文破折号）', code: '--- 或 —— + 回车' }
      ]
    },
    {
      cat: 'syntax', title: '行内实时语法触发（闭合定界符即渲染）',
      items: [
        { label: '粗体 / 斜体 / 粗斜体', code: '**粗体** · *斜体* · ***粗斜***' },
        { label: '删除线 / 高亮 / 行内代码', code: '~~删除线~~ · ==高亮== · `代码`' },
        { label: '行内 LaTeX 数学公式', code: '$E = mc^2$' },
        { label: '超链接 / 图片', code: '[文本](URL) · ![描述](图片路径)' },
        { label: '脚注引用与脚注定义', code: '[^1] 与行首 [^1]: 说明' },
        { label: '中英文括号选区自动包裹', code: '选中文字后按 【 ( 「 《 “ `' }
      ]
    },
    {
      cat: 'tips', title: '高效写作交互与鼠标技巧',
      items: [
        { label: '打开超链接或跳转到脚注定义', code: 'Ctrl + 单击链接 / [序号]', note: '普通单击或光标移近脚注 [6] 自动展开 [^6] 界定符并可修改；按住 Ctrl + 单击跳转到对应脚注定义' },
        { label: '截图自动落盘', code: 'Ctrl + V 粘贴剪贴板图片', note: '自动存入文档同目录的 .assets/ 并插入相对路径' },
        { label: '智能网址成链', code: '选中文字后 Ctrl + V 粘贴网址', note: '自动将所选文字包装为 [所选文字](网址)' },
        { label: '修改已渲染格式源码或公式', code: '光标移近文本 / 双击行内公式', note: '光标靠近自动浮现源码定界符；双击公式弹窗编辑' },
        { label: '表格快捷导航与扩行', code: 'Tab / Shift+Tab / Enter / 右键菜单', note: '表尾按 Tab 或 Enter 自动新增一行；长表格滚动时顶部工具条自动吸顶悬浮，单元格右键同样提供全部表格操作' },
        { label: '拖放打开或插图', code: '拖入多个 .md 文件或图片', note: '拖入多个文档自动在多窗口同时打开；编辑中拖入图片直接插入正文' },
        { label: '多窗口同时阅读与编辑', code: 'Ctrl+O / 侧边栏 Ctrl+单击', note: '已打开文档时再打开其他文件自动新建窗口；文件树悬停按钮或中键也可新窗口打开' },
        { label: '定位磁盘文件与查看性能统计', code: '点击底部路径 / 点击底部词数', note: '点击路径在资源管理器定位；点击词数查看行数与存活 DOM 节点' }
      ]
    }
  ];

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }


  /* ---------------- modes / theme / sidebar (Outline + Files) ---------------- */
  App.prototype.refreshView = function () {
    if (!this.commitActiveEdit()) return false;
    if (this.editor) this.editor.clearDocSelection(false);
    var oldTop = this.virt.visibleRange().first;
    var anchor = this.doc.sourceLineOf(Math.max(0, oldTop));
    var repartitioned = this.doc.setSyntax(this.settings);
    this.virt.setDocument(this.li, this.doc.blocks, true);
    if (repartitioned) {
      var idx = this.doc.sourceLines.indexAt(anchor - 1);
      if (idx !== oldTop) this.virt.scrollToIndex(idx, 'start');
      this.editor.lastIndex = -1;
      this.buildOutline();
      this.updateStatus(true);
      if (this.finder) this.finder.onDocumentEdit();
    }
    return true;
  };

  App.prototype.setMode = function (m) {
    if (this.mode === m) return;
    var anchorBlock = this.editor.isEditing() ? this.editor.editing : (this.virt && this.blocks.length ? this.virt.visibleRange().first : 0);
    if (!this.commitActiveEdit()) return;
    this.editor.clearDocSelection(false);
    this.mode = m;
    document.body.classList.toggle('source-mode', m === 'source');
    this.dom.stMode.textContent = m === 'source' ? '源码' : '实时';
    this.updateChrome();
    this.virt.setDocument(this.li, this.doc.blocks, true);
    if (this.blocks.length && anchorBlock > 0) {
      this.virt.scrollToIndex(Math.min(anchorBlock, this.blocks.length - 1), 'start');
    }
  };
  App.prototype.toggleSource = function () { this.setMode(this.mode === 'live' ? 'source' : 'live'); };

  App.prototype.toggleFocusMode = function () {
    this.settings.focusMode = !this.settings.focusMode;
    this.applySettings(); this.saveSettings(); this.syncSettingsUI();
    this.toast(this.settings.focusMode ? '已开启专注模式 (F8)' : '已关闭专注模式');
  };
  App.prototype.toggleTypewriter = function () {
    this.settings.typewriter = !this.settings.typewriter;
    this.applySettings(); this.saveSettings(); this.syncSettingsUI();
    if (this.settings.typewriter && this.editor) this.editor.keepTypewriterScroll();
    this.toast(this.settings.typewriter ? '已开启打字机模式 (F9)' : '已关闭打字机模式');
  };
  App.prototype.toggleToolbar = function () {
    this.settings.showToolbar = this.settings.showToolbar === false;
    this.applySettings(); this.saveSettings(); this.syncSettingsUI();
    this.virt.invalidateAll();
  };

  App.prototype.setTheme = function (t) {
    var imported = isTyporaTheme(t) && this.typoraThemes?.[t.slice(7)];
    if (!imported && (typeof t !== 'string' || !Object.prototype.hasOwnProperty.call(THEME_NAMES, t))) t = DEFAULTS.theme;
    if (!this.commitActiveEdit()) return false;
    this.editor.clearDocSelection(false);
    this.settings.theme = t;
    this.saveSettings();
    this.applyTheme(t);
    this.syncSettingsUI();
    this.refreshSettingsView();
    return true;
  };
  function isTyporaTheme(t) { return typeof t === 'string' && t.startsWith('typora:') && t.length > 7; }

  App.prototype.themeForDisplay = function () {
    var theme = this.settings.theme;
    return this._typoraReady && isTyporaTheme(theme) && !this.typoraThemes?.[theme.slice(7)]
      ? DEFAULTS.theme : theme;
  };
  App.prototype.applyTheme = function (t) {
    var vars = isTyporaTheme(t) && this.typoraThemes?.[t.slice(7)];
    if (isTyporaTheme(t) && !vars) {
      if (!this._typoraReady) return;
      t = DEFAULTS.theme;
    }
    var root = document.documentElement;
    if (this._themeKeys) { this._themeKeys.forEach(function (k) { root.style.removeProperty(k); }); this._themeKeys = null; }
    if (vars) {
      this._themeKeys = Object.keys(vars);
      this._themeKeys.forEach(function (k) { root.style.setProperty(k, vars[k]); });
    }
    root.setAttribute('data-theme', vars ? 'typora' : t);
    if (global.mermaid) {
      var theme = vars ? vars['--mermaid-theme'] || 'default' : (/^(dark|nord|terminal)$/.test(t) ? 'dark' : 'default');
      try { global.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: theme }); } catch (e) {}
    }
    if (PF.setThemeBg) {
      try {
        var rgb = getComputedStyle(document.body).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
        var bg = rgb ? '#' + rgb.slice(1).map(function (n) { return Number(n).toString(16).padStart(2, '0'); }).join('') : null;
        Promise.resolve(PF.setThemeBg(bg)).catch(function () {});
      } catch (e) {}
    }
  };
  App.prototype.loadTyporaThemes = async function () {
    var raw;
    try { raw = await PF.typoraRaw(); } catch (e) {}
    if (raw && raw.files) {
      this.typoraThemes = Object.create(null);
      Object.keys(raw.files).forEach(function (key) {
        if (key.indexOf('/') >= 0 || !/\.css$/.test(key) || /\.dark\.css$/.test(key)) return;
        try {
          this.typoraThemes[key.replace(/\.css$/, '')] = MF.Typora.compile(MF.Typora.resolve(raw.files[key], raw.files, key, 0));
        } catch (e) {}
      }, this);
    }
    this._typoraReady = true;
    this.applyTheme(this.settings.theme);
    this.buildThemeMenu();
    this.syncSettingsUI();
    this.refreshSettingsView();
  };
  App.prototype.themeName = function (t) {
    if (Object.prototype.hasOwnProperty.call(THEME_NAMES, t)) return THEME_NAMES[t];
    var name = t && t.indexOf('typora:') === 0 ? t.slice(7) : t;
    if (!name) return THEME_NAMES.light;
    var key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(TYPORA_THEME_NAMES, key)
      ? TYPORA_THEME_NAMES[key] : name.charAt(0).toUpperCase() + name.slice(1);
  };
  App.prototype.toggleTheme = function (trigger) { this.toggleMenu('theme-menu', true, trigger); };

  App.prototype.bindSidebar = function () {
    var self = this, d = this.dom;
    d.outlineList.addEventListener('click', function (e) {
      var it = e.target.closest('.ol-item'); if (!it) return;
      var id = parseInt(it.getAttribute('data-id'), 10);
      var idx = self.indexOfId(id); if (idx < 0) return;
      self.virt.scrollToIndex(idx, 'start');
      if (self._activeOutlineBtn && self._activeOutlineBtn !== it) {
        self._activeOutlineBtn.classList.remove('active');
        self._activeOutlineBtn.removeAttribute('aria-current');
      }
      it.classList.add('active');
      it.setAttribute('aria-current', 'location');
      self._activeOutlineBtn = it;
    });
    if (d.outlineFilter) {
      d.outlineFilter.addEventListener('input', function () {
        self.outlineQuery = this.value.trim().toLowerCase();
        self.renderOutline();
      });
    }
    if (d.filesFilter) {
      d.filesFilter.addEventListener('input', function () {
        self.filesQuery = this.value.trim().toLowerCase();
        self.renderFilesList();
      });
    }
    if (d.filesList) {
      d.filesList.addEventListener('click', function (e) {
        var newWinBtn = e.target.closest('[data-open-new-win]');
        if (newWinBtn) {
          e.stopPropagation();
          self.newWindow(newWinBtn.getAttribute('data-open-new-win'));
          return;
        }
        var btn = e.target.closest('[data-file-path]');
        if (!btn) return;
        var p = btn.getAttribute('data-file-path');
        if (e.ctrlKey || e.metaKey || e.shiftKey) self.newWindow(p);
        else self.openPath(p);
      });
      d.filesList.addEventListener('auxclick', function (e) {
        if (e.button !== 1) return;
        var btn = e.target.closest('[data-file-path]');
        if (btn) { e.preventDefault(); self.newWindow(btn.getAttribute('data-file-path')); }
      });
    }
  };

  App.prototype.showSidebarTab = function (tab) {
    this.sidebarTab = tab === 'files' ? 'files' : 'outline';
    this.dom.outline.classList.remove('hidden');
    var isFiles = this.sidebarTab === 'files';
    this.dom.paneOutline.classList.toggle('hidden', isFiles);
    this.dom.paneFiles.classList.toggle('hidden', !isFiles);
    this.dom.tabOutline.classList.toggle('active', !isFiles);
    this.dom.tabOutline.setAttribute('aria-selected', !isFiles ? 'true' : 'false');
    this.dom.tabFiles.classList.toggle('active', isFiles);
    this.dom.tabFiles.setAttribute('aria-selected', isFiles ? 'true' : 'false');
    if (!isFiles) this.buildOutline();
    else this.renderFilesList();
    this.updateChrome();
    this.virt.invalidateAll();
  };

  App.prototype.toggleOutline = function () {
    this.dom.outline.classList.toggle('hidden');
    if (!this.dom.outline.classList.contains('hidden')) {
      if (this.sidebarTab === 'files') this.renderFilesList();
      else this.buildOutline();
    }
    this.updateChrome();
    this.virt.invalidateAll();
  };

  App.prototype.renderFilesList = function () {
    var d = this.dom;
    if (!d.filesList) return;
    if (!this.folderData || !this.folderData.files) {
      d.folderName.textContent = '未打开文件夹';
      d.filesList.innerHTML = '<div class="ol-empty">打开任意本地 Markdown 文件后会自动列出同目录文档，也可点击上方「打开目录」。</div>';
      return;
    }
    d.folderName.textContent = this.folderData.name || this.folderData.root;
    d.folderName.title = this.folderData.root || '';
    var q = this.filesQuery;
    var list = this.folderData.files.filter(function (f) {
      return !q || f.rel.toLowerCase().indexOf(q) >= 0;
    });
    if (!list.length) {
      d.filesList.innerHTML = '<div class="ol-empty">' + (this.folderData.partial ? '部分目录读取失败' : this.folderData.truncated ? '已达到扫描上限' : q ? '无匹配文件' : '该目录下暂无 Markdown 文件') + '</div>';
      return;
    }
    var h = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var isCurrent = this.filePath && f.path.toLowerCase() === this.filePath.toLowerCase();
      var large = f.size >= 2 * 1048576;
      h.push(
        '<div class="file-row' + (isCurrent ? ' active' : '') + '">' +
          '<button type="button" class="file-item' + (isCurrent ? ' active' : '') + '" data-file-path="' + MF.escapeHtml(f.path) + '" title="' + MF.escapeHtml(f.rel + ' · ' + formatBytes(f.size) + '（Ctrl+点击或中键在新窗口打开）') + '">' +
            '<svg class="ic file-ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-doc"/></svg>' +
            '<span class="file-label">' + MF.escapeHtml(f.rel) + '</span>' +
            '<span class="file-size' + (large ? ' large' : '') + '">' + formatBytes(f.size) + '</span>' +
          '</button>' +
          '<button type="button" class="file-newwin" data-open-new-win="' + MF.escapeHtml(f.path) + '" title="在新窗口中打开" aria-label="在新窗口中打开 ' + MF.escapeHtml(f.name) + '">↗</button>' +
        '</div>'
      );
    }
    if (this.folderData.partial) h.push('<div class="ol-empty">部分目录或文件读取失败</div>');
    if (this.folderData.truncated) h.push('<div class="ol-empty">已达到扫描深度或文件数量上限</div>');
    d.filesList.innerHTML = h.join('');
  };

  App.prototype.buildOutline = function () {
    var out = [];
    for (var i = 0; i < this.doc.blockCount(); i++) {
      var b = this.doc.getBlock(i);
      if (b.type === 'heading') {
        out.push({ id: b.id, idx: i, level: b.level || 1, text: b.text || MF.stripInline(MF.blockText(this.li, b)) });
      }
    }
    this.outline = out;
    this.renderOutline();
  };

  App.prototype.renderOutline = function () {
    var el = this.dom.outlineList;
    this._outlineBtnById = null;
    this._activeOutlineBtn = null;
    if (!this.outline.length) { el.innerHTML = '<div class="ol-empty">无标题</div>'; return; }
    var q = this.outlineQuery;
    var filtered = q ? this.outline.filter(function (o) { return (o.text || '').toLowerCase().indexOf(q) >= 0; }) : this.outline;
    if (!filtered.length) { el.innerHTML = '<div class="ol-empty">无匹配标题</div>'; return; }
    var h = [], cap = Math.min(filtered.length, 4000);
    var minLevel = 6;
    for (var m = 0; m < cap; m++) if (filtered[m].level < minLevel) minLevel = filtered[m].level;
    for (var i = 0; i < cap; i++) {
      var o = filtered[i];
      var pad = Math.max(0, o.level - minLevel) * 13;
      h.push('<button type="button" class="ol-item ol-lvl-' + o.level + '" data-id="' + o.id + '" data-level="' + o.level + '" style="padding-left:' + (10 + pad) + 'px" title="' + MF.escapeHtml(o.text) + '">' + MF.escapeHtml(o.text || '(空)') + '</button>');
    }
    if (filtered.length > cap) h.push('<div class="ol-empty">… 其余 ' + (filtered.length - cap) + ' 个标题</div>');
    el.innerHTML = h.join('');
    var map = new Map();
    var btns = el.querySelectorAll('.ol-item');
    for (var bIdx = 0; bIdx < btns.length; bIdx++) {
      map.set(+btns[bIdx].getAttribute('data-id'), btns[bIdx]);
    }
    this._outlineBtnById = map;
    if (this.virt && this.blocks.length) this.updateOutlineActive(this.virt.visibleRange().first);
  };

  App.prototype.updateOutlineActive = function (first) {
    if (!this.outline.length || !this.dom.outlineList || !this._outlineBtnById) return;
    if (this.dom.outline && (this.dom.outline.classList.contains('hidden') || this.sidebarTab !== 'outline')) return;
    var lo = 0, hi = this.outline.length - 1, current = null;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (this.outline[mid].idx <= first) { current = this.outline[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    var activeBtn = current ? (this._outlineBtnById.get(current.id) || null) : null;
    if (this._activeOutlineBtn && this._activeOutlineBtn !== activeBtn) {
      this._activeOutlineBtn.classList.remove('active');
      this._activeOutlineBtn.removeAttribute('aria-current');
    }
    if (activeBtn && this._activeOutlineBtn !== activeBtn) {
      activeBtn.classList.add('active');
      activeBtn.setAttribute('aria-current', 'location');
    }
    this._activeOutlineBtn = activeBtn;
    if (activeBtn) {
      var listEl = this.dom.outlineList;
      var top = activeBtn.offsetTop - listEl.offsetTop;
      if (top < listEl.scrollTop || top + activeBtn.offsetHeight > listEl.scrollTop + listEl.clientHeight) {
        activeBtn.scrollIntoView({ block: 'nearest' });
      }
    }
  };
  App.prototype.scheduleOutline = function () { var self = this; clearTimeout(this._olT); this._olT = setTimeout(function () { self.buildOutline(); }, 400); };

  App.prototype.scrollToAnchor = function (anchor) {
    if (!anchor) return false;
    if (/^h-(\d+)$/.test(anchor)) {
      var hid = parseInt(anchor.slice(2), 10);
      var hIdx = this.indexOfId(hid);
      if (hIdx >= 0) { this.virt.scrollToIndex(hIdx, 'start'); return true; }
    }
    var footnote = /^(fn|fnref)-(.+)$/.exec(anchor);
    if (footnote && this.settings.footnotes !== false) {
      var definition = footnote[1] === 'fn';
      var needle = '[^' + footnote[2] + ']' + (definition ? ':' : '');
      var renderedId = 'id="' + MF.escapeHtml(anchor) + '"';
      var opts = this.renderOpts();
      for (var i = 0; i < this.doc.blockCount(); i++) {
        var b = this.doc.getBlock(i);
        if (definition && !/^(footnote|quote|list)$/.test(b.type)) continue;
        if (/^(blank|code|html|refdef)$/.test(b.type) || !MF.blockText(this.li, b).includes(needle)) continue;
        if (!MF.renderBlock(this.li, b, opts, 0).includes(renderedId)) continue;
        this.virt.scrollToIndex(i, 'center');
        var target = document.getElementById(anchor);
        if (target) target.scrollIntoView({ block: 'nearest' });
        return true;
      }
    }
    // Match heading text slug
    var cleanSlug = decodeURIComponent(anchor).toLowerCase().replace(/\s+/g, '-');
    for (var k = 0; k < this.outline.length; k++) {
      var oSlug = (this.outline[k].text || '').toLowerCase().replace(/\s+/g, '-');
      if (oSlug === cleanSlug) {
        this.virt.scrollToIndex(this.outline[k].idx, 'start');
        return true;
      }
    }
    return false;
  };

  /* ---------------- counts / status / stats popover ---------------- */
  App.prototype.scheduleCounts = function () { var self = this; clearTimeout(this._cntT); this._cntT = setTimeout(function () { self.computeCounts(); }, 300); };
  App.prototype.computeCounts = function () {
    var blocks = this.doc.blocks, li = this.li;
    var docId = this._docId, revision = this._revision, epoch = this.doc.partitionEpoch, token = ++this._countsToken;
    var chars = 0, n = blocks.length, i;
    for (i = 0; i < n; i++) if (!blocks[i].empty) chars += MF.blockCharLen(li, blocks[i]);
    this.doc.publishCounts(revision, epoch, chars);
    var self = this, idx = 0, words = 0;
    (function step() {
      if (self._countsToken !== token || self._docId !== docId || self._revision !== revision || self.doc.partitionEpoch !== epoch) return;
      var end = Math.min(n, idx + 5000);
      for (; idx < end; idx++) {
        var b = blocks[idx];
        if (b && b.type !== 'blank' && !b.empty && !(b.type === 'refdef' && b.isDataImg)) {
          words += MF.countWords(MF.blockText(li, b));
        }
      }
      if (idx < n) setTimeout(step, 0);
      else if (self.doc.publishCounts(revision, epoch, chars, words)) self.updateStatus();
    })();
  };

  App.prototype.updateStatus = function (full) {
    var d = this.dom;
    var readMin = this._wordCount ? Math.max(1, Math.round(this._wordCount / 300)) : 0;
    d.stFile.textContent = this.fileName + (this.dirty ? ' •' : '');
    var visiblePath = PF.isElectron && this.filePath || '';
    d.stPath.textContent = visiblePath;
    d.stPath.title = visiblePath ? (visiblePath + '（点击在文件夹中显示）') : '';
    d.stBlocks.textContent = this.blocks.length.toLocaleString() + ' 块';
    d.stChars.textContent = (this._charCount || 0).toLocaleString() + ' 字符';
    d.stWords.textContent = (this._wordCount || 0).toLocaleString() + ' 词';
    d.stRead.textContent = readMin + ' 分钟';
    d.dirtyDot.classList.toggle('on', this.dirty);
    if (d.statsPopover && !d.statsPopover.classList.contains('hidden')) this.syncStatsPopover();
    if (full) this.computeCounts();
  };

  App.prototype.syncStatsPopover = function () {
    var readMin = this._wordCount ? Math.max(1, Math.round(this._wordCount / 300)) : 0;
    byId('pop-read').textContent = '约 ' + readMin + ' 分钟';
    byId('pop-words').textContent = (this._wordCount || 0).toLocaleString() + ' 词';
    byId('pop-chars').textContent = (this._charCount || 0).toLocaleString();
    var lineCount = this.blocks.length ? this.doc.totalSourceLines() : 0;
    byId('pop-lines').textContent = lineCount.toLocaleString();
    byId('pop-blocks').textContent = this.blocks.length.toLocaleString();
    byId('pop-dom').textContent = (this.virt ? this.virt.domNodes() : 0) + ' 个区块节点';
  };

  App.prototype.toggleStatsPopover = function () {
    var pop = this.dom.statsPopover;
    if (!pop) return;
    var open = pop.classList.contains('hidden');
    this.closeMenus();
    pop.classList.toggle('hidden', !open);
    if (open) this.syncStatsPopover();
  };

  App.prototype.updateScrollStatus = function () {
    this.dom.stScroll.textContent = Math.round(this.virt.progress() * 100) + '%';
    if (this.dom.statsPopover && !this.dom.statsPopover.classList.contains('hidden')) {
      byId('pop-dom').textContent = (this.virt ? this.virt.domNodes() : 0) + ' 个区块节点';
    }
  };
  App.prototype.updateTitle = function () { PF.setTitle((this.dirty ? '• ' : '') + this.fileName + ' — Timaeus'); this.syncWindowMeta(); this.updateChrome(); };

  App.prototype.updateFormatButtons = function (context) {
    this.formatContext = context || {};
    var buttons = document.querySelectorAll('#toolbar [data-act], #float-bar [data-act]');
    for (var i = 0; i < buttons.length; i++) {
      var act = buttons[i].getAttribute('data-act');
      if (!/^(paragraph|bold|italic|underline|strike|code|link|footnote|mark|h[1-6]|list|olist|tasklist|quote|table|codeblock|image|hr|mathblock)$/.test(act)) continue;
      var active = !!this.formatContext[act];
      buttons[i].classList.toggle('active', active);
      buttons[i].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    var blockLabel = '正文';
    var blockKeys = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
    for (var j = 0; j < blockKeys.length; j++) if (this.formatContext[blockKeys[j]]) blockLabel = blockKeys[j].toUpperCase();
    if (this.formatContext.tasklist) blockLabel = '任务列表';
    else if (this.formatContext.list) blockLabel = '无序列表';
    else if (this.formatContext.olist) blockLabel = '有序列表';
    else if (this.formatContext.quote) blockLabel = '引用';
    else if (this.formatContext.codeblock) blockLabel = '代码块';
    var blockBtn = byId('btn-block-format');
    if (blockBtn) {
      byId('block-format-label').textContent = blockLabel;
      blockBtn.classList.toggle('active', blockLabel !== '正文');
    }
    var insertBtn = byId('btn-insert');
    if (insertBtn) insertBtn.classList.toggle('active', !!(this.formatContext.table || this.formatContext.mathblock || this.formatContext.image));
  };

  App.prototype.updateFloatingBar = function (sel, view) {
    var bar = this.dom.floatBar;
    if (!bar) return;
    if (!sel || sel.isCollapsed || !view || this.mode === 'source' ||
        (this.editor && (this.editor.mouseSelecting || this.editor.selectionIndex() === -2))) {
      bar.classList.add('hidden');
      return;
    }
    var ancNode = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    if (ancNode && ancNode.closest && ancNode.closest('.mf-fnref')) {
      bar.classList.add('hidden');
      return;
    }
    var range = sel.getRangeAt(0);
    if (!range.toString().trim()) {
      bar.classList.add('hidden');
      return;
    }
    var rect = range.getBoundingClientRect();
    var wrapRect = byId('editor-wrap').getBoundingClientRect();
    if (!rect.width && !rect.height) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    var barW = bar.offsetWidth || 290;
    var left = Math.max(12, Math.min(wrapRect.width - barW - 12, (rect.left - wrapRect.left) + rect.width / 2 - barW / 2));
    var top = rect.top - wrapRect.top - 44;
    if (top < 8) top = rect.bottom - wrapRect.top + 8;
    bar.style.left = Math.round(left) + 'px';
    bar.style.top = Math.round(top) + 'px';
  };
  App.prototype.hideFloatingBar = function () {
    if (this.dom.floatBar) this.dom.floatBar.classList.add('hidden');
  };

  App.prototype.updateChrome = function () {
    var d = this.dom;
    if (!d.btnUndo) return;
    var editing = this.editor && this.editor.isEditing();
    d.btnUndo.disabled = editing ? !this.editor.canUndo() : !this.doc.canUndo();
    d.btnRedo.disabled = editing ? !this.editor.canRedo() : !this.doc.canRedo();
    d.btnSave.disabled = !!this._savePromise;
    d.btnSave.title = this._savePromise ? '正在保存…' : (this.dirty ? '保存未保存的修改 (Ctrl+S)' : '保存 (Ctrl+S)');
    d.btnSave.setAttribute('aria-label', this.dirty ? '保存（有未保存修改）' : '保存');
    var sidebarOpen = !d.outline.classList.contains('hidden');
    var states = [
      [d.btnSource, this.mode === 'source'],
      [d.btnFind, !d.findbar.classList.contains('hidden')],
      [d.btnReplace, !d.findbar.classList.contains('hidden') && d.replaceRow && !d.replaceRow.classList.contains('hidden')],
      [d.btnOutline, sidebarOpen],
      [d.btnSettings, !d.settings.classList.contains('hidden')],
      [byId('st-btn-sidebar'), sidebarOpen],
      [byId('st-btn-source'), this.mode === 'source'],
      [byId('st-btn-focus'), !!this.settings.focusMode],
      [byId('st-btn-tw'), !!this.settings.typewriter],
      [byId('st-btn-tb'), this.settings.showToolbar !== false],
      [byId('st-btn-help'), !!(d.helpModal && !d.helpModal.classList.contains('hidden'))]
    ];
    states.forEach(function (s) {
      if (!s[0]) return;
      s[0].classList.toggle('active', s[1]);
      s[0].setAttribute('aria-pressed', s[1] ? 'true' : 'false');
    });
    d.btnSource.title = (this.mode === 'source' ? '返回实时模式' : '查看源码') + ' (Ctrl+/)';
    var themeLabel = '主题：' + this.themeName(this.themeForDisplay());
    d.btnTheme.setAttribute('aria-label', themeLabel);
    d.btnTheme.title = themeLabel + ' · 点击选择 (Ctrl+Shift+L)';
    if (this.openMenu === 'theme-menu') this.positionThemeMenu();
  };

  /* ---------------- find & replace (delegated to MF.FindReplace) ---------------- */
  App.prototype.bindFind = function () { if (this.finder) this.finder.bind(); };
  App.prototype.openFind = function (withReplace) {
    this.closeMenus();
    this.closeSettings();
    this.closeHelp();
    if (this.finder) this.finder.open(withReplace);
  };
  App.prototype.toggleReplaceRow = function () { if (this.finder) this.finder.toggleReplaceRow(); };
  App.prototype.toggleFindCase = function () { if (this.finder) this.finder.toggleCase(); };
  App.prototype.toggleFindWord = function () { if (this.finder) this.finder.toggleWord(); };
  App.prototype.toggleFindRegex = function () { if (this.finder) this.finder.toggleRegex(); };
  App.prototype.closeFind = function () { if (this.finder) this.finder.close(); };
  App.prototype.updateFindState = function (done) { if (this.finder) this.finder.updateUI(done); };
  App.prototype.runFind = function (q, opts) { if (this.finder) this.finder.runFind(q, opts); };
  App.prototype.findNext = function () { if (this.finder) this.finder.findNext(); };
  App.prototype.findPrev = function () { if (this.finder) this.finder.findPrev(); };
  App.prototype.gotoMatch = function () {
    if (this.finder) this.finder.gotoMatch();
  };
  App.prototype.replaceOne = function () { return this.finder ? this.finder.replaceOne() : false; };
  App.prototype.replaceAll = function () { return this.finder ? this.finder.replaceAll() : 0; };

  /* ---------------- right-click context menu & clipboard helpers ---------------- */
  App.prototype.bindContextMenu = function () {
    var self = this, menu = this.dom.ctxMenu;
    if (!menu) return;
    byId('editor-wrap').addEventListener('contextmenu', function (e) {
      if (e.target.closest('#findbar,#welcome')) return;
      e.preventDefault();
      self.closeMenus();
      var targetEl = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
      var idx = self.editor.blockIndexFrom(targetEl);
      if (idx >= 0) self.editor.lastIndex = idx;

      var ctxTable = null;
      if (self.mode !== 'source' && targetEl && targetEl.closest && !targetEl.closest('.mf-table-tools')) {
        var cell = targetEl.closest('.mf-table td, .mf-table th');
        var wrap = cell ? cell.closest('.mf-table-wrap') : targetEl.closest('.mf-table-wrap');
        var tbl = wrap && wrap.querySelector('table');
        if (tbl && tbl.rows.length) {
          if (!cell) {
            cell = (self.editor._activeCell && tbl.contains(self.editor._activeCell))
              ? self.editor._activeCell
              : tbl.rows[0].cells[0];
          }
          if (cell && cell.parentElement) {
            ctxTable = {
              blockIdx: idx,
              rowIdx: cell.parentElement.rowIndex,
              colIdx: cell.cellIndex,
              cell: cell,
              wrap: wrap
            };
            if (self.dom.ctxTblDim) {
              self.dom.ctxTblDim.textContent = tbl.rows.length + ' × ' + (tbl.rows[0] ? tbl.rows[0].cells.length : 0);
            }
            var align = cell.style.textAlign || (tbl.rows[0].cells[cell.cellIndex] && tbl.rows[0].cells[cell.cellIndex].style.textAlign) || '';
            var chips = menu.querySelectorAll('.ctx-tbl-chip[data-ctx-tbl]');
            for (var c = 0; c < chips.length; c++) {
              var act = chips[c].getAttribute('data-ctx-tbl');
              var active = (act === 'alignLeft' && align === 'left') || (act === 'alignCenter' && align === 'center') || (act === 'alignRight' && align === 'right');
              chips[c].classList.toggle('active', active);
              chips[c].setAttribute('aria-pressed', active ? 'true' : 'false');
            }
          }
        }
      }
      self._ctxTable = ctxTable;
      if (self.dom.ctxTableSection) self.dom.ctxTableSection.classList.toggle('hidden', !ctxTable);
      if (self.dom.ctxBlockSection) self.dom.ctxBlockSection.classList.toggle('hidden', !!ctxTable);

      menu.classList.remove('hidden');
      var mw = menu.offsetWidth || 238, mh = menu.offsetHeight || 340;
      var x = Math.min(e.clientX, global.innerWidth - mw - 8);
      var y = Math.min(e.clientY, global.innerHeight - mh - 8);
      menu.style.left = Math.max(8, x) + 'px';
      menu.style.top = Math.max(8, y) + 'px';
    });
    document.addEventListener('mousedown', function (e) {
      if (!menu.classList.contains('hidden') && !e.target.closest('#ctx-menu')) {
        menu.classList.add('hidden');
        self._ctxTable = null;
      }
      if (self.dom.statsPopover && !self.dom.statsPopover.classList.contains('hidden') && !e.target.closest('#stats-popover,#st-stats-btn')) {
        self.dom.statsPopover.classList.add('hidden');
      }
    });
  };

  App.prototype.runTableAction = function (tblAct) {
    if (!tblAct || !this.editor) return false;
    var ctx = this._ctxTable;
    this._ctxTable = null;
    var wrap = null;
    if (ctx && ctx.blockIdx >= 0 && this.blocks[ctx.blockIdx]) {
      if (this.editor.editing !== ctx.blockIdx) {
        this.editor.enter(ctx.blockIdx, { focus: true });
      }
      var view = this.editor.activeView();
      if (view) {
        wrap = (ctx.wrap && view.contains(ctx.wrap)) ? ctx.wrap : view.querySelector('.mf-table-wrap');
        var tbl = wrap && wrap.querySelector('table');
        if (tbl && tbl.rows.length) {
          var targetCell = (ctx.cell && tbl.contains(ctx.cell)) ? ctx.cell : null;
          if (!targetCell) {
            var r = Math.max(0, Math.min(ctx.rowIdx || 0, tbl.rows.length - 1));
            var c = Math.max(0, Math.min(ctx.colIdx || 0, tbl.rows[r].cells.length - 1));
            targetCell = tbl.rows[r].cells[c];
          }
          if (targetCell) this.editor._activeCell = targetCell;
        }
      }
    } else {
      var activeView = this.editor.activeView();
      if (activeView) {
        wrap = (this.editor._activeCell && activeView.contains(this.editor._activeCell))
          ? this.editor._activeCell.closest('.mf-table-wrap')
          : activeView.querySelector('.mf-table-wrap');
      }
    }
    if (!wrap) return false;
    this.editor.handleTableAction(tblAct, wrap);
    return true;
  };

  App.prototype.copySelectionAsMarkdown = function () {
    var bounds = this.editor.activeDocSelectionBounds();
    if (bounds) {
      if (this.editor.copyDocSelectionDirect(false, true)) {
        this.toast('已复制为 Markdown');
        return true;
      }
      if (!navigator.clipboard || !navigator.clipboard.writeText) return false;
      var self = this;
      return navigator.clipboard.writeText(this.editor.extractDocSelectionPayload(bounds, true).markdown)
        .then(function () { self.toast('已复制为 Markdown'); return true; });
    }
    var sel = global.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) {
      if (this.editor.lastIndex >= 0 && this.blocks[this.editor.lastIndex]) {
        var bRaw = MF.blockText(this.li, this.blocks[this.editor.lastIndex]);
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(bRaw);
        this.toast('已复制当前段落 Markdown');
      }
      return true;
    }
    var range = sel.getRangeAt(0);
    var div = document.createElement('div');
    if (this.editor && this.editor.cloneRangeWithInlineAncestors && this.content && this.content.contains(range.commonAncestorContainer)) {
      div.appendChild(this.editor.cloneRangeWithInlineAncestors(range, this.content));
    } else {
      div.appendChild(range.cloneContents());
    }
    var md = MF.viewToMarkdown(div, Object.assign(this.renderOpts(), { hadNewline: false }));
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(md);
    this.toast('已复制为 Markdown');
    return true;
  };

  App.prototype.pasteAsPlainText = async function () {
    if (!navigator.clipboard || !navigator.clipboard.readText) return false;
    try {
      var text = await navigator.clipboard.readText();
      if (!text) return false;
      if (!this.editor.isEditing() && this.editor.lastIndex >= 0) this.editor.enter(this.editor.lastIndex);
      if (this.editor.isEditing() && this.editor.rich) {
        var richView = this.editor.activeView();
        if (richView && this.editor.insertSmartPlainText) this.editor.insertSmartPlainText(richView, text);
        else { document.execCommand('insertText', false, text); this.editor.markChanged(); }
      } else if (this.editor.isEditing()) {
        var el = this.virt.getMountedElement(this.editor.editing);
        var ta = el && (el.querySelector('.mf-code-area') || el.querySelector('.mf-src'));
        if (ta) this.editor.replaceRawSelection(ta, text, ta.selectionStart, ta.selectionEnd);
      }
      return true;
    } catch (e) { return false; }
  };

  App.prototype.insertLocalImage = async function () {
    if (!PF.isElectron || !PF.pickImage) {
      return this.fmt('image');
    }
    var picked = await PF.pickImage(this.filePath);
    if (!picked) return false;
    if (picked.error) { this.toast('无法插入图片：' + picked.error, 'error'); return false; }
    var resolved = MF.inline.resolveUrl(picked.src, this.renderOpts());
    var alt = (picked.name || '图片').replace(/\.[^.]+$/, '');
    if (this.editor.isEditing() && this.editor.rich) {
      var view = this.editor.activeView();
      if (view) {
        view.focus({ preventScroll: true });
        this.editor.syncRichHistoryCaret(view);
        this.editor.exec('insertHTML', '<img class="mf-img" src="' + MF.escapeHtml(resolved) + '" alt="' + MF.escapeHtml(alt) + '">');
        this.editor.markChanged();
        return true;
      }
    }
    return this.insertBlock('![' + alt + '](' + picked.src + ')');
  };

  /* ---------------- settings ---------------- */
  function validSettings(value) {
    if (!value || typeof value !== 'object') return null;
    var prototype = Object.getPrototypeOf(value);
    return (prototype === Object.prototype || prototype === null) && Object.keys(value).length ? value : null;
  }

  function normalizeSettings(raw) {
    var s = raw || {};
    var settings = Object.assign({}, DEFAULTS);
    Object.keys(DEFAULTS).forEach(function (k) {
      if (typeof DEFAULTS[k] === 'boolean' && typeof s[k] === 'boolean') settings[k] = s[k];
    });
    if (s.gfm === false) {
      ['tables', 'tasks', 'strike', 'autolink'].forEach(function (k) {
        if (typeof s[k] !== 'boolean') settings[k] = false;
      });
    }
    function boundedNumber(k, min, max) {
      var value = s[k];
      var number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
      return Math.max(min, Math.min(max, number || DEFAULTS[k]));
    }
    settings.fontSize = boundedNumber('fontSize', 12, 32);
    settings.lineWidth = boundedNumber('lineWidth', 560, 1400);
    if (s.clickMode === 'double') settings.clickMode = 'double';
    if (typeof s.theme === 'string' && (Object.prototype.hasOwnProperty.call(THEME_NAMES, s.theme) || isTyporaTheme(s.theme))) settings.theme = s.theme;
    return settings;
  }

  function readDesktopSettings() {
    try { return validSettings(PF.loadSettingsSync()); } catch (e) { return null; }
  }

  App.prototype.loadSettings = function () {
    var raw = readDesktopSettings(), seed = false;
    if (!raw) {
      try { raw = validSettings(JSON.parse(localStorage.getItem('markflow.settings'))); } catch (e) {}
      seed = !!raw && PF.isElectron;
    }
    this.settings = normalizeSettings(raw);
    this._settingsBaseline = Object.assign({}, this.settings);
    this._settingsPending = new Map();
    this._settingsVersion = -1;
    this._settingsRequest = 0;
    if (raw) this.mirrorSettings();
    if (seed) this.saveSettings(true);
  };
  App.prototype.mirrorSettings = function () {
    try { localStorage.setItem('markflow.settings', JSON.stringify(this.settings)); } catch (e) {}
  };
  App.prototype.saveSettings = function (seed) {
    clearTimeout(this._settingsTimer);
    this._settingsTimer = null;
    this.mirrorSettings();
    if (!PF.isElectron) return;
    var keys = Object.keys(DEFAULTS).filter(function (key) {
      var pending = this._settingsPending.get(key);
      return this.settings[key] !== (pending ? pending.value : this._settingsBaseline[key]);
    }, this);
    if (!keys.length && !seed) return this._settingsWrite;
    var requestId = ++this._settingsRequest;
    var data = Object.assign({}, this.settings);
    for (var key of keys) this._settingsPending.set(key, { requestId: requestId, value: data[key] });
    return this._settingsWrite = PF.patchSettings({ data, changedKeys: keys, requestId, seed: !!seed })
      .catch(function () { return null; }).then(receipt => {
        var ok = receipt && receipt.ok && receipt.requestId === requestId;
        for (var key of keys) {
          if (this._settingsPending.get(key)?.requestId !== requestId) continue;
          this._settingsPending.delete(key);
          if (ok && receipt.version >= this._settingsVersion) this._settingsBaseline[key] = data[key];
        }
        if (ok && requestId === this._settingsRequest) this._settingsWrite = null;
        if (ok) this.syncDesktopSettings(receipt);
        else this.toast('偏好设置尚未写入磁盘，请检查配置目录权限后重试。', 'error');
        return !!ok;
      });
  };
  App.prototype.hasPendingSettings = function () {
    return !!(this._settingsTimer || this._settingsWrite);
  };
  App.prototype.flushSettings = async function () {
    if (!PF.isElectron || !this._settingsPending) return true;
    if (this._settingsTimer || !this._settingsPending.size) this.saveSettings();
    var timer;
    try {
      return await Promise.race([
        Promise.resolve(this._settingsWrite).then(ok => ok !== false),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 2000); })
      ]);
    } finally { clearTimeout(timer); }
  };
  App.prototype.syncDesktopSettings = function (receipt) {
    if (!receipt || receipt.version < this._settingsVersion) return;
    var settings = normalizeSettings(receipt.settings);
    var previous = this._settingsBaseline;
    var changed = Object.keys(settings).filter(function (k) {
      return settings[k] !== previous[k] && !this._settingsPending.has(k) && this.settings[k] === previous[k];
    }, this);
    this._settingsVersion = receipt.version;
    if (!changed.length) return;
    var syntaxChanged = changed.some(function (key) {
      return /^(tables|tasks|strike|autolink|mark|footnotes|math|frontmatter|html|sanitize)$/.test(key);
    });
    if (syntaxChanged && !this.commitActiveEdit()) return;
    changed.forEach(function (k) { this.settings[k] = settings[k]; }, this);
    for (var key of changed) previous[key] = settings[key];
    this.mirrorSettings();
    this.applySettings();
    if (changed.includes('theme')) this.applyTheme(this.settings.theme);
    if (changed.includes('recovery')) this.scheduleRecovery?.();
    if (changed.includes('autoSave')) this.scheduleAutoSave();
    this.syncSettingsUI();
    if (syntaxChanged) this.refreshView();
    else this.refreshSettingsView();
  };
  App.prototype.refreshSettingsView = function () {
    if (this.blocks.length && !this.editor.isEditing()) this.virt.setDocument(this.li, this.doc.blocks, true);
    else this.virt.invalidateAll();
  };
  App.prototype.applySettings = function () {
    var r = document.documentElement.style;
    r.setProperty('--font-size', this.settings.fontSize + 'px');
    r.setProperty('--line-width', this.settings.lineWidth + 'px');
    document.body.classList.toggle('focus-mode', !!this.settings.focusMode);
    document.body.classList.toggle('typewriter-mode', !!this.settings.typewriter);
    if (this.dom.toolbar) this.dom.toolbar.classList.toggle('hidden', this.settings.showToolbar === false);
    if (this.openMenu === 'theme-menu') this.positionThemeMenu();
  };
  App.prototype.syncSettingsUI = function () {
    byId('set-font').value = this.settings.fontSize; byId('fs-val').textContent = this.settings.fontSize + 'px';
    byId('set-width').value = this.settings.lineWidth; byId('lw-val').textContent = this.settings.lineWidth + 'px';
    var s = this.settings;
    this.dom.settings.querySelectorAll('input[name="click-mode"]').forEach(function (radio) { radio.checked = radio.value === s.clickMode; });
    if (byId('set-recovery')) byId('set-recovery').checked = !!s.recovery;
    if (byId('set-autosave')) byId('set-autosave').checked = !!s.autoSave;
    if (byId('set-focus')) byId('set-focus').checked = !!s.focusMode;
    if (byId('set-typewriter')) byId('set-typewriter').checked = !!s.typewriter;
    if (byId('set-toolbar')) byId('set-toolbar').checked = s.showToolbar !== false;
    ['tables', 'tasks', 'strike', 'autolink', 'mark', 'footnotes', 'math', 'frontmatter', 'html'].forEach(function (k) { byId('set-' + k).checked = s[k] !== false; });
    byId('set-sanitize').checked = s.sanitize !== false;
    byId('set-sanitize').disabled = s.html === false;
    byId('sanitize-note').textContent = s.html === false ? '开启原始 HTML 渲染后可用。' : '渲染原始 HTML 时过滤不安全的内容。';
    this.syncExtensionPresets();
    this.syncThemeMenu();
    this.updateChrome();
  };
  App.prototype.syncExtensionPresets = function () {
    var s = this.settings;
    var presets = H.EXTENSION_PRESETS;
    Object.keys(presets).forEach(function (name) {
      var expected = presets[name];
      var active = Object.keys(expected).every(function (k) { return (s[k] !== false) === expected[k]; });
      var btn = document.querySelector('[data-act="' + name + '"]');
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };
  App.prototype.bindSettings = function () {
    var self = this, layer = this.dom.settings;
    var tabs = Array.from(layer.querySelectorAll('[role="tab"]'));
    var tablist = layer.querySelector('[role="tablist"]');
    var horizontal = global.matchMedia('(max-width:640px)');
    function updateOrientation() { tablist.setAttribute('aria-orientation', horizontal.matches ? 'horizontal' : 'vertical'); }
    function selectTab(tab) {
      tabs.forEach(function (button) {
        var selected = button === tab;
        button.tabIndex = selected ? 0 : -1;
        button.setAttribute('aria-selected', String(selected));
        byId(button.getAttribute('aria-controls')).hidden = !selected;
      });
      layer.querySelector('.settings-body').scrollTop = 0;
      tab.focus({ preventScroll: true });
    }
    updateOrientation();
    horizontal.addEventListener('change', updateOrientation);
    layer.addEventListener('mousedown', function (e) { if (e.target === layer) e.preventDefault(); });
    layer.addEventListener('click', function (e) {
      if (e.target === layer) self.closeSettings();
      var tab = e.target.closest('[role="tab"]');
      if (tab) selectTab(tab);
    });
    document.addEventListener('focusin', function (e) {
      if (self.isSettingsOpen() && !layer.contains(e.target)) {
        tablist.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
      }
    });
    document.addEventListener('keydown', function (e) {
      if (!self.isSettingsOpen() || e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); self.closeSettings(); return;
      }
      if (e.key === 'Tab') {
        var controls = Array.from(layer.querySelectorAll('button:enabled,input:enabled')).filter(function (el) {
          return el.tabIndex >= 0 && el.getClientRects().length && (el.type !== 'radio' || el.checked);
        });
        var edge = controls[e.shiftKey ? 0 : controls.length - 1];
        if (document.activeElement === edge || !controls.includes(document.activeElement)) {
          e.preventDefault();
          controls[e.shiftKey ? controls.length - 1 : 0].focus();
        }
        return;
      }
      var index = tabs.indexOf(e.target);
      if (index < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
      var previous = horizontal.matches ? 'ArrowLeft' : 'ArrowUp';
      var next = horizontal.matches ? 'ArrowRight' : 'ArrowDown';
      if (e.key === 'Home') index = 0;
      else if (e.key === 'End') index = tabs.length - 1;
      else if (e.key === previous) index = (index + tabs.length - 1) % tabs.length;
      else if (e.key === next) index = (index + 1) % tabs.length;
      else return;
      e.preventDefault();
      selectTab(tabs[index]);
    }, true);
    function bindSlider(id, label, key) {
      var input = byId(id);
      input.addEventListener('input', function () {
        self.settings[key] = +this.value;
        byId(label).textContent = this.value + 'px';
        self.applySettings();
        self.virt.invalidateAll();
        clearTimeout(self._settingsTimer);
        self._settingsTimer = setTimeout(() => self.saveSettings(), 180);
      });
      input.addEventListener('change', () => self.saveSettings());
    }
    bindSlider('set-font', 'fs-val', 'fontSize');
    bindSlider('set-width', 'lw-val', 'lineWidth');
    layer.querySelectorAll('input[name="click-mode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!this.checked) return;
        self.settings.clickMode = this.value;
        self.saveSettings();
      });
    });
    if (byId('set-autosave')) byId('set-autosave').addEventListener('change', function () { self.settings.autoSave = this.checked; self.saveSettings(); self.scheduleAutoSave(); });
    byId('set-focus').addEventListener('change', function () { if (this.checked !== self.settings.focusMode) self.toggleFocusMode(); });
    byId('set-typewriter').addEventListener('change', function () { if (this.checked !== self.settings.typewriter) self.toggleTypewriter(); });
    byId('set-toolbar').addEventListener('change', function () { if (this.checked !== self.settings.showToolbar) self.toggleToolbar(); });
    ['tables', 'tasks', 'strike', 'autolink', 'mark', 'footnotes', 'math', 'frontmatter', 'html'].forEach(function (k) {
      byId('set-' + k).addEventListener('change', function () { self.setExtensions({ [k]: this.checked }); });
    });
    byId('set-sanitize').addEventListener('change', function () { self.setExtensions({ sanitize: this.checked }); });
  };
  App.prototype.isSettingsOpen = function () { return !this.dom.settings.classList.contains('hidden'); };
  App.prototype.toggleSettings = function () {
    if (this._modalResolve) return;
    if (this.isSettingsOpen()) return this.closeSettings();
    this.closeMenus();
    this.closeHelp();
    if (!this.dom.findbar.classList.contains('hidden')) this.closeFind();
    this._settingsPrevious = document.activeElement;
    this.dom.settings.classList.remove('hidden');
    byId('app').inert = true;
    this.syncSettingsUI();
    this.dom.settings.querySelector('[role="tab"][aria-selected="true"]').focus({ preventScroll: true });
  };
  App.prototype.restoreChromeFocus = function (previous) {
    if (previous && previous !== document.body && previous.getClientRects().length) {
      previous.focus({ preventScroll: true });
      if (document.activeElement === previous) return;
    }
    this.dom.scroller.focus({ preventScroll: true });
  };
  App.prototype.closeSettings = function () {
    if (!this.isSettingsOpen()) return;
    this.dom.settings.classList.add('hidden');
    byId('app').inert = false;
    this.updateChrome();
    this.restoreChromeFocus(this._settingsPrevious);
    this._settingsPrevious = null;
  };
  App.prototype.resetSettings = function () {
    if (!this.commitActiveEdit()) return false;
    this.settings = Object.assign({}, DEFAULTS);
    this.saveSettings();
    this.scheduleAutoSave();
    this.applyTheme(this.settings.theme);
    this.applySettings();
    this.syncSettingsUI();
    this.refreshView();
    this.toast('已恢复默认设置');
    return true;
  };
  App.prototype.setExtensions = function (map) {
    // Commit with the old grammar before either the model or renderer changes.
    if (!this.commitActiveEdit()) { this.syncSettingsUI(); return false; }
    Object.assign(this.settings, map);
    this.saveSettings();
    this.syncSettingsUI();
    return this.refreshView();
  };

  /* ---------------- export / print ---------------- */
  App.prototype.buildExportHtml = function () {
    if (!this.commitActiveEdit()) return null;
    var body = MF.renderDocument(this.li, this.doc.blocks, Object.assign(this.renderOpts(), { forExport: true }));
    var computed = getComputedStyle(document.documentElement);
    var names = ['--prose-font', '--heading-font', '--mono-font', '--font-size', '--line-height', '--line-width', '--bg', '--bg-image', '--fg', '--muted', '--accent', '--border', '--code-bg', '--code-bar', '--quote', '--quote-border-w', '--heading-rule', '--h1-size', '--h2-size', '--h3-size', '--h4-size', '--h5-size', '--h6-size', '--mark', '--link-underline', '--table-border-w', '--code-radius', '--tok-k', '--tok-s', '--tok-c', '--tok-n', '--tok-f', '--tok-t', '--tok-b', '--tok-a', '--tok-v', '--tok-d', '--tok-h'];
    var vars = names.map(function (name) { return name + ':' + computed.getPropertyValue(name).trim(); }).join(';');
    var katex = body.indexOf('class="katex') < 0 ? '' : (PF.isElectron ? '<!-- MARKFLOW_KATEX -->' : '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">');
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + MF.escapeHtml(this.fileName) + '</title>' + katex +
      '<style>:root{' + vars + '}</style><style>' + EXPORT_CSS + '</style></head><body class="markdown-body">' + body + '</body></html>';
  };
  App.prototype.exportHtml = async function () {
    if (!this.blocks.length) { this.toast('没有可导出的内容'); return false; }
    var name = this.fileName.replace(/\.[^.]+$/, '') + '.html', html = this.buildExportHtml(); if (html === null) return false;
    var r = await PF.export(name, html, [{ name: 'HTML', extensions: ['html'] }]);
    if (r && r.error) { this.toast('导出失败：' + r.error, 'error'); return false; }
    if (r) { this.toast('已导出 ' + (r.name || name)); return true; }
    return false;
  };
  App.prototype.exportPdf = async function () {
    if (!this.blocks.length) { this.toast('没有可导出的内容'); return false; }
    var name = this.fileName.replace(/\.[^.]+$/, '') + '.pdf', html = this.buildExportHtml(); if (html === null) return false;
    var r = await PF.pdf(html, this.fileName, name);
    if (r && r.error) { this.toast('导出失败：' + r.error, 'error'); return false; }
    if (r) { this.toast('已导出 ' + (r.name || name)); return true; }
    return false;
  };
  App.prototype.print = async function () {
    if (!this.blocks.length) { this.toast('没有可打印的内容'); return false; }
    var html = this.buildExportHtml(); if (html === null) return false;
    var r = await PF.print(html, this.fileName);
    if (r && r.error) { this.toast('打印失败：' + r.error, 'error'); return false; }
    return !!(r && r.printed);
  };

  /* ---------------- dialogs / chrome ---------------- */
  App.prototype.bindDialog = function () {
    var self = this, layer = byId('modal');
    layer.addEventListener('mousedown', function (e) { if (e.target === layer) self.closeDialog('cancel'); });
    layer.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); self.closeDialog('cancel'); return; }
      if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && self._modalDefault) { e.preventDefault(); self.closeDialog(self._modalDefault); return; }
      if (e.key === 'Tab') {
        var focusables = Array.prototype.filter.call(
          byId('modal').querySelectorAll('input:not(.hidden), button'),
          function (el) { return el.offsetParent !== null && !el.disabled; }
        );
        if (!focusables.length) return;
        var first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
  };
  App.prototype.showDialog = function (opts) {
    var self = this;
    if (this._modalResolve) this.closeDialog('cancel');
    this.closeMenus();
    this.closeSettings();
    var card = byId('modal').querySelector('.modal-card');
    var tone = opts.tone || (opts.input ? 'info' : 'neutral');
    if (card) card.setAttribute('data-tone', tone);
    var badge = byId('modal-badge');
    if (badge) {
      var iconId = opts.icon || (tone === 'warning' ? 'i-save' : tone === 'danger' ? 'i-alert' : opts.input ? 'i-link' : 'i-doc');
      badge.innerHTML = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#' + iconId + '"/></svg>';
      badge.classList.toggle('hidden', opts.hideIcon === true);
    }
    byId('modal-title').textContent = opts.title || '';
    byId('modal-message').textContent = opts.message || '';
    byId('modal-detail').textContent = opts.detail || '';
    var modalInput = byId('modal-input');
    if (modalInput) {
      if (opts.input) {
        modalInput.classList.remove('hidden');
        modalInput.value = opts.value != null ? String(opts.value) : '';
        modalInput.placeholder = opts.placeholder || '';
      } else {
        modalInput.classList.add('hidden');
        modalInput.value = '';
      }
    }
    var actions = byId('modal-actions'); actions.innerHTML = '';
    this._modalDefault = null;
    (opts.buttons || [{ id: 'cancel', label: '关闭' }]).forEach(function (spec) {
      var btn = document.createElement('button'); btn.type = 'button';
      btn.className = 'btn' + (spec.primary ? ' primary' : '') + (spec.danger ? ' danger' : '') + (spec.dangerGhost ? ' danger-ghost' : '') + (spec.splitLeft ? ' modal-btn-left' : '');
      btn.textContent = spec.label; btn.setAttribute('data-choice', spec.id);
      if (spec.default) { self._modalDefault = spec.id; btn.setAttribute('data-default', 'true'); }
      btn.addEventListener('click', function () { self.closeDialog(spec.id); });
      actions.appendChild(btn);
    });
    this._modalPrevious = document.activeElement;
    byId('modal').classList.remove('hidden');
    return new Promise(function (resolve) {
      self._modalResolve = resolve;
      if (opts.input && modalInput) {
        modalInput.focus();
        modalInput.select();
      } else {
        var focus = actions.querySelector('[data-default]') || actions.querySelector('.primary') || actions.querySelector('button');
        if (focus) focus.focus();
      }
    });
  };
  App.prototype.promptInput = function (opts) {
    if (typeof global.prompt === 'function' && global.prompt !== this._nativePrompt) {
      return global.prompt(opts.message || opts.title || '', opts.value || '');
    }
    return this.showDialog({
      title: opts.title || '输入',
      message: opts.message || '',
      input: true,
      value: opts.value || '',
      placeholder: opts.placeholder || '',
      buttons: [
        { id: 'cancel', label: '取消' },
        { id: 'ok', label: '确定', primary: true, default: true }
      ]
    }).then(function (choice) {
      if (choice !== 'ok') return null;
      var inp = byId('modal-input');
      return inp ? inp.value : null;
    });
  };
  App.prototype.closeDialog = function (choice) {
    if (!this._modalResolve) return;
    var resolve = this._modalResolve; this._modalResolve = null;
    byId('modal').classList.add('hidden'); resolve(choice);
    var previous = this._modalPrevious; this._modalPrevious = null;
    if (previous && previous.isConnected && previous.focus) previous.focus({ preventScroll: true });
    this._resumeAutoSave();
  };
  App.prototype.showLoading = function (text, p) {
    this.dom.loadText.textContent = text; this.setLoadProgress(p || 0); this.dom.loading.classList.remove('hidden');
  };
  App.prototype.setLoadProgress = function (p) {
    var value = Math.round(Math.max(0, Math.min(1, p || 0)) * 100);
    this.dom.loadBar.style.width = value + '%'; byId('load-progress').setAttribute('aria-valuenow', String(value));
  };
  App.prototype.hideLoading = function () { this.dom.loading.classList.add('hidden'); };
  App.prototype.toast = function (msg, type) {
    var t = this.dom.toast; t.textContent = msg; t.classList.toggle('error', type === 'error'); t.setAttribute('role', type === 'error' ? 'alert' : 'status');
    t.classList.remove('hidden'); t.classList.add('show');
    clearTimeout(this._toastT); this._toastT = setTimeout(function () { t.classList.remove('show'); setTimeout(function () { t.classList.add('hidden'); }, 220); }, type === 'error' ? 4800 : 2400);
  };
  App.prototype.refreshRecent = async function () {
    if (!PF.isElectron) { this.dom.recentWrap.classList.add('hidden'); return; }
    var docId = this._docId, filePath = this.filePath, request = ++this._recentRequest;
    var r = await PF.recent();
    if (docId !== this._docId || filePath !== this.filePath || request !== this._recentRequest) return;
    if (!r || !r.length) { this.dom.recentWrap.classList.add('hidden'); return; }
    this.dom.recentWrap.classList.remove('hidden');
    var h = [];
    for (var i = 0; i < r.length; i++) {
      var ep = MF.escapeHtml(r[i].path);
      var en = MF.escapeHtml(r[i].name);
      h.push(
        '<li data-path="' + ep + '">' +
          '<button type="button" class="recent-item" title="' + ep + '（Ctrl+点击或中键在新窗口打开）">' +
            '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-doc"/></svg>' +
            '<span class="recent-name">' + en + '</span>' +
            '<span class="rpath">' + ep + '</span>' +
          '</button>' +
          '<button type="button" class="recent-newwin" data-recent-newwin="' + ep + '" title="在新窗口中打开" aria-label="在新窗口中打开 ' + en + '">↗</button>' +
        '</li>'
      );
    }
    this.dom.recentList.innerHTML = h.join('');
  };
  App.prototype.revealInFolder = async function () {
    if (!this.filePath) { this.toast('请先将文档保存到本地磁盘'); return false; }
    if (!PF.revealInFolder) return false;
    var r = await PF.revealInFolder(this.filePath);
    if (r && r.error) { this.toast(r.error, 'error'); return false; }
    return true;
  };
  App.prototype.bindHelp = function () {
    var self = this, layer = this.dom.helpModal;
    if (!layer) return;
    layer.addEventListener('mousedown', function (e) { if (e.target === layer) self.closeHelp(); });
    layer.addEventListener('click', function (e) {
      var tab = e.target.closest('[data-help-cat]');
      if (tab) {
        self.helpCat = tab.getAttribute('data-help-cat') || 'all';
        var tabs = layer.querySelectorAll('.help-tab');
        for (var i = 0; i < tabs.length; i++) {
          var on = tabs[i] === tab;
          tabs[i].classList.toggle('active', on);
          tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
        }
        self.renderHelp();
      }
    });
    layer.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); self.closeHelp(); }
    });
    if (this.dom.helpFilter) {
      this.dom.helpFilter.addEventListener('input', function () {
        self.helpQuery = this.value.trim().toLowerCase();
        self.renderHelp();
      });
    }
  };
  App.prototype.renderHelp = function () {
    var body = this.dom.helpBody;
    if (!body) return;
    var cat = this.helpCat || 'all';
    var q = this.helpQuery || '';
    function fmtKeys(arr) {
      return arr.map(function (k) { return '<kbd>' + MF.escapeHtml(k) + '</kbd>'; }).join('+');
    }
    var groupsHtml = [];
    for (var g = 0; g < HELP_GROUPS.length; g++) {
      var grp = HELP_GROUPS[g];
      if (cat !== 'all' && grp.cat !== cat) continue;
      var rows = [];
      for (var i = 0; i < grp.items.length; i++) {
        var it = grp.items[i];
        var hay = (grp.title + ' ' + it.label + ' ' + (it.note || '') + ' ' + (it.code || '') + ' ' + (it.keys ? it.keys.join('+') : '') + ' ' + (it.altKeys ? it.altKeys.join('+') : '')).toLowerCase();
        if (q && hay.indexOf(q) < 0) continue;
        var right = '';
        if (it.keys) {
          right = '<span class="help-key">' + fmtKeys(it.keys) + (it.altKeys ? ' / ' + fmtKeys(it.altKeys) : '') + '</span>';
        } else if (it.code) {
          right = '<code class="help-code">' + MF.escapeHtml(it.code) + '</code>';
        }
        rows.push(
          '<div class="help-row">' +
            '<div class="help-label">' + MF.escapeHtml(it.label) + (it.note ? '<span class="help-note">' + MF.escapeHtml(it.note) + '</span>' : '') + '</div>' +
            right +
          '</div>'
        );
      }
      if (rows.length) {
        groupsHtml.push('<section class="help-group"><h3 class="help-group-title">' + MF.escapeHtml(grp.title) + '</h3>' + rows.join('') + '</section>');
      }
    }
    body.innerHTML = groupsHtml.length
      ? '<div class="help-grid">' + groupsHtml.join('') + '</div>'
      : '<div class="help-empty">未找到与“' + MF.escapeHtml(this.dom.helpFilter ? this.dom.helpFilter.value : q) + '”匹配的操作或快捷键</div>';
  };
  App.prototype.openHelp = function () {
    var layer = this.dom.helpModal;
    if (!layer) return false;
    this.closeMenus();
    this.closeSettings();
    if (!this.dom.findbar.classList.contains('hidden')) this.closeFind();
    this._helpPrevious = document.activeElement;
    layer.classList.remove('hidden');
    this.renderHelp();
    this.updateChrome();
    if (this.dom.helpFilter) {
      this.dom.helpFilter.focus();
      this.dom.helpFilter.select();
    }
    return true;
  };
  App.prototype.closeHelp = function () {
    var layer = this.dom.helpModal;
    if (!layer || layer.classList.contains('hidden')) return false;
    layer.classList.add('hidden');
    this.updateChrome();
    var prev = this._helpPrevious; this._helpPrevious = null;
    if (prev && prev.isConnected && prev.focus) prev.focus({ preventScroll: true });
    return true;
  };
  App.prototype.toggleHelp = function () {
    var layer = this.dom.helpModal;
    if (!layer) return false;
    return layer.classList.contains('hidden') ? this.openHelp() : this.closeHelp();
  };

  App.prototype.about = async function () { var info = await PF.info(); this.toast('Timaeus v' + (info.version || '3.4.7') + ' · ' + (info.electron ? 'Electron ' + info.electron : info.platform) + ' · 无文件大小上限'); };
  App.prototype.aboutLarge = function () { this.toast('虚拟化渲染：仅渲染可视区块（约40个节点）；Fenwick 树增量管理高度；编辑只重排当前区块。'); };


  App.prototype.bindToolbar = function () {
    var self = this;
    document.addEventListener('mousedown', function (e) {
      if (e.target.closest('#toolbar button, #float-bar button, #ctx-menu button, #table-tools-float button')) e.preventDefault();
    });
    document.addEventListener('click', function (e) { var btn = e.target.closest('[data-act]'); if (btn && !btn.disabled) self.dispatch(btn.getAttribute('data-act')); });
  };

  App.prototype.bindMenus = function () {
    var self = this;
    global.addEventListener('resize', function () {
      if (self.openMenu === 'theme-menu') self.positionThemeMenu();
    });
    global.addEventListener('keydown', function (e) {
      // The editor may still own an active draft when the theme menu opens.
      if (self.openMenu === 'theme-menu' && e.key === 'Escape' && !e.isComposing) {
        e.preventDefault(); e.stopPropagation(); self.closeMenus(true);
      }
    }, true);
    document.addEventListener('keydown', function (e) {
      if (self._modalResolve) return;
      if (e.target === self.dom.btnTheme && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault(); self.toggleTheme(self.dom.btnTheme); return;
      }
      var trigger = e.target.closest && e.target.closest('[data-menu]');
      if (trigger && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault(); self.toggleMenu(trigger.getAttribute('data-menu'), true); return;
      }
      var menu = e.target.closest && e.target.closest('.dropdown'); if (!menu) return;
      var items = Array.prototype.filter.call(menu.querySelectorAll('button:not(:disabled)'), function (b) {
        return menu.id === 'theme-menu' ? b.getClientRects().length : b.offsetParent !== null;
      });
      var pos = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        if (!items.length) return;
        var next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (pos + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      } else if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); self.closeMenus(true);
      } else if (e.key === 'Tab') {
        self.closeMenus(true);
      }
    });
    document.addEventListener('click', function (e) {
      var trigger = e.target.closest('[data-menu]');
      if (trigger) { e.preventDefault(); self.toggleMenu(trigger.getAttribute('data-menu')); return; }
      var theme = e.target.closest('#theme-menu [data-theme-value]');
      if (theme) {
        if (self.setTheme(theme.getAttribute('data-theme-value'))) {
          self.closeMenus(true);
          self.toast('主题：' + self.themeName(self.settings.theme));
        }
        return;
      }
      if (e.target.closest('#toolbar [data-act="theme"],#toolbar [data-act="export"]')) return;
      if (e.target.closest('.dropdown [data-act]')) { self.closeMenus(); return; }
      if (!e.target.closest('.dropdown')) self.closeMenus();
    });
  };
  App.prototype.toggleMenu = function (id, focus, opener) {
    var menu = byId(id);
    if (!menu || this._modalResolve) return;
    var isTheme = id === 'theme-menu';
    var opening = menu.classList.contains('hidden');
    this.closeMenus(isTheme && !opening);
    if (!opening) return;
    this.closeSettings();
    this.closeHelp();
    if (!this.dom.findbar.classList.contains('hidden')) this.closeFind();
    if (isTheme) this._themePrevious = opener === this.dom.btnTheme ? opener : document.activeElement;
    menu.classList.remove('hidden');
    var items = menu.querySelectorAll('button');
    if (!isTheme) {
      for (var i = 0; i < items.length; i++) items[i].setAttribute('role', 'menuitem');
    }
    this.openMenu = id;
    var trigger = document.querySelector('[data-menu="' + id + '"],#toolbar [data-act="' + (id === 'theme-menu' ? 'theme' : 'export') + '"]');
    if (trigger) { trigger.setAttribute('aria-expanded', 'true'); trigger.classList.add('menu-open'); }
    if (isTheme) this.positionThemeMenu();
    if (focus) { var selected = menu.querySelector('.active') || items[0]; if (selected) selected.focus(); }
  };
  App.prototype.closeMenus = function (restoreFocus) {
    var active = document.activeElement, oldId = this.openMenu;
    var menus = document.querySelectorAll('.dropdown');
    for (var i = 0; i < menus.length; i++) menus[i].classList.add('hidden');
    if (this.dom.ctxMenu) this.dom.ctxMenu.classList.add('hidden');
    var triggers = document.querySelectorAll('[data-menu],#toolbar [data-act="theme"],#toolbar [data-act="export"]');
    for (var j = 0; j < triggers.length; j++) { triggers[j].setAttribute('aria-expanded', 'false'); triggers[j].classList.remove('menu-open'); }
    this.openMenu = null;
    if (oldId === 'theme-menu') {
      var previous = this._themePrevious;
      this._themePrevious = null;
      if (restoreFocus || byId(oldId).contains(active) || active === document.body) this.restoreChromeFocus(previous);
      return;
    }
    if ((restoreFocus || (active && active.closest && active.closest('.dropdown'))) && oldId) {
      var trigger = document.querySelector('[data-menu="' + oldId + '"],#toolbar [data-act="' + (oldId === 'theme-menu' ? 'theme' : 'export') + '"]');
      if (trigger) trigger.focus({ preventScroll: true });
    }
  };
  App.prototype.positionThemeMenu = function () {
    var menu = byId('theme-menu'), trigger = this.dom.btnTheme;
    var anchor = trigger.getClientRects().length ? trigger.getBoundingClientRect() : null;
    var margin = 10, gap = 7, width = menu.offsetWidth;
    var left = anchor ? anchor.right - width : (global.innerWidth - width) / 2;
    var top = anchor ? Math.min(anchor.bottom + gap, global.innerHeight - margin) : margin;
    var below = global.innerHeight - top - margin;
    var above = anchor ? anchor.top - gap - margin : 0;
    var openAbove = menu.scrollHeight > below && above > below;
    menu.style.maxHeight = Math.max(0, Math.min(540, openAbove ? above : below)) + 'px';
    if (openAbove) top = anchor.top - gap - menu.offsetHeight;
    menu.style.left = Math.round(Math.max(margin, Math.min(left, global.innerWidth - width - margin))) + 'px';
    menu.style.top = Math.round(top) + 'px';
  };
  App.prototype.makeThemeOption = function (value, colors) {
    var name = this.themeName(value);
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'theme-option'; btn.setAttribute('data-theme-value', value); btn.title = name;
    btn.setAttribute('role', 'menuitemradio');
    btn.tabIndex = -1;
    var swatch = document.createElement('span'); swatch.className = 'theme-swatch'; swatch.textContent = 'Aa';
    swatch.setAttribute('aria-hidden', 'true');
    if (colors) {
      ['--bg', '--fg', '--accent', '--bg-image'].forEach(function (name) {
        var color = colors[name];
        if (color) swatch.style.setProperty(name, color);
      });
    } else {
      swatch.setAttribute('data-preview-theme', value);
    }
    var label = document.createElement('span'); label.className = 'theme-name'; label.textContent = name;
    btn.appendChild(swatch); btn.appendChild(label);
    return btn;
  };
  App.prototype.buildThemeMenu = function () {
    var menu = byId('theme-menu'), grid = byId('theme-grid'), tg = byId('typora-theme-grid');
    var focused = document.activeElement;
    var focusedImport = tg.contains(focused) ? focused.getAttribute('data-theme-value') : null;
    var focusedFallback = focused === grid.firstElementChild && !menu.querySelector('.active');
    var self = this;
    if (!grid.firstElementChild) {
      Object.keys(THEME_NAMES).forEach(function (name) { grid.appendChild(self.makeThemeOption(name)); });
    }
    var typora = this.typoraThemes || {};
    var keys = Object.keys(typora);
    tg.replaceChildren();
    keys.forEach(function (key) { tg.appendChild(self.makeThemeOption('typora:' + key, typora[key])); });
    byId('typora-theme-section').classList.toggle('hidden', !keys.length);
    this.syncThemeMenu();
    if (this.openMenu === 'theme-menu') {
      this.positionThemeMenu();
      if (focusedImport || focusedFallback) {
        var restored = Array.from(tg.children).find(function (btn) { return btn.getAttribute('data-theme-value') === focusedImport; });
        (restored || menu.querySelector('.active') || grid.firstElementChild).focus();
      }
    }
  };
  App.prototype.syncThemeMenu = function () {
    var current = this.themeForDisplay();
    var options = byId('theme-menu').querySelectorAll('[data-theme-value]');
    for (var i = 0; i < options.length; i++) {
      var active = options[i].getAttribute('data-theme-value') === current;
      options[i].classList.toggle('active', active);
      options[i].setAttribute('aria-checked', String(active));
    }
    var label = byId('theme-current');
    if (label) label.textContent = this.themeName(current);
  };

  /* Data-driven keymap: [predicate, handler, noPreventDefault?]; first match wins. */

  if (typeof document !== 'undefined' && document.addEventListener && typeof App.boot === 'function') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', App.boot);
    else App.boot();
  }
})(typeof window !== 'undefined' ? window : globalThis);
