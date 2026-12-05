/*
 * 單字解析器：把一整段「英文＋中文」的文字切成一張張單字卡。
 *
 * 支援的寫法（可以混用）：
 *   apple 蘋果                    一行一個
 *   apple 蘋果 banana 香蕉        同一行連續打
 *   1. apple (n.) 蘋果            編號、詞性
 *   apple [ˈæpl] n. 蘋果          KK 音標會自動略過
 *   蘋果 apple                    中文在前也可以
 *   apple / banana / 蘋果 / 香蕉  先列英文再列中文（例如從課本拍照複製）
 *   例: I eat an apple. 我吃蘋果。 「例:」開頭的行 = 上一個字的例句
 */
(function (root) {
  'use strict';

  // 常見詞性縮寫。BARE 是「不加括號也會被當成詞性」的清單，避開 art.、int. 這類容易和句子結尾混淆的字。
  var POS_ALL = 'n|v|vt|vi|adj|adv|prep|conj|pron|interj|int|art|aux|num|det|phr|abbr|pl|modal';
  var POS_BARE = 'n|v|vt|vi|adj|adv|prep|conj|pron|interj|aux|phr|abbr|modal';
  var J = '\\s*[/,&]\\s*';
  var P_OPT = '(?:' + POS_ALL + ')\\.?';
  var P_DOT = '(?:' + POS_BARE + ')\\.';

  var RE_POS_ONLY = new RegExp('^[\\(\\[]?\\s*(' + P_OPT + '(?:' + J + P_OPT + ')*)\\s*[\\)\\]]?$', 'i');
  var RE_POS_TAIL = new RegExp(
    '(?:^|\\s)(?:[\\(\\[]\\s*(' + P_OPT + '(?:' + J + P_OPT + ')*)\\s*[\\)\\]]|(' + P_DOT + '(?:' + J + P_DOT + ')*))\\s*$', 'i');
  var RE_POS_HEAD = new RegExp(
    '^(?:[\\(\\[]\\s*(' + P_OPT + '(?:' + J + P_OPT + ')*)\\s*[\\)\\]]|(' + P_DOT + '(?:' + J + P_DOT + ')*))\\s+', 'i');

  var RE_EXAMPLE = /^\s*(?:例句?\s*[:：]|例句\s|(?:ex|eg|e\.g\.|example|sentence)\s*[:：.．])\s*/i;
  var RE_NUMBERING = /^\s*(?:[-*•·●○◆◇▪■□]\s*|\(?\d{1,3}\s*[.)、:：]\s*|（\d{1,3}）\s*|\d{1,3}\s+(?=\D))/;

  var OPENERS = '([{（【「『《〈';
  var CLOSERS = ')]}）】」』》〉';

  function normalize(s) {
    return String(s || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\uFF21-\uFF3A\uFF41-\uFF5A\uFF10-\uFF19]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
      })
      .replace(/[\u2018\u2019\u02BC\u0060\u00B4]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u00A0\u3000\t]/g, ' ');
  }

  function charType(ch) {
    var c = ch.codePointAt(0);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
        (c >= 0xC0 && c <= 0x24F && c !== 0xD7 && c !== 0xF7)) return 'en';
    if ((c >= 0x3400 && c <= 0x4DBF) || (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0xF900 && c <= 0xFAFF) ||
        (c >= 0x20000 && c <= 0x2FA1F) || (c >= 0x3105 && c <= 0x312F) || c === 0x3007 ||
        (c >= 0xFF21 && c <= 0xFF3A)) return 'zh'; // 全形大寫 = 黏在中文裡的字母（見 glueLetters）
    return null; // 空白、數字、標點：跟著前後的字
  }

  function toFull(s) {
    return s.replace(/[A-Z]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0xFEE0); });
  }
  function fromFull(s) {
    return s.replace(/[Ａ-Ｚ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
  }
  // 中文詞裡的大寫字母（T恤、卡拉OK）先轉成全形，讓它們跟著中文那一段
  function glueLetters(line) {
    return line
      .replace(/([A-Za-z]\s+)([A-Z])(?=[一-鿿])/g, function (m, a, b) { return a + toFull(b); })
      .replace(/([一-鿿])([A-Z]{1,3})(?=\s*$|\s+[A-Za-z]|[一-鿿，。；、])/g,
        function (m, a, b) { return a + toFull(b); });
  }

  function hasCJK(s) { return /[\u3400-\u9FFF\uF900-\uFAFF]/.test(s); }

  // 去掉 KK 音標 [ˈæpl]、/ˈæpl/，但保留 [n.] 這種詞性標記
  function stripPhonetics(line) {
    return line
      .replace(/\[([^\]\n]*)\]/g, function (m, inner) {
        if (hasCJK(inner) || RE_POS_ONLY.test(inner.trim())) return m;
        return ' ';
      })
      .replace(/\/([^\/\s][^\/\n]{0,40})\//g, function (m, inner) {
        // 只拿掉含有非 ASCII 音標符號的 /.../，避免吃掉 a/an/the
        if (!hasCJK(inner) && /[^\x00-\x7F]/.test(inner)) return ' ';
        return m;
      });
  }

  // 未配對的左括號要跟著下一段文字走，例如「蘋果 (fruit)」裡的 "("
  function lastOpenerIndex(s) {
    for (var i = s.length - 1; i >= 0; i--) {
      if (CLOSERS.indexOf(s[i]) >= 0) return -1;
      if (OPENERS.indexOf(s[i]) >= 0) return i;
    }
    return -1;
  }

  function segmentLine(line) {
    var segs = [];
    var cur = null;
    var pending = '';
    for (var ch of line) {
      var t = charType(ch);
      if (!t) { pending += ch; continue; }
      if (cur && cur.type === t) {
        cur.text += pending + ch;
      } else {
        var carry = '';
        var k = lastOpenerIndex(pending);
        if (k >= 0) { carry = pending.slice(k); pending = pending.slice(0, k); }
        if (cur) cur.text += pending;
        cur = { type: t, text: carry + ch };
        segs.push(cur);
      }
      pending = '';
    }
    if (cur) cur.text += pending;
    return segs;
  }

  var EDGE_EN_HEAD = /^[\s,;:=|>•·\-–—~、，；：。.!?！？]+/;
  var EDGE_EN_TAIL = /[\s,;:=|>•·\-–—~、，；：]+$/;
  var EDGE_ZH_HEAD = /^[\s,;:=|>•·\-–—~、，；：。.]+/;
  var EDGE_ZH_TAIL = /[\s,;:=|>•·\-–—~、，；：。.]+$/;

  function balanceParens(s) {
    // 拿掉頭尾落單的括號，例如 "apple)"、"(蘋果"
    var opens = (s.match(/[(（]/g) || []).length;
    var closes = (s.match(/[)）]/g) || []).length;
    if (closes > opens) s = s.replace(/[)）]\s*$/, '');
    else if (opens > closes) s = s.replace(/^\s*[(（]/, '');
    return s.trim();
  }

  function cleanEn(s) {
    s = s.replace(/\s+/g, ' ').replace(EDGE_EN_HEAD, '').replace(EDGE_EN_TAIL, '');
    return balanceParens(s);
  }
  function cleanZh(s) {
    s = fromFull(s).replace(/\s+/g, ' ').replace(EDGE_ZH_HEAD, '').replace(EDGE_ZH_TAIL, '');
    return balanceParens(s);
  }

  function normPos(p) {
    return p.replace(/\s+/g, '').split(/[\/,&]/).map(function (x) {
      x = x.replace(/\.$/, '').toLowerCase();
      return x ? x + '.' : '';
    }).filter(Boolean).join('/');
  }

  function extractPos(text) {
    var pos = '';
    var m = text.match(RE_POS_TAIL);
    if (m && m.index > 0) {
      pos = normPos(m[1] || m[2]);
      text = text.slice(0, m.index).trim();
    }
    m = text.match(RE_POS_HEAD);
    if (m && m[0].length < text.length) {
      pos = pos || normPos(m[1] || m[2]);
      text = text.slice(m[0].length).trim();
    }
    return { text: text, pos: pos };
  }

  function isSentence(t) {
    var words = t.split(/\s+/).length;
    return (words >= 3 && /[.!?]["']?$/.test(t)) || words >= 6;
  }

  function startsWithOpener(t) { return OPENERS.indexOf(t.charAt(0)) >= 0; }

  function tokenize(text) {
    var segs = [];
    normalize(text).split('\n').forEach(function (raw, li) {
      var line = stripPhonetics(raw);
      var ex = line.match(RE_EXAMPLE);
      if (ex) {
        var exText = line.slice(ex[0].length).replace(/\s+/g, ' ').trim();
        if (exText) segs.push({ type: 'ex', text: exText, line: li });
        return;
      }
      line = glueLetters(line.replace(RE_NUMBERING, ''));
      if (!line.trim()) return;

      var out = [];
      var pendingPos = '';
      var raws = segmentLine(line);
      raws.forEach(function (s, idx) {
        var t = s.type === 'zh' ? cleanZh(s.text) : cleanEn(s.text);
        if (!t) return;
        var pos = '';
        if (s.type === 'en') {
          var only = t.match(RE_POS_ONLY);
          if (only) {
            // 詞性後面還有字 → 屬於下一段（fly v. 飛 n. 蒼蠅）；在行尾 → 屬於上一段（apple 蘋果 (n.)）
            var p = normPos(only[1]);
            if (idx < raws.length - 1 || !out.length) pendingPos = p;
            else out[out.length - 1].pos = out[out.length - 1].pos || p;
            return;
          }
          var r = extractPos(t);
          t = r.text;
          pos = r.pos;
          if (!t) return;
        }
        var seg = { type: s.type, text: t, pos: pos || pendingPos, line: li };
        pendingPos = '';
        out.push(seg);
      });
      Array.prototype.push.apply(segs, out);
    });
    return segs;
  }

  function pair(segs) {
    var cards = [];
    var docFirst = 'en';
    for (var i = 0; i < segs.length; i++) {
      if (segs[i].type === 'en' || segs[i].type === 'zh') { docFirst = segs[i].type; break; }
    }

    function make(en, zh) {
      var card = {
        en: en ? en.text : '',
        zh: zh ? zh.text : '',
        pos: (en && en.pos) || (zh && zh.pos) || '',
        ex: ''
      };
      card._line = (en || zh).line;
      cards.push(card);
    }
    function lastCard() { return cards[cards.length - 1]; }
    function addPos(card, p) {
      if (p && card.pos.split('/').indexOf(p) < 0) card.pos = card.pos ? card.pos + '/' + p : p;
    }
    function single(s) {
      var last = lastCard();
      if (s.type === 'en') {
        if (last && !last.ex && isSentence(s.text)) last.ex = s.text;
        else make(s, null);
      } else if (last && last.zh && last._line === s.line) {
        // 同一行多出來的中文：fly v. 飛 n. 蒼蠅 → 飛；蒼蠅
        last.zh += '；' + s.text;
        addPos(last, s.pos);
      } else if (last && last.zh && startsWithOpener(s.text)) {
        // 「蘋果\n（水果）」這種補充說明，接到上一張卡的中文
        last.zh += s.text;
      } else {
        make(null, s);
      }
    }

    // 把一串片段分成同語言的 run，再把「A run」和緊接的「B run」逐個配對
    function pairRuns(list, A) {
      var B = A === 'en' ? 'zh' : 'en';
      var runs = [];
      list.forEach(function (s) {
        var last = runs[runs.length - 1];
        if (last && last.type === s.type) last.items.push(s);
        else runs.push({ type: s.type, items: [s] });
      });
      for (var r = 0; r < runs.length; r++) {
        var run = runs[r];
        var next = runs[r + 1];
        if (run.type === A && next && next.type === B) {
          var a = run.items, b = next.items;
          var extra = a.length - b.length;
          if (extra > 0) { a.slice(0, extra).forEach(single); a = a.slice(extra); }
          var n = Math.min(a.length, b.length);
          for (var k = 0; k < n; k++) {
            if (A === 'en') make(a[k], b[k]); else make(b[k], a[k]);
          }
          b.slice(n).forEach(single);
          r++;
        } else {
          run.items.forEach(single);
        }
      }
    }

    // 同一行同時有英文和中文 → 在行內配對。
    // 整行只有一種語言 → 先累積，連續幾行一起配對（處理「先列英文、再列中文」）。
    var buffer = [];
    function flush() {
      if (buffer.length) pairRuns(buffer, docFirst);
      buffer = [];
    }
    var lines = [];
    segs.forEach(function (s) {
      var g = lines[lines.length - 1];
      if (g && g.line === s.line && s.type !== 'ex' && g.items[0].type !== 'ex') g.items.push(s);
      else lines.push({ line: s.line, items: [s] });
    });
    lines.forEach(function (g) {
      var first = g.items[0];
      if (first.type === 'ex') {
        flush();
        var lc = lastCard();
        if (lc) lc.ex = lc.ex ? lc.ex + ' ' + first.text : first.text;
        return;
      }
      var mixed = g.items.some(function (s) { return s.type !== first.type; });
      if (mixed) { flush(); pairRuns(g.items, first.type); }
      else Array.prototype.push.apply(buffer, g.items);
    });
    flush();

    cards.forEach(function (c) { delete c._line; });
    return cards;
  }

  /**
   * 解析文字。existing：已存在的英文單字（用來標記重複）。
   * 回傳 [{en, zh, pos, ex, problem}]，problem 為 '' 表示可以加入。
   */
  function parse(text, existing) {
    var cards = pair(tokenize(text));
    var seen = {};
    (existing || []).forEach(function (w) { seen[String(w).toLowerCase()] = 'old'; });
    cards.forEach(function (c) {
      var key = c.en.toLowerCase();
      if (!c.en) c.problem = '缺英文';
      else if (!c.zh) c.problem = '缺中文';
      else if (seen[key] === 'old') c.problem = '已經有了';
      else if (seen[key]) c.problem = '重複';
      else c.problem = '';
      if (c.en) seen[key] = seen[key] || 'new';
    });
    return cards;
  }

  var api = { parse: parse, tokenize: tokenize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WordParser = api;
})(this);
