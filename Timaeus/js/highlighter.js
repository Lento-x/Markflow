/*!
 * MarkFlow - syntax highlighter
 * ---------------------------------------------------------------------------
 * A tiny regex-union tokeniser. Every rule of a grammar is merged into ONE
 * global regex, so a code block costs one exec per token instead of one exec
 * per rule per character. Purely local: no CDN, no network, works offline.
 *
 * Highlighting is deliberately skipped past a size ceiling - a pathological
 * 50k-line paste should still open instantly, just uncoloured.
 */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});
  var esc = MF.escapeHtml || function (s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };

  /** Rules must use only non-capturing groups so union group indices stay aligned. */
  function words(list) { return '\\b(?:' + list.join('|') + ')\\b'; }

  var NUM = '\\b(?:0[xXbBoO][0-9a-fA-F_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?)\\b';
  var DQ = '"(?:\\\\.|[^"\\\\\\n])*"';
  var SQ = "'(?:\\\\.|[^'\\\\\\n])*'";
  var LINE_C = '\\/\\/[^\\n]*';
  var BLOCK_C = '\\/\\*(?:[^*]|\\*+(?!\\/))*\\*+\\/';
  var IDENT_FN = '[A-Za-z_$][\\w$]*(?=\\s*\\()';
  var TYPE = '\\b[A-Z][A-Za-z0-9_]*\\b';

  var GRAMMARS = {};

  function def(names, rules) {
    var parts = [], types = [];
    for (var i = 0; i < rules.length; i++) {
      parts.push('(' + rules[i][1] + ')');
      types.push(rules[i][0]);
    }
    // 'm' goes on the whole union: only the anchored alternatives use ^ / $,
    // so it cannot alter the meaning of any unanchored rule.
    var g = { re: new RegExp(parts.join('|'), 'gm'), types: types };
    for (var k = 0; k < names.length; k++) GRAMMARS[names[k]] = g;
  }

  /* ---- C-family ---- */
  def(['js', 'javascript', 'jsx', 'ts', 'typescript', 'tsx', 'mjs', 'cjs', 'node', 'vue', 'svelte'], [
    ['c', BLOCK_C], ['c', LINE_C],
    ['s', '\x60(?:\\\\.|[^\x60\\\\])*\x60'], ['s', DQ], ['s', SQ],
    ['d', '@[A-Za-z_$][\\w$]*'],
    ['k', words(['const','let','var','function','return','if','else','for','while','do','switch','case','default',
      'break','continue','new','delete','typeof','instanceof','in','of','class','extends','super','this','import',
      'export','from','as','try','catch','finally','throw','async','await','yield','static','get','set','void',
      'type','interface','enum','implements','public','private','protected','readonly','declare','namespace','module',
      'satisfies','keyof','infer','abstract','override','is','asserts','null','undefined','true','false'])],
    ['b', words(['console','window','document','globalThis','process','require','Math','JSON','Object','Array',
      'String','Number','Boolean','Promise','Map','Set','WeakMap','WeakSet','Symbol','RegExp','Error','Date',
      'parseInt','parseFloat','isNaN','setTimeout','setInterval','fetch','module','exports','React','Vue'])],
    ['n', NUM], ['t', TYPE], ['f', IDENT_FN]
  ]);

  def(['java', 'c', 'h', 'cpp', 'cc', 'hpp', 'cs', 'csharp', 'kotlin', 'kt', 'scala', 'swift', 'dart'], [
    ['c', BLOCK_C], ['c', LINE_C],
    ['d', '@[A-Za-z_][\\w]*'],
    ['s', DQ], ['s', SQ],
    ['k', words(['public','private','protected','static','final','const','constexpr','class','struct','interface',
      'enum','extends','implements','void','int','long','short','byte','char','float','double','boolean','bool',
      'String','var','val','let','new','return','if','else','for','while','do','switch','case','default','break',
      'continue','try','catch','finally','throw','throws','import','package','namespace','using','template',
      'typename','virtual','override','abstract','sealed','async','await','this','super','null','nullptr','true',
      'false','unsigned','signed','sizeof','instanceof','func','fun','def','guard','where','partial','internal'])],
    ['b', words(['System','Console','Math','Integer','Long','Double','List','Map','Set','HashMap','ArrayList',
      'String','Object','Thread','Exception','std','vector','string','printf','scanf','cout','cin','Optional'])],
    ['n', NUM], ['t', TYPE], ['f', IDENT_FN]
  ]);

  def(['go'], [
    ['c', LINE_C], ['c', BLOCK_C],
    ['s', DQ], ['s', SQ], ['s', '\x60[^\x60]*\x60'],
    ['k', words(['package','import','func','var','const','type','struct','interface','map','chan','go','defer',
      'return','if','else','for','range','switch','case','default','break','continue','fallthrough','select',
      'nil','true','false','string','int','int8','int16','int32','int64','uint','byte','rune','float32','float64',
      'bool','error','complex','any'])],
    ['b', words(['fmt','len','cap','make','new','append','copy','delete','panic','recover','print','println','string'])],
    ['n', NUM], ['t', TYPE], ['f', IDENT_FN]
  ]);

  def(['rs', 'rust'], [
    ['c', LINE_C], ['c', BLOCK_C],
    ['s', DQ],
    ['d', '#!?\\[[^\\]]*\\]'],
    ['k', words(['fn','let','mut','const','static','struct','enum','union','trait','impl','for','while','loop',
      'if','else','match','return','break','continue','as','in','ref','move','unsafe','async','await','dyn','where',
      'crate','use','mod','pub','self','Self','super','type','extern','true','false','Some','None','Ok','Err'])],
    ['b', words(['String','str','Vec','Box','Rc','Arc','Option','Result','HashMap','HashSet','println','print',
      'format','vec','u8','u16','u32','u64','usize','i8','i16','i32','i64','isize','f32','f64','bool','char'])],
    ['n', NUM], ['t', TYPE], ['f', '[a-z_][\\w]*(?=\\s*[!(])']
  ]);

  /* ---- Scripting ---- */
  def(['py', 'python', 'python3', 'py3'], [
    ['c', '#[^\\n]*'],
    ['s', '"""[\\s\\S]*?"""|' + "'''[\\s\\S]*?'''" + '|[rfbuRFBU]{0,2}' + DQ + '|[rfbuRFBU]{0,2}' + SQ],
    ['d', '@[A-Za-z_][\\w.]*'],
    ['k', words(['def','class','return','if','elif','else','for','while','break','continue','pass','import','from',
      'as','with','try','except','finally','raise','lambda','yield','global','nonlocal','assert','del','async',
      'await','and','or','not','is','in','None','True','False','self','cls','match','case'])],
    ['b', words(['print','len','range','int','str','float','list','dict','set','tuple','bool','open','type',
      'isinstance','enumerate','zip','map','filter','sum','min','max','abs','sorted','reversed','super','object'])],
    ['n', NUM], ['t', TYPE], ['f', '[A-Za-z_][\\w]*(?=\\s*\\()']
  ]);

  def(['rb', 'ruby'], [
    ['c', '#[^\\n]*'], ['s', DQ], ['s', SQ],
    ['d', ':[A-Za-z_][\\w]*'],
    ['k', words(['def','class','module','end','begin','rescue','ensure','return','if','elsif','else','unless',
      'while','until','for','do','case','when','then','and','or','not','nil','true','false','self','yield',
      'require','require_relative','include','extend','attr_accessor','attr_reader','lambda','proc'])],
    ['n', NUM], ['t', TYPE], ['f', '[A-Za-z_][\\w]*[?!]?(?=\\s*\\()']
  ]);

  def(['php'], [
    ['c', BLOCK_C], ['c', LINE_C], ['c', '#[^\\n]*'],
    ['s', DQ], ['s', SQ],
    ['v', '\\$[A-Za-z_][\\w]*'],
    ['k', words(['function','class','interface','trait','extends','implements','public','private','protected',
      'static','return','if','else','elseif','foreach','for','while','do','switch','case','break','continue',
      'try','catch','finally','throw','new','echo','print','require','include','namespace','use','as','const',
      'var','array','null','true','false','isset','unset','empty','fn','yield','match'])],
    ['n', NUM], ['t', TYPE], ['f', '[A-Za-z_][\\w]*(?=\\s*\\()']
  ]);

  def(['sh', 'bash', 'shell', 'zsh', 'ksh', 'console', 'shell-session'], [
    ['c', '#[^\\n]*'],
    ['s', DQ], ['s', "'[^']*'"],
    ['v', '\\$\\{[^}]*\\}|\\$[A-Za-z_][\\w]*|\\$[0-9@*#?$!-]'],
    ['k', words(['if','then','else','elif','fi','for','while','until','do','done','case','esac','function','in',
      'return','exit','local','export','readonly','declare','typeset','shift','set','unset','source','eval','exec',
      'trap','time','select'])],
    ['b', words(['echo','printf','cd','pwd','ls','cat','head','tail','grep','egrep','sed','awk','cut','sort','uniq',
      'wc','find','xargs','curl','wget','git','npm','npx','pnpm','yarn','node','python','pip','mkdir','rm','cp','mv',
      'chmod','chown','sudo','apt','apt-get','brew','docker','kubectl','make','tar','ssh','scp','test','true','false'])],
    ['n', NUM]
  ]);

  def(['ps', 'powershell', 'pwsh'], [
    ['c', '#[^\\n]*'], ['c', '<#[\\s\\S]*?#>'],
    ['s', DQ], ['s', SQ],
    ['v', '\\$[A-Za-z_][\\w:]*'],
    ['k', words(['function','param','begin','process','end','if','else','elseif','foreach','for','while','do',
      'switch','try','catch','finally','throw','return','break','continue','in','using','module','import'])],
    ['b', words(['Write-Host','Write-Output','Get-ChildItem','Set-Location','New-Item','Remove-Item','Copy-Item',
      'Move-Item','Get-Content','Set-Content','Select-String','Invoke-WebRequest','Where-Object','ForEach-Object'])],
    ['n', NUM]
  ]);

  /* ---- Data & config ---- */
  def(['json', 'jsonc', 'json5', 'ndjson'], [
    ['c', LINE_C], ['c', BLOCK_C],
    ['a', '"(?:\\\\.|[^"\\\\])*"(?=\\s*:)'],
    ['s', DQ],
    ['k', words(['true','false','null'])],
    ['n', '-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b']
  ]);

  def(['yaml', 'yml'], [
    ['c', '#[^\\n]*'],
    ['a', '^[ \\t]*(?:-\\s+)?[A-Za-z_][\\w .\\/-]*(?=\\s*:)', 'm'],
    ['s', DQ], ['s', SQ],
    ['k', words(['true','false','null','yes','no','on','off','~'])],
    ['v', '&[A-Za-z_][\\w-]*|\\*[A-Za-z_][\\w-]*|![A-Za-z_][\\w!/-]*'],
    ['n', NUM]
  ]);

  def(['toml', 'ini', 'conf', 'cfg', 'properties', 'env', 'dosini'], [
    ['c', '[#;][^\\n]*'],
    ['h', '^\\s*\\[[^\\]]*\\]', 'm'],
    ['a', '^\\s*[A-Za-z_][\\w.-]*(?=\\s*=)', 'm'],
    ['s', DQ], ['s', SQ],
    ['k', words(['true','false'])],
    ['n', NUM]
  ]);

  def(['sql', 'mysql', 'postgres', 'postgresql', 'sqlite', 'plsql'], [
    ['c', '--[^\\n]*'], ['c', BLOCK_C],
    ['s', SQ], ['s', DQ],
    ['k', words(['SELECT','FROM','WHERE','INSERT','INTO','VALUES','UPDATE','SET','DELETE','CREATE','TABLE','ALTER',
      'DROP','JOIN','LEFT','RIGHT','INNER','OUTER','FULL','CROSS','ON','GROUP','BY','ORDER','HAVING','LIMIT','OFFSET',
      'UNION','ALL','DISTINCT','AS','AND','OR','NOT','NULL','IS','IN','EXISTS','BETWEEN','LIKE','CASE','WHEN','THEN',
      'ELSE','END','WITH','PRIMARY','KEY','FOREIGN','REFERENCES','INDEX','VIEW','TRIGGER','PROCEDURE','FUNCTION',
      'BEGIN','COMMIT','ROLLBACK','INT','INTEGER','VARCHAR','TEXT','BOOLEAN','DATE','TIMESTAMP','DECIMAL','FLOAT',
      'select','from','where','insert','update','delete','join','group','order','limit','and','or','not','null'])],
    ['b', words(['COUNT','SUM','AVG','MIN','MAX','COALESCE','CAST','CONCAT','SUBSTRING','LENGTH','UPPER','LOWER',
      'NOW','DATE_TRUNC','ROW_NUMBER','RANK','count','sum','avg','min','max'])],
    ['n', NUM]
  ]);

  /* ---- Markup ---- */
  def(['html', 'htm', 'xml', 'svg', 'xhtml', 'rss', 'atom'], [
    ['c', '<!--[\\s\\S]*?-->'],
    ['k', '<!DOCTYPE[^>]*>'],
    ['v', '<\\/?[A-Za-z][\\w:.-]*|\\/?>'],
    ['a', '[A-Za-z_:][\\w:.-]*(?=\\s*=)'],
    ['s', DQ], ['s', SQ],
    ['b', '&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});']
  ]);

  def(['css', 'scss', 'sass', 'less'], [
    ['c', BLOCK_C], ['c', LINE_C],
    ['s', DQ], ['s', SQ],
    ['k', '@[a-zA-Z-]+'],
    ['n', '#[0-9a-fA-F]{3,8}\\b'],
    ['v', '--[A-Za-z][\\w-]*|\\$[A-Za-z][\\w-]*'],
    ['a', '[-a-zA-Z]+(?=\\s*:)|[.#][A-Za-z_-][\\w-]*|:{1,2}[a-z-]+'],
    ['n', '[-+]?\\b\\d+(?:\\.\\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|ch|ex|pt)?\\b'],
    ['f', '[a-z-]+(?=\\()']
  ]);

  def(['diff', 'patch'], [
    ['h', '^(?:diff|index|---|\\+\\+\\+)[^\\n]*', 'm'],
    ['b', '^@@[^\\n]*@@', 'm'],
    ['k', '^\\+[^\\n]*', 'm'],
    ['d', '^-[^\\n]*', 'm'],
    ['c', '^>[^\\n]*', 'm']
  ]);

  def(['md', 'markdown'], [
    ['h', '^ {0,3}#{1,6}[^\\n]*', 'm'],
    ['v', '^ {0,3}>[^\\n]*', 'm'],
    ['s', '\x60{3}[\\s\\S]*?\x60{3}|\x60[^\x60\\n]+\x60'],
    ['k', '\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__|\\*[^*\\n]+\\*|_[^_\\n]+_|~~[^~\\n]+~~'],
    ['f', '!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\)'],
    ['d', '^\\s*(?:[-*+]|\\d{1,9}[.)])\\s', 'm']
  ]);

  /* ---- Fallback ---- */
  var FALLBACK = (function () {
    var rules = [
      ['c', BLOCK_C], ['c', LINE_C], ['c', '#[^\\n]*'],
      ['s', DQ], ['s', SQ],
      ['k', words(['if','else','for','while','return','function','def','class','var','let','const','end','then',
        'do','begin','import','export','from','try','catch','finally','throw','new','delete','and','or','not',
        'true','false','null','nil','None','True','False','switch','case','break','continue','in','of','is'])],
      ['n', NUM], ['t', TYPE], ['f', IDENT_FN]
    ];
    var parts = [], types = [];
    for (var i = 0; i < rules.length; i++) { parts.push('(' + rules[i][1] + ')'); types.push(rules[i][0]); }
    return { re: new RegExp(parts.join('|'), 'g'), types: types };
  })();

  /* CodeMirror token classes so imported Typora codeblock themes apply. */
  var CM_CLASS = { k: 'cm-keyword', s: 'cm-string', c: 'cm-comment', n: 'cm-number', f: 'cm-def', t: 'cm-tag', b: 'cm-builtin', a: 'cm-attribute', v: 'cm-variable', d: 'cm-meta', h: 'cm-header' };

  var ALIAS = {
    javascript: 'js', jsx: 'js', tsx: 'js', node: 'js', mjs: 'js', cjs: 'js',
    sh: 'bash', zsh: 'bash', shell: 'bash', console: 'bash',
    py: 'python', py3: 'python', python3: 'python',
    yml: 'yaml', golang: 'go', rs: 'rust', csharp: 'cs', 'c++': 'cpp', htm: 'html'
  };

  /** Languages that must never be coloured, not even by the fallback grammar. */
  var PLAIN = { text: 1, plain: 1, txt: 1, plaintext: 1, none: 1, raw: 1 };

  /** Characters above this are shown uncoloured rather than stalling the frame. */
  var HIGHLIGHT_CHAR_LIMIT = 200000;

  function grammarFor(lang) {
    if (!lang) return null;
    var l = String(lang).toLowerCase();
    if (PLAIN[l]) return null;
    if (Object.prototype.hasOwnProperty.call(ALIAS, l)) l = ALIAS[l];
    return GRAMMARS[l] || null;
  }

  function highlight(code, lang) {
    if (code.length > HIGHLIGHT_CHAR_LIMIT) return esc(code);
    if (lang && PLAIN[String(lang).toLowerCase()]) return esc(code);
    var g = grammarFor(lang) || FALLBACK;

    var out = [];
    var last = 0;
    var m;
    g.re.lastIndex = 0;
    while ((m = g.re.exec(code)) !== null) {
      if (!m[0].length) { g.re.lastIndex++; continue; }
      if (m.index > last) out.push(esc(code.slice(last, m.index)));
      var type = '';
      for (var i = 1; i < m.length; i++) { if (m[i] !== undefined) { type = g.types[i - 1]; break; } }
      out.push(type ? '<span class="t-' + type + (CM_CLASS[type] ? ' ' + CM_CLASS[type] : '') + '">' + esc(m[0]) + '</span>' : esc(m[0]));
      last = m.index + m[0].length;
    }
    if (last < code.length) out.push(esc(code.slice(last)));
    return out.join('');
  }

  /* Markdown-source tokenizer emitting CodeMirror classes (Typora sourcemode). */
  var SQ = String.fromCharCode(39);
  var SRC_PARTS = [
    ['cm-header', '^ {0,3}#{1,6}[^\\n]*'],
    ['cm-quote', '^ {0,3}>[^\\n]*'],
    ['cm-hr', '^ {0,3}(?:[-*_][ \\t]*){3,}$'],
    ['cm-comment', '<!--[\\s\\S]*?-->'],
    ['cm-code', '\\x60{3}[\\s\\S]*?\\x60{3}|\\x60[^\\x60\\n]+\\x60'],
    ['cm-link', '!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\)|https?://[^\\s<]+'],
    ['cm-string', '"[^"\\n]*"|' + SQ + '[^' + SQ + '\\n]*' + SQ],
    ['cm-number', '\\b\\d+(?:\\.\\d+)?\\b'],
    ['cm-def', '^ {0,3}(?:[-*+]|\\d{1,9}[.)])(?=[ \\t])']
  ];
  var SRC_RE = new RegExp(SRC_PARTS.map(function (p) { return '(' + p[1] + ')'; }).join('|'), 'gm');
  function highlightSourceTokens(md) {
    var out = [], last = 0, m;
    SRC_RE.lastIndex = 0;
    while ((m = SRC_RE.exec(md)) !== null) {
      if (!m[0].length) { SRC_RE.lastIndex++; continue; }
      if (m.index > last) out.push(esc(md.slice(last, m.index)));
      var type = '';
      for (var i = 1; i < m.length; i++) { if (m[i] !== undefined) { type = SRC_PARTS[i - 1][0]; break; } }
      out.push('<span class="' + type + '">' + esc(m[0]) + '</span>');
      last = m.index + m[0].length;
    }
    if (last < md.length) out.push(esc(md.slice(last)));
    return out.join('');
  }

  var DATA_IMAGE_PREFIX = /data:image\/[a-z0-9.+-]{1,40};base64,/i;
  function highlightSource(md) {
    if (md.length <= 4000 || !DATA_IMAGE_PREFIX.test(md)) return highlightSourceTokens(md);

    var out = [], pending = 0, start = 0;
    while (start < md.length) {
      var newline = md.indexOf('\n', start);
      var end = newline < 0 ? md.length : newline;
      if (end - start > 4000) {
        var line = md.slice(start, end);
        var image = DATA_IMAGE_PREFIX.exec(line);
        if (image) {
          out.push(highlightSourceTokens(md.slice(pending, start)));
          var label = /^ {0,3}\[[^\]\r\n]{1,508}\]:/.exec(line.slice(0, 512));
          var labelEnd = label ? label[0].length : 0;
          if (label) out.push('<span class="cm-def">' + esc(label[0]) + '</span>');
          var payload = image.index + image[0].length;
          var prefixEnd = Math.min(payload, labelEnd + 512);
          out.push(highlightSourceTokens(line.slice(labelEnd, prefixEnd)));
          if (prefixEnd < payload) out.push(esc(line.slice(prefixEnd, payload)));
          out.push('<span class="cm-string">' + esc(line.slice(payload)) + '</span>');
          if (newline >= 0) out.push('\n');
          pending = end + 1;
        }
      }
      start = end + 1;
    }
    out.push(highlightSourceTokens(md.slice(pending)));
    return out.join('');
  }

  MF.highlight = highlight;
  MF.highlightSource = highlightSource;
  MF.grammarFor = grammarFor;

})(typeof window !== 'undefined' ? window : globalThis);
