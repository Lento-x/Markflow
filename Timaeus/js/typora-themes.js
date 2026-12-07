/* MarkFlow - Typora theme compiler.
 * A Typora theme is treated as a SOURCE of design tokens, not as CSS to bolt
 * on. We parse its rules/variables and compile them into MarkFlow's own theme
 * variable model, so imported themes are first-class citizens of the native
 * theme system (no injected stylesheet, no override glue). */
(function (global) {
  'use strict';
  var MF = global.MF || (global.MF = {});

  function strip(css) {
    return String(css)
      .replace(/@include-when-export[^;]*;?/g, '')
      .replace(/@charset[^;]*;?/g, '');
  }

  function resolve(css, files, key, depth) {
    depth = depth || 0;
    if (depth > 6) return strip(css);
    var dir = key && key.indexOf('/') >= 0 ? key.slice(0, key.lastIndexOf('/') + 1) : '';
    return strip(css).replace(/@import\s+(?:url\()?["']([^"']+)["']\)?\s*;?/g, function (m, p) {
      var clean = p.replace(/^\.\//, '');
      var cand = [dir + clean, clean, clean.slice(clean.lastIndexOf('/') + 1)];
      for (var i = 0; i < cand.length; i++) {
        if (files[cand[i]] != null) return resolve(files[cand[i]], files, cand[i], depth + 1);
      }
      return '';
    });
  }

  function extractVars(css) {
    var v = {}, m, re = /--([A-Za-z0-9-]+)\s*:\s*([^;}]+)[;}]/g;
    while ((m = re.exec(css))) v[m[1]] = m[2].trim();
    return v;
  }

  /** selector -> {prop: value}; nested @media inner rules are captured too. */
  function rules(css) {
    var out = {}, m, re = /([^{}]+)\{([^{}]*)\}/g;
    while ((m = re.exec(css))) {
      var sel = m[1].trim();
      if (!sel || sel.charAt(0) === '@') continue;
      var decls = {};
      m[2].split(';').forEach(function (d) {
        var i = d.indexOf(':'); if (i < 0) return;
        decls[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
      });
      sel.split(',').forEach(function (s) {
        s = s.trim(); if (s) out[s] = Object.assign(out[s] || {}, decls);
      });
    }
    return out;
  }

  var CM_TOKEN = { 'cm-keyword': '--tok-k', 'cm-string': '--tok-s', 'cm-comment': '--tok-c', 'cm-number': '--tok-n', 'cm-def': '--tok-f', 'cm-tag': '--tok-t', 'cm-attribute': '--tok-a', 'cm-variable': '--tok-v', 'cm-header': '--tok-h', 'cm-builtin': '--tok-b', 'cm-meta': '--tok-d' };
  var CM_SOURCE = { 'cm-header': '--src-header', 'cm-property': '--src-header', 'cm-comment': '--src-comment', 'cm-string': '--src-string', 'cm-number': '--src-number', 'cm-atom': '--src-number', 'cm-link': '--src-link', 'cm-code': '--src-code', 'cm-quote': '--src-quote', 'cm-hr': '--src-hr', 'cm-def': '--src-def' };

  function deref(val, v) {
    if (!val) return val;
    var m = /^var\(\s*--([A-Za-z0-9-]+)\s*\)$/.exec(val.trim());
    return m ? (v[m[1]] || val) : val;
  }
  function borderParts(val) {
    if (!val) return null;
    var p = val.trim().split(/\s+/);
    return { w: p[0], style: p[1] || 'solid', color: p[p.length - 1] };
  }

  /** Compile resolved Typora CSS into MarkFlow theme variables. */
  function compile(css) {
    var r = rules(css), v = extractVars(css), t = {};
    var pick = function (sels, prop) {
      for (var i = 0; i < sels.length; i++) if (r[sels[i]] && r[sels[i]][prop]) return r[sels[i]][prop];
      return null;
    };
    var set = function (k, val) { if (val != null && val !== '') t[k] = val; };
    var body = r['body'] || {}, html = r['html'] || {};

    var bg = deref(v['bg-color'] || html.background || body.background, v);
    if (bg && /gradient/.test(bg)) set('--bg-image', bg); else set('--bg', bg);
    set('--fg', deref(v['text-color'] || body.color, v));
    set('--panel', deref(v['side-bar-bg-color'], v) || t['--bg']);
    set('--muted', deref(v['control-text-color'], v));
    set('--accent', deref(v['primary-color'], v) || pick(['a'], 'color'));
    set('--sel', deref(v['select-text-bg-color'], v));
    set('--accent-soft', deref(v['item-hover-bg-color'], v));

    var proseFont = deref(body['font-family'] || html['font-family'] || pick(['#write', 'p'], 'font-family') || v['text-font'] || v['base-font'] || v['font-family'], v);
    set('--prose-font', proseFont);
    set('--heading-font', deref(pick(['h1'], 'font-family'), v) || proseFont);
    set('--mono-font', deref(pick(['pre', 'code'], 'font-family') || v['monospace'] || v['mono-font'], v));
    set('--line-height', body['line-height']);
    set('--heading-rule', pick(['h1'], 'border-bottom'));
    set('--h1-size', pick(['h1'], 'font-size'));
    set('--h2-size', pick(['h2'], 'font-size'));
    set('--h3-size', pick(['h3'], 'font-size'));
    set('--link-underline', pick(['a'], 'text-decoration'));

    var codeBg = deref(v['rawblock-edit-panel-bd'] || pick(['pre', '.md-fences', 'code'], 'background'), v);
    set('--code-bg', codeBg); set('--code-bar', codeBg);
    var tb = borderParts(pick(['table th', 'th', 'table td', 'td', 'table'], 'border'));
    if (tb) { set('--border', tb.color); set('--table-border-w', tb.w); set('--border-style', tb.style); }
    var tblHead = deref(pick(['thead', 'table thead', 'table th', 'th'], 'background-color') || pick(['thead', 'table thead', 'table th', 'th'], 'background'), v);
    if (tblHead && tblHead !== 'transparent') set('--table-head-bg', tblHead);
    var tblStripe = deref(pick(['table tr:nth-child(2n)', 'table tbody tr:nth-child(2n)', 'tbody tr:nth-child(even)', 'tr:nth-child(even)'], 'background-color') || pick(['table tr:nth-child(2n)', 'table tbody tr:nth-child(2n)', 'tbody tr:nth-child(even)', 'tr:nth-child(even)'], 'background'), v);
    if (tblStripe && tblStripe !== 'transparent') set('--table-stripe', tblStripe);
    var qb = borderParts(pick(['blockquote'], 'border-left'));
    if (qb) set('--quote-border-w', qb.w);
    set('--quote', pick(['blockquote'], 'color'));
    set('--radius', '4px'); set('--code-radius', '4px');
    set('--mermaid-theme', v['mermaid-theme']);

    Object.keys(r).forEach(function (sel) {
      var color = r[sel].color; if (!color) return;
      var mm = /\.cm-s-inner\s+\.(cm-[a-z-]+)$/.exec(sel);
      if (mm && CM_TOKEN[mm[1]]) { set(CM_TOKEN[mm[1]], color); return; }
      var ms = /\.cm-s-typora-default\s+\.(cm-[a-z-]+)$/.exec(sel);
      if (ms && CM_SOURCE[ms[1]]) set(CM_SOURCE[ms[1]], color);
    });
    return t;
  }

  MF.Typora = { strip: strip, resolve: resolve, extractVars: extractVars, rules: rules, compile: compile };
})(typeof window !== 'undefined' ? window : globalThis);
