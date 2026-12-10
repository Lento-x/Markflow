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

  function parseLines(lines, opts) {
    var sub = new MF.LineIndex(lines.join('\n'));
    return { li: sub, blocks: MF.scan(sub, 0, sub.count, [], 1, opts) };
  }

  /** Lex and render a fragment of already-extracted lines. */
  function renderLines(lines, opts, depth, preserveBlanks, offsets, markParts, fragment) {
    if (depth > MAX_DEPTH) return '<pre class="mf-pre">' + esc(lines.join('\n')) + '</pre>';
    fragment = fragment || parseLines(lines, opts);
    var sub = fragment.li, bs = fragment.blocks;
    var out = [];
    for (var i = 0; i < bs.length; i++) {
      var b = bs[i];
      if (b.raw == null) b.raw = sub.sliceLines(b.start, b.end);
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
      var html = renderBlock(sub, b, opts, depth + 1, offsets && offsets.slice(b.start, b.end));
      if (markParts && html) html = html.replace(/^<[a-z][a-z0-9-]*/, '$& data-mf-fn-part="' + b.start + ':' + b.end + '"');
      out.push(html);
    }
    return out.join('');
  }

  /* ------------------------------- tables ------------------------------- */

  function splitRow(line) {
    return MF.splitTableRow(line).cells;
  }

  function alignments(delimRow) {
    return splitRow(delimRow).map(function (c) {
      var l = c.charAt(0) === ':', r = c.charAt(c.length - 1) === ':';
      return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
    });
  }

  function renderTable(li, b, opts) {
    var lines = MF.blockLinesT(li, b);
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
      for (var c = 0; c < head.length; c++) {
        var al = aligns[c] ? ' style="text-align:' + aligns[c] + '"' : '';
        h.push('<td' + al + '>' + inline.render(cells[c] || '', opts) + '</td>');
      }
      h.push('</tr>');
    }
    h.push('</tbody></table></div>');
    return h.join('');
  }

  /* ------------------------------- quotes ------------------------------- */

  function sourceOffsets(li, b, offsets) {
    return offsets || new MF.LineIndex(MF.blockText(li, b)).starts;
  }

  function renderQuote(li, b, opts, depth, offsets) {
    var source = MF.blockLinesT(li, b);
    var lines = quoteLines(source);
    var starts = sourceOffsets(li, b, offsets);
    var mapped = lines.map(function (line, i) { return starts[i] + source[i].length - line.length; });
    return '<blockquote class="mf-quote">' + renderLines(lines, opts, depth, true, mapped) + '</blockquote>';
  }

  function quoteLines(lines) {
    return lines.map(function (l) { return l.replace(/^ {0,3}>[ \t]?/, ''); });
  }

  /* -------------------------------- lists ------------------------------- */

  function listItemLines(sourceLines, b, item) {
    var lines = sourceLines.slice(item.start - b.start, item.end - b.start);
    if (!lines.length) return lines;
    lines[0] = lines[0].slice(item.prefix);
    for (var k = 1; k < lines.length; k++) lines[k] = dedent(lines[k], item.indent);
    return lines;
  }

  var TASK_MARKER = /^ {0,3}\[([ xX])\][ \t]+/;

  function listFragment(lines, opts) {
    var fragment = parseLines(lines, opts);
    if (opts && opts.tasks === false) return fragment;
    var first = fragment.blocks.find(function (b) { return b.type !== 'blank'; });
    var marker = first && first.type === 'paragraph' && TASK_MARKER.exec(lines[first.start]);
    if (marker) {
      fragment.task = { line: first.start, column: marker[0].indexOf('[') + 1, checked: marker[1].toLowerCase() === 'x' };
      first.raw = fragment.li.sliceLines(first.start, first.end).slice(marker[0].length);
      first.empty = !first.raw.trim();
    }
    return fragment;
  }

  function renderList(li, b, opts, depth, offsets) {
    var tag = b.ordered ? 'ol' : 'ul';
    var out = ['<' + tag + ' class="mf-list' + (b.tight ? ' mf-tight' : '') + '"' +
               (b.ordered && b.startNum !== 1 ? ' start="' + b.startNum + '"' : '') + '>'];
    var sourceLines = MF.blockLinesT(li, b);
    var starts = sourceOffsets(li, b, offsets);

    for (var n = 0; n < b.items.length; n++) {
      var item = b.items[n];
      var lines = listItemLines(sourceLines, b, item);
      if (!lines.length) continue;

      var first = item.start - b.start;
      var mapped = lines.map(function (line, k) {
        return starts[first + k] + sourceLines[first + k].length - line.length;
      });
      var fragment = listFragment(lines, opts);
      var task = '';
      if (fragment.task) {
        var done = fragment.task.checked;
        var pos = mapped[fragment.task.line] + fragment.task.column;
        task = opts && (opts.forClipboard || opts.forExport)
          ? '<input type="checkbox" disabled' + (done ? ' checked' : '') + '>'
          : '<input type="checkbox" class="mf-task" data-task="1" data-task-at="' + pos + '"' + (done ? ' checked' : '') + '>';
      }
      out.push('<li class="mf-li' + (task ? ' mf-li-task' : '') + '">' + task +
               renderLines(lines, opts, depth, false, mapped, false, fragment) + '</li>');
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

  function renderHtml(li, b, opts) {
    var raw = MF.blockText(li, b);
    if (opts && opts.html === false) return '<pre class="mf-html-raw">' + esc(raw) + '</pre>';
    return '<div class="mf-html">' + (opts && opts.sanitize === false ? raw : MF.sanitizeFragment(raw)) + '</div>';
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

  function footnoteSource(raw) {
    var lines = raw.replace(/\r?\n$/, '').split(/\r?\n/);
    var prefixes = lines.map(function (line, i) {
      var m = (i === 0 ? MF.footnoteDefinition : MF.footnoteIndent).exec(line);
      return m ? m[0] : '';
    });
    return { lines: lines, prefixes: prefixes, body: lines.map(function (line, i) {
      return line.slice(prefixes[i].length);
    }) };
  }

  function renderFootnote(li, b, opts, depth, offsets) {
    var raw = MF.blockText(li, b);
    var source = footnoteSource(raw);
    var id = esc(b.footnoteId);
    var starts = sourceOffsets(li, b, offsets);
    var mapped = source.prefixes.map(function (prefix, i) { return starts[i] + prefix.length; });
    var exportOnly = opts && (opts.forClipboard || opts.forExport);
    var body = renderLines(source.body, opts, depth, false, mapped, !exportOnly);
    var open = '<div class="mf-footnote-def" id="fn-' + id + '" data-fn-id="' + id + '"';
    if (exportOnly) return open + '>' + body + '</div>';
    return open + ' data-mf-fn-source="' + esc(JSON.stringify(raw)) + '">' +
      '<span class="mf-fn-label" contenteditable="false">[^' + id + ']:</span>' +
      '<div class="mf-fn-body">' + (body || '<p class="mf-p"><br></p>') + '</div>' +
      '<a class="mf-fn-back" href="#fnref-' + id + '" contenteditable="false" title="返回引用处">↩</a></div>';
  }

  /* ---------------------------------------------------------------------- */

  function renderBlock(li, b, opts, depth, offsets) {
    depth = depth || 0;
    if (opts && ((b.type === 'table' && opts.tables === false) || (b.type === 'footnote' && opts.footnotes === false))) {
      return renderLines(MF.blockLinesT(li, b), opts, depth, false, sourceOffsets(li, b, offsets));
    }
    switch (b.type) {
      case 'heading': {
        var lvl = Math.min(6, Math.max(1, b.level || 1));
        return '<h' + lvl + ' class="mf-h mf-h' + lvl + '" id="h-' + b.id + '">' +
               inline.render(headingText(li, b), opts) + '</h' + lvl + '>';
      }
      case 'paragraph': {
        if (b.empty) return '<p class="mf-p"><br></p>';
        return '<p class="mf-p">' + inline.render(paragraphText(li, b), opts) + '</p>';
      }
      case 'code':        return renderCode(li, b, opts);
      case 'refdef':      return renderRefDef(li, b, opts);
      case 'footnote':    return renderFootnote(li, b, opts, depth, offsets);
      case 'quote':       return renderQuote(li, b, opts, depth, offsets);
      case 'list':        return renderList(li, b, opts, depth, offsets);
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

  function plainLines(lines, opts, depth, separator, fragment) {
    if (depth > MAX_DEPTH) return lines.join('\n');
    fragment = fragment || parseLines(lines, opts);
    return fragment.blocks.filter(function (b) { return b.type !== 'blank' && b.type !== 'refdef'; })
      .map(function (b) { return plainBlock(fragment.li, b, opts, depth); }).join(separator);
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
        return inlineText(paragraphText(li, b), opts);
      }
      case 'footnote':
        return plainLines(opts.footnotes === false ? MF.blockLinesT(li, b) : footnoteSource(MF.blockText(li, b)).body,
          opts, depth + 1, '\n\n');
      case 'quote': return plainLines(quoteLines(MF.blockLinesT(li, b)), opts, depth + 1, '\n\n');
      case 'list': {
        var source = MF.blockLinesT(li, b);
        return b.items.filter(function (item) { return item.end > item.start; }).map(function (item) {
          var lines = listItemLines(source, b, item);
          return plainLines(lines, opts, depth + 1, '\n', listFragment(lines, opts));
        }).join('\n');
      }
      case 'table': {
        var lines = MF.blockLinesT(li, b);
        if (opts.tables === false) return inlineText(lines.join('\n'), opts);
        var cols = splitRow(lines[0]).length;
        return lines.filter(function (_, i) { return i !== 1; }).map(function (row) {
          var cells = splitRow(row).slice(0, cols);
          while (cells.length < cols) cells.push('');
          return cells.map(function (cell) { return inlineText(cell, opts).trim(); }).join('\t');
        }).join('\n');
      }
      case 'html': {
        var raw = MF.blockText(li, b);
        if (opts.html === false) return raw;
        var html = raw.replace(/\r?\n$/, '');
        return htmlToText(opts.sanitize === false ? html : MF.sanitizeFragment(html));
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
  MF.footnoteSource = footnoteSource;
  MF.dedent = dedent;

})(typeof window !== 'undefined' ? window : globalThis);
