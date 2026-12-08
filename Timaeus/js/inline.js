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

  function isBlockedUrl(url) {
    return /^(?:javascript|vbscript|livescript):/i.test(url) ||
           (/^data:/i.test(url) && !/^data:(?:font|video|audio)\//i.test(url) && !MF.isDataImageUrl(url));
  }

  function safeUrl(u) {
    var t = String(u == null ? '' : u).replace(/[\u0000-\u0020]/g, '');
    return isBlockedUrl(t) ? '#' : t;
  }

  function sanitizeAttrs(s) {
    return s
      .replace(/\son[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s(?:href|src|xlink:href|formaction|action|background|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, function (full, dq, sq, bare) {
        var val = dq !== undefined ? dq : sq !== undefined ? sq : bare;
        var decoded = val.replace(/&#x([0-9a-f]+);?/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
                         .replace(/&#([0-9]+);?/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
                         .replace(/&colon;/g, ':').replace(/&(?:Tab|NewLine);/g, '')
                         .replace(/[\u0000-\u0020]/g, '');
        if (isBlockedUrl(decoded)) {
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

  function titleAttr(title) {
    return title == null ? '' : ' title="' + escapeHtml(title) + '"';
  }

  function image(alt, url, title, opts, refAttrs) {
    if (opts && opts.forPlainText) return '<img alt="' + escapeHtml(alt) + '">';
    var resolved = resolveUrl(url, opts);
    var load = /^data:/i.test(resolved) ? '' : ' loading="lazy" decoding="async"';
    return '<img class="mf-img"' + load + ' src="' + escapeHtml(resolved) + '" alt="' +
           escapeHtml(alt) + '"' + titleAttr(title) + (refAttrs || '') + '>';
  }

  function link(body, url, title, opts, refAttrs) {
    var content = render(body, refAttrs !== undefined ? Object.assign({}, opts, { inLink: true }) : opts);
    if (opts && opts.forPlainText) return content;
    return '<a class="mf-link" href="' + escapeHtml(resolveUrl(url, opts)) +
           '" target="_blank" rel="noopener noreferrer"' + titleAttr(title) + (refAttrs || '') + '>' +
           content + '</a>';
  }

  function reference(m, src, at, opts) {
    var style = m[2] === undefined ? 'shortcut' : (m[2] === '' ? 'collapsed' : 'full');
    var label = style === 'full' ? m[2] : m[1];
    var refs = opts && opts.refs;
    var key = MF.normalizeRefLabel(label);
    var def = refs && Object.prototype.hasOwnProperty.call(refs, key) ? refs[key] : null;
    // Consume both bracket pairs together, even if the first label could
    // resolve on its own or the second pair resembles another inline token.
    if (!def) return style === 'shortcut' ? null : escapeHtml(m[0]);
    var attrs = opts.forClipboard || opts.forPlainText ? '' :
      ' data-mf-ref="' + escapeHtml(label) + '" data-mf-ref-style="' + style + '"';
    if (m[0].charAt(0) === '!') {
      return image(m[1].replace(/\\([\\[\]])/g, '$1'), def.url, def.title, opts, attrs);
    }
    return link(m[1], def.url, def.title, opts, attrs);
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
        return image(m[1], m[2], m[3] || null, opts);
      } },

    { n: 'refImg', re: /!\[((?:\\[\s\S]|[^\[\]\\])*)\](?:\[((?:\\[\s\S]|[^\[\]\\])*)\])?/y, fn: reference },

    { n: 'fnref', re: /\[\^([^\]\s]+)\]/y,
      fn: function (m) {
        var id = escapeHtml(m[1]);
        return '<sup class="mf-fnref" id="fnref-' + id + '" data-fn-id="' + id + '"><a href="#fn-' + id + '" draggable="false" title="单击编辑脚注引用 · Ctrl+点击跳转到脚注">' + id + '</a></sup>';
      } },

    { n: 'link', re: /\[([^\]]*)\]\(\s*<?([^\s>)]*)>?(?:\s+["']([^"']*)["'])?\s*\)/y,
      fn: function (m, src, at, opts) {
        return link(m[1], m[2], m[3] || null, opts);
      } },

    { n: 'refLink', re: /\[((?:\\[\s\S]|[^\[\]\\])*)\](?:\[((?:\\[\s\S]|[^\[\]\\])*)\])?/y, fn: reference },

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

    { n: 'html', re: /<!--[\s\S]*?-->|<\/?[a-zA-Z][a-zA-Z0-9-]*(?=[\s>]|\/>)(?:"[^"]*"|'[^']*'|[^>"'])*>/y,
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
        if (opts.inLink && /^(?:link|refLink|autolink|url|fnref)$/.test(r.n)) continue;
      }
      r.re.lastIndex = at;
      var m = r.re.exec(src);
      if (!m || !m[0].length) continue;
      if (r.guard && !r.guard(src, at, m, opts)) continue;
      var html = r.fn(m, src, at, opts);
      if (html !== null) return { html: html, end: at + m[0].length, trim: !!r.trim };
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
