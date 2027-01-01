/* 單字卡主程式：畫面、複習流程 */
(function () {
  'use strict';

  var S = window.Store;
  var P = window.WordParser;
  var V = window.Speech;
  var VERSION = '1.2.0';
  var main = document.getElementById('main');

  // ---------- 小工具 ----------
  function $(sel, el) { return (el || document).querySelector(sel); }
  function $$(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function readJSON(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  var WEEK = '日一二三四五六';
  function fmtDate(ts) { var d = new Date(ts); return (d.getMonth() + 1) + '/' + d.getDate(); }
  function fmtDateTime(ts) {
    var d = new Date(ts);
    return fmtDate(ts) + '（' + WEEK[d.getDay()] + '）' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function dayKey(ts) { var d = new Date(ts); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function ago(ts) {
    if (!ts) return '還沒複習過';
    var days = Math.round((new Date(dayKey(Date.now())) - new Date(dayKey(ts))) / 864e5);
    if (days <= 0) return '今天複習過';
    if (days === 1) return '昨天複習過';
    return days + ' 天前複習過';
  }
  function fmtSecs(secs) {
    var m = Math.floor(secs / 60), s = secs % 60;
    return m ? m + ' 分 ' + s + ' 秒' : s + ' 秒';
  }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function englishPart(text) {
    // 例句後面若接著中文翻譯，只念英文的部分
    var m = String(text).match(/^[^㐀-鿿]*/);
    return (m ? m[0] : text).trim();
  }
  function errTotal(s) { return s ? (s.enW || 0) + (s.zhW || 0) + (s.e2W || 0) : 0; }

  var toastTimer;
  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 2600);
  }

  function modal(html) {
    var m = $('#modal');
    m.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true">' + html + '</div>';
    m.classList.add('show');
  }
  function closeModal() { var m = $('#modal'); m.classList.remove('show'); m.innerHTML = ''; }

  function celebrate() {
    var box = document.createElement('div');
    box.className = 'confetti';
    var marks = ['🎉', '⭐', '✨', '🌟', '🎊'];
    for (var i = 0; i < 28; i++) {
      var sp = document.createElement('span');
      sp.textContent = marks[i % marks.length];
      sp.style.left = Math.random() * 100 + 'vw';
      sp.style.animationDelay = Math.random() * 0.6 + 's';
      sp.style.fontSize = 20 + Math.random() * 22 + 'px';
      box.appendChild(sp);
    }
    document.body.appendChild(box);
    setTimeout(function () { box.remove(); }, 3200);
  }

  var MODES = {
    en: { icon: '🔊', name: '聽英文', desc: '寫出英文拼字＋中文意思' },
    zh: { icon: '🀄', name: '聽中文', desc: '寫出英文單字' }
  };

  // ---------- 偏好與目前的複習 ----------
  var ui = Object.assign({ sel: [], mode: 'en', limit: 0, order: 'shuffle', mistakes: false }, readJSON('wc.ui', {}));
  function saveUi() { localStorage.setItem('wc.ui', JSON.stringify(ui)); }

  var Session = {
    cur: undefined,
    get: function () {
      if (this.cur === undefined) this.cur = readJSON('wc.session', null);
      return this.cur;
    },
    set: function (s) { this.cur = s; this.save(); },
    save: function () {
      if (this.cur) localStorage.setItem('wc.session', JSON.stringify(this.cur));
      else localStorage.removeItem('wc.session');
    },
    clear: function () { this.cur = null; localStorage.removeItem('wc.session'); }
  };

  // ---------- 資料查詢 ----------
  function weakList() {
    var idx = S.cardIndex();
    var out = [];
    Object.keys(S.data.stats).forEach(function (id) {
      var s = S.data.stats[id];
      if (s && s.weak > 0 && idx[id]) out.push({ id: id, card: idx[id].card, deck: idx[id].deck, s: s });
    });
    out.sort(function (a, b) { return (b.s.weak - a.s.weak) || (errTotal(b.s) - errTotal(a.s)); });
    return out;
  }

  function lastReviewMap() {
    var m = {};
    S.history().forEach(function (h) {
      (h.deckIds || []).forEach(function (id) { if (!m[id] || h.at > m[id]) m[id] = h.at; });
    });
    return m;
  }

  function cleanSelection() {
    var live = {};
    S.decks().forEach(function (d) { live[d.id] = 1; });
    ui.sel = ui.sel.filter(function (id) { return live[id]; });
  }

  function selectedCardIds() {
    if (ui.mistakes) return weakList().map(function (w) { return w.id; });
    var ids = [];
    S.decks().forEach(function (d) {
      if (ui.sel.indexOf(d.id) >= 0) (d.cards || []).forEach(function (c) { ids.push(c.id); });
    });
    return ids;
  }

  // 先把要考的字的真人錄音查好，複習時就不用等
  function prefetchIds(ids) {
    var idx = S.cardIndex();
    V.prefetch(ids.filter(function (id) { return idx[id]; }).map(function (id) { return idx[id].card.en; }));
  }

  // 題數有限時：錯題本 > 沒考過的字 > 很久沒複習的字
  function prioritize(ids) {
    var now = Date.now();
    return ids.map(function (id) {
      var s = S.stat(id);
      var score;
      if (s && s.weak > 0) score = 3e12;
      else if (!s || !s.n) score = 2e12;
      else score = now - (s.last || 0);
      return { id: id, score: score + Math.random() * 1000 };
    }).sort(function (a, b) { return b.score - a.score; }).map(function (x) { return x.id; });
  }

  // ---------- 路由 ----------
  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    var parts = h.split('/');
    return { name: parts[0] || 'home', arg: parts[1] ? decodeURIComponent(parts[1]) : null };
  }
  var route = parseHash();
  function go(path, replace) {
    history[replace ? 'replaceState' : 'pushState'](null, '', '#/' + path);
    route = parseHash();
    render(true);
  }
  function onNav() {
    var r = parseHash();
    if (r.name === route.name && r.arg === route.arg) return;
    if (route.name === 'session') V.stop();
    route = r;
    render(true);
  }
  window.addEventListener('popstate', onNav);
  window.addEventListener('hashchange', onNav);

  var pendingRender = false;
  function render(scrollTop) {
    pendingRender = false;
    var name = route.name;
    document.body.classList.toggle('in-session', name === 'session');
    var tab = name === 'deck' ? 'decks' : name;
    $$('#tabbar a').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-tab') === tab); });
    switch (name) {
      case 'decks': renderDecks(); break;
      case 'deck': renderDeck(route.arg); break;
      case 'mistakes': renderMistakes(); break;
      case 'history': renderHistory(); break;
      case 'settings': renderSettings(); break;
      case 'session': renderSession(); break;
      default: renderHome();
    }
    if (scrollTop) window.scrollTo(0, 0);
  }

  function inputFocused() {
    var ae = document.activeElement;
    return ae && main.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
  }

  // 同步拿到新資料時重畫；正在打字就等打完再重畫，複習中不打擾
  S.on('change', function () {
    if (route.name === 'session') return;
    if (inputFocused()) { pendingRender = true; return; }
    render(false);
  });
  main.addEventListener('focusout', function () {
    setTimeout(function () { if (pendingRender && !inputFocused()) render(false); }, 0);
  });

  // ---------- 同步狀態徽章 ----------
  var STATUS = {
    idle: ['', '…'],
    pending: ['pending', '⏳ 待同步'],
    syncing: ['pending', '🔄 同步中'],
    ok: ['ok', '☁️ 已同步'],
    local: ['warn', '📱 只存在這台'],
    offline: ['warn', '📴 離線中'],
    error: ['bad', '⚠️ 同步失敗']
  };
  function statusInfo() {
    var st = S.status;
    var key = st.state;
    if (!S.cfg.token && key !== 'syncing' && key !== 'offline') key = 'local';
    return { cls: STATUS[key][0], label: STATUS[key][1], msg: st.msg, key: key };
  }
  function renderBadge() {
    var b = $('#syncBadge');
    var info = statusInfo();
    b.className = 'badge ' + info.cls;
    b.textContent = info.label;
    b.title = info.msg || '';
    if (route.name === 'settings' && !inputFocused()) {
      var el = $('#syncState');
      if (el) el.innerHTML = syncStateHtml();
    }
  }
  S.on('status', renderBadge);

  function syncStateHtml() {
    var info = statusInfo();
    var text = {
      ok: '已同步到 GitHub', pending: '有變更等待同步', syncing: '同步中…',
      local: '還沒設定 token：資料只存在這台裝置', offline: '沒有網路，連上網路後會自動同步',
      error: '同步失敗', idle: '準備中'
    }[info.key];
    return '<span class="badge ' + info.cls + '">' + info.label + '</span> ' + esc(text) +
      (info.msg && info.key === 'error' ? '<div class="err">' + esc(info.msg) + '</div>' : '');
  }

  // ======================================================================
  // 首頁：選單字表、選模式、開始
  // ======================================================================
  function renderHome() {
    cleanSelection();
    var decks = S.decks();
    var weak = weakList();
    var last = lastReviewMap();
    var sess = Session.get();
    if (sess && sess.phase === 'done') { Session.clear(); sess = null; }
    var h = '';

    if (!S.cfg.token) {
      h += '<div class="notice">還沒設定雲端同步：看不到其他裝置的單字表，新的單字和成績也只會存在這台裝置。' +
        '<a href="#/settings">去設定 ›</a></div>';
    }

    if (sess) {
      h += '<section class="card resume"><div><b>上次的複習還沒做完</b><small>' +
        esc(sess.label) + '・' + MODES[sess.mode].name + '・第 ' + sess.round + ' 輪（' +
        (sess.phase === 'card' ? sess.idx : sess.queue.length) + ' / ' + sess.queue.length + '）</small></div>' +
        '<div class="row-btns"><button class="btn ghost" data-act="sess-discard">不要了</button>' +
        '<button class="btn-primary" data-act="sess-resume">繼續 →</button></div></section>';
    }

    if (!decks.length) {
      h += '<section class="card empty"><div class="empty-emoji">📒</div><h2>還沒有單字表</h2>' +
        '<p>先把要背的單字打進來，就可以開始複習。</p>' +
        '<button class="btn-primary xl" data-act="new-deck">＋ 新增單字表</button></section>';
      main.innerHTML = h;
      return;
    }

    var ids = selectedCardIds();
    prefetchIds(ids);
    h += '<section class="card"><h2><span class="step">1</span>要複習哪些字？</h2><div class="deck-grid">';
    h += '<button class="chip-deck mistakes' + (ui.mistakes ? ' on' : '') + '" data-act="pick-mistakes"' +
      (weak.length ? '' : ' disabled') + '><b>❗ 錯題本</b><small>' + weak.length + ' 個字</small></button>';
    decks.forEach(function (d) {
      var on = !ui.mistakes && ui.sel.indexOf(d.id) >= 0;
      h += '<button class="chip-deck' + (on ? ' on' : '') + '" data-act="pick-deck" data-id="' + d.id + '">' +
        '<b>' + esc(d.name) + '</b><small>' + (d.cards || []).length + ' 個字・' + ago(last[d.id]) + '</small></button>';
    });
    h += '</div></section>';

    h += '<section class="card"><h2><span class="step">2</span>選擇模式</h2><div class="mode-grid">';
    ['en', 'zh'].forEach(function (m) {
      h += '<button class="mode' + (ui.mode === m ? ' on' : '') + '" data-act="mode" data-mode="' + m + '">' +
        '<span class="mode-icon">' + MODES[m].icon + '</span><b>' + MODES[m].name + '</b><span>' + MODES[m].desc + '</span></button>';
    });
    h += '</div>';
    h += '<div class="opts"><div class="opt"><span>題數</span><div class="seg">';
    [[0, '全部'], [10, '10'], [20, '20'], [30, '30']].forEach(function (o) {
      h += '<button class="' + (ui.limit === o[0] ? 'on' : '') + '" data-act="limit" data-v="' + o[0] + '">' + o[1] + '</button>';
    });
    h += '</div></div><div class="opt"><span>順序</span><div class="seg">';
    [['shuffle', '隨機'], ['seq', '照順序']].forEach(function (o) {
      h += '<button class="' + (ui.order === o[0] ? 'on' : '') + '" data-act="order" data-v="' + o[0] + '">' + o[1] + '</button>';
    });
    h += '</div></div></div>';
    if (ui.limit) h += '<p class="muted small">題數有限制時，會優先出錯題本、沒考過、比較久沒複習的字。</p>';
    h += '</section>';

    var n = ui.limit ? Math.min(ui.limit, ids.length) : ids.length;
    h += '<button class="btn-primary xl block" data-act="start"' + (n ? '' : ' disabled') + '>' +
      (n ? '開始複習（' + n + ' 個字）' : '先選擇上面的單字表') + '</button>';

    main.innerHTML = h;
  }

  function startSession(ids, mode, info) {
    var idx = S.cardIndex();
    ids = ids.filter(function (id) { return idx[id]; });
    if (!ids.length) { toast('沒有可以複習的單字'); return; }
    if (info.limit && ids.length > info.limit) {
      var chosen = {};
      prioritize(ids).slice(0, info.limit).forEach(function (id) { chosen[id] = 1; });
      ids = ids.filter(function (id) { return chosen[id]; });
    }
    if (info.order !== 'seq') shuffle(ids);
    var cards = {};
    ids.forEach(function (id) {
      var c = idx[id].card;
      cards[id] = { en: c.en, zh: c.zh, pos: c.pos || '', ex: c.ex || '' };
    });
    V.prefetch(ids.map(function (id) { return cards[id].en; }));
    Session.set({
      id: S.uid('s'), mode: mode, label: info.label, deckIds: info.deckIds || [], order: info.order || 'shuffle',
      cards: cards, all: ids.slice(), round: 1, queue: ids.slice(), idx: 0, res: {}, revealed: false,
      phase: 'card', rounds: [], wrongEver: [], graduated: [], start: Date.now(), committed: false
    });
    go('session');
  }

  function startFromHome() {
    var decks = S.decks();
    var label = ui.mistakes ? '錯題本' : decks.filter(function (d) { return ui.sel.indexOf(d.id) >= 0; })
      .map(function (d) { return d.name; }).join('、');
    startSession(selectedCardIds(), ui.mode, {
      label: label, deckIds: ui.mistakes ? [] : ui.sel.slice(), limit: ui.limit, order: ui.order
    });
  }

  // ======================================================================
  // 複習畫面
  // ======================================================================
  var judgeLock = false;

  function renderSession() {
    var s = Session.get();
    if (!s) { go('home', true); return; }
    if (s.phase === 'card') renderCard(s, true);
    else if (s.phase === 'roundEnd') renderRoundEnd(s);
    else renderDone(s);
  }

  function canUndo(s) { return s.phase === 'card' ? s.idx > 0 : s.phase === 'roundEnd'; }

  function sessTop(s) {
    var total = s.queue.length;
    var done = s.phase === 'card' ? s.idx : total;
    var title = s.phase === 'done' ? '完成' : '第 ' + s.round + ' 輪';
    var sub = s.phase === 'card' ? (s.idx + 1) + ' / ' + total : (s.phase === 'done' ? esc(s.label) : '這輪結束');
    return '<div class="sess-top">' +
      '<button class="icon-btn" data-act="sess-exit" aria-label="離開">✕</button>' +
      '<div class="sess-title"><b>' + title + '</b><span>' + sub + '</span></div>' +
      (s.phase === 'done' ? '<span class="spacer"></span>' :
        '<button class="btn ghost sm" data-act="undo"' + (canUndo(s) ? '' : ' disabled') + '>↶ 上一張</button>') +
      '</div><div class="progress"><i style="width:' + Math.round(done / total * 100) + '%"></i></div>';
  }

  function curCard(s) { return s.cards[s.queue[s.idx]]; }

  function sayPrompt(s) {
    var c = curCard(s);
    if (s.mode === 'en') V.sayWord(c.en); else V.speak(c.zh, 'zh');
  }

  function jrow(label, k, v) {
    return '<div class="jrow"><span class="jlabel">' + label + '</span>' +
      '<button class="j ok' + (v === true ? ' on' : '') + '" data-act="j" data-k="' + k + '" data-v="1">✓ 對</button>' +
      '<button class="j bad' + (v === false ? ' on' : '') + '" data-act="j" data-k="' + k + '" data-v="0">✗ 錯</button></div>';
  }

  function renderCard(s, speakNow) {
    judgeLock = false;
    var id = s.queue[s.idx];
    var c = s.cards[id];
    var r = s.res[id] || {};
    var h = sessTop(s) + '<div class="flash mode-' + s.mode + (s.revealed ? ' revealed' : '') + '">';

    if (s.mode === 'en') {
      h += '<div class="prompt">' +
        '<button class="speak-big" data-act="say-prompt" aria-label="再聽一次">🔊</button>' +
        '<div class="speak-row"><button class="btn ghost" data-act="say-prompt">再聽一次</button>' +
        '<button class="btn ghost" data-act="say-slow">🐢 慢速</button></div>' +
        (s.revealed ? '' : '<p class="hint">在紙上寫下 <b>英文拼字</b> 和 <b>中文意思</b>，寫好再看答案</p>') +
        '</div>';
    } else {
      h += '<div class="prompt"><div class="zh-big">' + esc(c.zh) + '</div>' +
        '<div class="speak-row"><button class="btn ghost" data-act="say-prompt">🔊 再聽一次</button></div>' +
        (s.revealed ? '' : '<p class="hint">在紙上寫下 <b>英文</b>，寫好再看答案</p>') +
        '</div>';
    }

    if (!s.revealed) {
      h += '<button class="btn-primary xl" data-act="reveal">看答案</button>';
    } else {
      h += '<div class="answer">' +
        '<div class="en-big">' + esc(c.en) + (c.pos ? '<span class="pos">' + esc(c.pos) + '</span>' : '') + '</div>' +
        '<div class="speak-row"><button class="btn ghost" data-act="say-en">🔊 念英文</button>' +
        '<button class="btn ghost" data-act="say-slow">🐢 慢速</button>' +
        '<button class="btn ghost" data-act="spell">🔤 拼字</button></div>' +
        (s.mode === 'en' ? '<div class="zh-ans">' + esc(c.zh) + '</div>' : '') +
        (c.ex ? '<div class="ex"><button class="icon-btn" data-act="say-ex" aria-label="念例句">🔊</button><span>' + esc(c.ex) + '</span></div>' : '') +
        '</div>';
      if (s.mode === 'en') {
        h += '<div class="judge">' + jrow('英文拼字', 'en', r.en) + jrow('中文意思', 'zh', r.zh) + '</div>' +
          '<button class="btn-primary xl" data-act="next"' + (r.en == null || r.zh == null ? ' disabled' : '') + '>' +
          (s.idx + 1 < s.queue.length ? '下一張 →' : '完成這一輪 →') + '</button>';
      } else {
        h += '<div class="judge two">' +
          '<button class="j ok xl' + (r.ok === true ? ' on' : '') + '" data-act="j" data-k="ok" data-v="1">✓ 寫對了</button>' +
          '<button class="j bad xl' + (r.ok === false ? ' on' : '') + '" data-act="j" data-k="ok" data-v="0">✗ 寫錯了</button>' +
          '</div>';
      }
    }
    h += '</div>';
    main.innerHTML = h;
    if (speakNow && !s.revealed) sayPrompt(s);
    if (s.revealed) {
      var j = $('.judge');
      if (j && j.getBoundingClientRect().bottom > window.innerHeight) j.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  function reveal() {
    var s = Session.get();
    s.revealed = true;
    Session.save();
    renderCard(s, false);
    if (s.mode === 'zh') V.sayWord(curCard(s).en);
  }

  function judge(k, v) {
    var s = Session.get();
    if (judgeLock || s.phase !== 'card' || !s.revealed) return;
    var id = s.queue[s.idx];
    if (s.mode === 'en') {
      var r = Object.assign({}, s.res[id]);
      r[k] = v;
      s.res[id] = r;
      Session.save();
      // 只更新按鈕狀態，不重畫整張卡（避免答案動畫重播）
      $$('.judge .j[data-k="' + k + '"]').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-v') === (v ? '1' : '0'));
      });
      var nb = $('[data-act="next"]');
      if (nb) nb.disabled = r.en == null || r.zh == null;
    } else {
      s.res[id] = { ok: v };
      Session.save();
      judgeLock = true;
      $$('.judge .j').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-v') === (v ? '1' : '0'));
      });
      setTimeout(nextCard, 280);
    }
  }

  function nextCard() {
    var s = Session.get();
    if (!s || s.phase !== 'card') return;
    var id = s.queue[s.idx];
    var r = s.res[id];
    if (!r) return;
    if (s.mode === 'en') {
      if (r.en == null || r.zh == null) return;
      r.ok = r.en && r.zh;
    }
    s.idx++;
    s.revealed = false;
    if (s.idx >= s.queue.length) { endRound(s); return; }
    Session.save();
    renderCard(s, true);
    window.scrollTo(0, 0);
  }

  function undo() {
    var s = Session.get();
    if (!s || !canUndo(s)) return;
    if (s.phase === 'roundEnd') {
      s.phase = 'card';
      s.idx = s.queue.length - 1;
      s.rounds.pop();
    } else {
      s.idx--;
    }
    delete s.res[s.queue[s.idx]];
    s.revealed = true;
    Session.save();
    renderCard(s, false);
  }

  function wrongIds(s) {
    return s.queue.filter(function (id) { return !(s.res[id] && s.res[id].ok); });
  }

  function endRound(s) {
    var wrong = wrongIds(s);
    s.rounds.push({ total: s.queue.length, correct: s.queue.length - wrong.length });
    if (wrong.length) {
      s.phase = 'roundEnd';
      Session.save();
      renderRoundEnd(s);
    } else {
      commitRound(s);
      s.phase = 'done';
      s.end = Date.now();
      var h = S.data.history[s.id];
      if (h) S.saveHistory(Object.assign({}, h, {
        rounds: s.rounds.length, secs: Math.round((s.end - s.start) / 1000), done: true
      }));
      Session.save();
      renderDone(s);
      celebrate();
    }
    window.scrollTo(0, 0);
  }

  // 一輪「確定」之後才記錄：第一輪的結果寫進統計與錯題本
  function commitRound(s) {
    var wrong = wrongIds(s);
    wrong.forEach(function (id) { if (s.wrongEver.indexOf(id) < 0) s.wrongEver.push(id); });
    if (s.committed) return;
    s.committed = true;
    var now = Date.now();
    S.updateStats(function (get) {
      s.queue.forEach(function (id) {
        var r = s.res[id] || {};
        var st = get(id);
        st.n = (st.n || 0) + 1;
        st.last = now;
        if (s.mode === 'en') {
          if (r.en === false) st.enW = (st.enW || 0) + 1;
          if (r.zh === false) st.zhW = (st.zhW || 0) + 1;
        } else if (!r.ok) {
          st.e2W = (st.e2W || 0) + 1;
        }
        if (!r.ok) {
          st.weak = 2;
          st.streak = 0;
        } else {
          st.streak = (st.streak || 0) + 1;
          if (st.weak > 0) {
            st.weak--;
            if (st.weak === 0) s.graduated.push(id);
          }
        }
      });
    });
    S.saveHistory({
      id: s.id, at: s.start, label: s.label, deckIds: s.deckIds, mode: s.mode,
      total: s.queue.length, first: s.queue.length - wrong.length,
      rounds: 1, secs: Math.round((now - s.start) / 1000), done: false
    });
  }

  function nextRound() {
    var s = Session.get();
    if (!s || s.phase !== 'roundEnd') return;
    commitRound(s);
    var q = wrongIds(s);
    if (s.order !== 'seq') shuffle(q);
    s.queue = q;
    s.round++;
    s.idx = 0;
    s.res = {};
    s.revealed = false;
    s.phase = 'card';
    Session.save();
    renderCard(s, true);
    window.scrollTo(0, 0);
  }

  function wordRow(c, tags) {
    return '<div class="wline">' +
      '<div class="wl-main"><span class="wl-en">' + esc(c.en) + '</span>' +
      (c.pos ? '<span class="pos">' + esc(c.pos) + '</span>' : '') +
      '<span class="wl-zh">' + esc(c.zh) + '</span>' + (tags || '') + '</div>' +
      '<div class="wl-btns"><button class="icon-btn" data-act="say" data-lang="en" data-text="' + esc(c.en) + '" aria-label="念英文">🔊</button>' +
      '<button class="icon-btn" data-act="spell-text" data-text="' + esc(c.en) + '" aria-label="逐字母念">🔤</button></div></div>';
  }

  function resultTags(s, id) {
    var r = s.res[id] || {};
    if (s.mode !== 'en') return '';
    var t = '';
    if (r.en === false) t += '<span class="tag bad">拼字</span>';
    if (r.zh === false) t += '<span class="tag bad">意思</span>';
    return t;
  }

  function renderRoundEnd(s) {
    var wrong = wrongIds(s);
    var last = s.rounds[s.rounds.length - 1];
    var h = sessTop(s) + '<section class="round-end">' +
      '<div class="big-emoji">' + (last.correct / last.total >= 0.8 ? '👍' : '💪') + '</div>' +
      '<h2>第 ' + s.round + ' 輪完成</h2>' +
      '<p class="score">答對 <b>' + last.correct + '</b> / ' + last.total + '</p>' +
      '<p class="muted">先把這 ' + wrong.length + ' 個字看一看、聽一聽，再進入第 ' + (s.round + 1) + ' 輪。</p>' +
      '<div class="word-list">';
    wrong.forEach(function (id) { h += wordRow(s.cards[id], resultTags(s, id)); });
    h += '</div><button class="btn-primary xl block" data-act="next-round">開始第 ' + (s.round + 1) + ' 輪（' +
      wrong.length + ' 個字）</button></section>';
    main.innerHTML = h;
  }

  function renderDone(s) {
    var first = s.rounds[0];
    var pct = Math.round(first.correct / first.total * 100);
    var secs = Math.round(((s.end || Date.now()) - s.start) / 1000);
    var emoji = pct === 100 ? '🏆' : pct >= 80 ? '🎉' : '🌱';
    var msg = pct === 100 ? '第一輪就全部答對，太厲害了！' :
      pct >= 80 ? '全部過關！錯過的字已經放進錯題本。' : '辛苦了，全部過關！錯過的字已經放進錯題本，之後再練。';
    var h = sessTop(s) + '<section class="round-end done">' +
      '<div class="big-emoji">' + emoji + '</div><h2>' + msg + '</h2>' +
      '<div class="tiles">' +
      '<div class="tile"><b>' + pct + '%</b><span>第一輪正確率（' + first.correct + '/' + first.total + '）</span></div>' +
      '<div class="tile"><b>' + s.rounds.length + '</b><span>共幾輪</span></div>' +
      '<div class="tile"><b>' + fmtSecs(secs) + '</b><span>花費時間</span></div></div>';
    if (s.graduated.length) {
      h += '<h3>🎓 從錯題本畢業</h3><div class="word-list">';
      s.graduated.forEach(function (id) { h += wordRow(s.cards[id]); });
      h += '</div>';
    }
    if (s.wrongEver.length) {
      h += '<h3>這次錯過的字（' + s.wrongEver.length + '）</h3><div class="word-list">';
      s.wrongEver.forEach(function (id) { h += wordRow(s.cards[id]); });
      h += '</div>';
    }
    var other = s.mode === 'en' ? 'zh' : 'en';
    h += '<div class="done-btns">' +
      '<button class="btn-primary xl" data-act="again-other">換「' + MODES[other].name + '」複習同一批字</button>' +
      (s.wrongEver.length ? '<button class="btn xl" data-act="again-wrong">錯過的 ' + s.wrongEver.length + ' 個字再練一次</button>' : '') +
      '<button class="btn ghost xl" data-act="done-home">回首頁</button></div></section>';
    main.innerHTML = h;
  }

  function sessionExit() {
    var s = Session.get();
    if (!s || s.phase === 'done') { Session.clear(); go('home'); return; }
    modal('<h3>要離開這次複習嗎？</h3><p>可以先暫停，下次從同一張繼續。</p>' +
      '<div class="modal-btns"><button class="btn-primary" data-act="sess-pause">暫停，之後繼續</button>' +
      '<button class="btn danger" data-act="sess-abandon">結束，不保留進度</button>' +
      '<button class="btn ghost" data-act="modal-close">回去繼續作答</button></div>');
  }

  // ======================================================================
  // 單字表列表
  // ======================================================================
  function renderDecks() {
    var decks = S.decks();
    var last = lastReviewMap();
    var h = '<div class="page-head"><h2>單字表</h2><button class="btn-primary" data-act="new-deck">＋ 新增單字表</button></div>';
    if (!decks.length) {
      h += '<section class="card empty"><div class="empty-emoji">📒</div><p>還沒有單字表，按右上角新增。</p></section>';
    }
    decks.forEach(function (d) {
      var weak = (d.cards || []).filter(function (c) { var s = S.stat(c.id); return s && s.weak > 0; }).length;
      h += '<section class="card deck-item"><div class="di-main"><b>' + esc(d.name) + '</b>' +
        '<small>' + (d.cards || []).length + ' 個字・建立於 ' + fmtDate(d.c || d.u) + '・' + ago(last[d.id]) +
        (weak ? '・<span class="warn-text">錯題 ' + weak + '</span>' : '') + '</small>' +
        '<div class="di-preview">' + (d.cards || []).slice(0, 8).map(function (c) { return esc(c.en); }).join('、') +
        ((d.cards || []).length > 8 ? '…' : '') + '</div></div>' +
        '<div class="row-btns"><button class="btn" data-act="edit-deck" data-id="' + d.id + '">編輯</button>' +
        '<button class="btn-primary" data-act="review-deck" data-id="' + d.id + '">複習</button></div></section>';
    });
    main.innerHTML = h;
  }

  // ======================================================================
  // 單字表編輯（新增 / 加字 / 修改）
  // ======================================================================
  function defaultDeckName() {
    var d = new Date();
    return (d.getMonth() + 1) + '/' + d.getDate() + ' 單字';
  }
  function draftKey(id) { return 'wc.draft.' + id; }

  var HELP = '<details class="help"><summary>可以怎麼打？</summary><ul>' +
    '<li>一行一個：<code>apple 蘋果</code></li>' +
    '<li>同一行連續打也可以：<code>apple 蘋果 banana 香蕉</code></li>' +
    '<li>片語、詞性、編號都沒問題：<code>1. look at v. 看</code></li>' +
    '<li>例句：在單字下一行用「例:」開頭，例如 <code>例: I like apples. 我喜歡蘋果。</code></li>' +
    '<li>從課本拍照：在 iPad「照片」裡長按照片上的文字 → 拷貝 → 貼上。英文、中文分成兩欄也能自動配對。</li>' +
    '<li>KK 音標 <code>[ˈæpl]</code> 會自動略過。</li>' +
    '<li>下方會即時顯示解析結果，有問題的會標紅色，直接改上面的文字就好。</li>' +
    '</ul></details>';

  function renderDeck(id) {
    var isNew = id === 'new';
    var deck = isNew ? null : S.data.decks[id];
    if (!isNew && (!deck || deck.del)) {
      main.innerHTML = '<section class="card empty"><p>找不到這個單字表（可能已被刪除）。</p>' +
        '<button class="btn" data-act="go" data-to="decks">回單字表</button></section>';
      return;
    }
    var draft = localStorage.getItem(draftKey(id)) || '';
    var name = isNew ? (localStorage.getItem('wc.draftname') || defaultDeckName()) : deck.name;
    var h = '<div class="page-head"><button class="btn ghost sm" data-act="go" data-to="decks">‹ 單字表</button>' +
      '<h2>' + (isNew ? '新增單字表' : '編輯單字表') + '</h2><span class="spacer"></span></div>';

    h += '<section class="card"><label class="field"><span>名稱</span>' +
      '<input id="deckName" value="' + esc(name) + '" placeholder="例如：Unit 3 或 12/5 單字"></label></section>';

    h += '<section class="card"><h3>' + (isNew ? '輸入單字' : '加入更多單字') + '</h3>' +
      '<p class="muted">英文和中文直接打在一起就好，例如 <code>apple 蘋果</code>。</p>' +
      '<textarea id="bulk" rows="8" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" ' +
      'placeholder="apple 蘋果&#10;banana n. 香蕉&#10;ice cream 冰淇淋&#10;例: I like ice cream. 我喜歡冰淇淋。">' +
      esc(draft) + '</textarea>' + HELP +
      '<div id="preview"></div>' +
      '<button class="btn-primary xl block" id="addBtn" data-act="add-words" disabled>' +
      (isNew ? '建立單字表' : '加入單字') + '</button></section>';

    if (!isNew) {
      var cards = deck.cards || [];
      V.prefetch(cards.map(function (c) { return c.en; }));
      h += '<section class="card"><div class="sec-head"><h3>單字（' + cards.length + '）</h3>' +
        '<button class="btn-primary sm" data-act="review-deck" data-id="' + deck.id + '">複習這個單字表</button></div>' +
        '<p class="muted small">直接點文字就能修改，改完會自動儲存。</p><div class="wtable">';
      cards.forEach(function (c) {
        var st = S.stat(c.id);
        var info = '';
        if (st && st.n) {
          info = '考過 ' + st.n + ' 次';
          if (st.enW) info += '・拼字錯 ' + st.enW;
          if (st.zhW) info += '・意思錯 ' + st.zhW;
          if (st.e2W) info += '・中翻英錯 ' + st.e2W;
          if (st.weak > 0) info += '・<span class="warn-text">在錯題本</span>';
        }
        h += '<div class="wrow" data-cid="' + c.id + '">' +
          '<div class="wrow-main">' +
          '<input class="w-en" data-f="en" value="' + esc(c.en) + '" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="英文">' +
          '<input class="w-pos" data-f="pos" value="' + esc(c.pos || '') + '" placeholder="詞性" autocapitalize="off" aria-label="詞性">' +
          '<input class="w-zh" data-f="zh" value="' + esc(c.zh) + '" aria-label="中文">' +
          '<button class="icon-btn" data-act="say-row" aria-label="念英文">🔊</button>' +
          '<button class="icon-btn" data-act="del-card" aria-label="刪除">🗑</button></div>' +
          '<input class="w-ex" data-f="ex" value="' + esc(c.ex || '') + '" placeholder="例句（選填）" autocapitalize="off" spellcheck="false">' +
          (info ? '<div class="w-info">' + info + '</div>' : '') +
          '</div>';
      });
      h += '</div></section>';
      h += '<section class="card danger-zone"><button class="btn danger" data-act="del-deck" data-id="' + deck.id + '">刪除這個單字表</button></section>';
    }
    main.innerHTML = h;
    updatePreview();
  }

  var lastParsed = [];
  function updatePreview() {
    var ta = $('#bulk');
    if (!ta) return;
    var id = route.arg;
    var deck = id === 'new' ? null : S.data.decks[id];
    var existing = deck ? (deck.cards || []).map(function (c) { return c.en; }) : [];
    var cards = P.parse(ta.value, existing);
    lastParsed = cards.filter(function (c) { return !c.problem; });
    var bad = cards.length - lastParsed.length;
    var h = '';
    if (cards.length) {
      h += '<div class="pv-head">解析結果：<b>' + lastParsed.length + '</b> 張單字卡' +
        (bad ? '，<span class="bad-text">' + bad + ' 個有問題（不會加入，請修改上面的文字）</span>' : '') + '</div>' +
        '<div class="pv-list">';
      cards.forEach(function (c, i) {
        h += '<div class="pv' + (c.problem ? ' has-problem' : '') + '"><span class="pv-n">' + (i + 1) + '</span>' +
          '<span class="pv-en">' + (c.en ? esc(c.en) : '—') + '</span>' +
          (c.pos ? '<span class="pos">' + esc(c.pos) + '</span>' : '') +
          '<span class="pv-zh">' + (c.zh ? esc(c.zh) : '—') + '</span>' +
          (c.problem ? '<span class="tag bad">' + c.problem + '</span>' : '') +
          (c.ex ? '<span class="pv-ex">例：' + esc(c.ex) + '</span>' : '') + '</div>';
      });
      h += '</div>';
    }
    $('#preview').innerHTML = h;
    var btn = $('#addBtn');
    btn.disabled = !lastParsed.length;
    btn.textContent = deck ? (lastParsed.length ? '加入 ' + lastParsed.length + ' 個單字' : '加入單字') :
      (lastParsed.length ? '建立單字表（' + lastParsed.length + ' 個字）' : '建立單字表');
  }

  function addWords() {
    var id = route.arg;
    var isNew = id === 'new';
    if (!lastParsed.length) return;
    var name = ($('#deckName').value || '').trim() || defaultDeckName();
    var newCards = lastParsed.map(function (c) {
      return { id: S.uid('c'), en: c.en, zh: c.zh, pos: c.pos || '', ex: c.ex || '' };
    });
    var deck;
    if (isNew) {
      deck = { id: S.uid('d'), name: name, cards: newCards, c: Date.now() };
    } else {
      var old = S.data.decks[id];
      deck = Object.assign({}, old, { name: name, cards: (old.cards || []).concat(newCards) });
    }
    S.saveDeck(deck);
    V.prefetch(newCards.map(function (c) { return c.en; }));
    localStorage.removeItem(draftKey(id));
    if (isNew) localStorage.removeItem('wc.draftname');
    toast((isNew ? '已建立「' + deck.name + '」' : '已加入') + '，共 ' + newCards.length + ' 個新單字');
    go('deck/' + deck.id, isNew);
  }

  function updateCardField(input) {
    var row = input.closest('.wrow');
    var deck = S.data.decks[route.arg];
    if (!row || !deck) return;
    var cid = row.getAttribute('data-cid');
    var f = input.getAttribute('data-f');
    var val = input.value.trim();
    if ((f === 'en' || f === 'zh') && !val) {
      toast('英文和中文不能是空的');
      var orig = (deck.cards || []).filter(function (c) { return c.id === cid; })[0];
      if (orig) input.value = orig[f];
      return;
    }
    var cards = (deck.cards || []).map(function (c) {
      if (c.id !== cid) return c;
      var n = Object.assign({}, c);
      n[f] = val;
      return n;
    });
    S.saveDeck(Object.assign({}, deck, { cards: cards }));
  }

  // ======================================================================
  // 錯題本
  // ======================================================================
  function errTags(s) {
    var t = '';
    if (s.enW) t += '<span class="tag bad">拼字錯 ' + s.enW + '</span>';
    if (s.zhW) t += '<span class="tag bad">意思錯 ' + s.zhW + '</span>';
    if (s.e2W) t += '<span class="tag bad">中翻英錯 ' + s.e2W + '</span>';
    return t;
  }

  function renderMistakes() {
    var weak = weakList();
    var h = '<div class="page-head"><h2>錯題本</h2></div>';
    h += '<section class="card"><p class="muted">第一輪答錯的字會自動放進來；之後在第一輪<b>連續答對 2 次</b>就會畢業 🎓</p>';
    if (weak.length) {
      h += '<div class="mode-grid">' +
        '<button class="mode" data-act="review-mistakes" data-mode="en"><span class="mode-icon">🔊</span><b>聽英文複習</b><span>' + weak.length + ' 個字</span></button>' +
        '<button class="mode" data-act="review-mistakes" data-mode="zh"><span class="mode-icon">🀄</span><b>聽中文複習</b><span>' + weak.length + ' 個字</span></button>' +
        '</div>';
    } else {
      h += '<div class="empty"><div class="empty-emoji">🎉</div><p>錯題本是空的，太棒了！</p></div>';
    }
    h += '</section>';

    if (weak.length) {
      h += '<section class="card"><h3>需要加強（' + weak.length + '）</h3><div class="word-list">';
      weak.forEach(function (w) {
        var tags = errTags(w.s) + '<span class="tag">再對 ' + w.s.weak + ' 次畢業</span>';
        h += '<div class="wline-wrap">' + wordRow(w.card, tags) +
          '<div class="wl-sub"><small>' + esc(w.deck.name) + '</small>' +
          '<button class="link-btn" data-act="unweak" data-id="' + w.id + '">移出錯題本</button></div></div>';
      });
      h += '</div></section>';
    }

    var idx = S.cardIndex();
    var top = Object.keys(S.data.stats).filter(function (id) { return idx[id] && errTotal(S.data.stats[id]) > 0; })
      .sort(function (a, b) { return errTotal(S.data.stats[b]) - errTotal(S.data.stats[a]); }).slice(0, 10);
    if (top.length) {
      h += '<section class="card"><h3>最常錯的字（歷史）</h3><div class="word-list">';
      top.forEach(function (id) {
        var s = S.data.stats[id];
        var tags = errTags(s) + (s.weak > 0 ? '' : '<span class="tag ok">已畢業</span>');
        h += wordRow(idx[id].card, tags);
      });
      h += '</div></section>';
    }
    main.innerHTML = h;
  }

  // ======================================================================
  // 學習紀錄
  // ======================================================================
  function renderHistory() {
    var list = S.history();
    var days = {};
    list.forEach(function (x) { var k = dayKey(x.at); days[k] = (days[k] || 0) + 1; });

    var streak = 0;
    var d = new Date();
    if (!days[dayKey(d)]) d.setDate(d.getDate() - 1);
    while (days[dayKey(d)]) { streak++; d.setDate(d.getDate() - 1); }

    var weekAgo = Date.now() - 7 * 864e5;
    var week = list.filter(function (x) { return x.at >= weekAgo; }).length;
    var idx = S.cardIndex();
    var total = Object.keys(idx).length;
    var mastered = Object.keys(idx).filter(function (id) {
      var s = S.data.stats[id];
      return s && s.n >= 2 && !(s.weak > 0) && s.streak >= 2;
    }).length;

    var h = '<div class="page-head"><h2>學習紀錄</h2></div>';
    h += '<div class="tiles">' +
      '<div class="tile"><b>' + streak + '</b><span>連續學習天數 🔥</span></div>' +
      '<div class="tile"><b>' + week + '</b><span>最近 7 天複習次數</span></div>' +
      '<div class="tile"><b>' + mastered + ' / ' + total + '</b><span>已熟練的字</span></div></div>';
    h += '<p class="muted small center">「已熟練」＝考過至少 2 次、最近連續 2 次第一輪就答對、不在錯題本。</p>';

    h += '<section class="card"><h3>最近兩週</h3><div class="days">';
    var day = new Date();
    day.setDate(day.getDate() - 13);
    for (var i = 0; i < 14; i++) {
      var k = dayKey(day);
      var n = days[k] || 0;
      h += '<div class="day' + (n ? ' on' : '') + (i === 13 ? ' today' : '') + '"><small>' + WEEK[day.getDay()] + '</small>' +
        '<b>' + day.getDate() + '</b><span>' + (n ? (n > 1 ? '✓×' + n : '✓') : '') + '</span></div>';
      day.setDate(day.getDate() + 1);
    }
    h += '</div></section>';

    h += '<section class="card"><h3>複習紀錄</h3>';
    if (!list.length) h += '<p class="muted">還沒有紀錄，完成第一次複習後會出現在這裡。</p>';
    else {
      h += '<div class="hist">';
      list.slice(0, 60).forEach(function (x) {
        var pct = x.total ? Math.round(x.first / x.total * 100) : 0;
        h += '<div class="hrow"><div class="h-main"><b>' + esc(x.label || '') + '</b>' +
          '<small>' + fmtDateTime(x.at) + '・' + (MODES[x.mode] ? MODES[x.mode].name : '') + '・' + x.total + ' 個字・' +
          (x.done ? '共 ' + x.rounds + ' 輪・' + fmtSecs(x.secs || 0) : '未完成') + '</small></div>' +
          '<div class="h-score ' + (pct >= 90 ? 'good' : pct >= 70 ? 'mid' : 'low') + '">' + pct + '%<small>第一輪</small></div></div>';
      });
      h += '</div>';
    }
    h += '</section>';
    main.innerHTML = h;
  }

  // ======================================================================
  // 設定
  // ======================================================================
  // GitHub 支援用網址參數預先填好 token 的名稱、期限與權限（Contents 讀寫）
  var TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new' +
    '?name=word-cards&description=word-cards+app+sync&expires_in=366&contents=write';

  var QUALITY_LABEL = ['精簡版', '', '加強版', '★高品質'];
  function voiceLabel(v) {
    var q = QUALITY_LABEL[V.quality(v)];
    return v.name + '（' + v.lang + (q ? '・' + q : '') + '）';
  }

  // 依品質排序：高品質在最上面
  function voiceOptions(lang) {
    var cur = V.prefs[lang] || '';
    var list = V.voices(lang).slice().sort(function (a, b) { return V.quality(b) - V.quality(a); });
    var auto = V.current(lang);
    var h = '<option value="">自動：' + esc(auto ? voiceLabel(auto) : '系統預設') + '</option>';
    list.forEach(function (v) {
      h += '<option value="' + esc(v.voiceURI) + '"' + (v.voiceURI === cur ? ' selected' : '') + '>' +
        esc(voiceLabel(v)) + '</option>';
    });
    return h;
  }

  // 這台裝置的最佳語音如果只是一般版，提醒可以下載加強版
  function voiceTip() {
    var en = V.current('en'), zh = V.current('zh');
    var weak = [];
    if (en && V.quality(en) < 2) weak.push('英文');
    if (zh && V.quality(zh) < 2) weak.push('中文');
    if (!weak.length) return '<p class="muted small">✅ 已經在使用加強版或高品質語音。</p>';
    return '<div class="notice small">目前' + weak.join('、') + '用的是一般版語音。iPad 可以免費下載更清楚的版本：' +
      '<b>設定 → 輔助使用 → 朗讀內容 → 聲音</b>，英文選 Ava 或 Samantha、中文（台灣）選美佳，下載「高品質」或「加強版」。' +
      '下載後重新開啟這個 App，會自動改用比較清楚的那一個。</div>';
  }

  function renderSettings() {
    var c = S.cfg;
    var fileUrl = 'https://github.com/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo) +
      '/blob/' + encodeURIComponent(c.branch) + '/' + c.path;
    var h = '<div class="page-head"><h2>設定</h2></div>';

    h += '<section class="card"><h3>☁️ 雲端同步（GitHub）</h3>' +
      '<div id="syncState" class="sync-state">' + syncStateHtml() + '</div>' +
      '<label class="field"><span>GitHub Token</span><input id="tok" type="password" value="' + esc(c.token) + '" ' +
      'placeholder="github_pat_ 開頭的一長串" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></label>' +
      '<div class="row-btns wrap"><button class="btn-primary" data-act="save-token">儲存並測試</button>' +
      '<button class="btn" data-act="sync-now">立即同步</button>' +
      (c.token ? '<button class="btn ghost" data-act="clear-token">移除 token</button>' : '') + '</div>' +
      '<div id="tokResult" class="tok-result"></div>' +
      '<details class="help"><summary>怎麼取得 token？（第一次設定看這裡）</summary><ol>' +
      '<li>登入 GitHub 後，打開這個 <a href="' + TOKEN_URL + '" target="_blank" rel="noopener">已經幫你填好的建立頁面</a>' +
      '（名稱、一年期限、<b>Contents: Read and write</b> 權限都已設定好）。</li>' +
      '<li>只剩一個要自己選：<b>Repository access</b> 選 <b>Only select repositories</b>，再從下拉選單選 <code>' + esc(c.repo) + '</code>。</li>' +
      '<li>拉到最下面，確認 <b>Permissions</b> 裡有 <b>Contents</b>（Read and write）和 <b>Metadata</b>（Read-only），按 <b>Generate token</b>。</li>' +
      '<li>複製 <code>github_pat_</code> 開頭的那串（只會顯示這一次），貼到上面再按「儲存並測試」。</li>' +
      '</ol><p class="muted small">Token 只存在這台裝置的瀏覽器裡，不會上傳到 GitHub。它只能改這一個 repo 的檔案。</p></details>' +
      '<details class="help"><summary>把設定傳到 iPad（不用在 iPad 上打 token）</summary>' +
      '<p>在已經設定好的電腦上按下面的按鈕，把連結用 LINE 或 Email 傳給自己，再用 iPad 的 Safari 打開，就會自動完成設定。</p>' +
      '<button class="btn" data-act="make-link">產生設定連結</button><div id="linkOut"></div></details>' +
      '<details class="help"><summary>進階</summary>' +
      '<div class="adv">' +
      '<label class="field"><span>帳號 (owner)</span><input id="cfgOwner" value="' + esc(c.owner) + '" autocapitalize="off"></label>' +
      '<label class="field"><span>Repo</span><input id="cfgRepo" value="' + esc(c.repo) + '" autocapitalize="off"></label>' +
      '<label class="field"><span>分支</span><input id="cfgBranch" value="' + esc(c.branch) + '" autocapitalize="off"></label>' +
      '<label class="field"><span>檔案</span><input id="cfgPath" value="' + esc(c.path) + '" autocapitalize="off"></label>' +
      '<label class="field"><span>API 網址</span><input id="cfgApi" value="' + esc(c.api) + '" autocapitalize="off"></label>' +
      '</div><button class="btn" data-act="save-adv">儲存進階設定</button></details>' +
      '<p class="muted small">資料檔：<a href="' + fileUrl + '" target="_blank" rel="noopener">在 GitHub 上查看</a>（每次變更都有歷史紀錄，可以找回舊版本）</p>' +
      '</section>';

    h += '<section class="card"><h3>🔊 語音</h3>';
    if (!V.supported) h += '<p class="bad-text">這個瀏覽器不支援語音朗讀。</p>';
    h += '<label class="check"><input type="checkbox" id="humanToggle"' + (V.prefs.human ? ' checked' : '') + '>' +
      '<span><b>英文單字優先播放真人錄音</b><small>來自英文維基詞典（Wiktionary／Wikimedia Commons，CC 授權）的真人發音，美式優先。例句、句子或詞典裡沒有錄音的字，會自動改用下面的合成語音。</small></span></label>' +
      '<div class="row-btns wrap"><button class="btn" data-act="test-human">試聽真人錄音（beautiful）</button></div>' +
      '<div class="field-row"><label class="field grow"><span>英文合成語音</span><select id="vEn">' + voiceOptions('en') + '</select></label>' +
      '<button class="btn" data-act="test-voice" data-lang="en">試聽</button></div>' +
      '<div class="field-row"><label class="field grow"><span>中文語音</span><select id="vZh">' + voiceOptions('zh') + '</select></label>' +
      '<button class="btn" data-act="test-voice" data-lang="zh">試聽</button></div>' +
      voiceTip() +
      '<label class="field"><span>合成語音語速：<b id="rateVal">' + V.prefs.rate + '</b></span>' +
      '<input id="rate" type="range" min="0.6" max="1.2" step="0.05" value="' + V.prefs.rate + '"></label>' +
      '</section>';

    h += '<section class="card"><h3>📲 加到主畫面</h3>' +
      '<p>在 iPad 的 Safari 按「分享」→「加入主畫面」，之後就像 App 一樣全螢幕開啟。' +
      '沒加到主畫面的話，Safari 可能會在一段時間沒使用後清掉這台裝置上的設定（雲端資料不受影響）。</p></section>';

    h += '<section class="card"><h3>其他</h3>' +
      '<button class="btn ghost" data-act="clear-local">清除這台裝置的暫存資料</button>' +
      '<p class="muted small">只清掉這台裝置的暫存，GitHub 上的資料不受影響，有設定同步的話會重新下載。尚未同步的變更會遺失。</p>' +
      '<p class="muted small">版本 ' + VERSION + '</p></section>';
    main.innerHTML = h;
  }

  function b64url(str) {
    return S._internals.b64encode(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64url(str) {
    str = str.replace(/-/g, '+').replace(/_/g, '/');
    while (str.length % 4) str += '=';
    return S._internals.b64decode(str);
  }

  function handleSetupLink() {
    if (location.hash.indexOf('#setup=') !== 0) return false;
    try {
      var p = JSON.parse(unb64url(location.hash.slice(7)));
      var patch = { token: p.t || '' };
      if (p.o) patch.owner = p.o;
      if (p.r) patch.repo = p.r;
      if (p.b) patch.branch = p.b;
      if (p.p) patch.path = p.p;
      S.setCfg(patch);
      history.replaceState(null, '', location.pathname + '#/home');
      route = parseHash();
      setTimeout(function () { toast('✅ 已完成同步設定'); }, 300);
    } catch (e) {
      history.replaceState(null, '', location.pathname + '#/settings');
      route = parseHash();
      setTimeout(function () { toast('設定連結不正確，請重新產生'); }, 300);
    }
    return true;
  }

  // ======================================================================
  // 事件
  // ======================================================================
  var actions = {
    'go': function (el) { go(el.getAttribute('data-to')); },
    'modal-close': closeModal,

    // 首頁
    'pick-deck': function (el) {
      var id = el.getAttribute('data-id');
      if (ui.mistakes) { ui.mistakes = false; ui.sel = []; }
      var i = ui.sel.indexOf(id);
      if (i >= 0) ui.sel.splice(i, 1); else ui.sel.push(id);
      saveUi(); renderHome();
    },
    'pick-mistakes': function () { ui.mistakes = !ui.mistakes; saveUi(); renderHome(); },
    'mode': function (el) { ui.mode = el.getAttribute('data-mode'); saveUi(); renderHome(); },
    'limit': function (el) { ui.limit = +el.getAttribute('data-v'); saveUi(); renderHome(); },
    'order': function (el) { ui.order = el.getAttribute('data-v'); saveUi(); renderHome(); },
    'start': startFromHome,
    'sess-resume': function () { go('session'); },
    'sess-discard': function () {
      if (confirm('確定不要上次沒做完的複習嗎？')) { Session.clear(); renderHome(); }
    },

    // 複習
    'say-prompt': function () { var s = Session.get(); if (s) sayPrompt(s); },
    'say-en': function () { var s = Session.get(); if (s) V.sayWord(curCard(s).en); },
    'say-slow': function () { var s = Session.get(); if (s) V.sayWord(curCard(s).en, { slow: true }); },
    'spell': function () { var s = Session.get(); if (s) V.spell(curCard(s).en); },
    'say-ex': function () { var s = Session.get(); if (s) V.speak(englishPart(curCard(s).ex), 'en'); },
    'reveal': reveal,
    'j': function (el) { judge(el.getAttribute('data-k'), el.getAttribute('data-v') === '1'); },
    'next': nextCard,
    'undo': undo,
    'next-round': nextRound,
    'sess-exit': sessionExit,
    'sess-pause': function () { closeModal(); V.stop(); go('home'); },
    'sess-abandon': function () { closeModal(); V.stop(); Session.clear(); go('home'); },
    'done-home': function () { Session.clear(); go('home'); },
    'again-other': function () {
      var s = Session.get();
      startSession(s.all, s.mode === 'en' ? 'zh' : 'en', { label: s.label, deckIds: s.deckIds, order: s.order });
    },
    'again-wrong': function () {
      var s = Session.get();
      startSession(s.wrongEver.slice(), s.mode, { label: s.label + '（錯過的字）', deckIds: s.deckIds, order: s.order });
    },

    // 通用發音
    'say': function (el) {
      var lang = el.getAttribute('data-lang') || 'en';
      if (lang === 'en') V.sayWord(el.getAttribute('data-text'));
      else V.speak(el.getAttribute('data-text'), lang);
    },
    'spell-text': function (el) { V.spell(el.getAttribute('data-text')); },
    'say-row': function (el) {
      var row = el.closest('.wrow');
      V.sayWord($('.w-en', row).value);
    },

    // 單字表
    'new-deck': function () { go('deck/new'); },
    'edit-deck': function (el) { go('deck/' + el.getAttribute('data-id')); },
    'review-deck': function (el) {
      ui.sel = [el.getAttribute('data-id')];
      ui.mistakes = false;
      saveUi();
      go('home');
    },
    'add-words': addWords,
    'del-card': function (el) {
      var row = el.closest('.wrow');
      var deck = S.data.decks[route.arg];
      var cid = row.getAttribute('data-cid');
      var en = $('.w-en', row).value;
      if (!confirm('刪除「' + en + '」？')) return;
      S.saveDeck(Object.assign({}, deck, {
        cards: (deck.cards || []).filter(function (c) { return c.id !== cid; })
      }));
      row.remove();
    },
    'del-deck': function (el) {
      var id = el.getAttribute('data-id');
      var deck = S.data.decks[id];
      if (!confirm('確定刪除「' + deck.name + '」（' + (deck.cards || []).length + ' 個字）？')) return;
      S.deleteDeck(id);
      ui.sel = ui.sel.filter(function (x) { return x !== id; });
      saveUi();
      toast('已刪除「' + deck.name + '」');
      go('decks', true);
    },

    // 錯題本
    'review-mistakes': function (el) {
      startSession(weakList().map(function (w) { return w.id; }), el.getAttribute('data-mode'),
        { label: '錯題本', deckIds: [], order: 'shuffle' });
    },
    'unweak': function (el) {
      var id = el.getAttribute('data-id');
      S.updateStats(function (get) { var s = get(id); s.weak = 0; });
      toast('已移出錯題本');
    },

    // 設定
    'save-token': function () {
      var t = $('#tok').value.trim();
      S.setCfg({ token: t });
      if (!t) { toast('已移除 token'); renderSettings(); return; }
      var out = $('#tokResult');
      var show = function (cls, html) { if (out) { out.className = 'tok-result ' + cls; out.innerHTML = html; } };
      show('', '測試中…（會試寫一次，但不會改到資料）');
      S.testConnection().then(function (name) {
        show('ok', '✅ 測試成功：這組 token 可以讀取和寫入 ' + esc(name));
        toast('✅ 測試成功，可以寫入');
        return S.sync();
      }).catch(function (e) {
        show('bad', '❌ ' + esc(e.message));
        toast('❌ 測試失敗', 3000);
        S.reportError(e instanceof TypeError ? '連不上 GitHub，請確認網路' : e.message);
      }).then(renderBadge);
    },
    'clear-token': function () {
      if (!confirm('移除這台裝置的 token？之後的變更只會存在這台裝置。')) return;
      S.setCfg({ token: '' });
      renderSettings();
      renderBadge();
    },
    'sync-now': function () {
      S.sync().then(function () {
        var st = S.status;
        toast(st.state === 'ok' ? '☁️ 已同步' : st.state === 'local' ? '還沒設定 token，無法同步' : (st.msg || '同步完成'));
      });
    },
    'save-adv': function () {
      S.setCfg({
        owner: $('#cfgOwner').value.trim() || 'laiyimin',
        repo: $('#cfgRepo').value.trim() || 'word-cards-data',
        branch: $('#cfgBranch').value.trim() || 'data',
        path: $('#cfgPath').value.trim() || 'words.json',
        api: $('#cfgApi').value.trim() || 'https://api.github.com'
      });
      toast('已儲存');
      S.sync();
    },
    'make-link': function () {
      var c = S.cfg;
      if (!c.token) { toast('請先在上面儲存 token'); return; }
      var link = location.origin + location.pathname + '#setup=' +
        b64url(JSON.stringify({ t: c.token, o: c.owner, r: c.repo, b: c.branch, p: c.path }));
      $('#linkOut').innerHTML = '<input class="link-out" readonly value="' + esc(link) + '">' +
        '<button class="btn" data-act="copy-link">複製連結</button>' +
        '<p class="muted small">⚠️ 連結裡含有 token，只傳給自己的裝置；設定完可以把訊息刪掉。</p>';
    },
    'copy-link': function () {
      var inp = $('.link-out');
      var done = function () { toast('已複製'); };
      if (navigator.clipboard) navigator.clipboard.writeText(inp.value).then(done, function () { inp.select(); document.execCommand('copy'); done(); });
      else { inp.select(); document.execCommand('copy'); done(); }
    },
    'test-voice': function (el) {
      var lang = el.getAttribute('data-lang');
      V.speak(lang === 'en' ? 'Hello! Let\'s practice English words.' : '你好，我們來複習英文單字。', lang);
    },
    'test-human': function () {
      if (!V.prefs.human) { toast('請先勾選上面的「優先播放真人錄音」'); return; }
      V.sayWord('beautiful');
    },
    'clear-local': function () {
      var linked = !!S.cfg.token;
      if (!confirm(linked ? '清除這台裝置的暫存資料？（GitHub 上的資料不受影響）'
        : '這台裝置還沒設定同步，清除後單字和紀錄就找不回來了。確定要清除？')) return;
      S.clearLocal();
      Session.clear();
      S.sync();
      toast(linked ? '已清除，正在重新下載' : '已清除');
    }
  };

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    var fn = actions[el.getAttribute('data-act')];
    if (fn) { e.preventDefault(); fn(el, e); }
  });

  $('#modal').addEventListener('click', function (e) { if (e.target.id === 'modal') closeModal(); });

  $('#syncBadge').addEventListener('click', function () {
    if (!S.cfg.token) { go('settings'); return; }
    actions['sync-now']();
  });

  var previewTimer;
  main.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'bulk') {
      localStorage.setItem(draftKey(route.arg), t.value);
      clearTimeout(previewTimer);
      previewTimer = setTimeout(updatePreview, 120);
    } else if (t.id === 'deckName' && route.arg === 'new') {
      localStorage.setItem('wc.draftname', t.value);
    } else if (t.id === 'rate') {
      V.setPref({ rate: +t.value });
      $('#rateVal').textContent = t.value;
    }
  });

  main.addEventListener('change', function (e) {
    var t = e.target;
    if (t.closest('.wrow') && t.getAttribute('data-f')) updateCardField(t);
    else if (t.id === 'deckName' && route.arg !== 'new') {
      var deck = S.data.decks[route.arg];
      var name = t.value.trim();
      if (deck && name && name !== deck.name) { S.saveDeck(Object.assign({}, deck, { name: name })); toast('已改名'); }
    } else if (t.id === 'vEn') V.setPref({ en: t.value });
    else if (t.id === 'vZh') V.setPref({ zh: t.value });
    else if (t.id === 'humanToggle') {
      V.setPref({ human: t.checked });
      toast(t.checked ? '英文單字會優先播放真人錄音' : '改為全部使用合成語音');
    }
  });

  // 鍵盤（用電腦時方便）：空白鍵重聽、Enter 看答案／下一張、Y/N 判斷
  document.addEventListener('keydown', function (e) {
    if (route.name !== 'session' || inputFocused() || $('#modal').classList.contains('show')) return;
    var s = Session.get();
    if (!s) return;
    if (s.phase === 'card') {
      if (e.key === ' ') { e.preventDefault(); sayPrompt(s); }
      else if (e.key === 'Enter') { e.preventDefault(); if (!s.revealed) reveal(); else if (s.mode === 'en') nextCard(); }
      else if (s.revealed && s.mode === 'zh' && /^[yn12]$/i.test(e.key)) judge('ok', /^[y1]$/i.test(e.key));
    } else if (s.phase === 'roundEnd' && e.key === 'Enter') nextRound();
  });

  V.onVoices(function () {
    if (route.name === 'settings' && !inputFocused()) renderSettings();
  });

  // ---------- 啟動 ----------
  handleSetupLink();
  renderBadge();
  render(false);
  S.sync();
})();
