/*!
 * MarkFlow - block lexer
 * ---------------------------------------------------------------------------
 * Splits a Markdown document into top-level blocks carrying exact line ranges.
 *
 * Why this shape:
 *  - The document text is stored exactly once. Lines are addressed by offset
 *    and never materialised into an array of strings, which roughly halves peak
 *    memory on multi-megabyte files.
 *  - Lexing is a single forward pass over lines with no backtracking: O(n).
 *  - Lexing can be suspended at safe boundaries so the UI thread never freezes,
 *    and can be re-run on one block so an edit costs O(block), not O(document).
 *  - Blocks partition the document with no gaps, so concatenating their raw
 *    source reproduces the original bytes exactly (lossless round-trip).
 */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});

  /* ====================================================================== *
   * Line index - offset table instead of an array of line strings
   * ====================================================================== */
  function LineIndex(text) {
    this.text = text;
    var starts = [0];
    var i = text.indexOf('\n');
    while (i !== -1) {
      starts.push(i + 1);
      i = text.indexOf('\n', i + 1);
    }
    this.starts = starts;
    this.count = starts.length;
  }

  LineIndex.prototype.lineStart = function (i) { return this.starts[i]; };

  /** Offset just past the last content character of line i (excludes CR/LF). */
  LineIndex.prototype.lineEnd = function (i) {
    var e = (i + 1 < this.count) ? this.starts[i + 1] - 1 : this.text.length;
    if (e > this.starts[i] && this.text.charCodeAt(e - 1) === 13) e--;
    return e;
  };

  /** Content of line i without its line terminator. */
  LineIndex.prototype.get = function (i) {
    if (i < 0 || i >= this.count) return '';
    return this.text.slice(this.starts[i], this.lineEnd(i));
  };

  /** Exact source text of lines [a,b), including their trailing newlines. */
  LineIndex.prototype.sliceLines = function (a, b) {
    if (a < 0) a = 0;
    var s = this.starts[a];
    var e = (b >= this.count) ? this.text.length : this.starts[b];
    if (e < s) e = s;
    return this.text.slice(s, e);
  };

  /* ====================================================================== *
   * Line patterns
   * ====================================================================== */
  var RE = {
    blank:      /^[ \t]*$/,
    atx:        /^( {0,3})(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/,
    fence:      /^( {0,3})(\x60{3,}|~{3,})[ \t]*(.*)$/,
    hr:         /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/,
    quote:      /^ {0,3}>[ \t]?/,
    bullet:     /^( {0,3})([-*+])([ \t]+|$)/,
    ordered:    /^( {0,3})(\d{1,9})([.)])([ \t]+|$)/,
    setext:     /^ {0,3}(=+|-+)[ \t]*$/,
    tableDelim: /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/,
    html:       /^ {0,3}(?:<\/?[a-zA-Z][a-zA-Z0-9-]*(?:[\s>\/]|$)|<!--|<[!?])/,
    mathFence:  /^ {0,3}\$\$/,
    indent4:    /^(?: {4}|\t)/,
    fmDelim:    /^ {0,3}(?:---|\.\.\.)[ \t]*$/,
    footnoteDef:/^ {0,3}\[\^([^\]\s]+)\]:[ \t]*/
  };

  function normalizeRefLabel(label) {
    return String(label || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  var RASTER_IMAGE_TYPE = 'png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\\.microsoft\\.icon|tiff?';
  var DATA_IMAGE_URI = new RegExp('^data:image/(?:' + RASTER_IMAGE_TYPE + ')(?:;[^,]*)?,', 'i');
  var BASE64_IMAGE_URI = new RegExp('^data:image/(' + RASTER_IMAGE_TYPE + ');base64,', 'i');
  var REF_LABEL = /^ {0,3}\[((?:\\[^\r\n]|[^\[\]\\\r\n])+)\]:/;
  var REF_BARE_URL = /[^\s<>]+/y;

  function skipHorizontalSpace(line, at) {
    while (line.charAt(at) === ' ' || line.charAt(at) === '\t') at++;
    return at;
  }

  function parseRefDestination(line, at) {
    var start = skipHorizontalSpace(line, at);
    var url, end;
    if (line.charAt(start) === '<') {
      var closeAngle = line.indexOf('>', start + 1);
      if (closeAngle === -1) return null;
      url = line.slice(start + 1, closeAngle);
      if (/[<\r\n]/.test(url)) return null;
      end = closeAngle + 1;
    } else {
      REF_BARE_URL.lastIndex = start;
      var urlMatch = REF_BARE_URL.exec(line);
      if (!urlMatch || !/[:/#.\\]/.test(urlMatch[0])) return null;
      url = urlMatch[0];
      end = REF_BARE_URL.lastIndex;
    }

    var titleStart = skipHorizontalSpace(line, end);
    var title = null;
    if (titleStart < line.length) {
      if (titleStart === end) return null;
      var opening = line.charAt(titleStart);
      if (opening !== '"' && opening !== "'" && opening !== '(') return null;
      var closing = opening === '(' ? ')' : opening;
      var pos = titleStart + 1;
      while (pos < line.length && line.charAt(pos) !== closing) {
        var ch = line.charAt(pos);
        if (ch === '\r' || ch === '\n' || (opening === '(' && ch === '(')) return null;
        pos += ch === '\\' ? 2 : 1;
      }
      if (line.charAt(pos) !== closing || skipHorizontalSpace(line, pos + 1) !== line.length) return null;
      title = line.slice(titleStart + 1, pos)
        .replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, '$1');
    }
    return { url: url, title: title };
  }

  function parseRefDefLine(li, i, line, opts) {
    if (!/^ {0,3}\[/.test(line) || (opts.footnotes !== false && /^ {0,3}\[\^/.test(line))) return null;
    var match = REF_LABEL.exec(line.slice(0, 512));
    if (!match) return null;
    var label = match[1];
    var labelKey = normalizeRefLabel(label);
    if (!labelKey) return null;

    var at = skipHorizontalSpace(line, match[0].length);
    var end = i + 1;
    if (at === line.length && end < li.count) {
      line = li.get(end++);
      // A second definition cannot supply the first one's destination.
      if (REF_LABEL.test(line.slice(0, 512))) return null;
      at = 0;
    }
    var dest = parseRefDestination(line, at);
    if (!dest) return null;

    var url = dest.url;
    var isDataUri = /^data:/i.test(url);
    var image = isDataUri ? BASE64_IMAGE_URI.exec(url) : null;
    var mime = image ? image[1].toUpperCase() : '';
    if (mime === 'JPG') mime = 'JPEG';
    if (mime === 'TIF') mime = 'TIFF';
    if (mime === 'X-ICON' || mime === 'VND.MICROSOFT.ICON') mime = 'ICO';
    return {
      end: end,
      label: label, labelKey: labelKey, url: url, title: dest.title,
      isDataUri: isDataUri, isDataImg: !!image,
      mime: mime, dataBytes: image ? Math.round((url.length - image[0].length) * 3 / 4) : 0
    };
  }

  function scanRefDef(li, i, hardTo, line, opts) {
    var def = parseRefDefLine(li, i, line, opts);
    if (!def || def.end > hardTo) return null;
    return { end: def.end, block: mkBlock('refdef', i, def.end, def) };
  }

  /** Visual indent width of a line, expanding tabs to 4-column stops. */
  function indentOf(line) {
    var n = 0;
    for (var k = 0; k < line.length; k++) {
      var c = line.charCodeAt(k);
      if (c === 32) n++;
      else if (c === 9) n += 4 - (n % 4);
      else break;
    }
    return n;
  }

  /**
   * Identity of a line's list marker: the bullet char, or the ordered delimiter.
   * CommonMark only lets markers of the SAME identity continue one list, so
   * "- foo" followed by "1. bar" is two lists, not one.
   */
  function markerKey(line) {
    var b = RE.bullet.exec(line);
    if (b) return b[2];
    var o = RE.ordered.exec(line);
    if (o) return o[3];
    return null;
  }

  /** True when a line unambiguously begins a new block (blocks lazy continuation). */
  function startsNewBlock(line, opts) {
    return RE.blank.test(line) || RE.atx.test(line) || RE.fence.test(line) ||
           RE.hr.test(line) || RE.quote.test(line) || RE.mathFence.test(line) ||
           RE.html.test(line) || (opts.footnotes !== false && RE.footnoteDef.test(line));
  }

  /* ====================================================================== *
   * Blocks
   * ====================================================================== */
  var uid = 1;

  function mkBlock(type, start, end, extra) {
    var b = {
      id: uid++,
      type: type,
      start: start,
      end: end,
      raw: null,     // null => derive from the owning LineIndex
      html: null,    // lazily rendered
      height: -1,    // -1 => not yet measured
      level: 0,
      text: null
    };
    if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) b[k] = extra[k]; } }
    return b;
  }

  /** Source text of a block, materialised on first use. */
  function blockRaw(li, b) {
    if (b.raw === null || b.raw === undefined) b.raw = li.sliceLines(b.start, b.end);
    return b.raw;
  }

  /**
   * Source text WITHOUT caching. Rendering uses this so that scrolling through a
   * huge document does not progressively materialise every block it passes and
   * silently double peak memory. Only blocks that are actually edited keep raw.
   */
  function blockText(li, b) {
    return (b.raw !== null && b.raw !== undefined) ? b.raw : li.sliceLines(b.start, b.end);
  }

  /** Character length of a block computed from offsets - no allocation at all. */
  function blockCharLen(li, b) {
    if (b.raw !== null && b.raw !== undefined) return b.raw.length;
    var s = li.lineStart(b.start);
    var e = (b.end >= li.count) ? li.text.length : li.lineStart(b.end);
    return e - s;
  }

  function blockLinesT(li, b) {
    var out = blockText(li, b).split('\n');
    if (out.length && out[out.length - 1] === '') out.pop();
    for (var i = 0; i < out.length; i++) {
      var l = out[i];
      if (l.length && l.charCodeAt(l.length - 1) === 13) out[i] = l.slice(0, -1);
    }
    return out;
  }

  /** Lines of a block without terminators (caching variant). */
  function blockLines(li, b) {
    var out = blockRaw(li, b).split('\n');
    if (out.length && out[out.length - 1] === '') out.pop();
    for (var i = 0; i < out.length; i++) {
      var l = out[i];
      if (l.length && l.charCodeAt(l.length - 1) === 13) out[i] = l.slice(0, -1);
    }
    return out;
  }

  /* ====================================================================== *
   * Block scanners.
   * Each one searches to the real end of the document (hardTo) so a chunk
   * boundary can never truncate a block; the caller's softTo only decides where
   * to stop STARTING new blocks.
   * ====================================================================== */

  function scanFrontmatter(li, i, hardTo) {
    var j = i + 1;
    while (j < hardTo && !RE.fmDelim.test(li.get(j))) j++;
    if (j >= hardTo) return null;
    j++;
    return { end: j, block: mkBlock('frontmatter', i, j) };
  }

  function closingFence(open) {
    var ch = open[2].charAt(0) === '~' ? '~' : '\\x60';
    return new RegExp('^ {0,3}' + ch + '{' + open[2].length + ',}[ \\t]*$');
  }

  function scanFence(li, i, hardTo, m) {
    var info = m[3].trim();
    var closeRe = closingFence(m);
    var j = i + 1;
    var closed = false;
    while (j < hardTo) {
      if (closeRe.test(li.get(j))) { closed = true; j++; break; }
      j++;
    }
    return {
      end: j,
      block: mkBlock('code', i, j, {
        lang: (info.split(/[ \t]+/)[0] || '').toLowerCase(),
        info: info,
        closed: closed,
        indented: false
      })
    };
  }

  function scanMath(li, i, hardTo) {
    var first = li.get(i).trim();
    if (first.length > 2 && first.indexOf('$$', 2) !== -1) {
      return { end: i + 1, block: mkBlock('math', i, i + 1, { oneLine: true }) };
    }
    var j = i + 1;
    var closed = false;
    while (j < hardTo) {
      if (li.get(j).indexOf('$$') !== -1) { j++; closed = true; break; }
      j++;
    }
    return { end: j, block: mkBlock('math', i, j, { oneLine: false, closed: closed }) };
  }

  function scanQuote(li, i, hardTo, opts) {
    var j = i;
    while (j < hardTo) {
      var l = li.get(j);
      if (RE.blank.test(l)) {
        if (j + 1 < hardTo && RE.quote.test(li.get(j + 1))) { j++; continue; }
        break;
      }
      if (RE.quote.test(l)) { j++; continue; }
      if (!startsNewBlock(l, opts) && !RE.bullet.test(l) && !RE.ordered.test(l) &&
          !RE.setext.test(l) && !parseRefDefLine(li, j, l, opts)) { j++; continue; }
      break;
    }
    if (j === i) j = i + 1;
    return { end: j, block: mkBlock('quote', i, j) };
  }

  function listMarker(line) {
    var m = RE.ordered.exec(line) || RE.bullet.exec(line);
    if (!m) return null;
    var ordered = m.length === 5;
    var gap = m[ordered ? 4 : 3];
    var width = m[0].length - gap.length;
    var column = width;
    for (var i = 0; i < gap.length; i++) column += gap.charAt(i) === '\t' ? 4 - (column % 4) : 1;
    var padding = column - width;
    return { ordered: ordered, indent: width + (padding > 4 ? 1 : padding || 1),
      start: width + (padding > 4 ? 1 : gap.length), marker: m[ordered ? 3 : 2], number: ordered ? Number(m[2]) : 1 };

  }

  function scanList(li, i, hardTo, opts) {
    var first = listMarker(li.get(i));
    var marker = first;
    var items = [];
    var itemStart = i;
    var tight = true;
    var j = i + 1;

    while (j < hardTo) {
      var l = li.get(j);

      if (RE.blank.test(l)) {
        var k = j;
        while (k < hardTo && RE.blank.test(li.get(k))) k++;
        if (k >= hardTo) break;
        var nk = li.get(k);
        var nkIndent = indentOf(nk);
        var continues = nkIndent >= marker.indent || markerKey(nk) === first.marker;
        if (continues) { tight = false; j = k; continue; }
        break;
      }

      var ind = indentOf(l);
      if (ind >= marker.indent) { j++; continue; }

      var next = listMarker(l);
      if (next && !RE.hr.test(l)) {
        if (next.marker !== first.marker) break;
        items.push({ start: itemStart, end: j, prefix: marker.start, indent: marker.indent });
        itemStart = j;
        marker = next;
        j++;
        continue;
      }

      if (!startsNewBlock(l, opts) && !RE.setext.test(l) && !parseRefDefLine(li, j, l, opts)) { j++; continue; }
      break;
    }

    items.push({ start: itemStart, end: j, prefix: marker.start, indent: marker.indent });

    return {
      end: j,
      block: mkBlock('list', i, j, {
        ordered: first.ordered,
        marker: first.marker,
        startNum: first.number,
        contentIndent: first.indent,
        tight: tight,
        items: items
      })
    };
  }

  // A pipe escaped at the table layer belongs to the cell even inside code spans.
  function splitTableRow(line) {
    var text = line.trim();
    var cells = [], start = text.charAt(0) === '|' ? 1 : 0;
    var cell = '', pipes = start;
    for (var i = start; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === '\\' && text.charAt(i + 1) === '|') {
        cell += '|';
        i++;
      } else if (ch === '|') {
        cells.push(cell.trim());
        cell = '';
        pipes++;
      } else {
        cell += ch;
      }
    }
    if (cell || !cells.length || text.charAt(text.length - 1) !== '|') cells.push(cell.trim());
    return { cells: cells, pipes: pipes };
  }

  function interruptsParagraph(line, opts) {
    var ordered = RE.ordered.exec(line);
    return startsNewBlock(line, opts) || (RE.bullet.test(line) && !/^ {0,3}[-*+][ \t]*$/.test(line)) ||
      (ordered && ordered[2] === '1' && ordered[0].length < line.length);
  }

  function scanFootnote(li, i, hardTo, match, opts) {
    var j = i + 1;
    var first = li.get(i).slice(match[0].length);
    var opener = RE.fence.exec(first);
    var fence = opener && closingFence(opener);
    var lazy = !startsNewBlock(first, opts) && !markerKey(first) && !RE.indent4.test(first);
    while (j < hardTo) {
      var line = li.get(j);
      if (RE.blank.test(line)) {
        var k = j + 1;
        while (k < hardTo && RE.blank.test(li.get(k))) k++;
        if (k >= hardTo || !RE.indent4.test(li.get(k))) break;
        j = k;
        lazy = !fence;
        line = li.get(j);
      }
      if (RE.indent4.test(line)) {
        var body = line.replace(RE.indent4, '');
        if (fence) {
          if (fence.test(body)) fence = null;
        } else {
          opener = RE.fence.exec(body);
          if (opener) fence = closingFence(opener);
          if (startsNewBlock(body, opts) || markerKey(body) || RE.indent4.test(body) || RE.setext.test(body)) lazy = false;
        }
      } else if (!lazy || interruptsParagraph(line, opts) || markerKey(line) || RE.setext.test(line) ||
                 parseRefDefLine(li, j, line, opts)) {
        break;
      }
      j++;
    }
    return { end: j, block: mkBlock('footnote', i, j, { footnoteId: match[1] }) };
  }

  function scanTable(li, i, hardTo, opts) {
    var j = i + 2;
    while (j < hardTo) {
      var line = li.get(j);
      if (startsNewBlock(line, opts) || markerKey(line) || RE.indent4.test(line) || parseRefDefLine(li, j, line, opts)) break;
      j++;
    }
    return { end: j, block: mkBlock('table', i, j) };
  }

  function scanHtml(li, i, hardTo) {
    var j = i + 1;
    while (j < hardTo && !RE.blank.test(li.get(j))) j++;
    return { end: j, block: mkBlock('html', i, j) };
  }

  function scanIndentedCode(li, i, hardTo) {
    var j = i;
    while (j < hardTo) {
      var l = li.get(j);
      if (RE.blank.test(l)) {
        var k = j;
        while (k < hardTo && RE.blank.test(li.get(k))) k++;
        if (k < hardTo && RE.indent4.test(li.get(k))) { j = k; continue; }
        break;
      }
      if (RE.indent4.test(l)) { j++; continue; }
      break;
    }
    return { end: j, block: mkBlock('code', i, j, { lang: '', info: '', indented: true, closed: true }) };
  }

  function scanParagraph(li, i, hardTo, opts) {
    var j = i + 1;
    var level = 0;
    var setext = false;

    while (j < hardTo) {
      var l = li.get(j);
      if (RE.blank.test(l)) break;
      // Test the setext underline before the thematic break: "---" is both.
      if (RE.setext.test(l)) {
        setext = true;
        level = l.replace(/[ \t]/g, '').charAt(0) === '=' ? 1 : 2;
        j++;
        break;
      }
      if (interruptsParagraph(l, opts) || parseRefDefLine(li, j, l, opts)) break;
      j++;
    }

    if (setext) {
      var body = li.sliceLines(i, j - 1).replace(/^[ \t]+/, '').trim();
      return { end: j, block: mkBlock('heading', i, j, { level: level, setext: true, text: stripInline(body) }) };
    }
    return { end: j, block: mkBlock('paragraph', i, j) };
  }

  /* ====================================================================== *
   * Main scan loop
   * ====================================================================== */

  function scan(li, from, softTo, out, baseLine, opts) {
    opts = opts || {};
    out = out || [];
    var hardTo = li.count;
    if (softTo > hardTo) softTo = hardTo;
    var i = from;

    while (i < softTo && i < hardTo) {
      var line = li.get(i);
      var res = null;

      if (RE.blank.test(line)) {
        var j = i;
        while (j < hardTo && RE.blank.test(li.get(j))) j++;
        out.push(mkBlock('blank', i, j));
        i = j;
        continue;
      }

      if (!baseLine && i === 0 && line.indexOf('---') !== -1 && RE.fmDelim.test(line)) res = scanFrontmatter(li, i, hardTo);
      if (!res) { var fcm = RE.fence.exec(line); if (fcm) res = scanFence(li, i, hardTo, fcm); }
      if (!res && RE.mathFence.test(line)) res = scanMath(li, i, hardTo);
      if (!res && RE.hr.test(line)) res = { end: i + 1, block: mkBlock('hr', i, i + 1) };
      if (!res) {
        var am = RE.atx.exec(line);
        if (am) {
          var txt = (am[3] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
          res = { end: i + 1, block: mkBlock('heading', i, i + 1, { level: am[2].length, text: stripInline(txt) }) };
        }
      }
      if (!res && RE.quote.test(line)) res = scanQuote(li, i, hardTo, opts);
      if (!res && (RE.bullet.test(line) || RE.ordered.test(line))) res = scanList(li, i, hardTo, opts);
      if (!res) res = scanRefDef(li, i, hardTo, line, opts);
      if (!res && opts.footnotes !== false) {
        var fn = RE.footnoteDef.exec(line);
        if (fn) res = scanFootnote(li, i, hardTo, fn, opts);
      }
      if (!res && RE.html.test(line)) res = scanHtml(li, i, hardTo);
      if (!res && RE.indent4.test(line)) res = scanIndentedCode(li, i, hardTo);
      if (!res && opts.tables !== false && i + 1 < hardTo) {
        var d = li.get(i + 1);
        if (RE.tableDelim.test(d) && !RE.indent4.test(d)) {
          var head = splitTableRow(line), delim = splitTableRow(d);
          // The unadorned one-column case is a Setext underline.
          var unambiguous = head.pipes || delim.pipes || !RE.setext.test(d);
          if (unambiguous && head.cells.length === delim.cells.length) res = scanTable(li, i, hardTo, opts);
        }
      }
      if (!res) res = scanParagraph(li, i, hardTo, opts);

      if (!res || res.end <= i) res = { end: i + 1, block: mkBlock('paragraph', i, i + 1) };
      out.push(res.block);
      i = res.end;
    }

    return out;
  }

  /* ====================================================================== *
   * Text helpers
   * ====================================================================== */

  /** Cheap Markdown-to-plain-text for outlines, search hits and word counts. */
  function stripInline(md) {
    return String(md)
      .replace(/\x60+([^\x60]*)\x60+/g, '$1')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[*_~]{1,3}/g, '')
      .replace(/\\([\\\x60*_{}\[\]()#+\-.!>~|$=^])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  var CJK = '\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF';
  var CJK_RE = new RegExp('[' + CJK + ']', 'g');
  var LATIN_RE = new RegExp("[A-Za-z0-9_$\\u00C0-\\u024F'-]+", 'g');

  /** Words counted the way CJK readers expect: Latin word runs + each Han/kana character. */
  function countWords(text) {
    if (!text) return 0;
    var cjk = text.match(CJK_RE);
    var latin = text.replace(CJK_RE, ' ').match(LATIN_RE);
    return (cjk ? cjk.length : 0) + (latin ? latin.length : 0);
  }

  /* ====================================================================== *
   * Public API
   * ====================================================================== */

  /** Synchronous full-document lex. Fine to a few MB; prefer lexChunked above that. */
  function lex(text, opts) {
    var li = new LineIndex(text);
    return { li: li, blocks: scan(li, 0, li.count, [], 0, opts) };
  }

  function collectRefDefs(li, blocks) {
    var refs = Object.create(null);
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.type === 'refdef' && refs[b.labelKey] === undefined) {
        refs[b.labelKey] = {
          label: b.label, url: b.url, title: b.title,
          isDataImg: b.isDataImg, mime: b.mime, dataBytes: b.dataBytes
        };
      }
    }
    return refs;
  }

  /**
   * Cooperative lex that yields to the event loop every chunkLines lines, so the
   * UI keeps painting and stays responsive even on tens of megabytes.
   */
  function lexChunked(text, onProgress, chunkLines, shouldAbort, opts) {
    chunkLines = chunkLines || 25000;
    if (shouldAbort && shouldAbort()) return Promise.resolve(null);
    var li = new LineIndex(text);
    var blocks = [];
    var i = 0;

    return new Promise(function (resolve, reject) {
      function step() {
        try {
          if (shouldAbort && shouldAbort()) { resolve(null); return; }
          var before = blocks.length;
          scan(li, i, Math.min(li.count, i + chunkLines), blocks, 0, opts);
          i = blocks.length > before ? blocks[blocks.length - 1].end : li.count;
          if (shouldAbort && shouldAbort()) { resolve(null); return; }
          if (i >= li.count) { if (onProgress) onProgress(1, li.count, li.count); resolve({ li: li, blocks: blocks }); return; }
          if (onProgress) onProgress(i / li.count, i, li.count);
          setTimeout(step, 0);
        } catch (err) { reject(err); }
      }
      step();
    });
  }

  /**
   * Re-lex one edited region. Returned blocks have materialised raw text and
   * line numbers continuous with baseLine, so they splice straight into place.
   */
  function relex(raw, baseLine, atDocumentEnd, opts) {
    var hadNL = !atDocumentEnd && raw.endsWith('\n');
    var body = hadNL ? raw.slice(0, -1) : raw;
    var sub = new LineIndex(body);
    var bs = scan(sub, 0, sub.count, [], baseLine, opts);
    for (var k = 0; k < bs.length; k++) {
      var b = bs[k];
      b.raw = sub.sliceLines(b.start, b.end);
      b.start += baseLine;
      b.end += baseLine;
      if (b.items) {
        for (var itemIndex = 0; itemIndex < b.items.length; itemIndex++) {
          b.items[itemIndex].start += baseLine;
          b.items[itemIndex].end += baseLine;
        }
      }
    }
    if (bs.length && hadNL) bs[bs.length - 1].raw += '\n';
    return bs;
  }

  /**
   * Expand extra top-level blank lines into editable empty paragraph blocks
   * interleaved with single-line blank separators so blank lines created
   * between blocks (or at document start/end) survive save & reopen while
   * keeping standard single-blank-line separators zero-overhead.
   */
  function expandBlankBlocks(li, blocks, opts) {
    if (!blocks || !blocks.length) return blocks;
    var hasPrevOut = !!(opts && opts.hasPrevOutside);
    var hasNextOut = !!(opts && opts.hasNextOutside);
    var n = blocks.length;
    var out = null;

    function mkEmptyP(line) {
      return {
        id: uid++, type: 'paragraph', start: line, end: line + 1,
        raw: '', empty: true, hadNl: true, html: null, height: -1, level: 0, text: null
      };
    }
    function mkSingleBlank(line, chunk) {
      return {
        id: uid++, type: 'blank', start: line, end: line + 1,
        raw: chunk, html: null, height: -1, level: 0, text: null
      };
    }

    for (var i = 0; i < n; i++) {
      var b = blocks[i];
      if (b.type === 'blank') {
        var hasPrev = i > 0 ? blocks[i - 1].type !== 'blank' : hasPrevOut;
        var hasNext = i + 1 < n ? blocks[i + 1].type !== 'blank' : hasNextOut;
        // Fast path for the 99.9% case: a single blank line separating two blocks.
        if (hasPrev && hasNext && (b.end - b.start) <= 1 && (b.raw == null || (b.raw.match(/\n/g) || []).length <= 1)) {
          if (out) out.push(b);
          continue;
        }
        var raw = blockText(li, b);
        if (raw.indexOf('\n') === -1) {
          if (out) out.push(b);
          continue;
        }
        var chunks = raw.match(/[^\n]*\n/g) || [];
        var matched = 0;
        for (var m = 0; m < chunks.length; m++) matched += chunks[m].length;
        if (matched < raw.length && chunks.length) chunks[chunks.length - 1] += raw.slice(matched);
        var len = chunks.length;
        var needsExpand = (hasPrev && hasNext) ? len >= 2 : len >= 1;
        if (needsExpand) {
          if (!out) out = blocks.slice(0, i);
          var ln = b.start || 0;
          if (!hasPrev) out.push(mkEmptyP(ln));
          for (var c = 0; c < len; c++) {
            out.push(mkSingleBlank(ln + c, chunks[c]));
            if (c + 1 < len || !hasNext) out.push(mkEmptyP(ln + c + 1));
          }
          continue;
        }
      }
      if (out) out.push(b);
    }
    return out || blocks;
  }

  MF.LineIndex = LineIndex;
  MF.lex = lex;
  MF.normalizeRefLabel = normalizeRefLabel;
  MF.collectRefDefs = collectRefDefs;
  MF.isDataImageUrl = function (url) { return DATA_IMAGE_URI.test(url); };
  MF.lexChunked = lexChunked;
  MF.relex = relex;
  MF.expandBlankBlocks = expandBlankBlocks;
  MF.scan = scan;
  MF.splitTableRow = splitTableRow;
  MF.footnoteDefinition = RE.footnoteDef;
  MF.footnoteIndent = RE.indent4;
  MF.blockRaw = blockRaw;
  MF.blockText = blockText;
  MF.blockCharLen = blockCharLen;
  MF.blockLines = blockLines;
  MF.blockLinesT = blockLinesT;
  MF.stripInline = stripInline;
  MF.countWords = countWords;
  MF.indentOf = indentOf;
  MF.startsNewBlock = startsNewBlock;
  MF.markerKey = markerKey;
  MF.RE = RE;
  MF.nextBlockId = function () { return uid++; };

})(typeof window !== 'undefined' ? window : globalThis);
