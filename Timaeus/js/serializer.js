/* MarkFlow - convert an edited rendered block back to Markdown. */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});
  var BLOCK_TAGS = { P: 1, DIV: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, BLOCKQUOTE: 1, UL: 1, OL: 1, PRE: 1, TABLE: 1, HR: 1, DETAILS: 1 };

  function clean(text) { return String(text || '').replace(/[\u200b\u00a0]/g, function (c) { return c === '\u00a0' ? ' ' : ''; }); }

  function escapeText(text, ctx) {
    var out = clean(text)
      .replace(/\\/g, '\\\\')
      .replace(/`/g, '\\`')
      .replace(/\*/g, '\\*')
      .replace(/_/g, '\\_')
      .replace(/</g, '\\<');
    if (!ctx || ctx.mark !== false) out = out.replace(/==/g, '\\==');
    if (!ctx || ctx.strike !== false) out = out.replace(/~+/g, function (run) {
      return run.length > 2 ? run : run.replace(/~/g, '\\~');
    });
    if (!ctx || ctx.math !== false) out = out.replace(/\$/g, '\\$');
    if (ctx && ctx.table) out = out.replace(/\|/g, '\\|');
    if (ctx && ctx.referenceText) out = out.replace(/[\[\]]/g, '\\$&');
    out = out.replace(/(^|\n)( {0,3})(#{1,6}|>|[-+*])(?=[ \t]|$)/g, '$1$2\\$3');
    out = out.replace(/(^|\n)( {0,3})(\d{1,9})([.)])(?=[ \t]|$)/g, '$1$2$3\\$4');
    return out;
  }

  function tablePipes(text, ctx) {
    return ctx && ctx.table ? text.replace(/\|/g, '\\|') : text;
  }

  function sourceUrl(value, ctx) {
    var url = value || '';
    if (ctx && ctx.imageBases) {
      for (var base of ctx.imageBases) {
        if (url.startsWith(base + '.assets/timaeus-')) return url.slice(base.length);
      }
    }
    if (ctx && ctx.baseUrl && url.indexOf(ctx.baseUrl) === 0) return url.slice(ctx.baseUrl.length);
    return url;
  }

  function titleSuffix(node) {
    var title = node.getAttribute('title');
    return title ? ' "' + title.replace(/"/g, '\\"') + '"' : '';
  }

  function referenceMarkdown(el, text, prefix) {
    var label = el.getAttribute('data-mf-ref');
    if (label === null) return null;
    var style = el.getAttribute('data-mf-ref-style');
    var original = el.getAttribute('data-mf-ref-original');
    if (text !== (original === null ? label : original)) return prefix + '[' + text + '][' + label + ']';
    if (style === 'shortcut') return prefix + '[' + label + ']';
    if (style === 'collapsed') return prefix + '[' + label + '][]';
    return prefix + '[' + text + '][' + label + ']';
  }

  function codeSpan(text) {
    var body = clean(text).replace(/\n/g, ' ');
    var runs = body.match(/`+/g) || [];
    var max = 0;
    for (var i = 0; i < runs.length; i++) max = Math.max(max, runs[i].length);
    var fence = new Array(max + 2).join('`');
    var pad = /^\s|\s$|^`|`$/.test(body) ? ' ' : '';
    return fence + pad + body + pad + fence;
  }

  function mathText(node) {
    var annotation = node.querySelector && node.querySelector('annotation[encoding="application/x-tex"]');
    return clean(annotation ? annotation.textContent : node.textContent).trim();
  }

  function inlineDelimiters(el, content, open, close) {
    var customOpen = el.getAttribute('data-mf-open');
    var customClose = el.getAttribute('data-mf-close');
    var o = customOpen === null ? open : clean(customOpen);
    var c = customClose === null ? close : clean(customClose);
    if ((customOpen !== null && o === '') || (customClose !== null && c === '')) return content;
    return o + content + c;
  }

  function terminalBreak(el) {
    var boundary = el.parentElement;
    while (boundary && !BLOCK_TAGS[boundary.tagName]) boundary = boundary.parentElement;
    var current = el;
    while (current && current !== boundary) {
      var next = current.nextSibling;
      while (next) {
        if (next.nodeType === 3 && clean(next.nodeValue).trim()) return false;
        if (next.nodeType === 1 && next.tagName !== 'BR' && (clean(next.textContent).trim() || next.querySelector('img,input,svg,math'))) return false;
        next = next.nextSibling;
      }
      current = current.parentElement;
    }
    return !!boundary;
  }

  function inline(node, ctx) {
    if (node.nodeType === 3) return escapeText(node.nodeValue, ctx);
    if (node.nodeType !== 1) return '';
    var el = node;
    var tag = el.tagName;
    if (el.classList.contains('mf-hash') || el.classList.contains('mf-code-bar') || el.classList.contains('mf-delimiter') || el.classList.contains('mf-quote-marker') || el.classList.contains('mf-fn-label') || el.classList.contains('mf-fn-back') || el.classList.contains('mf-table-tools')) return '';
    if (el.classList.contains('katex') || el.classList.contains('mf-math') || el.classList.contains('mf-math-inline')) {
      var customTex = el.getAttribute('data-mf-tex');
      var texBody = customTex !== null ? customTex : mathText(el);
      return inlineDelimiters(el, texBody.replace(/\$/g, '\\$'), '$', '$');
    }
    if (el.classList.contains('mf-fnref')) {
      var fnBody = clean(el.textContent);
      var customOpen = el.getAttribute('data-mf-open');
      var customClose = el.getAttribute('data-mf-close');
      if (customOpen !== null || customClose !== null) {
        return (customOpen === null ? '[^' : customOpen) + fnBody + (customClose === null ? ']' : customClose);
      }
      var id = fnBody.replace(/^\[|\]$/g, '').replace(/[\s\]]+/g, '');
      if (!id) {
        id = el.getAttribute('data-fn-id') || ((el.id && el.id.indexOf('fnref-') === 0) ? el.id.slice(6) : '');
      }
      return id ? ('[^' + id + ']') : '';
    }
    var htmlSource = el.getAttribute('data-mf-html-source');
    if (htmlSource !== null) {
      // Text shown while the HTML switch is off can round-trip through a rich edit.
      try {
        var rawTag = JSON.parse(htmlSource);
        if (el.textContent === rawTag) return tablePipes(rawTag, ctx);
      } catch (err) { /* A pasted attribute is not necessarily editor metadata. */ }
    }
    if (tag === 'BR') return terminalBreak(el) ? '' : '  \n';
    if (tag === 'IMG') {
      var alt = clean(el.getAttribute('alt'));
      var imageRef = referenceMarkdown(el, alt.replace(/[\\[\]]/g, '\\$&'), '!');
      if (imageRef !== null) return imageRef;
      return '![' + alt.replace(/\]/g, '\\]') + '](' + tablePipes(sourceUrl(el.getAttribute('src'), ctx), ctx) + titleSuffix(el) + ')';
    }
    if (tag === 'CODE') {
      var code = el.hasAttribute('data-mf-open') ? inlineDelimiters(el, clean(el.textContent), '`', '`') : codeSpan(el.textContent);
      return tablePipes(code, ctx);
    }
    if (tag === 'A') {
      var isOpen = el.hasAttribute('data-mf-open');
      if (!isOpen && el.hasAttribute('data-mf-ref')) {
        return referenceMarkdown(el, inlineChildren(el, Object.assign({}, ctx, { referenceText: true })), '');
      }
      var href = sourceUrl(el.getAttribute('href'), ctx);
      var customUrl = el.getAttribute('data-mf-url');
      if (customUrl !== null) href = customUrl;
      var autolink = el.getAttribute('data-mf-autolink');
      var urlText = el.getAttribute('data-mf-url-text');
      if (autolink && !isOpen && customUrl === null && clean(el.textContent) === urlText) {
        return tablePipes(autolink === 'angle' ? '<' + urlText + '>' : urlText, ctx);
      }
      href = tablePipes(href, ctx);
      var content = inlineChildren(el, ctx);
      if (isOpen) {
        var open = el.getAttribute('data-mf-open'), sep = el.getAttribute('data-mf-sep'), close = el.getAttribute('data-mf-close');
        if (!open || !sep || !close) return content;
        return open + content + sep + href + titleSuffix(el) + close;
      }
      return '[' + content + '](' + (href || '') + titleSuffix(el) + ')';
    }

    var isStrong = tag === 'STRONG' || tag === 'B';
    var isEm = tag === 'EM' || tag === 'I';
    var isU = tag === 'U';
    var isDel = tag === 'DEL' || tag === 'S' || tag === 'STRIKE';
    var isMark = tag === 'MARK';
    var spanBold = false, spanItalic = false, spanDel = false, spanMark = false;
    if (tag === 'SPAN' || tag === 'FONT') {
      var style = el.style || {};
      spanBold = /bold|[6-9]00/i.test(style.fontWeight || '');
      spanItalic = /italic/i.test(style.fontStyle || '');
      spanDel = /line-through/i.test(style.textDecoration || style.textDecorationLine || '');
      spanMark = !!(style.backgroundColor && el.hasAttribute && el.hasAttribute('data-mf-mark'));
    }
    var addStrong = (isStrong || spanBold) && !(ctx && ctx.inStrong);
    var addEm = (isEm || spanItalic) && !(ctx && ctx.inEm);
    var addU = isU && !(ctx && ctx.inU);
    var addDel = (isDel || spanDel) && !(ctx && ctx.inDel);
    var addMark = (isMark || spanMark) && !(ctx && ctx.inMark);
    var childCtx = ctx;
    if (addStrong || addEm || addU || addDel || addMark) {
      childCtx = Object.assign({}, ctx);
      if (addStrong) childCtx.inStrong = true;
      if (addEm) childCtx.inEm = true;
      if (addU) childCtx.inU = true;
      if (addDel) childCtx.inDel = true;
      if (addMark) childCtx.inMark = true;
    }

    var content = inlineChildren(el, childCtx);
    if (!content) return '';
    if (isStrong) return (ctx && ctx.inStrong) ? content : inlineDelimiters(el, content, '**', '**');
    if (isEm) return (ctx && ctx.inEm) ? content : inlineDelimiters(el, content, '*', '*');
    if (isU) return (ctx && ctx.inU) ? content : inlineDelimiters(el, content, '<u>', '</u>');
    if (isDel) return (ctx && ctx.inDel) ? content : inlineDelimiters(el, content, '~~', '~~');
    if (isMark) return (ctx && ctx.inMark) ? content : inlineDelimiters(el, content, '==', '==');
    if (tag === 'KBD') return '<kbd>' + content + '</kbd>';
    if (tag === 'SUP' && !el.classList.contains('mf-fnref')) return '<sup>' + content + '</sup>';
    if (tag === 'SUB') return '<sub>' + content + '</sub>';
    if (tag === 'SPAN' || tag === 'FONT') {
      if (addStrong) content = '**' + content + '**';
      if (addEm) content = '*' + content + '*';
      if (addDel) content = '~~' + content + '~~';
      if (addMark) content = '==' + content + '==';
    }
    return content;
  }

  function inlineChildren(node, ctx) {
    var out = [];
    for (var i = 0; i < node.childNodes.length; i++) out.push(inline(node.childNodes[i], ctx));
    return out.join('');
  }

  function fencedCode(text, lang) {
    var body = clean(text).replace(/\n+$/, '');
    var runs = body.match(/`+/g) || [];
    var max = 0;
    for (var i = 0; i < runs.length; i++) max = Math.max(max, runs[i].length);
    var fence = new Array(Math.max(3, max + 1) + 1).join('`');
    return fence + (lang || '') + '\n' + body + '\n' + fence + '\n\n';
  }

  function quoteDepthOf(marker, depth) {
    if (!marker) return depth;
    return (marker.textContent.match(/>/g) || []).length;
  }

  function quotePrefixForDepth(d) {
    return d > 0 ? new Array(d + 1).join('> ') : '';
  }

  function quoteLines(body, prefix) {
    var text = body.replace(/^\n+|\n+$/g, '');
    if (!text) return '';
    return text.split('\n').map(function (line) { return line ? prefix + line : prefix.trim(); }).join('\n');
  }

  function isInlineNode(node) {
    return !!node && (node.nodeType === 3 || (node.nodeType === 1 && !BLOCK_TAGS[node.tagName]));
  }

  function quoteSegment(node, ctx, depth) {
    depth = depth || 1;
    var segs = [];
    var inlineBuf = [];
    var inlineDepth = depth;
    function flushInline() {
      if (!inlineBuf.length) return;
      var joined = inlineBuf.join('');
      inlineBuf.length = 0;
      if (!joined.trim()) { inlineDepth = depth; return; }
      var qText = quoteLines(joined, quotePrefixForDepth(inlineDepth));
      if (qText) segs.push({ text: qText, firstDepth: inlineDepth, lastDepth: inlineDepth, empty: false });
      inlineDepth = depth;
    }
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (isInlineNode(child)) {
        if (child.nodeType === 1 && child.classList && child.classList.contains('mf-quote-marker')) {
          inlineDepth = quoteDepthOf(child, depth);
        } else {
          inlineBuf.push(inline(child, ctx));
        }
        continue;
      }
      flushInline();
      if (child.nodeType === 1 && child.tagName === 'BLOCKQUOTE') {
        var sub = quoteSegment(child, ctx, depth + 1);
        if (sub) segs.push({ text: sub.text, firstDepth: sub.firstDepth, lastDepth: sub.lastDepth, empty: false });
      } else if (child.nodeType === 1 && child.tagName === 'P') {
        var pDepth = quoteDepthOf(child.querySelector(':scope > .mf-quote-marker'), depth);
        var pText = quoteLines(inlineChildren(child, ctx), quotePrefixForDepth(pDepth));
        if (pText) {
          segs.push({ text: pText, firstDepth: pDepth, lastDepth: pDepth, empty: false });
        } else if (pDepth > 0) {
          segs.push({ text: quotePrefixForDepth(pDepth).trim(), firstDepth: pDepth, lastDepth: pDepth, empty: true });
        }
      } else if (child.nodeType === 1) {
        var bText = quoteLines(block(child, ctx), quotePrefixForDepth(depth));
        if (bText) segs.push({ text: bText, firstDepth: depth, lastDepth: depth, empty: false });
      }
    }
    flushInline();
    if (!segs.length) return null;
    var parts = [];
    for (var k = 0; k < segs.length; ) {
      if (!segs[k].empty) {
        if (k > 0 && !segs[k - 1].empty) {
          var sepDepth = Math.min(segs[k - 1].lastDepth, segs[k].firstDepth);
          parts.push(sepDepth > 0 ? ('\n' + quotePrefixForDepth(sepDepth).trim() + '\n') : '\n\n');
        }
        parts.push(segs[k].text);
        k++;
        continue;
      }
      var end = k;
      while (end < segs.length && segs[end].empty) end++;
      var prevD = k > 0 ? segs[k - 1].lastDepth : -1;
      var nextD = end < segs.length ? segs[end].firstDepth : -1;
      if (prevD > 0 && nextD > 0) {
        var gapDepth = Math.min(prevD, nextD, segs[k].firstDepth);
        parts.push('\n' + quotePrefixForDepth(gapDepth).trim() + '\n');
      } else if (prevD >= 0) {
        parts.push(prevD > 0 ? '\n' : '\n\n');
      }
      for (var m = k; m < end; m++) {
        if (m > k) parts.push('\n');
        parts.push(segs[m].text);
      }
      if (nextD >= 0) parts.push(nextD > 0 ? '\n' : '\n\n');
      k = end;
    }
    return {
      text: parts.join(''),
      firstDepth: segs[0].firstDepth,
      lastDepth: segs[segs.length - 1].lastDepth
    };
  }

  function quote(node, ctx, depth) {
    var seg = quoteSegment(node, ctx, depth || 1);
    return seg ? seg.text + '\n\n' : '';
  }

  function list(node, ctx) {
    var ordered = node.tagName === 'OL';
    var number = ordered ? (parseInt(node.getAttribute('start'), 10) || 1) : 0;
    var items = Array.prototype.filter.call(node.children, function (el) { return el.tagName === 'LI'; });
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var task = null;
      var directTask = item.querySelector(':scope > .mf-task');
      if (directTask) task = directTask.checked ? '[x] ' : '[ ] ';
      var parts = [], inlineBuf = [];
      function flushLiInline() {
        if (!inlineBuf.length) return;
        var joined = inlineBuf.join('');
        inlineBuf.length = 0;
        if (joined.trim()) parts.push({ text: joined });
      }
      for (var j = 0; j < item.childNodes.length; j++) {
        var child = item.childNodes[j];
        if (child.nodeType === 1 && (child.tagName === 'UL' || child.tagName === 'OL')) {
          flushLiInline();
          parts.push({ text: list(child, ctx).replace(/^\n+|\n+$/g, ''), nested: true });
        } else if (child.nodeType === 1 && child.classList.contains('mf-task')) {
          task = child.checked ? '[x] ' : '[ ] ';
        } else if (child.nodeType === 1 && BLOCK_TAGS[child.tagName]) {
          flushLiInline();
          var blkBody = block(child, ctx).replace(/^\n+|\n+$/g, '');
          if (blkBody.trim()) parts.push({ text: blkBody });
        } else {
          inlineBuf.push(inline(child, ctx));
        }
      }
      flushLiInline();
      var marker = ordered ? (number + i) + '. ' : '- ';
      var body = parts.map(function (part, idx) {
        return (idx ? (part.nested ? '\n' : '\n\n') : '') + part.text;
      }).join('').replace(/^\n+|\n+$/g, '');
      var text = marker + (task || '') + body;
      var indent = new Array(marker.length + 1).join(' ');
      var lines = text.split('\n');
      for (var k = 1; k < lines.length; k++) lines[k] = lines[k] ? indent + lines[k] : '';
      out.push(lines.join('\n'));
    }
    return out.join('\n') + '\n\n';
  }

  function tableValues(row, ctx) {
    var opts = Object.assign({}, ctx, { table: true });
    return Array.prototype.map.call(row.cells, function (cell) {
      return inlineChildren(cell, opts).replace(/\n/g, ' ').trim();
    });
  }

  // Keep raw separators and surplus GFM cells attached to their row through
  // local history and row moves. A removed row takes its own surplus with it.
  MF.snapshotTable = function (node, lines, ctx) {
    if (!node || lines.length !== node.rows.length + 1) return;
    node.dataset.mfDelimiter = JSON.stringify([lines[1], tableAlignments(node.rows[0])]);
    Array.prototype.forEach.call(node.rows, function (row, i) {
      row.dataset.mfRow = JSON.stringify([lines[i ? i + 1 : 0], tableValues(row, ctx)]);
    });
  };

  function tableRow(row, values) {
    var saved = row.dataset && row.dataset.mfRow;
    if (saved) {
      var pair = JSON.parse(saved), raw = pair[0], original = pair[1];
      var spans = [], start = raw.search(/\S/);
      if (raw[start] === '|') start++;
      for (var i = start; i < raw.length; i++) {
        if (raw[i] === '\\' && raw[i + 1] === '|') i++;
        else if (raw[i] === '|') { spans.push([start, i]); start = i + 1; }
      }
      if (raw.slice(start).trim() || !spans.length) spans.push([start, raw.length]);
      if (values.length === original.length && values.slice(spans.length).every(function (v) { return !v; })) {
        for (var c = Math.min(values.length, spans.length) - 1; c >= 0; c--) {
          if (values[c] === original[c]) continue;
          var from = spans[c][0], to = spans[c][1], old = raw.slice(from, to);
          raw = raw.slice(0, from) + old.match(/^\s*/)[0] + values[c] +
            (old.trim() ? old.match(/\s*$/)[0] : '') + raw.slice(to);
        }
        return raw;
      }
      for (var j = original.length; j < spans.length; j++) {
        values.push(raw.slice(spans[j][0], spans[j][1]).trim());
      }
    }
    return '| ' + values.join(' | ') + ' |';
  }

  function table(node, ctx) {
    var rows = node.rows;
    if (!rows || !rows.length) return '';
    var head = tableValues(rows[0], ctx);
    var aligns = tableAlignments(rows[0]);
    var saved = node.dataset && node.dataset.mfDelimiter && JSON.parse(node.dataset.mfDelimiter);
    var delimiter = saved && saved[1].join('|') === aligns.join('|') ? saved[0] : '| ' + aligns.join(' | ') + ' |';
    var out = [tableRow(rows[0], head), delimiter];
    for (var i = 1; i < rows.length; i++) out.push(tableRow(rows[i], tableValues(rows[i], ctx)));
    return out.join('\n') + '\n\n';
  }

  function tableAlignments(row) {
    return Array.prototype.map.call(row.cells, function (cell) {
      var align = cell.style.textAlign || cell.getAttribute('align') || '';
      return align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---';
    });
  }

  function footnotePart(node, ctx) {
    return block(node, ctx).replace(/^\n+|\n+$/g, '');
  }

  // Rich history stores the DOM. Keep the baseline with its source fragment so
  // an undo, or editing another paragraph in the note, can reuse the exact text.
  function snapshotFootnotes(view, ctx) {
    var parts = view.querySelectorAll('[data-mf-fn-part]');
    for (var i = parts.length - 1; i >= 0; i--) {
      var part = parts[i];
      part.setAttribute('data-mf-fn-initial', footnotePart(part, ctx));
    }
  }

  function footnote(node, ctx) {
    var source = MF.footnoteSource(JSON.parse(node.getAttribute('data-mf-fn-source')));
    var body = node.querySelector(':scope > .mf-fn-body');
    var base = source.prefixes.slice(1).find(function (prefix, i) {
      return prefix && source.body[i + 1].trim();
    }) || '    ';
    var head = source.prefixes[0];
    var lines = [head];
    var previous = null;
    var children = body ? body.childNodes : [];
    for (var i = 0; i < children.length; i++) {
      var part = children[i];
      var value = footnotePart(part, ctx);
      var range = part.nodeType === 1 && part.getAttribute('data-mf-fn-part');
      var bounds = range && /^(\d+):(\d+)$/.exec(range);
      var start = bounds ? Number(bounds[1]) : -1;
      var end = bounds ? Math.min(Number(bounds[2]), source.lines.length) : -1;
      var unchanged = bounds && value === part.getAttribute('data-mf-fn-initial');
      if (!value && !unchanged) continue;
      if (!previous && start > 0 && source.body.slice(0, start).every(function (line) { return !line.trim(); })) {
        lines = source.lines.slice(0, start);
      } else if (previous && start >= 0 && previous.end >= 0 && start >= previous.end &&
          source.body.slice(previous.end, start).every(function (line) { return !line.trim(); })) {
        lines = lines.concat(source.lines.slice(previous.end, start));
      } else if (previous || start > 0) {
        lines.push('');
      } else {
        lines.length = 0;
      }
      if (unchanged && (start !== 0 || !lines.length)) {
        lines = lines.concat(source.lines.slice(start, end));
      } else {
        var edited = value.split('\n');
        for (var k = 0; k < edited.length; k++) {
          var prefix = !lines.length ? (/[ \t]$/.test(head) ? head : head + ' ') :
            (start + k > 0 && start + k < end && source.prefixes[start + k] !== undefined ?
              source.prefixes[start + k] : base);
          // A changed block may have acquired new lines after a blank.
          if (lines.length && edited[k] && !prefix && !source.body[start + k]) prefix = base;
          lines.push(edited[k] ? prefix + edited[k] : (!lines.length ? head : ''));
        }
      }
      previous = { end: end };
    }
    return lines.join('\n');
  }

  function block(node, ctx) {
    if (node.nodeType === 3) return clean(node.nodeValue).trim() ? escapeText(node.nodeValue, ctx) + '\n\n' : '';
    if (node.nodeType !== 1) return '';
    var el = node;
    var tag = el.tagName;
    if (el.classList.contains('mf-footnote-def') && el.hasAttribute('data-mf-fn-source')) return footnote(el, ctx) + '\n\n';
    var heading = /^H([1-6])$/.exec(tag);
    if (heading) return new Array(+heading[1] + 1).join('#') + ' ' + inlineChildren(el, ctx).trim() + '\n\n';
    if (tag === 'P') {
      if (!clean(el.textContent).trim() && !el.querySelector('img,input,svg,math,a[data-mf-ref]')) return '';
      return inlineChildren(el, ctx) + '\n\n';
    }
    if (tag === 'BLOCKQUOTE') return quote(el, ctx);
    if (tag === 'UL' || tag === 'OL') return list(el, ctx);
    if (tag === 'TABLE') return table(el, ctx);
    if (tag === 'HR') return '---\n\n';
    if (tag === 'PRE') return fencedCode(el.textContent, el.getAttribute('data-lang') || '');
    if (tag === 'DETAILS') return '---\n' + clean(el.querySelector('pre') ? el.querySelector('pre').textContent : el.textContent).replace(/^前置元数据\s*/, '').trim() + '\n---\n\n';
    if (tag === 'DIV') {
      if (el.classList.contains('mf-code-wrap') || el.classList.contains('mf-mermaid')) {
        var pre = el.querySelector('pre');
        var codeLang = el.classList.contains('mf-mermaid') ? 'mermaid' : (el.getAttribute('data-lang') || '');
        return fencedCode(pre ? pre.textContent : el.textContent, codeLang);
      }
      if (el.classList.contains('mf-table-wrap')) {
        var tbl = el.querySelector('table');
        return tbl ? table(tbl, ctx) : '';
      }
      if (el.classList.contains('mf-math-block') || el.hasAttribute('data-mf-math')) {
        var blkTex = el.getAttribute('data-mf-tex');
        return '$$\n' + (blkTex !== null ? blkTex : mathText(el)) + '\n$$\n\n';
      }
      if (el.classList.contains('mf-html')) return el.innerHTML + '\n\n';
      var hasBlock = false;
      for (var i = 0; i < el.children.length; i++) if (BLOCK_TAGS[el.children[i].tagName]) { hasBlock = true; break; }
      if (hasBlock) return blockChildren(el, ctx);
    }
    if (BLOCK_TAGS[tag] && tag !== 'DIV') return blockChildren(el, ctx);
    return inline(el, ctx) + '\n\n';
  }

  function blockChildren(node, ctx) {
    var out = [];
    var inlineBuf = [];
    function flushInline() {
      if (!inlineBuf.length) return;
      var joined = inlineBuf.join('');
      inlineBuf.length = 0;
      if (joined.trim()) out.push(joined + '\n\n');
    }
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (isInlineNode(child)) {
        inlineBuf.push(inline(child, ctx));
      } else {
        flushInline();
        out.push(block(child, ctx));
      }
    }
    flushInline();
    return out.join('');
  }

  function viewToMarkdown(view, opts) {
    var only = view.childNodes.length === 1 && view.firstElementChild;
    var raw = only && only.hasAttribute('data-mf-fn-source') ? footnote(only, opts) :
      blockChildren(view, opts || {}).replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
    if (!opts || opts.hadNewline !== false) raw += '\n';
    return raw;
  }

  MF.snapshotReferences = function (view, ctx) {
    var opts = Object.assign({}, ctx, { referenceText: true });
    view.querySelectorAll('a[data-mf-ref]').forEach(function (el) {
      if (!el.hasAttribute('data-mf-ref-original')) {
        el.setAttribute('data-mf-ref-original', inlineChildren(el, opts));
      }
    });
  };
  MF.snapshotFootnotes = snapshotFootnotes;
  MF.viewToMarkdown = viewToMarkdown;
  MF.escapeMarkdownText = escapeText;
})(typeof window !== 'undefined' ? window : globalThis);
