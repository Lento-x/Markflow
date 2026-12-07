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
      .replace(/</g, '\\<')
      .replace(/~~/g, '\\~~')
      .replace(/==/g, '\\==');
    if (!ctx || ctx.math !== false) out = out.replace(/\$/g, '\\$');
    if (ctx && ctx.table) out = out.replace(/\|/g, '\\|');
    out = out.replace(/(^|\n)( {0,3})(#{1,6}|>|[-+*])(?=[ \t]|$)/g, '$1$2\\$3');
    out = out.replace(/(^|\n)( {0,3})(\d{1,9})([.)])(?=[ \t]|$)/g, '$1$2$3\\$4');
    return out;
  }

  function sourceUrl(value, ctx) {
    var url = value || '';
    if (ctx && ctx.baseUrl && url.indexOf(ctx.baseUrl) === 0) return url.slice(ctx.baseUrl.length);
    return url;
  }

  function titleSuffix(node) {
    var title = node.getAttribute('title');
    return title ? ' "' + title.replace(/"/g, '\\"') + '"' : '';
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
    if (tag === 'BR') return terminalBreak(el) ? '' : '  \n';
    if (tag === 'IMG') return '![' + clean(el.getAttribute('alt')).replace(/\]/g, '\\]') + '](' + sourceUrl(el.getAttribute('src'), ctx) + titleSuffix(el) + ')';
    if (tag === 'CODE') return el.hasAttribute('data-mf-open') ? inlineDelimiters(el, clean(el.textContent), '`', '`') : codeSpan(el.textContent);
    if (tag === 'A') {
      var href = sourceUrl(el.getAttribute('href'), ctx);
      var customUrl = el.getAttribute('data-mf-url');
      if (customUrl !== null) href = customUrl;
      if (el.classList.contains('mf-bare') && !el.hasAttribute('data-mf-open') && clean(el.textContent) === href) return href;
      var content = inlineChildren(el, ctx);
      if (el.hasAttribute('data-mf-open')) {
        var open = el.getAttribute('data-mf-open'), sep = el.getAttribute('data-mf-sep'), close = el.getAttribute('data-mf-close');
        if (!open || !sep || !close) return content;
        return open + content + sep + href + titleSuffix(el) + close;
      }
      return '[' + content + '](' + (href || '') + titleSuffix(el) + ')';
    }

    var content = inlineChildren(el, ctx);
    if (!content) return '';
    if (tag === 'STRONG' || tag === 'B') return inlineDelimiters(el, content, '**', '**');
    if (tag === 'EM' || tag === 'I') return inlineDelimiters(el, content, '*', '*');
    if (tag === 'U') return inlineDelimiters(el, content, '<u>', '</u>');
    if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') return inlineDelimiters(el, content, '~~', '~~');
    if (tag === 'MARK') return inlineDelimiters(el, content, '==', '==');
    if (tag === 'KBD') return '<kbd>' + content + '</kbd>';
    if (tag === 'SUP' && !el.classList.contains('mf-fnref')) return '<sup>' + content + '</sup>';
    if (tag === 'SUB') return '<sub>' + content + '</sub>';
    if (tag === 'SPAN' || tag === 'FONT') {
      var style = el.style || {};
      if (/bold|[6-9]00/i.test(style.fontWeight || '')) content = '**' + content + '**';
      if (/italic/i.test(style.fontStyle || '')) content = '*' + content + '*';
      if (/line-through/i.test(style.textDecoration || style.textDecorationLine || '')) content = '~~' + content + '~~';
      if (style.backgroundColor && el.hasAttribute('data-mf-mark')) content = '==' + content + '==';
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

  function quoteSegment(node, ctx, depth) {
    depth = depth || 1;
    var segs = [];
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (child.nodeType === 1 && child.tagName === 'BLOCKQUOTE') {
        var sub = quoteSegment(child, ctx, depth + 1);
        if (sub) segs.push(sub);
      } else if (child.nodeType === 1 && child.tagName === 'P') {
        var pDepth = quoteDepthOf(child.querySelector(':scope > .mf-quote-marker'), depth);
        var pText = quoteLines(inlineChildren(child, ctx), quotePrefixForDepth(pDepth));
        if (pText) segs.push({ text: pText, firstDepth: pDepth, lastDepth: pDepth });
      } else if (child.nodeType === 3) {
        var tText = quoteLines(escapeText(child.nodeValue, ctx), quotePrefixForDepth(depth));
        if (tText) segs.push({ text: tText, firstDepth: depth, lastDepth: depth });
      } else if (child.nodeType === 1) {
        var bText = quoteLines(block(child, ctx), quotePrefixForDepth(depth));
        if (bText) segs.push({ text: bText, firstDepth: depth, lastDepth: depth });
      }
    }
    if (!segs.length) return null;
    var parts = [];
    for (var k = 0; k < segs.length; k++) {
      if (k > 0) {
        var sepDepth = Math.min(segs[k - 1].lastDepth, segs[k].firstDepth);
        parts.push(sepDepth > 0 ? ('\n' + quotePrefixForDepth(sepDepth).trim() + '\n') : '\n\n');
      }
      parts.push(segs[k].text);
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
      var parts = [], nested = [];
      for (var j = 0; j < item.childNodes.length; j++) {
        var child = item.childNodes[j];
        if (child.nodeType === 1 && (child.tagName === 'UL' || child.tagName === 'OL')) {
          nested.push(list(child, ctx).replace(/^\n+|\n+$/g, ''));
        } else if (child.nodeType === 1 && child.classList.contains('mf-task')) {
          task = child.checked ? '[x] ' : '[ ] ';
        } else if (child.nodeType === 1 && BLOCK_TAGS[child.tagName]) {
          if (child.tagName === 'P' || child.tagName === 'DIV') parts.push(inlineChildren(child, ctx));
          else parts.push(block(child, ctx).replace(/^\n+|\n+$/g, ''));
        } else {
          parts.push(inline(child, ctx));
        }
      }
      var marker = ordered ? (number + i) + '. ' : '- ';
      var body = parts.join('\n\n').replace(/^\n+|\n+$/g, '');
      var text = marker + (task ? (body ? task + body : task.trim()) : body);
      var indent = new Array(marker.length + 1).join(' ');
      var lines = text.split('\n');
      for (var k = 1; k < lines.length; k++) lines[k] = lines[k] ? indent + lines[k] : '';
      for (var n = 0; n < nested.length; n++) lines.push(indent + nested[n].split('\n').join('\n' + indent));
      out.push(lines.join('\n'));
    }
    return out.join('\n') + '\n\n';
  }

  function table(node, ctx) {
    var rows = node.rows;
    if (!rows || !rows.length) return '';
    var tableCtx = Object.assign({}, ctx, { table: true });
    function cells(row) {
      return Array.prototype.map.call(row.cells, function (cell) {
        return inlineChildren(cell, tableCtx).replace(/\n/g, ' ').trim();
      });
    }
    var head = cells(rows[0]);
    var aligns = Array.prototype.map.call(rows[0].cells, function (cell) {
      var align = cell.style.textAlign || cell.getAttribute('align') || '';
      return align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---';
    });
    var out = ['| ' + head.join(' | ') + ' |', '| ' + aligns.join(' | ') + ' |'];
    for (var i = 1; i < rows.length; i++) {
      var values = cells(rows[i]);
      while (values.length < head.length) values.push('');
      out.push('| ' + values.join(' | ') + ' |');
    }
    return out.join('\n') + '\n\n';
  }

  function block(node, ctx) {
    if (node.nodeType === 3) return clean(node.nodeValue).trim() ? escapeText(node.nodeValue, ctx) + '\n\n' : '';
    if (node.nodeType !== 1) return '';
    var el = node;
    var tag = el.tagName;
    var heading = /^H([1-6])$/.exec(tag);
    if (heading) return new Array(+heading[1] + 1).join('#') + ' ' + inlineChildren(el, ctx).trim() + '\n\n';
    if (tag === 'P') {
      if (el.classList.contains('mf-footnote-def') && el.getAttribute('data-fn-id')) {
        return '[^' + el.getAttribute('data-fn-id') + ']: ' + inlineChildren(el, ctx).trim() + '\n\n';
      }
      if (!clean(el.textContent).trim() && !el.querySelector('img,input,svg,math')) return '';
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
    for (var i = 0; i < node.childNodes.length; i++) out.push(block(node.childNodes[i], ctx));
    return out.join('');
  }

  function viewToMarkdown(view, opts) {
    var raw = blockChildren(view, opts || {}).replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
    if (!opts || opts.hadNewline !== false) raw += '\n';
    return raw;
  }

  MF.viewToMarkdown = viewToMarkdown;
  MF.escapeMarkdownText = escapeText;
})(typeof window !== 'undefined' ? window : globalThis);
