/*!
 * MarkFlow - inline renderer
 * ---------------------------------------------------------------------------
 * One left-to-right pass. A single "next interesting character" regex skips
 * plain runs natively, and the rule set is only consulted at candidate
 * positions, so cost is O(text + candidates * rules) rather than the O(n^2)
 * of repeated String.replace() passes.
 *
 * Raw HTML is passed through but sanitised: scriptable elements are escaped and
 * event-handler / script-URL attributes are stripped. This matters because a
 * .md file is untrusted input the moment it is downloaded or opened from a repo.
 */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  var DANGEROUS = /^(?:script|iframe|object|embed|applet|link|meta|base|form|input|button|textarea|select|style|frame|frameset|portal|svg|math|noscript)$/i;

  function safeUrl(u) {
    var t = String(u == null ? '' : u).replace(/[\u0000-\u0020]/g, '');
    if (/^(?:javascript|vbscript|livescript):/i.test(t)) return '#';
    if (/^data:(?!image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)|font\/|video\/|audio\/)/i.test(t)) return '#';
    return t;
  }

  function sanitizeAttrs(s) {
    return s
      .replace(/\son[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s(?:href|src|xlink:href|formaction|action|background|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, function (full, dq, sq, bare) {
        var val = dq !== undefined ? dq : sq !== undefined ? sq : bare;
        var decoded = val.replace(/&#x([0-9a-f]+);?/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
                         .replace(/&#([0-9]+);?/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
                         .replace(/[\u0000-\u0020]/g, '');
        if (/^(?:javascript|vbscript|livescript):/i.test(decoded) || /^data:(?!image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)|font\/|video\/|audio\/)/i.test(decoded)) {
          var attr = /^\s*([^\s=]+)/.exec(full)[1];
          return ' ' + attr + '="#"';
        }
        return full;
      });
  }

  /** Resolve a relative reference against the document folder when known. */
  function resolveUrl(u, opts) {
    var s = safeUrl(u);
    if (!opts || !opts.baseUrl) return s;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/|mailto:|tel:)/i.test(s)) return s;
    return opts.baseUrl.replace(/\/$/, '') + '/' + s.replace(/^\.\//, '');
  }

  /* ---------------------------------------------------------------------- *
   * Rules - sticky, so they only ever match at the candidate position.
   * Order is significant: code spans must win over emphasis, images over links.
   * ---------------------------------------------------------------------- */
  var RULES = [
    { n: 'escape', re: /\\([\\\x60*_{}\[\]()#+\-.!>~|$=^])/y,
      fn: function (m) { return escapeHtml(m[1]); } },

    { n: 'hardbr', re: /\\[ \t]*\n/y, trim: true,
      fn: function () { return '<br>'; } },

    { n: 'entity', re: /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/y,
      fn: function (m) { return m[0]; } },

    { n: 'code', re: /(\x60+)([\s\S]*?)\1(?!\x60)/y,
      fn: function (m) {
        var body = m[2] || '';
        if (body.length > 1 && body.charCodeAt(0) === 32 && body.charCodeAt(body.length - 1) === 32 && /\S/.test(body)) {
          body = body.slice(1, -1);
        }
        return '<code class="mf-code">' + escapeHtml(body.replace(/\n/g, ' ')) + '</code>';
      } },

    { n: 'math', re: /\$(?!\s)((?:\\.|[^$\\\n])*?\S)\$(?!\d)/y,
      fn: function (m, src, at, opts) {
        if (opts && opts.katex && global.katex) {
          try { return global.katex.renderToString(m[1], { throwOnError: false, displayMode: false }); }
          catch (e) { /* fall through to literal */ }
        }
        return '<span class="mf-math mf-math-inline" title="' + escapeHtml(m[1]) + '">' + escapeHtml(m[1]) + '</span>';
      } },

    { n: 'img', re: /!\[([^\]]*)\]\(\s*<?([^\s>)]*)>?(?:\s+["']([^"']*)["'])?\s*\)/y,
      fn: function (m, src, at, opts) {
        var u = escapeHtml(resolveUrl(m[2], opts));
        var t = m[3] ? ' title="' + escapeHtml(m[3]) + '"' : '';
        return '<img class="mf-img" loading="lazy" decoding="async" src="' + u + '" alt="' + escapeHtml(m[1]) + '"' + t + '>';
      } },

    { n: 'fnref', re: /\[\^([^\]\s]+)\]/y,
      fn: function (m) {
        var id = escapeHtml(m[1]);
        return '<sup class="mf-fnref" id="fnref-' + id + '" data-fn-id="' + id + '"><a href="#fn-' + id + '" draggable="false" title="单击编辑脚注引用 · Ctrl+点击跳转到脚注">' + id + '</a></sup>';
      } },

    { n: 'link', re: /\[([^\]]*)\]\(\s*<?([^\s>)]*)>?(?:\s+["']([^"']*)["'])?\s*\)/y,
      fn: function (m, src, at, opts) {
        var u = escapeHtml(resolveUrl(m[2], opts));
        var t = m[3] ? ' title="' + escapeHtml(m[3]) + '"' : '';
        return '<a class="mf-link" href="' + u + '" target="_blank" rel="noopener noreferrer"' + t + '>' +
               render(m[1], opts) + '</a>';
      } },

    { n: 'autolink', re: /<((?:https?|ftp|mailto):[^\s>]+)>/y,
      fn: function (m) {
        var u = escapeHtml(safeUrl(m[1]));
        return '<a class="mf-link" href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>';
      } },

    { n: 'strongEm', re: /(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/y,
      fn: function (m, src, at, opts) { return '<strong><em>' + render(m[2], opts) + '</em></strong>'; } },

    { n: 'strong', re: /(\*\*)(?=\S)([\s\S]*?\S)\1/y,
      fn: function (m, src, at, opts) { return '<strong>' + render(m[2], opts) + '</strong>'; } },

    { n: 'strongU', re: /(__)(?=\S)([\s\S]*?\S)\1/y,
      guard: function (src, at) { return !/\w/.test(src.charAt(at - 1)); },
      fn: function (m, src, at, opts) { return '<strong>' + render(m[2], opts) + '</strong>'; } },

    { n: 'em', re: /(\*)(?=\S)([\s\S]*?\S)\1/y,
      fn: function (m, src, at, opts) { return '<em>' + render(m[2], opts) + '</em>'; } },

    { n: 'emU', re: /(_)(?=\S)([\s\S]*?\S)\1/y,
      guard: function (src, at, m) { return !/\w/.test(src.charAt(at - 1)) && !/\w/.test(src.charAt(at + m[0].length)); },
      fn: function (m, src, at, opts) { return '<em>' + render(m[2], opts) + '</em>'; } },

    { n: 'del', re: /(~~)(?=\S)([\s\S]*?\S)\1/y,
      fn: function (m, src, at, opts) { return '<del>' + render(m[2], opts) + '</del>'; } },

    { n: 'mark', re: /(==)(?=\S)([\s\S]*?\S)\1/y,
      fn: function (m, src, at, opts) { return '<mark>' + render(m[2], opts) + '</mark>'; } },

    { n: 'br', re: /\n/y, trim: true,
      fn: function (m, src, at) {
        var i = at - 1, sp = 0;
        while (i >= 0 && src.charCodeAt(i) === 32) { sp++; i--; }
        return sp >= 2 ? '<br>' : '\n';
      } },

    { n: 'html', re: /<!--[\s\S]*?-->|<\/?[a-zA-Z][a-zA-Z0-9-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/y,
      fn: function (m) {
        var raw = m[0];
        if (raw.charCodeAt(1) === 33) return raw;                    // comment: inert, pass through
        var nm = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(raw);
        if (!nm || DANGEROUS.test(nm[1])) return escapeHtml(raw);    // scriptable: neutralise
        return sanitizeAttrs(raw);
      } },

    { n: 'url', re: /https?:\/\/[^\s<]+[^\s<.,:;"')\]\}>]/y,
      fn: function (m) {
        var u = escapeHtml(safeUrl(m[0]));
        return '<a class="mf-link mf-bare" href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>';
      } }
  ];

  /** Characters that can begin any construct above, plus bare-URL starts. */
  var SPECIAL = /[\x60\\!\[<~*_=$&\n]|https?:\/\//g;

  function tryRules(src, at, opts) {
    for (var i = 0; i < RULES.length; i++) {
      var r = RULES[i];
      if (opts) {
        if (opts.strike === false && r.n === 'del') continue;
        if (opts.autolink === false && r.n === 'url') continue;
        if (opts.mark === false && r.n === 'mark') continue;
        if (opts.footnotes === false && r.n === 'fnref') continue;
        if (opts.math === false && r.n === 'math') continue;
        if (opts.html === false && r.n === 'html') continue;
      }
      r.re.lastIndex = at;
      var m = r.re.exec(src);
      if (!m || !m[0].length) continue;
      if (r.guard && !r.guard(src, at, m, opts)) continue;
      return { html: r.fn(m, src, at, opts), end: at + m[0].length, trim: !!r.trim };
    }
    return null;
  }

  function render(src, opts) {
    src = String(src == null ? '' : src);
    if (!src) return '';
    var out = [];
    var textStart = 0;
    SPECIAL.lastIndex = 0;
    var m;
    while ((m = SPECIAL.exec(src)) !== null) {
      var hit = tryRules(src, m.index, opts);
      if (!hit) continue;
      var seg = src.slice(textStart, m.index);
      // Trailing whitespace before a line break is collapsible; drop it so the
      // emitted HTML carries no dead spaces.
      if (hit.trim) seg = seg.replace(/[ \t]+$/, '');
      if (seg) out.push(escapeHtml(seg));
      out.push(hit.html);
      textStart = hit.end;
      SPECIAL.lastIndex = hit.end;
    }
    if (textStart < src.length) out.push(escapeHtml(src.slice(textStart)));
    return out.join('');
  }

  MF.inline = { render: render, escapeHtml: escapeHtml, safeUrl: safeUrl, resolveUrl: resolveUrl, sanitizeAttrs: sanitizeAttrs };
  MF.renderInline = render;
  MF.escapeHtml = escapeHtml;

})(typeof window !== 'undefined' ? window : globalThis);
