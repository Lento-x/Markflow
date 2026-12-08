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
    autoSave: false, focusMode: false, typewriter: false, showToolbar: true,
    tables: true, tasks: true, strike: true, autolink: true,
    mark: true, footnotes: true, math: true, frontmatter: true, html: true, sanitize: true,
    theme: 'light'
  };
  var THEME_NAMES = { light: '浅色', dark: '深色', sepia: '护眼', paper: '学术纸面', terminal: '终端', newsprint: '报纸', pastel: '柔彩', nord: '冷灰', ink: '高对比' };
  var THEME_SWATCHES = { light: ['#ffffff', '#2f5fd0'], dark: ['#16181d', '#6ea8fe'], sepia: ['#f8f3e6', '#9a6b2f'], paper: ['#fbf9f4', '#8a5a2b'], terminal: ['#0a100a', '#4af04a'], newsprint: ['#f4f1ea', '#141414'], pastel: ['#fdf6ff', '#8b5cf6'], nord: ['#2e3440', '#88c0d0'], ink: ['#ffffff', '#000000'] };
  var BT = String.fromCharCode(96); var FENCE = BT + BT + BT;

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
        { label: '截图自动落盘', code: 'Ctrl + V 粘贴剪贴板图片', note: '自动存入同目录 <文档名>.assets/ 并插入相对路径' },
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

  function App() {
    this.li = new MF.LineIndex('');
    this.blocks = [];
    this.refs = null;
    this.idIndex = new Map();
    this.originalText = '';
    this.filePath = null;
    this.fileName = '未命名.md';
    this.fileMtime = null;
    this.baseUrl = '';
    this.folderData = null;
    this.sidebarTab = 'outline';
    this.dirty = false;
    this._revision = 0;
    this._savedRevision = 0;
    this._changeSeq = 0;
    this._docId = 0;
    this._openToken = 0;
    this._countsToken = 0;
    this._folderRequest = 0;
    this._recentRequest = 0;
    this._findToken = 0;
    this._mermaidSeq = 0;
    this._savePromise = null;
    this._autoSaveT = null;
    this._autoSavePending = false;
    this._transitioning = false;
    this._modalResolve = null;
    this.mode = 'live';
    this.settings = Object.assign({}, DEFAULTS);
    this.undoStack = [];
    this.redoStack = [];
    this.matches = [];
    this.matchPos = -1;
    this.findCase = false;
    this.findWord = false;
    this.findRegex = false;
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
    this._charCount = 0;
    this._wordCount = 0;
    this._countsReady = false;
    this._lastOpenMs = 0;
    this.dom = {};
    this.virt = null;
    this.editor = null;
  }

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
    this.applySettings();
    this.applyTheme(this.settings.theme);

    this.virt = new MF.Virtualizer({
      scroller: d.scroller, content: d.content,
      estimate: function (b, k) { return self.estimate(b, k); },
      create: function (b, i, el) { self.createBlock(b, i, el); },
      onRange: function (first) { self.updateScrollStatus(); self.updateOutlineActive(first); },
      hasDocSelection: function () { return self.editor && self.editor.hasDocSelection(); },
      onRender: function () {
        if (self.finder && self.finder.isOpen()) self.finder.paintHighlights();
        if (self.editor) {
          self.editor.syncSelectionAfterRender();
          self.editor.scheduleFloatingTableTools();
        }
      },
      overscanTop: 8, overscanBottom: 12
    });
    this.editor = new MF.Editor(this);
    this.finder = new MF.FindReplace(this);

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
    if (global.mermaid) { try { global.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' }); } catch (e) {} }
    this.loadTyporaThemes();
    this.refreshRecent();
    this.updateStatus();
    this.updateTitle();
    global.__app = this;
  };

  /* ---------------- rendering ---------------- */
  App.prototype.renderOpts = function () {
    return { baseUrl: this.baseUrl, refs: this.refs, katex: this.settings.math && !!global.katex, sanitize: this.settings.sanitize !== false, tables: this.settings.tables !== false, tasks: this.settings.tasks !== false, strike: this.settings.strike !== false, autolink: this.settings.autolink !== false, mark: this.settings.mark !== false, footnotes: this.settings.footnotes !== false, math: this.settings.math !== false, frontmatter: this.settings.frontmatter !== false, html: this.settings.html !== false };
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
      if (self.virt.nodes.get(i) !== el || !self.blocks[i] || self.blocks[i].id !== b.id) return;
      box.innerHTML = r.svg; self.virt.invalidate(i);
    }).catch(function () {
      if (self.virt.nodes.get(i) !== el || !self.blocks[i] || self.blocks[i].id !== b.id) return;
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

  /* ---------------- modes / theme / sidebar (Outline + Files) ---------------- */
  App.prototype.refreshView = function () {
    if (this.editor && this.editor.isEditing() && !this.editor.commit(false)) return false;
    if (this.editor) this.editor.clearDocSelection(false);
    this.virt.setDocument(this.li, this.blocks, true);
    return true;
  };

  App.prototype.setMode = function (m) {
    if (this.mode === m) return;
    var anchorBlock = this.editor.isEditing() ? this.editor.editing : (this.virt && this.blocks.length ? this.virt.visibleRange().first : 0);
    if (this.editor.isEditing() && !this.editor.commit(false)) return;
    this.editor.clearDocSelection(false);
    this.mode = m;
    document.body.classList.toggle('source-mode', m === 'source');
    this.dom.stMode.textContent = m === 'source' ? '源码' : '实时';
    this.updateChrome();
    this.virt.setDocument(this.li, this.blocks, true);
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
    if (!THEME_NAMES[t] && !(t && t.indexOf('typora:') === 0 && this.typoraThemes && this.typoraThemes[t.slice(7)])) t = 'light';
    if (this.editor.isEditing() && !this.editor.commit(false)) return;
    this.editor.clearDocSelection(false);
    this.settings.theme = t; this.applyTheme(t); this.saveSettings(); this.syncSettingsUI(); this.virt.setDocument(this.li, this.blocks, true);
  };
  App.prototype.applyTheme = function (t) {
    var root = document.documentElement;
    if (this._themeKeys) { this._themeKeys.forEach(function (k) { root.style.removeProperty(k); }); this._themeKeys = null; }
    if (t && t.indexOf('typora:') === 0) {
      var vars = this.typoraThemes && this.typoraThemes[t.slice(7)];
      if (!vars) { root.setAttribute('data-theme', 'light'); return; }
      this._themeKeys = Object.keys(vars);
      for (var k in vars) root.style.setProperty(k, vars[k]);
      root.setAttribute('data-theme', 'typora');
      if (global.mermaid) { try { global.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: vars['--mermaid-theme'] || 'default' }); } catch (e) {} }
    } else {
      root.setAttribute('data-theme', t);
      if (global.mermaid) { try { global.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: /^(dark|nord|terminal)$/.test(t) ? 'dark' : 'default' }); } catch (e) {} }
    }
    if (PF.setThemeBg) {
      try {
        var bg = getComputedStyle(root).getPropertyValue('--bg').trim();
        if (/^#[0-9a-fA-F]{6}$/.test(bg)) PF.setThemeBg(bg);
      } catch (e) {}
    }
  };
  App.prototype.loadTyporaThemes = async function () {
    var raw = null;
    try { raw = await PF.typoraRaw(); } catch (e) {}
    if (!raw || !raw.files) return;
    this.typoraThemes = {};
    var names = Object.keys(raw.files).filter(function (k) { return k.indexOf('/') < 0 && /\.css$/.test(k) && !/\.dark\.css$/.test(k); });
    var grp = document.getElementById('theme-optgroup-typora'); if (grp) grp.innerHTML = '';
    for (var i = 0; i < names.length; i++) {
      var key = names[i];
      this.typoraThemes[key.replace(/\.css$/, '')] = MF.Typora.compile(MF.Typora.resolve(raw.files[key], raw.files, key, 0));
      if (grp) { var op = document.createElement('option'); op.value = 'typora:' + key.replace(/\.css$/, ''); op.textContent = 'Typora · ' + key.replace(/\.css$/, ''); grp.appendChild(op); }
    }
    this.buildThemeMenu();
    if (this.settings.theme && this.settings.theme.indexOf('typora:') === 0) this.applyTheme(this.settings.theme);
  };
  App.prototype.themeName = function (t) { return THEME_NAMES[t] || (t && t.indexOf('typora:') === 0 ? 'Typora · ' + t.slice(7) : t || '浅色'); };
  App.prototype.toggleTheme = function (focus) { this.toggleMenu('theme-menu', focus); };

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
      d.filesList.innerHTML = '<div class="ol-empty">' + (q ? '无匹配文件' : '该目录下暂无 Markdown 文件') + '</div>';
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
    if (this.folderData.truncated) h.push('<div class="ol-empty">仅显示前 600 个文件</div>');
    d.filesList.innerHTML = h.join('');
  };

  App.prototype.buildOutline = function () {
    var out = [];
    for (var i = 0; i < this.blocks.length; i++) {
      var b = this.blocks[i];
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
    if (/^fn-(.+)$/.test(anchor)) {
      var fnId = anchor.slice(3);
      var fnPrefix = '[^' + fnId + ']:';
      for (var i = 0; i < this.blocks.length; i++) {
        if (this.blocks[i].type === 'paragraph' && MF.blockText(this.li, this.blocks[i]).replace(/^[ \t]+/, '').indexOf(fnPrefix) === 0) {
          this.virt.scrollToIndex(i, 'center');
          return true;
        }
      }
    }
    if (/^fnref-(.+)$/.test(anchor)) {
      var refNeedle = '[^' + anchor.slice(6) + ']';
      for (var j = 0; j < this.blocks.length; j++) {
        var b = this.blocks[j];
        if (b.type === 'blank') continue;
        var bTxt = MF.blockText(this.li, b);
        if (bTxt.indexOf(refNeedle) >= 0 && bTxt.replace(/^[ \t]+/, '').indexOf(refNeedle + ':') !== 0) {
          this.virt.scrollToIndex(j, 'center');
          return true;
        }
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
    var blocks = this.blocks, li = this.li;
    var docId = this._docId, revision = this._revision, token = ++this._countsToken;
    var chars = 0, n = blocks.length, i;
    for (i = 0; i < n; i++) if (!blocks[i].empty) chars += MF.blockCharLen(li, blocks[i]);
    this._charCount = chars;
    var self = this, idx = 0, words = 0;
    (function step() {
      if (self._countsToken !== token || self._docId !== docId || self._revision !== revision || self.blocks !== blocks) return;
      var end = Math.min(n, idx + 5000);
      for (; idx < end; idx++) {
        var b = blocks[idx];
        if (b && b.type !== 'blank' && !b.empty && !(b.type === 'refdef' && b.isDataImg)) {
          words += MF.countWords(MF.blockText(li, b));
        }
      }
      if (idx < n) setTimeout(step, 0);
      else { self._wordCount = words; self._countsReady = true; self.updateStatus(); }
    })();
  };

  App.prototype.updateStatus = function (full) {
    var d = this.dom;
    var readMin = this._wordCount ? Math.max(1, Math.round(this._wordCount / 300)) : 0;
    d.stFile.textContent = this.fileName + (this.dirty ? ' •' : '');
    d.stPath.textContent = this.filePath || '';
    d.stPath.title = this.filePath ? (this.filePath + '（点击在文件夹中显示）') : '';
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
    var lineCount = this.blocks.length ? this._sourceLines.total + 1 : 0;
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
    d.btnUndo.disabled = editing ? !this.editor.canUndo() : !this.undoStack.length;
    d.btnRedo.disabled = editing ? !this.editor.canRedo() : !this.redoStack.length;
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
    d.btnTheme.title = '主题：' + this.themeName(this.settings.theme) + ' · 点击选择 (Ctrl+Shift+L)';
  };

  /* ---------------- find & replace (delegated to MF.FindReplace) ---------------- */
  App.prototype.bindFind = function () { if (this.finder) this.finder.bind(); };
  App.prototype.openFind = function (withReplace) { if (this.finder) this.finder.open(withReplace); };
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
    if (!this.finder) return;
    if (this.matchPos !== this.finder.matchPos) this.finder.matchPos = this.matchPos;
    this.finder.gotoMatch();
  };
  App.prototype.replaceOne = function () { return this.finder ? this.finder.replaceOne() : false; };
  App.prototype.replaceAll = function () { return this.finder ? this.finder.replaceAll() : 0; };

  /* ---------------- right-click context menu & clipboard helpers ---------------- */
  App.prototype.bindContextMenu = function () {
    var self = this, menu = this.dom.ctxMenu;
    if (!menu) return;
    byId('editor-wrap').addEventListener('contextmenu', function (e) {
      if (e.target.closest('#settings,#findbar,#welcome')) return;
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
        var el = this.virt.nodes.get(this.editor.editing);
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
  App.prototype.loadSettings = function () {
    var s = {};
    try { s = JSON.parse(localStorage.getItem('markflow.settings') || '{}') || {}; } catch (e) {}
    if (s.gfm === false) { s.tables = s.tasks = s.strike = s.autolink = false; }
    this.settings = Object.assign({}, DEFAULTS, s);
    this.settings.fontSize = Math.max(12, Math.min(32, Number(this.settings.fontSize) || DEFAULTS.fontSize));
    this.settings.lineWidth = Math.max(560, Math.min(1400, Number(this.settings.lineWidth) || DEFAULTS.lineWidth));
    if (this.settings.clickMode !== 'single' && this.settings.clickMode !== 'double') this.settings.clickMode = DEFAULTS.clickMode;
    if (typeof this.settings.theme !== 'string' || !this.settings.theme) this.settings.theme = DEFAULTS.theme;
    ['autoSave', 'focusMode', 'typewriter', 'showToolbar', 'tables', 'tasks', 'strike', 'autolink', 'mark', 'footnotes', 'math', 'frontmatter', 'html', 'sanitize'].forEach(function (k) {
      if (typeof s[k] === 'boolean') this.settings[k] = s[k]; else this.settings[k] = DEFAULTS[k];
    }, this);
    delete this.settings.gfm;
  };
  App.prototype.saveSettings = function () { try { localStorage.setItem('markflow.settings', JSON.stringify(this.settings)); } catch (e) {} };
  App.prototype.applySettings = function () {
    var r = document.documentElement.style;
    r.setProperty('--font-size', this.settings.fontSize + 'px');
    r.setProperty('--line-width', this.settings.lineWidth + 'px');
    document.body.classList.toggle('focus-mode', !!this.settings.focusMode);
    document.body.classList.toggle('typewriter-mode', !!this.settings.typewriter);
    if (this.dom.toolbar) this.dom.toolbar.classList.toggle('hidden', this.settings.showToolbar === false);
  };
  App.prototype.syncSettingsUI = function () {
    byId('set-font').value = this.settings.fontSize; byId('fs-val').textContent = this.settings.fontSize + 'px';
    byId('set-width').value = this.settings.lineWidth; byId('lw-val').textContent = this.settings.lineWidth + 'px';
    byId('set-click').value = this.settings.clickMode;
    var s = this.settings;
    if (byId('set-autosave')) byId('set-autosave').checked = !!s.autoSave;
    if (byId('set-focus')) byId('set-focus').checked = !!s.focusMode;
    if (byId('set-typewriter')) byId('set-typewriter').checked = !!s.typewriter;
    if (byId('set-toolbar')) byId('set-toolbar').checked = s.showToolbar !== false;
    ['tables', 'tasks', 'strike', 'autolink', 'mark', 'footnotes', 'math', 'frontmatter', 'html'].forEach(function (k) { byId('set-' + k).checked = s[k] !== false; });
    byId('set-sanitize').checked = s.sanitize !== false;
    byId('set-sanitize').disabled = s.html === false;
    byId('sanitize-note').style.opacity = s.html === false ? '.65' : '1';
    byId('set-theme').value = this.settings.theme;
    this.syncExtensionPresets();
    this.syncThemeMenu();
    this.updateChrome();
  };
  App.prototype.syncExtensionPresets = function () {
    var s = this.settings;
    var presets = {
      extCM: { tables: false, tasks: false, strike: false, autolink: false, mark: false, footnotes: false, math: false, frontmatter: false, html: true },
      extGFM: { tables: true, tasks: true, strike: true, autolink: true, mark: false, footnotes: false, math: false, frontmatter: false, html: true },
      extAll: { tables: true, tasks: true, strike: true, autolink: true, mark: true, footnotes: true, math: true, frontmatter: true, html: true }
    };
    Object.keys(presets).forEach(function (name) {
      var expected = presets[name];
      var active = Object.keys(expected).every(function (k) { return (s[k] !== false) === expected[k]; });
      var btn = document.querySelector('[data-act="' + name + '"]');
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };
  App.prototype.bindSettings = function () {
    var self = this;
    byId('set-font').addEventListener('input', function () { self.settings.fontSize = +this.value; byId('fs-val').textContent = this.value + 'px'; self.applySettings(); self.saveSettings(); self.virt.invalidateAll(); });
    byId('set-width').addEventListener('input', function () { self.settings.lineWidth = +this.value; byId('lw-val').textContent = this.value + 'px'; self.applySettings(); self.saveSettings(); self.virt.invalidateAll(); });
    byId('set-click').addEventListener('change', function () { self.settings.clickMode = this.value; self.saveSettings(); });
    if (byId('set-autosave')) byId('set-autosave').addEventListener('change', function () { self.settings.autoSave = this.checked; self.saveSettings(); self.scheduleAutoSave(); });
    if (byId('set-focus')) byId('set-focus').addEventListener('change', function () { self.settings.focusMode = this.checked; self.applySettings(); self.saveSettings(); self.updateChrome(); });
    if (byId('set-typewriter')) byId('set-typewriter').addEventListener('change', function () { self.settings.typewriter = this.checked; self.applySettings(); self.saveSettings(); self.updateChrome(); });
    if (byId('set-toolbar')) byId('set-toolbar').addEventListener('change', function () { self.settings.showToolbar = this.checked; self.applySettings(); self.saveSettings(); self.updateChrome(); self.virt.invalidateAll(); });
    ['tables', 'tasks', 'strike', 'autolink', 'mark', 'footnotes', 'math', 'frontmatter', 'html'].forEach(function (k) {
      byId('set-' + k).addEventListener('change', function () { self.settings[k] = this.checked; self.saveSettings(); self.syncSettingsUI(); self.refreshView(); });
    });
    byId('set-sanitize').addEventListener('change', function () { self.settings.sanitize = this.checked; self.saveSettings(); self.refreshView(); });
    byId('set-theme').addEventListener('change', function () { self.setTheme(this.value); });
  };
  App.prototype.toggleSettings = function () { this.closeMenus(); if (this.dom.settings.classList.contains('hidden') && !this.dom.findbar.classList.contains('hidden')) this.closeFind(); this.dom.settings.classList.toggle('hidden'); this.syncSettingsUI(); };
  App.prototype.closeSettings = function () { this.dom.settings.classList.add('hidden'); this.updateChrome(); };
  App.prototype.setExtensions = function (map) { Object.assign(this.settings, map); this.saveSettings(); this.syncSettingsUI(); this.refreshView(); };

  /* ---------------- export / print ---------------- */
  App.prototype.buildExportHtml = function () {
    if (this.editor && this.editor.isEditing() && !this.editor.commit(false)) return null;
    var body = MF.renderDocument(this.li, this.blocks, Object.assign(this.renderOpts(), { forExport: true }));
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

  App.prototype.about = async function () { var info = await PF.info(); this.toast('Timaeus v' + (info.version || '3.0.3') + ' · ' + (info.electron ? 'Electron ' + info.electron : info.platform) + ' · 无文件大小上限'); };
  App.prototype.aboutLarge = function () { this.toast('虚拟化渲染：仅渲染可视区块（约40个节点）；Fenwick 树增量管理高度；编辑只重排当前区块。'); };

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
      case 'theme': case 'toggleTheme': return this.toggleTheme();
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
      case 'extCM': return this.setExtensions({ tables: false, tasks: false, strike: false, autolink: false, mark: false, footnotes: false, math: false, frontmatter: false, html: true });
      case 'extGFM': return this.setExtensions({ tables: true, tasks: true, strike: true, autolink: true, mark: false, footnotes: false, math: false, frontmatter: false, html: true });
      case 'extAll': return this.setExtensions({ tables: true, tasks: true, strike: true, autolink: true, mark: true, footnotes: true, math: true, frontmatter: true, html: true });
      case 'settingsReset':
        if (this.editor.isEditing() && !this.editor.commit(false)) return false;
        this.settings = Object.assign({}, DEFAULTS); this.saveSettings(); this.applySettings(); this.applyTheme(this.settings.theme); this.syncSettingsUI(); this.refreshView(); this.toast('已恢复默认设置'); return true;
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
      case 'clearRecent': var self = this; return PF.clearRecent().then(function () { self.refreshRecent(); self.toast('已清空最近打开'); return true; });
      case 'reload': return this.replaceDocument(function () { global.location.reload(); return true; });
      case 'about': return this.about();
      case 'aboutLarge': return this.aboutLarge();
      case 'help': case 'shortcuts': return this.toggleHelp();
      case 'helpClose': return this.closeHelp();
      default:
        if (act && act.indexOf('tbl:') === 0) return this.runTableAction(act.slice(4));
        if (/^(paragraph|bold|italic|underline|strike|code|link|footnote|mark|h[1-6]|list|olist|tasklist|quote|table|codeblock|image|hr|mathblock)$/.test(act)) return this.fmt(act);
    }
  };
  App.prototype.dispatch = function (act, opts) {
    var self = this;
    if (this.dom.ctxMenu) this.dom.ctxMenu.classList.add('hidden');
    try {
      return Promise.resolve(this.action(act, opts)).catch(function (err) { self.toast('操作未完成：' + (err && err.message || err), 'error'); return false; });
    } catch (err) { this.toast('操作未完成：' + (err && err.message || err), 'error'); return Promise.resolve(false); }
  };

  App.prototype.bindToolbar = function () {
    var self = this;
    document.addEventListener('mousedown', function (e) {
      if (e.target.closest('#toolbar button, #float-bar button, #ctx-menu button, #table-tools-float button')) e.preventDefault();
    });
    document.addEventListener('click', function (e) { var btn = e.target.closest('[data-act]'); if (btn && !btn.disabled) self.dispatch(btn.getAttribute('data-act')); });
  };

  App.prototype.bindMenus = function () {
    var self = this;
    document.addEventListener('keydown', function (e) {
      if (self._modalResolve) return;
      var trigger = e.target.closest && e.target.closest('[data-menu]');
      if (trigger && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault(); self.toggleMenu(trigger.getAttribute('data-menu'), true); return;
      }
      var menu = e.target.closest && e.target.closest('.dropdown'); if (!menu) return;
      var items = Array.prototype.filter.call(menu.querySelectorAll('button:not(:disabled)'), function (b) { return b.offsetParent !== null; });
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
      var theme = e.target.closest('[data-theme-value]');
      if (theme) { self.setTheme(theme.getAttribute('data-theme-value')); self.closeMenus(); self.toast('主题：' + self.themeName(self.settings.theme)); return; }
      if (e.target.closest('#toolbar [data-act="theme"],#toolbar [data-act="export"]')) return;
      if (e.target.closest('.dropdown [data-act]')) { self.closeMenus(); return; }
      if (!e.target.closest('.dropdown')) self.closeMenus();
    });
  };
  App.prototype.toggleMenu = function (id, focus) {
    var menu = byId(id);
    if (!menu) return;
    var opening = menu.classList.contains('hidden');
    this.closeMenus();
    if (!opening) return;
    this.closeSettings();
    if (!this.dom.findbar.classList.contains('hidden')) this.closeFind();
    menu.classList.remove('hidden');
    var items = menu.querySelectorAll('button');
    for (var i = 0; i < items.length; i++) items[i].setAttribute('role', 'menuitem');
    this.openMenu = id;
    var trigger = document.querySelector('[data-menu="' + id + '"],#toolbar [data-act="' + (id === 'theme-menu' ? 'theme' : 'export') + '"]');
    if (trigger) { trigger.setAttribute('aria-expanded', 'true'); trigger.classList.add('menu-open'); }
    if (id === 'theme-menu') this.syncThemeMenu();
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
    if ((restoreFocus || (active && active.closest && active.closest('.dropdown'))) && oldId) {
      var trigger = document.querySelector('[data-menu="' + oldId + '"],#toolbar [data-act="' + (oldId === 'theme-menu' ? 'theme' : 'export') + '"]');
      if (trigger) trigger.focus({ preventScroll: true });
    }
  };
  App.prototype.makeThemeOption = function (value, name, colors) {
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'theme-option'; btn.setAttribute('data-theme-value', value); btn.title = name;
    var swatch = document.createElement('span'); swatch.className = 'theme-swatch'; swatch.textContent = 'Aa';
    swatch.style.background = colors[0]; swatch.style.color = colors[1];
    var label = document.createElement('span'); label.className = 'theme-name'; label.textContent = name;
    btn.appendChild(swatch); btn.appendChild(label);
    return btn;
  };
  App.prototype.buildThemeMenu = function () {
    var grid = byId('theme-grid');
    if (!grid) return;
    grid.innerHTML = '';
    var names = Object.keys(THEME_NAMES);
    for (var i = 0; i < names.length; i++) grid.appendChild(this.makeThemeOption(names[i], THEME_NAMES[names[i]], THEME_SWATCHES[names[i]]));
    var typora = this.typoraThemes || {};
    var keys = Object.keys(typora);
    var tg = byId('typora-theme-grid'); tg.innerHTML = '';
    for (var j = 0; j < keys.length; j++) {
      var vars = typora[keys[j]];
      tg.appendChild(this.makeThemeOption('typora:' + keys[j], keys[j], [vars['--bg'] || '#ffffff', vars['--accent'] || vars['--fg'] || '#0969da']));
    }
    byId('typora-theme-section').classList.toggle('hidden', !keys.length);
    this.syncThemeMenu();
  };
  App.prototype.syncThemeMenu = function () {
    var current = this.settings.theme;
    var options = document.querySelectorAll('[data-theme-value]');
    for (var i = 0; i < options.length; i++) {
      var active = options[i].getAttribute('data-theme-value') === current;
      options[i].classList.toggle('active', active);
      options[i].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    var label = byId('theme-current');
    if (label) label.textContent = this.themeName(current).replace(/^Typora · /, '');
  };

  /* Data-driven keymap: [predicate, handler, noPreventDefault?]; first match wins. */
  App.prototype.keymap = function () {
    var self = this;
    var mod = function (e) { return e.ctrlKey || e.metaKey; };
    var low = function (e) { return (e.key || '').toLowerCase(); };
    var byCode = function (c, shift) { return function (e) { return mod(e) && e.code === c && !!e.shiftKey === !!shift; }; };
    var byKey = function (ch, shift) { return function (e) { return mod(e) && low(e) === ch && !!e.shiftKey === !!shift; }; };
    var fmt = function (n) { return function () { self.dispatch(n); }; };
    var editing = function () { return self.editor.isEditing(); };
    var jump = function (idx) { return function () { if (self.editor.isEditing() && !self.editor.commit(false)) return; self.virt.scrollToIndex(typeof idx === 'function' ? idx() : idx); }; };
    return [
      [byKey('n', true), function () { self.dispatch('newWindow'); }],
      [byKey('n'), function () { self.dispatch('new'); }],
      [byKey('w'), function () { self.dispatch('closeWindow'); }],
      [byKey('s', true), function () { self.dispatch('saveAs'); }],
      [byKey('s'), function () { self.dispatch('save'); }],
      [byKey('o', true), function () { self.dispatch('openFolder'); }],
      [byKey('o'), function () { self.dispatch('open'); }],
      [byKey('f', true), fmt('footnote')],
      [byKey('f'), function () { self.dispatch('find'); }],
      [byKey('h'), function () { self.dispatch('replace'); }],
      [byKey('p'), function () { self.dispatch('print'); }],
      [byKey(','), function () { self.dispatch('settings'); }],
      [byKey('k'), fmt('link')],
      [byKey('c', true), function () { self.dispatch('copyMarkdown'); }],
      [function (e) { return mod(e) && e.key === '\\'; }, function () { self.toggleOutline(); }],
      [function (e) { return mod(e) && !e.shiftKey && e.key === '/'; }, function () { self.toggleSource(); }],
      [function (e) { return e.key === 'F1' || (mod(e) && e.shiftKey && (e.key === '?' || e.key === '/' || e.code === 'Slash')); }, function () { self.toggleHelp(); }],
      [byKey('l', true), function () { self.toggleTheme(true); }],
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
      if (formInput) {
        var mod = e.ctrlKey || e.metaKey, key = (e.key || '').toLowerCase();
        if (!(e.key === 'F1' || e.key === 'F3' || e.key === 'Escape' || (mod && /^(f|h|g|o|s)$/.test(key)))) return;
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
    PF.onMenu(function (a) {
      if (!a || !a.action) return;
      self.dispatch(a.action, a.inNewWindow ? { inCurrentWindow: true } : undefined);
    });
    PF.onOpenPath(function (p) { self.openPath(p, { skipFocusOther: true }).catch(function (err) { self.toast('打开失败：' + (err && err.message || err), 'error'); }); });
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

  function boot() { var app = new App(); app.init(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof window !== 'undefined' ? window : globalThis);
