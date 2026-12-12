/*!
 * MarkFlow - inline renderer
 * ---------------------------------------------------------------------------
 * A "next interesting character" regex skips plain runs natively, and rules
 * are consulted only at candidate positions. Strikethrough indexes delimiter
 * runs once when the first eligible tilde is reached.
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

  var DANGEROUS = /^(?:script|iframe|object|embed|applet|link|meta|base|form|input|button|textarea|select|style|frame|frameset|portal|svg|math|noscript|title|xmp|noembed|noframes|plaintext)$/i;

  function isBlockedUrl(url) {
    return /^(?:javascript|vbscript|livescript):/i.test(url) ||
           (/^data:/i.test(url) && !/^data:(?:font|video|audio)\//i.test(url) && !MF.isDataImageUrl(url));
  }

  function safeUrl(u) {
    var t = String(u == null ? '' : u).replace(/[\u0000-\u0020]/g, '');
    return isBlockedUrl(t) ? '#' : t;
  }

  function sanitizeAttrs(s) {
    return s.replace(/[\s/]+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
      function (full, name, dq, sq, bare, offset) {
        if (offset < 2) return full;
        if (/^on[a-z]/i.test(name)) return '';
        if (!/^(?:href|src|xlink:href|formaction|action|background|poster)$/i.test(name)) return full;
        var val = dq !== undefined ? dq : sq !== undefined ? sq : bare;
        if (val === undefined) return full;
        var decoded = val.replace(/&#x([0-9a-f]+);?/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
                         .replace(/&#([0-9]+);?/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
                         .replace(/&colon;/g, ':').replace(/&(?:Tab|NewLine);/g, '')
                         .replace(/[\u0000-\u0020]/g, '');
        if (isBlockedUrl(decoded)) return ' ' + name + '="#"';
        return full;
      });
  }

  function sanitizeFragment(html) {
    return html.replace(/<!--[\s\S]*?-->|<\/?\s*([a-z][a-z0-9-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*>/gi,
      function (tag, name) {
        if (!name) return tag;
        return DANGEROUS.test(name) ? escapeHtml(tag) : sanitizeAttrs(tag);
      });
  }

  /** Resolve a relative reference against the document folder when known. */
  function resolveUrl(u, opts) {
    var s = safeUrl(u);
    if (opts && !opts.baseUrl && opts.imageBases && opts.imageBases.size && s.startsWith('.assets/timaeus-')) {
      return opts.imageBases.values().next().value + s;
    }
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
    var content = render(body, Object.assign({}, opts, { inLink: true }));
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
  var TILDE_OR_CODE = /\\[\\~\x60]|~+|\x60+/g;
  var BACKTICKS = /\x60+/g;
  var PUNCT = /[\p{P}\p{S}]/u;
  var SPACE = /\s/;

  // Index delimiter pairs once. Unmatched runs and code spans never cause
  // rescans of the remaining text, even in a long paragraph full of tildes.
  function strikeRanges(src) {
    var runs = new Map(), nextTick = new Map();
    if (src.includes('\x60')) {
      BACKTICKS.lastIndex = 0;
      var ticks = [], tick;
      while ((tick = BACKTICKS.exec(src))) ticks.push(tick);
      for (var k = ticks.length - 1; k >= 0; k--) {
        var length = ticks[k][0].length;
        nextTick.set(ticks[k].index, runs.get(length));
        runs.set(length, ticks[k].index);
      }
    }
    var opens = [], pairs = new Map(), m;
    TILDE_OR_CODE.lastIndex = 0;
    while ((m = TILDE_OR_CODE.exec(src))) {
      var at = m.index, size = m[0].length, ch = m[0].charAt(0);
      if (ch === '\x60') {
        var closeTick = nextTick.get(at);
        if (closeTick !== undefined) TILDE_OR_CODE.lastIndex = closeTick + size;
        continue;
      }
      if (ch !== '~' || size > 2 || src.charAt(at - 1) === '~') continue;
      var prev = src.charAt(at - 1), next = src.charAt(at + size);
      var prevSpace = !prev || SPACE.test(prev), nextSpace = !next || SPACE.test(next);
      var prevPunct = PUNCT.test(prev), nextPunct = PUNCT.test(next);
      var canClose = !prevSpace && (!prevPunct || nextSpace || nextPunct);
      var canOpen = !nextSpace && (!nextPunct || prevSpace || prevPunct);
      var opener = canClose ? opens[size] : null;
      if (opener != null) {
        pairs.set(opener, { start: opener, end: at + size, size: size });
        for (var n = 1; n <= 2; n++) if (opens[n] >= opener) opens[n] = null;
      } else if (canOpen) {
        opens[size] = at;
      }
    }
    return pairs;
  }

  var EMAIL_LOCAL = "[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+";
  var EMAIL_DOMAIN = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*';
  var ANGLE_LINK = new RegExp('<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\\s<>]*|' + EMAIL_LOCAL + '@' + EMAIL_DOMAIN + ')>', 'y');
  var BARE_LINK = /(?:https?:\/\/|www\.)[^\s<>。！？、，；：〉」』】]+|[A-Za-z0-9._+-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/iy;
  var WEB_DOMAIN = /^[\w-]+(?:\.[\w-]+)+/;
  var URL_TRAIL = /[?!.,:;*_~"'。！？、，；：）》】〉」』”’\]}]/u;

  function autolink(label, href, kind, opts) {
    if (opts && opts.forPlainText) return escapeHtml(label);
    var text = escapeHtml(label);
    var attrs = opts && (opts.forClipboard || opts.forExport) ? '' :
      ' data-mf-autolink="' + kind + '" data-mf-url-text="' + text + '"';
    return '<a class="mf-link' + (kind === 'bare' ? ' mf-bare' : '') + '" href="' +
      escapeHtml(safeUrl(href)) + '" target="_blank" rel="noopener noreferrer"' + attrs + '>' + text + '</a>';
  }

  function bareLink(src, at, opts) {
    if (at && !/[\s*_~(（]/u.test(src.charAt(at - 1))) return null;
    BARE_LINK.lastIndex = at;
    var m = BARE_LINK.exec(src);
    if (!m) return null;
    var label = m[0];
    var scheme = /^(?:https?:\/\/|www\.)/i.exec(label);
    var href;
    if (scheme) {
      var www = /^www\./i.test(label);
      var domain = WEB_DOMAIN.exec(www ? label : label.slice(scheme[0].length));
      if (!domain || domain[0].split('.').slice(-2).some(function (part) { return part.includes('_'); })) return null;
      var depth = 0, unmatched = new Set();
      for (var i = 0; i < label.length; i++) {
        if (label.charAt(i) === '(') depth++;
        if (label.charAt(i) === ')') {
          if (depth) depth--;
          else unmatched.add(i);
        }
      }
      var end = label.length;
      var entity = /&[a-zA-Z0-9]+;$/.exec(label);
      if (entity) end = entity.index;
      while (end) {
        var tail = label.charAt(end - 1);
        if (unmatched.has(end - 1) || URL_TRAIL.test(tail)) end--;
        else break;
      }
      label = label.slice(0, end);
      href = (www ? 'http://' : '') + label;
    } else {
      if (/[-_]$/.test(label)) return null;
      href = 'mailto:' + label;
    }
    return { html: autolink(label, href, 'bare', opts), end: at + label.length };
  }

  var RULES = [
    { n: 'escape', re: /\\([!-/:-@[-\x60{-~])/y,
      fn: function (m) { return escapeHtml(m[1]); } },

    { n: 'hardbr', re: /\\[ \t]*\n/y, trim: true,
      fn: function () { return '<br>'; } },

    { n: 'entity', re: /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/y,
      fn: function (m) { return m[0]; } },

    { n: 'code', re: /(?<!\x60)(\x60+)(?!\x60)([\s\S]*?)(?<!\x60)\1(?!\x60)/y,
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

    { n: 'fnref', re: /\[\^([^\]\s]+)\](?!:)/y,
      fn: function (m) {
        var id = escapeHtml(m[1]);
        return '<sup class="mf-fnref" id="fnref-' + id + '" data-fn-id="' + id + '"><a href="#fn-' + id + '" draggable="false" title="单击编辑脚注引用 · Ctrl+点击跳转到脚注">' + id + '</a></sup>';
      } },

    { n: 'link', re: /\[([^\]]*)\]\(\s*<?([^\s>)]*)>?(?:\s+["']([^"']*)["'])?\s*\)/y,
      fn: function (m, src, at, opts) {
        return link(m[1], m[2], m[3] || null, opts);
      } },

    { n: 'refLink', re: /\[((?:\\[\s\S]|[^\[\]\\])*)\](?:\[((?:\\[\s\S]|[^\[\]\\])*)\])?/y, fn: reference },

    { n: 'autolink', re: ANGLE_LINK,
      fn: function (m, src, at, opts) {
        if (isBlockedUrl(m[1]) || /^data:/i.test(m[1])) return escapeHtml(m[0]);
        return autolink(m[1], m[1].includes(':') ? m[1] : 'mailto:' + m[1], 'angle', opts);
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

    { n: 'mark', re: /(==)(?=\S)([\s\S]*?\S)\1/y,
      fn: function (m, src, at, opts) { return '<mark>' + render(m[2], opts) + '</mark>'; } },

    { n: 'br', re: /\n/y, trim: true,
      fn: function (m, src, at) {
        var i = at - 1, sp = 0;
        while (i >= 0 && src.charCodeAt(i) === 32) { sp++; i--; }
        return sp >= 2 ? '<br>' : '\n';
      } },

    { n: 'html', re: /<!--[\s\S]*?-->|<\/?[a-zA-Z][a-zA-Z0-9-]*(?=[\s>]|\/>)(?:"[^"]*"|'[^']*'|[^>"'])*>/y,
      fn: function (m, src, at, opts) {
        if (opts && opts.html === false) {
          var literal = escapeHtml(m[0]);
          if (opts.forClipboard || opts.forExport || opts.forPlainText) return literal;
          return '<span data-mf-html-source="' + escapeHtml(JSON.stringify(m[0])) + '">' + literal + '</span>';
        }
        return opts && opts.sanitize === false ? m[0] : sanitizeFragment(m[0]);
      } }
  ];

  /** Characters that can begin any construct above, plus bare-URL starts. */
  var SPECIAL = /[\x60\\!\[<~*_=$&\n]/g;
  var SPECIAL_LINKS = /https?:\/\/|www\.|(?<![A-Za-z0-9._+-])[A-Za-z0-9._+-]+(?=@)|[\x60\\!\[<~*_=$&\n]/gi;

  function tryRules(src, at, opts) {
    for (var i = 0; i < RULES.length; i++) {
      var r = RULES[i];
      if (opts) {
        if (opts.mark === false && r.n === 'mark') continue;
        if (opts.footnotes === false && r.n === 'fnref') continue;
        if (opts.math === false && r.n === 'math') continue;
        if (opts.inLink && /^(?:link|refLink|autolink|fnref)$/.test(r.n)) continue;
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
    var allowLinks = !opts || (opts.autolink !== false && !opts.inLink);
    var candidates = allowLinks ? SPECIAL_LINKS : SPECIAL;
    var strikes;
    var m;
    candidates.lastIndex = 0;
    while ((m = candidates.exec(src)) !== null) {
      var pos = m.index;
      var hit = null;
      if (m[0] === '~' && (!opts || opts.strike !== false)) {
        if (!strikes) strikes = strikeRanges(src);
        var strike = strikes.get(pos);
        if (strike) {
          var delim = '~'.repeat(strike.size);
          var attrs = strike.size === 1 && !(opts && (opts.forClipboard || opts.forExport)) ?
            ' data-mf-open="~" data-mf-close="~"' : '';
          hit = { html: '<del' + attrs + '>' + render(src.slice(pos + strike.size, strike.end - strike.size), opts) +
            '</del>', end: strike.end };
        }
      }
      if (!hit && allowLinks && (m[0].length > 1 || src.charAt(pos + 1) === '@')) hit = bareLink(src, pos, opts);
      if (!hit) hit = tryRules(src, pos, opts);
      if (!hit) { candidates.lastIndex = pos + m[0].length; continue; }
      var seg = src.slice(textStart, m.index);
      // Trailing whitespace before a line break is collapsible; drop it so the
      // emitted HTML carries no dead spaces.
      if (hit.trim) seg = seg.replace(/[ \t]+$/, '');
      if (seg) out.push(escapeHtml(seg));
      out.push(hit.html);
      textStart = hit.end;
      candidates.lastIndex = hit.end;
    }
    if (textStart < src.length) out.push(escapeHtml(src.slice(textStart)));
    return out.join('');
  }

  MF.inline = { render: render, escapeHtml: escapeHtml, safeUrl: safeUrl, resolveUrl: resolveUrl, sanitizeAttrs: sanitizeAttrs, strikeRanges: strikeRanges };
  MF.sanitizeFragment = sanitizeFragment;
  MF.renderInline = render;
  MF.escapeHtml = escapeHtml;

})(typeof window !== 'undefined' ? window : globalThis);
