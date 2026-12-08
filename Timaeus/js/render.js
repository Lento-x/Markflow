/*!
 * MarkFlow - block renderer
 * ---------------------------------------------------------------------------
 * Turns ONE block into HTML, never the whole document: the virtualizer only
 * asks for blocks inside the viewport, so render cost is bounded by what is on
 * screen rather than by how large the file is.
 *
 * All reads go through the non-caching accessors (blockText / blockLinesT) so
 * scrolling a 50 MB file allocates transient strings that are collected again
 * instead of retaining a second copy of the document.
 *
 * Container blocks (quotes, list items) are rendered by re-lexing their inner
 * text, which yields correct nesting at any depth without a second parser.
 */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});
  var esc = MF.escapeHtml;
  var inline = MF.inline;
  var MAX_DEPTH = 16;

  /* ---------------------------------------------------------------------- */

  function dedent(line, n) {
    var i = 0, w = 0;
    while (i < line.length && w < n) {
      var c = line.charCodeAt(i);
      if (c === 32) { w++; i++; }
      else if (c === 9) { w += 4 - (w % 4); i++; }
      else break;
    }
    return line.slice(i);
  }

  /** Lex and render a fragment of already-extracted lines. */
  function renderLines(lines, opts, depth, preserveBlanks) {
    if (depth > MAX_DEPTH) return '<pre class="mf-pre">' + esc(lines.join('\n')) + '</pre>';
    var sub = new MF.LineIndex(lines.join('\n'));
    var bs = MF.scan(sub, 0, sub.count);
    var out = [];
    for (var i = 0; i < bs.length; i++) {
      var b = bs[i];
      b.raw = sub.sliceLines(b.start, b.end);
      if (b.type === 'blank') {
        if (preserveBlanks) {
          var hasPrev = i > 0 && bs[i - 1].type !== 'blank';
          var hasNext = i + 1 < bs.length && bs[i + 1].type !== 'blank';
          var blankCount = Math.max(0, b.end - b.start);
          var emitCount = (hasPrev && hasNext) ? Math.max(0, blankCount - 1) : blankCount;
          for (var k = 0; k < emitCount; k++) out.push('<p class="mf-p"><br></p>');
        }
        continue;
      }
      out.push(renderBlock(sub, b, opts, depth + 1));
    }
    return out.join('');
  }

  /* ------------------------------- tables ------------------------------- */

  function splitRow(line) {
    var s = line.trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.length > 1 && s.charAt(s.length - 1) === '|' && s.charAt(s.length - 2) !== '\\') s = s.slice(0, -1);
    var cells = [], cur = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '\\' && i + 1 < s.length) { cur += c + s.charAt(i + 1); i++; continue; }
      if (c === '|') { cells.push(cur); cur = ''; continue; }
      cur += c;
    }
    cells.push(cur);
    for (var k = 0; k < cells.length; k++) cells[k] = cells[k].trim().replace(/\\\|/g, '|');
    return cells;
  }

  function alignments(delimRow) {
    return splitRow(delimRow).map(function (c) {
      var l = c.charAt(0) === ':', r = c.charAt(c.length - 1) === ':';
      return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
    });
  }

  function renderTable(li, b, opts) {
    var lines = MF.blockLinesT(li, b);
    if (opts && opts.tables === false) return '<p class="mf-p">' + inline.render(lines.join('\n'), opts) + '</p>';
    if (lines.length < 2) return '<p class="mf-p">' + inline.render(lines[0] || '', opts) + '</p>';
    var aligns = alignments(lines[1]);
    var head = splitRow(lines[0]);
    var h = ['<div class="mf-table-wrap"><table class="mf-table"><thead><tr>'];
    for (var i = 0; i < head.length; i++) {
      var a = aligns[i] ? ' style="text-align:' + aligns[i] + '"' : '';
      h.push('<th' + a + '>' + inline.render(head[i], opts) + '</th>');
    }
    h.push('</tr></thead><tbody>');
    for (var r = 2; r < lines.length; r++) {
      var cells = splitRow(lines[r]);
      h.push('<tr>');
      for (var c = 0; c < Math.max(cells.length, head.length); c++) {
        var al = aligns[c] ? ' style="text-align:' + aligns[c] + '"' : '';
        h.push('<td' + al + '>' + inline.render(cells[c] || '', opts) + '</td>');
      }
      h.push('</tr>');
    }
    h.push('</tbody></table></div>');
    return h.join('');
  }

  /* ------------------------------- quotes ------------------------------- */

  function renderQuote(li, b, opts, depth) {
    var lines = quoteLines(li, b);
    return '<blockquote class="mf-quote">' + renderLines(lines, opts, depth, true) + '</blockquote>';
  }

  function quoteLines(li, b) {
    return MF.blockLinesT(li, b).map(function (l) { return l.replace(/^ {0,3}>[ \t]?/, ''); });
  }

  /* -------------------------------- lists ------------------------------- */

  function listItemLines(sourceLines, b, item) {
    var lines = sourceLines.slice(item.start - b.start, item.end - b.start);
    if (!lines.length) return lines;
    lines[0] = lines[0].replace(/^ {0,3}(?:[-*+]|\d{1,9}[.)])([ \t]+|$)/, '');
    for (var k = 1; k < lines.length; k++) lines[k] = dedent(lines[k], b.contentIndent);
    return lines;
  }

  var TASK_MARKER = /^(\[[ xX]\])([ \t]+|$)/;

  function renderList(li, b, opts, depth) {
    var tag = b.ordered ? 'ol' : 'ul';
    var out = ['<' + tag + ' class="mf-list' + (b.tight ? ' mf-tight' : '') + '"' +
               (b.ordered && b.startNum !== 1 ? ' start="' + b.startNum + '"' : '') + '>'];
    var sourceLines = MF.blockLinesT(li, b);

    for (var n = 0; n < b.items.length; n++) {
      var lines = listItemLines(sourceLines, b, b.items[n]);
      if (!lines.length) continue;

      var task = '';
      var tm = (opts && opts.tasks === false) ? null : TASK_MARKER.exec(lines[0]);
      if (tm) {
        var done = tm[1].charAt(1).toLowerCase() === 'x';
        task = opts && opts.forClipboard
          ? '<input type="checkbox" disabled' + (done ? ' checked' : '') + '>'
          : '<input type="checkbox" class="mf-task" data-task="1"' + (done ? ' checked' : '') + '>';
        lines[0] = lines[0].slice(tm[0].length);
      }
      out.push('<li class="mf-li' + (task ? ' mf-li-task' : '') + '">' + task +
               renderLines(lines, opts, depth) + '</li>');
    }
    out.push('</' + tag + '>');
    return out.join('');
  }

  /* -------------------------------- code -------------------------------- */

  var FENCE_HEAD = /^ {0,3}(?:\x60{3,}|~{3,})/;

  function codeBody(li, b) {
    var lines = MF.blockLinesT(li, b);
    if (b.indented) {
      return lines.map(function (l) { return dedent(l, 4); }).join('\n');
    }
    var end = lines.length;
    if (b.closed && end > 1 && FENCE_HEAD.test(lines[end - 1])) end--;
    var fenceIndent = MF.indentOf(lines[0] || '');
    var bodyLines = lines.slice(1, end);
    if (fenceIndent > 0) bodyLines = bodyLines.map(function (l) { return dedent(l, fenceIndent); });
    return bodyLines.join('\n');
  }

  function renderCode(li, b, opts) {
    var body = codeBody(li, b);
    if (opts && opts.forClipboard) return '<pre><code>' + esc(body) + '</code></pre>';
    var lang = b.lang || '';
    if (lang === 'mermaid') {
      return '<div class="mf-mermaid" lang="mermaid"><pre class="mf-pre cm-s-inner">' + esc(body) + '</pre></div>';
    }
    var bar = '<div class="mf-code-bar"><span class="mf-code-lang">' + (lang ? esc(lang) : 'text') + '</span>' +
              '<button type="button" class="mf-copy" data-copy="1">复制</button></div>';
    return '<div class="mf-code-wrap" data-lang="' + esc(lang) + '">' + bar +
           '<pre class="mf-pre cm-s-inner md-fences"><code>' + MF.highlight(body, lang) + '</code></pre></div>';
  }

  /* -------------------------------- math -------------------------------- */

  function renderMath(li, b, opts) {
    var raw = mathBody(li, b);
    if (opts && opts.katex && global.katex) {
      try {
        return '<div class="mf-math-block" data-mf-tex="' + esc(raw) + '">' +
               global.katex.renderToString(raw, { throwOnError: false, displayMode: true }) + '</div>';
      } catch (e) { /* fall through to literal */ }
    }
    return '<div class="mf-math-block mf-math-raw" data-mf-tex="' + esc(raw) + '" title="LaTeX source (KaTeX not loaded)">' + esc(raw) + '</div>';
  }

  /* --------------------------- raw html block --------------------------- */

  var DANGER = 'script|style|iframe|object|embed|applet|link|meta|base|form|input|button|textarea|select|frame|frameset|portal|svg|math|noscript';
  var DANGER_PAIR = new RegExp('<\\s*(' + DANGER + ')\\b[^>]*>[\\s\\S]*?<\\s*/\\s*\\1\\s*>', 'gi');
  var DANGER_SOLO = new RegExp('<\\s*/?\\s*(?:' + DANGER + ')\\b[^>]*>', 'gi');

  /** Neutralise scriptable markup: a .md file is untrusted once it is downloaded. */
  function sanitizeFragment(html) {
    var cleaned = html
      .replace(DANGER_PAIR, function (m) { return esc(m); })
      .replace(DANGER_SOLO, function (m) { return esc(m); });
    return inline && inline.sanitizeAttrs ? inline.sanitizeAttrs(cleaned) : cleaned
      .replace(/\son[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s(?:href|src|action|formaction|xlink:href|poster|background)\s*=\s*(["']?)\s*(?:javascript|vbscript)\s*:[^"'>]*/gi, '=$1#');
  }

  function renderHtml(li, b, opts) {
    var raw = MF.blockText(li, b);
    if (opts && opts.html === false) return '<pre class="mf-html-raw">' + esc(raw) + '</pre>';
    if (!opts || opts.sanitize === false) return '<div class="mf-html">' + raw + '</div>';
    return '<div class="mf-html">' + sanitizeFragment(raw) + '</div>';
  }

  /* ----------------------------- frontmatter ---------------------------- */

  function frontmatterBody(li, b) {
    return MF.blockText(li, b).replace(/^---[ \t]*\r?\n?/, '').replace(/\r?\n?---[ \t]*(?:\r?\n)?$/, '');
  }

  function mathBody(li, b) {
    return MF.blockText(li, b).replace(/^\s*\$\$|\$\$\s*$/g, '').trim();
  }

  function renderFrontmatter(li, b, opts) {
    if (opts && opts.forClipboard) return '<pre>' + esc(frontmatterBody(li, b)) + '</pre>';
    var raw = MF.blockText(li, b);
    return '<details class="mf-frontmatter"><summary>前置元数据</summary><pre>' +
           esc(raw.replace(/^---\s*\n?/, '').replace(/\n?---\s*$/, '')) + '</pre></details>';
  }

  function dataSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function renderRefDef(li, b, opts) {
    if (opts && (opts.forExport || opts.forClipboard)) return '';

    var label = '<span class="mf-refdef-label">[' + esc(b.label) + ']</span>';
    var url = esc(inline.resolveUrl(b.url, opts));
    if (!b.isDataImg) {
      var title = b.title == null ? '' : '<span class="mf-refdef-title">' + esc(b.title) + '</span>';
      return '<div class="mf-refdef mf-refdef-link" contenteditable="false">' + label +
             '<a class="mf-link mf-refdef-url" href="' + url + '" target="_blank" rel="noopener noreferrer">' +
             esc(b.url) + '</a>' + title + '</div>';
    }

    var codeLimit = 600;
    var sourceLength = MF.blockCharLen(li, b);
    var start = li.lineStart(b.start);
    var prefix = b.raw == null
      ? li.text.slice(start, start + Math.min(sourceLength, codeLimit))
      : b.raw.slice(0, codeLimit);
    var notice = sourceLength > codeLimit
      ? '<p class="mf-refdef-truncated">仅显示源码的前 600 个字符，图片共 ' + dataSize(b.dataBytes) +
        '。点击「编辑源码」查看完整内容。</p>' : '';
    return '<details class="mf-refdef mf-refdef-data" contenteditable="false">' +
           '<summary><img class="mf-refdef-thumb" src="' + url + '" alt="">' + label +
           '<span class="mf-refdef-meta">内嵌图片 · ' + esc(b.mime) + ' · ' + dataSize(b.dataBytes) + '</span>' +
           '<span class="mf-refdef-snippet">' + esc(b.url.slice(0, 72)) + (b.url.length > 72 ? '…' : '') + '</span>' +
           '</summary><div class="mf-refdef-body">' +
           '<img class="mf-refdef-preview" src="' + url + '" alt="' + esc(b.label) + '">' +
           '<pre class="mf-refdef-code">' + esc(prefix) + '</pre>' + notice +
           '<button type="button" class="mf-refdef-edit" data-refdef-edit="1">编辑源码</button></div></details>';
  }

  /* ------------------------------- headings ----------------------------- */

  function headingText(li, b) {
    if (b.setext) {
      var lines = MF.blockLinesT(li, b);
      lines.pop();                                    // drop the === / --- underline
      return lines.map(function (l) { return l.replace(/^ +/, ''); }).join('\n');
    }
    var l = MF.blockLinesT(li, b)[0] || '';
    return l.replace(/^ {0,3}#{1,6}[ \t]*/, '').replace(/[ \t]+#+[ \t]*$/, '');
  }

  function paragraphText(li, b) {
    return MF.blockLinesT(li, b).map(function (l) { return l.replace(/^ +/, ''); }).join('\n');
  }

  var FOOTNOTE_DEF = /^\[\^([^\]\s]+)\]:[ \t]*([\s\S]*)$/;

  /* ---------------------------------------------------------------------- */

  function renderBlock(li, b, opts, depth) {
    depth = depth || 0;
    switch (b.type) {
      case 'heading': {
        var lvl = Math.min(6, Math.max(1, b.level || 1));
        return '<h' + lvl + ' class="mf-h mf-h' + lvl + '" id="h-' + b.id + '">' +
               inline.render(headingText(li, b), opts) + '</h' + lvl + '>';
      }
      case 'paragraph': {
        if (b.empty) return '<p class="mf-p"><br></p>';
        var text = paragraphText(li, b);
        if (!opts || opts.footnotes !== false) {
          var fnm = FOOTNOTE_DEF.exec(text);
          if (fnm) {
            var fnId = esc(fnm[1]);
            var open = '<p class="mf-p mf-footnote-def" id="fn-' + fnId + '" data-fn-id="' + fnId + '">';
            var body = inline.render(fnm[2], opts);
            if (opts && opts.forClipboard) return open + body + '</p>';
            return open + '<span class="mf-fn-label" contenteditable="false">[^' + fnId + ']:</span> ' +
                   body + ' <a class="mf-fn-back" href="#fnref-' + fnId + '" contenteditable="false" title="返回引用处">↩</a></p>';
          }
        }
        return '<p class="mf-p">' + inline.render(text, opts) + '</p>';
      }
      case 'code':        return renderCode(li, b, opts);
      case 'refdef':      return renderRefDef(li, b, opts);
      case 'quote':       return renderQuote(li, b, opts, depth);
      case 'list':        return renderList(li, b, opts, depth);
      case 'table':       return renderTable(li, b, opts);
      case 'math':        return (opts && opts.math === false) ? '<p class="mf-p">' + inline.render(MF.blockText(li, b), opts) + '</p>' : renderMath(li, b, opts);
      case 'html':        return renderHtml(li, b, opts);
      case 'frontmatter': return (opts && opts.frontmatter === false) ? '<pre class="mf-frontmatter-raw">' + MF.escapeHtml(MF.blockText(li, b)) + '</pre>' : renderFrontmatter(li, b, opts);
      case 'hr':          return '<hr class="mf-hr">';
      default:            return '';
    }
  }

  var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  var HTML_TAG = /<!--[\s\S]*?-->|<\/?[a-z][\w-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;

  function decodeEntities(text) {
    return text.replace(/&(#(?:x[\da-f]+|\d+)|amp|lt|gt|quot|apos|nbsp);/gi, function (whole, value) {
      value = value.toLowerCase();
      if (value.charAt(0) !== '#') return ENTITIES[value];
      var cp = value.charAt(1) === 'x' ? parseInt(value.slice(2), 16) : Number(value.slice(1));
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
    });
  }

  function htmlToText(html) {
    return decodeEntities(html.replace(HTML_TAG, function (tag) {
      if (/^<br[\s/>]/i.test(tag)) return '\n';
      if (/^<img[\s/>]/i.test(tag)) {
        var alt = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
        return alt ? (alt[1] || alt[2] || alt[3] || '') : '';
      }
      return '';
    })).replace(/\u200b/g, '');
  }

  function inlineText(src, opts) {
    if (!/[\x60\\!\[<~*_=$&\n\u200b]/.test(src)) return src;
    // Use the rendering grammar with literal math, then decode the output once.
    return htmlToText(inline.render(src, opts));
  }

  function plainLines(lines, opts, depth, separator) {
    if (depth > MAX_DEPTH) return lines.join('\n');
    var sub = new MF.LineIndex(lines.join('\n'));
    return MF.scan(sub, 0, sub.count).filter(function (b) { return b.type !== 'blank' && b.type !== 'refdef'; })
      .map(function (b) { return plainBlock(sub, b, opts, depth); }).join(separator);
  }

  function plainBlock(li, b, opts, depth) {
    switch (b.type) {
      case 'blank': return '';
      case 'refdef': return '';
      case 'hr': return '---';
      case 'code': return codeBody(li, b);
      case 'math': return mathBody(li, b);
      case 'frontmatter': return frontmatterBody(li, b);
      case 'heading': return inlineText(headingText(li, b), opts);
      case 'paragraph': {
        if (b.empty) return '';
        var text = paragraphText(li, b);
        var def = opts.footnotes === false ? null : FOOTNOTE_DEF.exec(text);
        return inlineText(def ? def[2] : text, opts);
      }
      case 'quote': return plainLines(quoteLines(li, b), opts, depth + 1, '\n\n');
      case 'list': {
        var source = MF.blockLinesT(li, b);
        return b.items.filter(function (item) { return item.end > item.start; }).map(function (item) {
          var lines = listItemLines(source, b, item);
          if (lines.length && opts.tasks !== false) lines[0] = lines[0].replace(TASK_MARKER, '');
          return plainLines(lines, opts, depth + 1, '\n');
        }).join('\n');
      }
      case 'table': {
        var lines = MF.blockLinesT(li, b);
        if (opts.tables === false) return inlineText(lines.join('\n'), opts);
        var cols = splitRow(lines[0]).length;
        return lines.filter(function (_, i) { return i !== 1; }).map(function (row) {
          var cells = splitRow(row);
          while (cells.length < cols) cells.push('');
          return cells.map(function (cell) { return inlineText(cell, opts).trim(); }).join('\t');
        }).join('\n');
      }
      case 'html': {
        return opts.html === false ? MF.blockText(li, b) : htmlToText(MF.blockLinesT(li, b).join('\n'));
      }
      default: return '';
    }
  }

  function blockToPlainText(li, b, opts) {
    return plainBlock(li, b, Object.assign({}, opts, { katex: false, forPlainText: true }), 0);
  }

  /** Render a whole document - used only for export/print, never for the live view. */
  function renderDocument(li, blocks, opts) {
    opts = Object.assign({}, opts);
    if (opts.forExport === undefined) opts.forExport = true;
    if (opts.refs === undefined) opts.refs = MF.collectRefDefs(li, blocks);
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
      if (blocks[i].type === 'blank') continue;
      var html = renderBlock(li, blocks[i], opts, 0);
      if (html) out.push(html);
    }
    return out.join('\n');
  }

  MF.renderBlock = renderBlock;
  MF.blockToPlainText = blockToPlainText;
  MF.renderDocument = renderDocument;
  MF.renderLines = renderLines;
  MF.sanitizeFragment = sanitizeFragment;
  MF.dedent = dedent;

})(typeof window !== 'undefined' ? window : globalThis);
