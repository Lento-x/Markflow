/*!
 * MarkFlow - Find & Replace Engine
 * ---------------------------------------------------------------------------
 * Dedicated, IME-safe, zero-focus-theft Find & Replace controller:
 * - Uses the CSS Custom Highlight API (::highlight(mf-find-match) and
 *   ::highlight(mf-find-active)) so searching never mutates DOM nodes and
 *   never calls window.getSelection() — keeping input focus & CJK IME intact.
 * - Supports case-sensitive (Aa), whole-word (Ab), and regular expression (.*)
 *   matching with capture-group expansion ($1, $&, $<name>, etc.).
 * - Converges virtualized scrolling directly to the exact matched line inside
 *   prose, headings, lists, tables, code blocks, frontmatter, and source mode.
 * - Supports single-match replacement (advancing past the replacement without
 *   infinite loops) and batched full-document replacement with atomic Undo.
 */
(function (global) {
  'use strict';

  var MF = global.MF || (global.MF = {});

  var LIVE_SKIP = '.mf-code-bar, .mf-table-tools, .mf-delimiter, .mf-quote-marker, .mf-fn-back, .katex, script, style';
  var SYNC_BLOCK_LIMIT = 2500;
  var CHUNK_BLOCKS = 2000;

  function isSameDocument(doc, docId, epoch) {
    return doc.getDocId() === docId && doc.getPartitionEpoch() === epoch;
  }

  function matchBlockIndex(doc, match) {
    if (match.blockId == null) return -1;
    var idx = doc.indexOfId(match.blockId);
    var block = doc.getBlock(idx);
    return block && block.id === match.blockId ? idx : -1;
  }

  function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function isAsciiWord(ch) {
    return /^[A-Za-z0-9_]$/.test(ch);
  }

  /** Compile a search query + options into a reusable matcher descriptor. */
  function compileMatcher(query, opts) {
    opts = opts || {};
    var q = query == null ? '' : String(query);
    if (!q) return { empty: true };
    var cs = !!opts.caseSensitive;
    var word = !!opts.wholeWord;
    var isRegex = !!opts.regex;
    var flags = cs ? 'g' : 'gi';
    var pattern = isRegex ? q : escapeRegex(q);
    if (word) {
      if (isRegex) {
        pattern = '\\b(?:' + pattern + ')\\b';
      } else {
        var pre = isAsciiWord(q.charAt(0)) ? '\\b' : '';
        var post = isAsciiWord(q.charAt(q.length - 1)) ? '\\b' : '';
        pattern = pre + pattern + post;
      }
    }
    try {
      var re = new RegExp(pattern, flags);
      return {
        empty: false,
        error: null,
        query: q,
        source: pattern,
        flags: flags,
        regex: re,
        isRegex: isRegex,
        caseSensitive: cs,
        wholeWord: word
      };
    } catch (err) {
      return { empty: false, error: (err && err.message) || 'Invalid regex' };
    }
  }

  /** Find all non-empty matches of a compiled matcher inside a string. */
  function findInText(text, matcher) {
    var out = [];
    if (!text || !matcher || matcher.empty || matcher.error || !matcher.regex) return out;
    var re = matcher.regex;
    re.lastIndex = 0;
    var m, occ = 0;
    while ((m = re.exec(text)) !== null) {
      if (!m[0].length) {
        re.lastIndex++;
        if (re.lastIndex > text.length) break;
        continue;
      }
      out.push({ offset: m.index, length: m[0].length, text: m[0], occurrence: occ++ });
    }
    return out;
  }

  /** Expand JS regex replacement tokens ($&, $`, $', $$, $n, $<name>) against a match. */
  function expandRegexTemplate(rawText, matchObj, template) {
    var full = matchObj[0];
    var start = matchObj.index;
    var groups = matchObj.groups || null;
    return String(template).replace(/\$([$&`']|\d{1,2}|<[^>]+>)/g, function (token, key) {
      if (key === '$') return '$';
      if (key === '&') return full;
      if (key === '`') return rawText.slice(0, start);
      if (key === "'") return rawText.slice(start + full.length);
      if (key.charAt(0) === '<' && key.charAt(key.length - 1) === '>') {
        var name = key.slice(1, -1);
        if (!groups) return token;
        return groups[name] !== undefined ? groups[name] : '';
      }
      var num = parseInt(key, 10);
      if (num >= 1 && num < matchObj.length) return matchObj[num] !== undefined ? matchObj[num] : '';
      if (key.length === 2) {
        var single = parseInt(key.charAt(0), 10);
        if (single >= 1 && single < matchObj.length) {
          return (matchObj[single] !== undefined ? matchObj[single] : '') + key.charAt(1);
        }
      }
      return token;
    });
  }

  /** Compute the exact replacement string for a single match in rawText. */
  function expandReplacement(rawText, match, replacement, matcher) {
    var rep = replacement == null ? '' : String(replacement);
    if (!matcher || !matcher.isRegex) return rep;
    try {
      var sticky = new RegExp(matcher.source, (matcher.caseSensitive ? '' : 'i') + 'y');
      sticky.lastIndex = match.offset;
      var m = sticky.exec(rawText);
      if (m) return expandRegexTemplate(rawText, m, rep);
    } catch (_) {}
    try {
      var single = new RegExp(matcher.source, matcher.caseSensitive ? '' : 'i');
      var m2 = single.exec(rawText.slice(match.offset, match.offset + match.length));
      if (m2) return expandRegexTemplate(rawText.slice(match.offset, match.offset + match.length), m2, rep);
    } catch (_) {}
    return rep;
  }

  /** Replace all non-empty matches in rawText and return { text, count }. */
  function replaceAllInText(rawText, replacement, matcher) {
    if (!rawText || !matcher || matcher.empty || matcher.error || !matcher.regex) {
      return { text: rawText, count: 0 };
    }
    var rep = replacement == null ? '' : String(replacement);
    var re = new RegExp(matcher.source, matcher.flags);
    var out = '';
    var lastEnd = 0;
    var count = 0;
    var m;
    while ((m = re.exec(rawText)) !== null) {
      if (!m[0].length) {
        re.lastIndex++;
        if (re.lastIndex > rawText.length) break;
        continue;
      }
      out += rawText.slice(lastEnd, m.index);
      out += matcher.isRegex ? expandRegexTemplate(rawText, m, rep) : rep;
      lastEnd = m.index + m[0].length;
      count++;
    }
    if (!count) return { text: rawText, count: 0 };
    out += rawText.slice(lastEnd);
    return { text: out, count: count };
  }

  /** Binary search for the first match at or after { idx, offset }, wrapping to 0. */
  function pickInitialMatch(matches, anchor) {
    if (!matches || !matches.length) return -1;
    if (!anchor || anchor.idx == null) return 0;
    var targetIdx = anchor.idx;
    var targetOff = anchor.offset || 0;
    var lo = 0, hi = matches.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      var m = matches[mid];
      if (m.idx < targetIdx || (m.idx === targetIdx && m.offset < targetOff)) lo = mid + 1;
      else hi = mid;
    }
    return lo < matches.length ? lo : 0;
  }

  /** Locate hidden Markdown syntax spans (link/image URLs & inline $math$) for live alignment. */
  function hiddenMarkdownSpans(raw) {
    var spans = [];
    var m;
    var linkRe = /(!?)\[[^\]]*\]\(([^)\n]+)\)/g;
    while ((m = linkRe.exec(raw)) !== null) {
      var urlStart = m.index + m[0].indexOf('](') + 2;
      var urlEnd = m.index + m[0].length - 1;
      spans.push({ kind: m[1] ? 'img' : 'link', start: urlStart, end: urlEnd, value: m[2] });
    }
    var mathRe = /(?<![\\$])\$(?!\s)([^$\n]+?\S)\$(?!\$)/g;
    while ((m = mathRe.exec(raw)) !== null) {
      spans.push({ kind: 'math', start: m.index, end: m.index + m[0].length, value: m[1] });
    }
    return spans;
  }

  function findContainingSpan(spans, start, end) {
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (start >= sp.start && end <= sp.end) return sp;
    }
    return null;
  }

  /** Collect searchable text nodes inside a DOM subtree. */
  function collectTextMap(root, skipSelector) {
    var nodes = [], text = '';
    if (!root) return { text: text, nodes: nodes };
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue) continue;
      if (skipSelector) {
        var p = node.parentElement;
        if (p && p.closest(skipSelector)) continue;
      }
      var start = text.length;
      text += node.nodeValue;
      nodes.push({ node: node, start: start, end: text.length });
    }
    return { text: text, nodes: nodes };
  }

  /** Build a DOM Range from character offsets [start, end) inside a text map. */
  function rangeFromSpan(map, start, end) {
    if (!map || !map.nodes.length || end <= start) return null;
    var nodes = map.nodes;
    var lo = 0, hi = nodes.length - 1, si = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (nodes[mid].end <= start) lo = mid + 1;
      else if (nodes[mid].start > start) hi = mid - 1;
      else { si = mid; break; }
    }
    if (si < 0) return null;
    var ei = si;
    while (ei < nodes.length && nodes[ei].end < end) ei++;
    if (ei >= nodes.length) {
      ei = nodes.length - 1;
      end = nodes[ei].end;
    }
    try {
      var r = document.createRange();
      r.setStart(nodes[si].node, Math.max(0, start - nodes[si].start));
      r.setEnd(nodes[ei].node, Math.max(0, end - nodes[ei].start));
      return r;
    } catch (_) {
      return null;
    }
  }

  /** Compute the body start offset in a fenced code block's raw Markdown text. */
  function fencedBodyStart(rawSrc, block) {
    if (!block || block.indented) return 0;
    var nl = rawSrc.indexOf('\n');
    return nl >= 0 ? nl + 1 : rawSrc.length;
  }

  /** Resolve all matches inside one mounted block to DOM Ranges and/or fallback elements. */
  function resolveBlockMatches(el, block, rawSrc, blockMatches, mode, matcher) {
    var results = [];
    var extraRanges = [];
    if (!el || !block || !blockMatches || !blockMatches.length) {
      return { results: results, extraRanges: extraRanges };
    }

    // 1. Source mode: .mf-source text matches rawSrc (minus trailing \n) 1-to-1!
    if (mode === 'source') {
      var srcPre = el.querySelector('.mf-source');
      var srcMap = collectTextMap(srcPre, null);
      for (var s = 0; s < blockMatches.length; s++) {
        var sm = blockMatches[s];
        var sStart = Math.min(sm.offset, srcMap.text.length);
        var sEnd = Math.min(sm.offset + sm.length, srcMap.text.length);
        var sRange = sEnd > sStart ? rangeFromSpan(srcMap, sStart, sEnd) : null;
        results.push({ match: sm, range: sRange, element: sRange ? null : (srcPre || el) });
      }
      return { results: results, extraRanges: extraRanges };
    }

    var view = el.querySelector('.mf-view');

    // 2. Code blocks in live mode (supports both read view .mf-pre code & live .mf-code-mirror code)
    if (block.type === 'code') {
      var isMermaid = block.lang === 'mermaid';
      var codeEl = el.querySelector('.mf-code-mirror code') || (!isMermaid ? el.querySelector('.mf-pre code') : null);
      if (isMermaid && !el.querySelector('.mf-code-mirror code')) {
        var mmdEl = el.querySelector('.mf-mermaid') || view || el;
        for (var mm = 0; mm < blockMatches.length; mm++) {
          results.push({ match: blockMatches[mm], range: null, element: mmdEl });
        }
        return { results: results, extraRanges: extraRanges };
      }
      var codeMap = collectTextMap(codeEl, null);
      var codeVis = findInText(codeMap.text, matcher);
      var bodyStart = fencedBodyStart(rawSrc, block);
      var langBadge = el.querySelector('.mf-code-lang') || el.querySelector('.mf-code-wrap') || el;
      var bodyCursor = 0;
      for (var c = 0; c < blockMatches.length; c++) {
        var cm = blockMatches[c];
        if (!block.indented && cm.offset < bodyStart) {
          results.push({ match: cm, range: null, element: langBadge });
          continue;
        }
        var relStart = cm.offset - bodyStart;
        var relEnd = relStart + cm.length;
        var cRange = null;
        if (!block.indented && relStart >= 0 && relEnd <= codeMap.text.length &&
            codeMap.text.slice(relStart, relEnd) === cm.text) {
          cRange = rangeFromSpan(codeMap, relStart, relEnd);
        }
        if (!cRange && bodyCursor < codeVis.length) {
          var cv = codeVis[bodyCursor];
          cRange = rangeFromSpan(codeMap, cv.offset, cv.offset + cv.length);
        }
        bodyCursor++;
        results.push({ match: cm, range: cRange, element: cRange ? null : (codeEl || el) });
      }
      return { results: results, extraRanges: extraRanges };
    }

    // 3. Math blocks in live mode
    if (block.type === 'math') {
      var mathRaw = el.querySelector('.mf-math-raw');
      if (mathRaw) {
        var mrMap = collectTextMap(mathRaw, null);
        var mrVis = findInText(mrMap.text, matcher);
        for (var mr = 0; mr < blockMatches.length; mr++) {
          var mrv = mrVis[mr];
          var mrRange = mrv ? rangeFromSpan(mrMap, mrv.offset, mrv.offset + mrv.length) : null;
          results.push({ match: blockMatches[mr], range: mrRange, element: mrRange ? null : mathRaw });
        }
      } else {
        var mathEl = el.querySelector('.mf-math-block') || view || el;
        for (var mb = 0; mb < blockMatches.length; mb++) {
          results.push({ match: blockMatches[mb], range: null, element: mathEl });
        }
      }
      return { results: results, extraRanges: extraRanges };
    }

    // 4. Frontmatter blocks in live mode
    if (block.type === 'frontmatter') {
      var fmPre = el.querySelector('.mf-frontmatter pre') || el.querySelector('.mf-frontmatter-raw');
      var fmDetails = el.querySelector('.mf-frontmatter');
      var fmMap = collectTextMap(fmPre, null);
      var fmVis = findInText(fmMap.text, matcher);
      var fmOpen = !fmDetails || fmDetails.open;
      for (var fm = 0; fm < blockMatches.length; fm++) {
        var fmv = fmOpen ? fmVis[fm] : null;
        var fmRange = fmv ? rangeFromSpan(fmMap, fmv.offset, fmv.offset + fmv.length) : null;
        results.push({ match: blockMatches[fm], range: fmRange, element: fmRange ? null : (fmDetails || fmPre || el) });
      }
      return { results: results, extraRanges: extraRanges };
    }

    // 5. Rich prose / heading / list / quote / table / html blocks
    var map = collectTextMap(view, LIVE_SKIP);
    var visMatches = findInText(map.text, matcher);

    // Fast path: 1-to-1 match count between raw source and rendered text
    if (visMatches.length === blockMatches.length) {
      for (var k = 0; k < blockMatches.length; k++) {
        var vk = visMatches[k];
        var rk = rangeFromSpan(map, vk.offset, vk.offset + vk.length);
        results.push({ match: blockMatches[k], range: rk, element: rk ? null : (view || el) });
      }
      return { results: results, extraRanges: extraRanges };
    }

    // General path: distinguish hidden Markdown syntax (URLs, inline $math$) from visible text
    var hidden = hiddenMarkdownSpans(rawSrc);
    var usedVis = new Set();
    var visCursor = 0;
    var links = view ? Array.from(view.querySelectorAll('a.mf-link')) : [];
    var imgs = view ? Array.from(view.querySelectorAll('img.mf-img')) : [];
    var maths = view ? Array.from(view.querySelectorAll('.katex, .mf-math-inline')) : [];

    for (var i = 0; i < blockMatches.length; i++) {
      var m = blockMatches[i];
      var span = findContainingSpan(hidden, m.offset, m.offset + m.length);
      if (span) {
        var fb = null;
        if (span.kind === 'link') {
          fb = links.find(function (a) {
            var u = a.getAttribute('data-mf-url') || a.getAttribute('href') || '';
            return u.indexOf(span.value) >= 0 || span.value.indexOf(u) >= 0;
          }) || links[0];
        } else if (span.kind === 'img') {
          fb = imgs.find(function (im) {
            var src = im.getAttribute('src') || '';
            return src.indexOf(span.value) >= 0;
          }) || imgs[0];
        } else if (span.kind === 'math') {
          fb = maths.find(function (me) {
            var tex = me.getAttribute('data-mf-tex') || '';
            return tex === span.value || tex.indexOf(m.text) >= 0;
          }) || maths[0];
        }
        results.push({ match: m, range: null, element: fb || view || el });
        continue;
      }
      var chosen = null;
      if (visCursor < visMatches.length) {
        chosen = visMatches[visCursor];
        usedVis.add(visCursor);
        visCursor++;
      }
      var r = chosen ? rangeFromSpan(map, chosen.offset, chosen.offset + chosen.length) : null;
      results.push({ match: m, range: r, element: r ? null : (view || el) });
    }

    for (var u = 0; u < visMatches.length; u++) {
      if (!usedVis.has(u)) {
        var extra = rangeFromSpan(map, visMatches[u].offset, visMatches[u].offset + visMatches[u].length);
        if (extra) extraRanges.push(extra);
      }
    }
    return { results: results, extraRanges: extraRanges };
  }

  /* ====================================================================== *
   * FindReplace Controller
   * ====================================================================== */
  function FindReplace(host) {
    this.doc = host.doc;
    this.viewport = host.viewport;
    this.editor = host.editor;
    this.ui = host.ui || {};
    this.dom = this.ui.dom || {};
    this.matches = [];
    this.byBlock = new Map();
    this.matchPos = -1;
    this.caseSensitive = false;
    this.wholeWord = false;
    this.useRegex = false;
    this.matcher = { empty: true };
    this.done = true;
    this.composing = false;
    this.activeTarget = null;
    this._token = 0;
    this._debounceT = null;
    this._editRefindT = null;
    this._suppressEditRefind = false;
    this._search = null;
    this._activeEl = null;
    this._highlightCache = new WeakMap();
    this._supportsHighlight = !!(global.CSS && global.CSS.highlights && typeof global.Highlight === 'function');
  }

  FindReplace.prototype.bind = function () {
    var self = this;
    var d = this.dom;
    var bar = d.findbar;
    var inp = d.findInput;
    var rep = d.replaceInput;
    if (!bar || !inp) return;

    // Keep text input focus when clicking findbar action buttons (prev/next/options/replace)
    bar.addEventListener('mousedown', function (e) {
      if (e.target.closest('button')) e.preventDefault();
    });

    inp.addEventListener('compositionstart', function () {
      self.composing = true;
      clearTimeout(self._debounceT);
    });
    inp.addEventListener('compositionend', function () {
      self.composing = false;
      self.scheduleFind(0);
    });
    function flushPendingFind() {
      if (!self._debounceT) return false;
      clearTimeout(self._debounceT);
      self._debounceT = null;
      self.runFind(inp.value, { jump: true });
      return true;
    }
    function handleCommonKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); self.close(); return true; }
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        var k = (e.key || '').toLowerCase();
        if (k === 'c') { e.preventDefault(); self.toggleCase(); return true; }
        if (k === 'w') { e.preventDefault(); self.toggleWord(); return true; }
        if (k === 'r') { e.preventDefault(); self.toggleRegex(); return true; }
      }
      return false;
    }

    inp.addEventListener('input', function () {
      if (self.composing) return;
      self.scheduleFind(110);
    });
    inp.addEventListener('keydown', function (e) {
      if (e.isComposing || self.composing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (flushPendingFind()) return;
        if (e.shiftKey) self.findPrev();
        else self.findNext();
      } else if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && rep && self.isReplaceOpen()) {
        e.preventDefault();
        flushPendingFind();
        rep.focus();
        rep.select();
      } else {
        handleCommonKey(e);
      }
    });

    if (rep) {
      rep.addEventListener('compositionstart', function () { self.composing = true; });
      rep.addEventListener('compositionend', function () { self.composing = false; });
      rep.addEventListener('keydown', function (e) {
        if (e.isComposing || self.composing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) self.replaceAll();
          else self.replaceOne();
        } else if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          inp.focus();
          inp.select();
        } else {
          handleCommonKey(e);
        }
      });
    }
  };

  FindReplace.prototype.isOpen = function () {
    return !!(this.dom.findbar && !this.dom.findbar.classList.contains('hidden'));
  };

  FindReplace.prototype.isReplaceOpen = function () {
    return !!(this.dom.replaceRow && !this.dom.replaceRow.classList.contains('hidden'));
  };

  FindReplace.prototype.scheduleFind = function (delay) {
    var self = this;
    clearTimeout(this._debounceT);
    if (!this.dom.findInput) return;
    var q = this.dom.findInput.value;
    if (!delay) {
      this._debounceT = null;
      this.runFind(q, { jump: true });
      return;
    }
    this._debounceT = setTimeout(function () {
      self._debounceT = null;
      if (!self.composing) self.runFind(self.dom.findInput.value, { jump: true });
    }, delay);
  };

  FindReplace.prototype.onDocumentEdit = function () {
    this._token++;
    if (this._suppressEditRefind || !this.isOpen() || this.composing) return;
    var self = this;
    clearTimeout(this._editRefindT);
    this._editRefindT = setTimeout(function () {
      if (!self.isOpen() || !self.dom.findInput || self.composing) return;
      self.runFind(self.dom.findInput.value, { jump: false });
    }, 180);
  };

  FindReplace.prototype.onDocumentReset = function () {
    clearTimeout(this._debounceT);
    clearTimeout(this._editRefindT);
    this._debounceT = null;
    this._search = null;
    this._highlightCache = new WeakMap();
    this._token++;
    this.matches = [];
    this.byBlock = new Map();
    this.matchPos = -1;
    this.done = true;
    this.activeTarget = null;
    this.clearHighlights();
  };

  FindReplace.prototype.open = function (withReplace) {
    var d = this.dom, editor = this.editor;
    if (!d.findbar || !d.findInput) return;
    if (editor && editor.isEditing() && !editor.commit()) return;
    if (this.ui.prepareOpen) this.ui.prepareOpen();
    d.findbar.classList.remove('hidden');
    if (withReplace) this.setReplaceRowVisible(true);
    else this.syncReplaceToggle();

    // Seed search box from non-multiline editor selection when opening from the document
    var active = document.activeElement;
    var fromBar = active === d.findInput || active === d.replaceInput;
    if (!fromBar) {
      var sel = global.getSelection();
      if (sel && !sel.isCollapsed) {
        var selText = sel.toString();
        if (selText.trim() && selText.indexOf('\n') < 0 && selText.length <= 200) {
          d.findInput.value = selText;
        }
      }
    }

    if (this.ui.updateChrome) this.ui.updateChrome();
    if (withReplace && d.replaceInput && d.findInput.value) {
      d.replaceInput.focus();
      d.replaceInput.select();
    } else {
      d.findInput.focus();
      d.findInput.select();
    }
    if (d.findInput.value) this.runFind(d.findInput.value, { jump: true });
    else {
      this.matches = [];
      this.byBlock = new Map();
      this.matchPos = -1;
      this.clearHighlights();
      this.updateUI(true);
    }
  };

  FindReplace.prototype.setReplaceRowVisible = function (visible) {
    var d = this.dom;
    if (!d.replaceRow) return;
    d.replaceRow.classList.toggle('hidden', !visible);
    this.syncReplaceToggle();
  };

  FindReplace.prototype.syncReplaceToggle = function () {
    var d = this.dom;
    var expanded = this.isReplaceOpen();
    if (d.btnFindExpand) {
      d.btnFindExpand.classList.toggle('active', expanded);
      d.btnFindExpand.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      d.btnFindExpand.setAttribute('aria-pressed', expanded ? 'true' : 'false');
    }
    if (d.btnReplace) {
      var active = this.isOpen() && expanded;
      d.btnReplace.classList.toggle('active', active);
      d.btnReplace.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  };

  FindReplace.prototype.toggleReplaceRow = function () {
    var next = !this.isReplaceOpen();
    this.setReplaceRowVisible(next);
    if (next && this.dom.replaceInput) {
      this.dom.replaceInput.focus();
      this.dom.replaceInput.select();
    }
  };

  FindReplace.prototype.toggleCase = function () {
    this.caseSensitive = !this.caseSensitive;
    var btn = this.dom.btnFindCase;
    if (btn) {
      btn.classList.toggle('active', this.caseSensitive);
      btn.setAttribute('aria-pressed', this.caseSensitive ? 'true' : 'false');
    }
    if (this.dom.findInput && this.dom.findInput.value) this.runFind(this.dom.findInput.value, { jump: true });
  };

  FindReplace.prototype.toggleWord = function () {
    this.wholeWord = !this.wholeWord;
    var btn = this.dom.btnFindWord;
    if (btn) {
      btn.classList.toggle('active', this.wholeWord);
      btn.setAttribute('aria-pressed', this.wholeWord ? 'true' : 'false');
    }
    if (this.dom.findInput && this.dom.findInput.value) this.runFind(this.dom.findInput.value, { jump: true });
  };

  FindReplace.prototype.toggleRegex = function () {
    this.useRegex = !this.useRegex;
    var btn = this.dom.btnFindRegex;
    if (btn) {
      btn.classList.toggle('active', this.useRegex);
      btn.setAttribute('aria-pressed', this.useRegex ? 'true' : 'false');
    }
    if (this.dom.findInput && this.dom.findInput.value) this.runFind(this.dom.findInput.value, { jump: true });
  };

  FindReplace.prototype.close = function () {
    var d = this.dom;
    clearTimeout(this._debounceT);
    clearTimeout(this._editRefindT);
    this._debounceT = null;
    this._search = null;
    this._highlightCache = new WeakMap();
    this._token++;
    this.composing = false;
    if (d.findbar) {
      d.findbar.classList.add('hidden');
      d.findbar.classList.remove('no-results');
    }
    this.matches = [];
    this.byBlock = new Map();
    this.matchPos = -1;
    this.done = true;
    this.activeTarget = null;
    this.clearHighlights();
    this.syncReplaceToggle();
    if (this.ui.updateChrome) this.ui.updateChrome();

    if (this.editor) this.editor.focusActive();
  };

  FindReplace.prototype.updateUI = function (done) {
    var d = this.dom;
    var q = d.findInput ? d.findInput.value : '';
    var count = this.matches.length;
    var invalid = !!(this.matcher && this.matcher.error);
    this.done = done;

    if (d.findCount && invalid) {
      d.findCount.textContent = '正则无效';
    } else if (d.findCount) {
      d.findCount.textContent = count
        ? ((this.matchPos >= 0 ? this.matchPos + 1 : 0) + ' / ' + count + (done ? '' : '…'))
        : (q ? (done ? '无结果' : '查找中…') : '0 / 0');
    }
    if (d.findbar) d.findbar.classList.toggle('no-results', invalid || (!!q && done && !count));

    var noNav = !count || invalid;
    if (d.findPrev) d.findPrev.disabled = noNav;
    if (d.findNext) d.findNext.disabled = noNav;
    if (d.btnReplaceOne) d.btnReplaceOne.disabled = noNav;
    if (d.btnReplaceAll) d.btnReplaceAll.disabled = noNav;
  };

  FindReplace.prototype.runFind = function (q, opts) {
    opts = opts || {};
    var self = this;
    var doc = this.doc, viewport = this.viewport;
    var token = ++this._token;
    clearTimeout(this._debounceT);
    clearTimeout(this._editRefindT);
    this._debounceT = null;

    var query = q == null ? '' : String(q);
    var options = {
      caseSensitive: this.caseSensitive,
      wholeWord: this.wholeWord,
      regex: this.useRegex
    };
    var matcher = compileMatcher(query, options);
    var size = doc.blockCount(), epoch = doc.getPartitionEpoch();
    var docId = doc.getDocId(), revision = doc.getRevision();
    var jump = opts.jump !== false;
    var anchor = opts.anchor || null;
    if (!anchor && jump && viewport && size) {
      anchor = { idx: viewport.getVisibleRange().first, offset: 0 };
    }
    this._search = { docId: docId, revision: revision, epoch: epoch, query: query,
      options: options, matcher: matcher, anchor: anchor };
    this.matcher = matcher;
    this.matches = [];
    this.byBlock = new Map();
    this.matchPos = -1;
    this.activeTarget = null;

    if (matcher.empty || matcher.error) {
      this.clearHighlights();
      this.updateUI(true);
      return;
    }

    var matches = this.matches;
    var byBlock = this.byBlock;

    function isCurrent() {
      return token === self._token && isSameDocument(doc, docId, epoch) && doc.getRevision() === revision;
    }

    function scanRange(start, end) {
      for (var i = start; i < end; i++) {
        var b = doc.getBlock(i);
        if (!b || b.type === 'blank' || b.empty) continue;
        var rawSrc = doc.getBlockText(b);
        var found = findInText(rawSrc, matcher);
        if (!found.length) continue;
        var snapshot = Object.freeze({ block: b, raw: rawSrc });
        var list = [];
        for (var j = 0; j < found.length; j++) {
          var item = {
            idx: i,
            blockId: b.id,
            offset: found[j].offset,
            length: found[j].length,
            text: found[j].text,
            occurrence: found[j].occurrence,
            snapshot: snapshot
          };
          matches.push(item);
          list.push(item);
        }
        byBlock.set(i, list);
      }
    }

    function finish() {
      if (!isCurrent()) return;
      if (matches.length) {
        var resolvedAnchor = anchor;
        if (resolvedAnchor && resolvedAnchor.blockId != null) {
          var bIdx = doc.indexOfId(resolvedAnchor.blockId);
          var offset = resolvedAnchor.offset || 0;
          resolvedAnchor = bIdx >= 0 ? { idx: bIdx, offset: offset } : { idx: 0, offset: 0 };
        }
        self.matchPos = pickInitialMatch(matches, resolvedAnchor);
      } else {
        self.matchPos = -1;
      }
      self.updateUI(true);
      if (jump && self.matchPos >= 0) {
        self.gotoMatch();
      } else {
        self.paintHighlights();
      }
    }

    if (opts.sync || size <= SYNC_BLOCK_LIMIT) {
      scanRange(0, size);
      finish();
      return;
    }

    this.updateUI(false);
    var idx = 0;
    function step() {
      if (!isCurrent() || (self.dom.findInput && self.dom.findInput.value !== query)) return;
      var end = Math.min(size, idx + CHUNK_BLOCKS);
      scanRange(idx, end);
      idx = end;
      if (idx < size) {
        self.updateUI(false);
        self.paintHighlights();
        setTimeout(step, 0);
      } else {
        finish();
      }
    }
    step();
  };

  FindReplace.prototype.findNext = function () {
    if (!this.matches.length) return;
    this.matchPos = (this.matchPos + 1) % this.matches.length;
    this.gotoMatch();
  };

  FindReplace.prototype.findPrev = function () {
    if (!this.matches.length) return;
    this.matchPos = (this.matchPos - 1 + this.matches.length) % this.matches.length;
    this.gotoMatch();
  };

  FindReplace.prototype.gotoMatch = function () {
    var doc = this.doc, viewport = this.viewport, editor = this.editor;
    var match = this.matches[this.matchPos];
    if (!match) return;
    var idx = match.idx;

    // Commit edits in another block without letting reportEdit overwrite our navigation
    if (editor && editor.isEditing() && editor.getEditingIndex() !== idx) {
      this._suppressEditRefind = true;
      try { editor.commit(); } finally { this._suppressEditRefind = false; }
      if (match.blockId != null) {
        var mapped = doc.indexOfId(match.blockId);
        if (mapped >= 0) idx = match.idx = mapped;
      }
    }
    if (editor) editor.setLastIndex(idx);

    this.updateUI(this.done);

    // 1. Convergent scroll to mount & measure target block reliably
    if (!viewport) return;
    var el = viewport.scrollToIndex(idx, 'center');

    // 2. Auto-expand collapsed frontmatter <details> if active match lives inside it
    var block = doc.getBlock(idx);
    if (el && block && block.type === 'frontmatter' && (!this.ui.getMode || this.ui.getMode() !== 'source')) {
      var details = el.querySelector('details.mf-frontmatter');
      if (details && !details.open) {
        details.open = true;
        viewport.invalidate(idx);
        viewport.scrollToIndex(idx, 'center');
      }
    }

    // 3. Paint all visible matches + active match (zero selection / focus disruption)
    this.paintHighlights();

    // 4. Fine-tune scroll directly to the exact match line inside tall/wide blocks
    if (this.activeTarget) {
      this.scrollTargetIntoView(this.activeTarget);
    }
  };

  FindReplace.prototype.scrollTargetIntoView = function (target) {
    var viewport = this.viewport;
    var scroller = viewport && viewport.getScroller();
    if (!scroller || !target) return;
    var rect = null;
    if (target.range) {
      var rects = target.range.getClientRects();
      rect = rects.length ? rects[0] : target.range.getBoundingClientRect();
    } else if (target.element && target.element.getBoundingClientRect) {
      rect = target.element.getBoundingClientRect();
    }
    if (!rect || (!rect.width && !rect.height)) return;

    var sRect = scroller.getBoundingClientRect();
    var targetY = sRect.top + sRect.height * 0.42;
    var matchCenterY = rect.top + rect.height / 2;
    var deltaY = matchCenterY - targetY;

    // Scroll vertically whenever match is outside comfortable central zone or obstructed by findbar
    var topSafe = sRect.top + 88;
    var bottomSafe = sRect.bottom - 72;
    if (rect.top < topSafe || rect.bottom > bottomSafe || Math.abs(deltaY) > sRect.height * 0.28) {
      var before = viewport.getScrollTop ? viewport.getScrollTop() : scroller.scrollTop;
      if (Math.abs(Math.max(0, before + deltaY) - before) > 1 &&
          (viewport.scrollBy ? viewport.scrollBy(deltaY) : (scroller.scrollTop += deltaY) !== before)) {
        viewport.render(true, true);
        this.paintHighlights();
      }
    }

    // Scroll horizontally inside wide code blocks / tables if needed
    var node = target.range
      ? (target.range.startContainer.nodeType === 1 ? target.range.startContainer : target.range.startContainer.parentElement)
      : target.element;
    var hWrap = node && node.closest ? node.closest('.mf-pre, .mf-table-wrap') : null;
    if (hWrap && hWrap.scrollWidth > hWrap.clientWidth) {
      var wRect = hWrap.getBoundingClientRect();
      if (rect.left < wRect.left + 16 || rect.right > wRect.right - 16) {
        var deltaX = (rect.left + rect.width / 2) - (wRect.left + wRect.width / 2);
        hWrap.scrollLeft = Math.max(0, hWrap.scrollLeft + deltaX);
      }
    }
  };

  FindReplace.prototype.clearHighlights = function () {
    if (this._supportsHighlight) {
      try {
        global.CSS.highlights.delete('mf-find-match');
        global.CSS.highlights.delete('mf-find-active');
      } catch (_) {}
    }
    if (this._activeEl) {
      this._activeEl.classList.remove('mf-find-el-active');
      this._activeEl = null;
    }
  };

  FindReplace.prototype.paintHighlights = function () {
    if (!this.viewport || !this.isOpen() || !this.matches.length || !this.matcher || this.matcher.empty || this.matcher.error) {
      this.clearHighlights();
      this.activeTarget = null;
      return;
    }
    var doc = this.doc, viewport = this.viewport, editor = this.editor;
    var activeMatch = this.matchPos >= 0 ? this.matches[this.matchPos] : null;
    var passiveRanges = [];
    var activeRange = null;
    var activeEl = null;
    var activeTarget = null;

    var self = this;
    var editingIdx = editor ? editor.getEditingIndex() : -1;
    var cacheToken = this._token, cacheRev = doc.getRevision(), cacheMode = this.ui.getMode ? this.ui.getMode() : 'live';
    viewport.forEachMounted(function (el, idx) {
      var blockMatches = self.byBlock.get(idx);
      if (!blockMatches || !blockMatches.length) return;
      var block = doc.getBlock(idx);
      if (!block) return;
      var rawSrc = doc.getBlockText(block);
      var resolved = null;
      var canCache = idx !== editingIdx;
      if (canCache) {
        var cached = self._highlightCache.get(el);
        if (cached && cached.token === cacheToken && cached.rev === cacheRev && cached.mode === cacheMode &&
            cached.blockId === block.id && cached.rawSrc === rawSrc && cached.count === blockMatches.length) {
          resolved = cached.resolved;
        }
      }
      if (!resolved) {
        resolved = resolveBlockMatches(el, block, rawSrc, blockMatches, cacheMode, self.matcher);
        if (canCache) {
          self._highlightCache.set(el, {
            token: cacheToken, rev: cacheRev, mode: cacheMode,
            blockId: block.id, rawSrc: rawSrc, count: blockMatches.length, resolved: resolved
          });
        }
      }
      for (var i = 0; i < resolved.results.length; i++) {
        var r = resolved.results[i];
        var isActive = activeMatch && r.match === activeMatch;
        if (isActive) {
          activeTarget = { idx: idx, match: r.match, range: r.range, element: r.element };
          if (r.range) activeRange = r.range;
          else activeEl = r.element || el;
        } else if (r.range) {
          passiveRanges.push(r.range);
        }
      }
      for (var j = 0; j < resolved.extraRanges.length; j++) {
        passiveRanges.push(resolved.extraRanges[j]);
      }
    });

    this.activeTarget = activeTarget;

    if (this._activeEl && this._activeEl !== activeEl) {
      this._activeEl.classList.remove('mf-find-el-active');
      this._activeEl = null;
    }
    if (activeEl) {
      activeEl.classList.add('mf-find-el-active');
      this._activeEl = activeEl;
    }

    if (this._supportsHighlight) {
      try {
        if (passiveRanges.length) {
          global.CSS.highlights.set('mf-find-match', new global.Highlight(...passiveRanges));
        } else {
          global.CSS.highlights.delete('mf-find-match');
        }
        if (activeRange) {
          global.CSS.highlights.set('mf-find-active', new global.Highlight(activeRange));
        } else {
          global.CSS.highlights.delete('mf-find-active');
        }
      } catch (_) {}
    } else if (activeTarget && !activeEl && activeTarget.range) {
      var fallbackNode = activeTarget.range.startContainer;
      var fallbackHost = fallbackNode && (fallbackNode.nodeType === 1 ? fallbackNode : fallbackNode.parentElement);
      if (fallbackHost) {
        fallbackHost.classList.add('mf-find-el-active');
        this._activeEl = fallbackHost;
      }
    }
  };

  FindReplace.prototype.replaceOne = function () {
    var doc = this.doc, d = this.dom, editor = this.editor;
    if (this.composing || !d.findInput) return false;
    var docId = doc.getDocId(), epoch = doc.getPartitionEpoch();
    if (editor && editor.isEditing()) {
      this._suppressEditRefind = true;
      var okCommit;
      try { okCommit = editor.commit(); } finally { this._suppressEditRefind = false; }
      if (!okCommit) return false;
    }

    var q = d.findInput.value;
    var search = this._search;
    if (!isSameDocument(doc, docId, epoch) ||
        (search && !isSameDocument(doc, search.docId, search.epoch))) {
      this.runFind(q, { jump: false, sync: true });
      return false;
    }
    var sameQuery = search && search.query === q && search.options.caseSensitive === this.caseSensitive &&
      search.options.wholeWord === this.wholeWord && search.options.regex === this.useRegex &&
      search.matcher === this.matcher;
    var selected = sameQuery ? this.matches[this.matchPos] : null;
    var refresh = !sameQuery || search.revision !== doc.getRevision() || this._debounceT || !this.done;
    var refreshAnchor = sameQuery ? search.anchor : null;
    var mappedOffset = -1;
    if (selected) {
      var selectedIdx = matchBlockIndex(doc, selected);
      var currentBlock = doc.getBlock(selectedIdx);
      var snapshot = selected.snapshot;
      if (currentBlock && snapshot && snapshot.block.id === selected.blockId) {
        refreshAnchor = { blockId: selected.blockId, offset: 0 };
        var start = selected.offset, end = start + selected.length;
        if (start >= 0 && selected.length > 0 && snapshot.raw.slice(start, end) === selected.text) {
          var currentRaw = doc.getBlockText(currentBlock);
          refreshAnchor.offset = start;
          if (currentRaw === snapshot.raw) {
            mappedOffset = start;
          } else {
            var oldLength = snapshot.raw.length, newLength = currentRaw.length;
            var commonLength = Math.min(oldLength, newLength);
            var prefix = 0, suffix = 0;
            while (prefix < commonLength && snapshot.raw[prefix] === currentRaw[prefix]) prefix++;
            while (suffix < commonLength &&
                snapshot.raw[oldLength - 1 - suffix] === currentRaw[newLength - 1 - suffix]) suffix++;
            // Repeated text can let the same edit slide through overlapping prefix and suffix.
            // Preserve ranges that stay outside the edit at either extreme of that overlap.
            var earliestStart = Math.min(prefix, commonLength - suffix);
            var latestEnd = Math.max(oldLength - suffix, prefix + oldLength - commonLength);
            if (end <= earliestStart) mappedOffset = start;
            else if (start >= latestEnd) mappedOffset = start + newLength - oldLength;
          }
          if (mappedOffset >= 0) refreshAnchor.offset = mappedOffset;
          refresh = refresh || snapshot.block !== currentBlock || currentRaw !== snapshot.raw;
        }
      }
      refresh = refresh || mappedOffset < 0;
    }

    if (refresh) {
      this.runFind(q, { jump: false, sync: true, anchor: refreshAnchor });
    }
    var match = this.matches[this.matchPos];
    if (!match) return false;
    if (selected && (match.blockId !== selected.blockId || match.offset !== mappedOffset ||
        match.length !== selected.length || match.text !== selected.text)) return false;

    var idx = matchBlockIndex(doc, match);
    if (idx < 0) {
      this.runFind(q, { jump: false, sync: true });
      return false;
    }

    var b = doc.getBlock(idx);
    var oldRaw = doc.getBlockText(b);
    var matcher = this.matcher;
    var exact = new RegExp(matcher.source, (matcher.caseSensitive ? '' : 'i') + 'y');
    exact.lastIndex = match.offset;
    var found = exact.exec(oldRaw);
    if (!found || found.index !== match.offset || !match.length ||
        found[0].length !== match.length || found[0] !== match.text) {
      this.runFind(q, { jump: false, sync: true, anchor: { blockId: b.id, offset: 0 } });
      return false;
    }
    var rep = d.replaceInput ? (d.replaceInput.value || '') : '';
    var replacement = matcher.isRegex ? expandRegexTemplate(oldRaw, found, rep) : rep;
    var newRaw = oldRaw.slice(0, match.offset) + replacement + oldRaw.slice(match.offset + match.length);

    this._suppressEditRefind = true;
    try {
      doc.applyEdit(idx, newRaw);
    } finally {
      this._suppressEditRefind = false;
    }

    // Relexing can split the replacement across blocks. Advance past the inserted text.
    var offset = match.offset + replacement.length;
    idx = matchBlockIndex(doc, match);
    while (idx >= 0 && idx + 1 < doc.blockCount()) {
      var length = doc.getBlockCharLen(doc.getBlock(idx));
      if (offset < length) break;
      offset -= length;
      idx++;
    }
    var anchor = idx >= 0 ? { blockId: doc.getBlock(idx).id, offset: offset } : null;
    this.runFind(q, { jump: true, anchor: anchor });
    return true;
  };

  FindReplace.prototype.replaceAll = function () {
    var doc = this.doc, d = this.dom, editor = this.editor;
    var q = d.findInput && d.findInput.value;
    if (!q) return 0;

    var matcher = compileMatcher(q, {
      caseSensitive: this.caseSensitive,
      wholeWord: this.wholeWord,
      regex: this.useRegex
    });
    this.matcher = matcher;
    if (matcher.error) {
      this.updateUI(true);
      if (this.ui.toast) this.ui.toast('正则表达式无效：' + matcher.error, 'error');
      return 0;
    }
    if (matcher.empty) return 0;

    if (editor && editor.isEditing()) {
      this._suppressEditRefind = true;
      var okCommit;
      try { okCommit = editor.commit(); } finally { this._suppressEditRefind = false; }
      if (!okCommit) return 0;
    }

    var rep = d.replaceInput ? (d.replaceInput.value || '') : '';
    var totalReplaced = 0;
    this._suppressEditRefind = true;
    try {
      totalReplaced = doc.applyBatchReplace(function (raw) {
        return replaceAllInText(raw, rep, matcher);
      });
    } finally {
      this._suppressEditRefind = false;
    }

    if (!totalReplaced) {
      if (this.ui.toast) this.ui.toast('未找到可替换的内容');
      return 0;
    }

    this.runFind(q, { jump: false });
    if (this.ui.toast) this.ui.toast('已全部替换 ' + totalReplaced + ' 处');
    return totalReplaced;
  };

  // Expose pure helpers for unit testing
  FindReplace.compileMatcher = compileMatcher;
  FindReplace.findInText = findInText;
  FindReplace.expandReplacement = expandReplacement;
  FindReplace.replaceAllInText = replaceAllInText;
  FindReplace.pickInitialMatch = pickInitialMatch;
  FindReplace.hiddenMarkdownSpans = hiddenMarkdownSpans;

  MF.FindReplace = FindReplace;
})(typeof window !== 'undefined' ? window : globalThis);
