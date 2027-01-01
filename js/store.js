/*
 * 資料層：所有單字表、作答統計、學習紀錄。
 * - 先存在這台裝置（localStorage），所以離線也能用。
 * - 設定 GitHub token 後，會同步到不公開的 word-cards-data repo，data 分支裡的 words.json。
 *   （程式在公開的 word-cards；單字和練習紀錄不放在那裡。）
 * - 合併規則：每個單字表 / 每個字的統計 / 每筆紀錄各自比較更新時間，新的贏。
 */
(function (root) {
  'use strict';

  var DATA_KEY = 'wc.data';
  var CFG_KEY = 'wc.cfg';
  var DEFAULT_CFG = {
    owner: 'laiyimin',
    repo: 'word-cards-data',
    branch: 'data',
    path: 'words.json',
    token: '',
    api: 'https://api.github.com'
  };
  var HISTORY_CAP = 400;

  // 2027-01 起資料搬到不公開的 repo。裝置上的舊設定、以前產生的設定連結都還寫著 word-cards，自動改過去。
  function moveOldRepo(c) {
    if (c.owner === 'laiyimin' && c.repo === 'word-cards') c.repo = DEFAULT_CFG.repo;
    return c;
  }

  var listeners = {};
  function on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
  function emit(ev, arg) { (listeners[ev] || []).forEach(function (fn) { fn(arg); }); }

  function uid(prefix) {
    return (prefix || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function emptyData() { return { v: 1, decks: {}, stats: {}, history: {} }; }
  function normalizeData(d) {
    d = d && typeof d === 'object' ? d : {};
    return { v: 1, decks: d.decks || {}, stats: d.stats || {}, history: d.history || {} };
  }

  function readJSON(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  }

  var cfg = moveOldRepo(Object.assign({}, DEFAULT_CFG, readJSON(CFG_KEY, {})));
  var data = normalizeData(readJSON(DATA_KEY, null));

  function saveLocal() {
    try { localStorage.setItem(DATA_KEY, JSON.stringify(data)); }
    catch (e) { console.warn('localStorage 存不下', e); }
  }

  // ---------- 合併 ----------
  function mergeMap(x, y) {
    x = x || {}; y = y || {};
    var out = {};
    Object.keys(x).concat(Object.keys(y)).forEach(function (k) {
      if (k in out) return;
      var p = x[k], q = y[k];
      out[k] = !p ? q : !q ? p : ((q.u || 0) > (p.u || 0) ? q : p);
    });
    return out;
  }
  function capHistory(h) {
    var ids = Object.keys(h);
    if (ids.length <= HISTORY_CAP) return h;
    ids.sort(function (a, b) { return (h[b].at || 0) - (h[a].at || 0); });
    var out = {};
    ids.slice(0, HISTORY_CAP).forEach(function (id) { out[id] = h[id]; });
    return out;
  }
  function merge(a, b) {
    a = normalizeData(a); b = normalizeData(b);
    return {
      v: 1,
      decks: mergeMap(a.decks, b.decks),
      stats: mergeMap(a.stats, b.stats),
      history: capHistory(mergeMap(a.history, b.history))
    };
  }

  // 排序過 key 的 JSON，用來比較內容是否相同、也讓 git diff 好讀
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
      var o = {};
      Object.keys(v).sort().forEach(function (k) { if (v[k] !== undefined) o[k] = sortKeys(v[k]); });
      return o;
    }
    return v;
  }
  function canon(v) { return JSON.stringify(sortKeys(v)); }

  // ---------- Base64 (UTF-8) ----------
  function b64encode(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }
  function b64decode(b64) {
    var bin = atob(String(b64).replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  // ---------- GitHub ----------
  function contentsUrl() {
    var path = cfg.path.split('/').map(encodeURIComponent).join('/');
    return cfg.api.replace(/\/+$/, '') + '/repos/' + encodeURIComponent(cfg.owner) + '/' +
      encodeURIComponent(cfg.repo) + '/contents/' + path;
  }

  function ghFetch(method, body, useToken) {
    var headers = { Accept: 'application/vnd.github+json' };
    if (useToken && cfg.token) headers.Authorization = 'Bearer ' + cfg.token;
    if (body) headers['Content-Type'] = 'application/json';
    var url = contentsUrl() + (method === 'GET' ? '?ref=' + encodeURIComponent(cfg.branch) : '');
    return fetch(url, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    });
  }

  // writing：這是寫入的回應；unseen：剛剛連讀都讀不到資料檔（不公開的 repo 沒有權限時，GitHub 會說不存在）
  function httpError(res, writing, unseen) {
    var msg;
    if (res.status === 401) msg = 'Token 無效或已過期，請到設定重新貼上';
    else if (res.status === 403 && writing) msg = unseen ? noRepoMsg() : NO_WRITE_MSG;
    else if (res.status === 403) msg = 'GitHub 拒絕存取（可能是請求太頻繁，稍後再試）';
    else if (res.status === 404 && writing) msg = noRepoMsg();
    else if (res.status === 404) msg = '找不到資料檔';
    else msg = 'GitHub 回應錯誤 (' + res.status + ')';
    var e = new Error(msg);
    e.status = res.status;
    return e;
  }

  var NO_WRITE_MSG = 'Token 沒有寫入權限。請重新建立 token：Permissions → Contents 要選「Read and write」';
  function noRepoMsg() {
    return 'Token 沒有 ' + cfg.repo + ' 的權限。請重新建立 token：Repository access 選「Only select repositories」→ ' + cfg.repo;
  }

  function getRemote() {
    return ghFetch('GET', null, true).then(function (res) {
      // 公開 repo 沒有 token 也讀得到；token 錯的時候改用匿名讀取，至少拿得到資料
      if (res.status === 401 && cfg.token) {
        return ghFetch('GET', null, false).then(function (r2) {
          if (r2.ok) return r2.json().then(function (j) { return decodeRemote(j, true); });
          throw httpError(res);
        });
      }
      if (res.status === 404) return { data: null, sha: null };
      if (!res.ok) throw httpError(res);
      return res.json().then(function (j) { return decodeRemote(j, false); });
    });
  }

  function decodeRemote(j, badToken) {
    var p = j.content
      ? Promise.resolve(b64decode(j.content))
      : fetch(j.download_url, { cache: 'no-store' }).then(function (r) { return r.text(); });
    return p.then(function (text) {
      return { data: normalizeData(JSON.parse(text)), sha: j.sha, badToken: badToken };
    });
  }

  function putRemote(d, sha) {
    var body = {
      message: '更新單字資料（' + deviceName() + '）',
      content: b64encode(JSON.stringify(sortKeys(d), null, 1) + '\n'),
      branch: cfg.branch
    };
    if (sha) body.sha = sha;
    return ghFetch('PUT', body, true).then(function (res) {
      if (res.ok) return 'ok';
      if (res.status === 409 || res.status === 422) return 'conflict';
      throw httpError(res, true, !sha);
    });
  }

  function deviceName() {
    var ua = navigator.userAgent;
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && 'ontouchend' in document)) return 'iPad';
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/Android/.test(ua)) return 'Android';
    if (/Windows/.test(ua)) return 'Windows';
    if (/Macintosh/.test(ua)) return 'Mac';
    return '瀏覽器';
  }

  // ---------- 同步狀態 ----------
  var status = { state: 'idle', msg: '', at: 0 };
  function setStatus(state, msg) {
    status = { state: state, msg: msg || '', at: Date.now() };
    emit('status', status);
  }

  var syncing = false;
  var again = false;
  var timer = null;
  var dirty = readJSON('wc.dirty', false);
  function setDirty(v) {
    dirty = v;
    localStorage.setItem('wc.dirty', JSON.stringify(v));
  }

  function scheduleSync(delay) {
    clearTimeout(timer);
    timer = setTimeout(function () { timer = null; sync(); }, delay == null ? 1500 : delay);
    if (cfg.token) setStatus('pending');
  }

  function sync() {
    if (syncing) { again = true; return Promise.resolve(); }
    clearTimeout(timer); timer = null;
    syncing = true;
    setStatus('syncing');
    var attempt = 0;

    function round() {
      attempt++;
      return getRemote().then(function (remote) {
        var merged = merge(data, remote.data || emptyData());
        if (canon(merged) !== canon(data)) {
          data = merged;
          saveLocal();
          emit('change', 'remote');
        }
        if (!cfg.token) { setStatus('local'); return; }
        if (remote.badToken) throw httpError({ status: 401 });
        if (remote.data && canon(merged) === canon(remote.data)) {
          setDirty(false);
          setStatus('ok');
          return;
        }
        return putRemote(merged, remote.sha).then(function (r) {
          if (r === 'ok') { setDirty(false); setStatus('ok'); return; }
          if (attempt < 4) return round(); // 別台裝置剛好也在存：重新讀取再合併
          throw new Error('同步衝突，請稍後再試');
        });
      });
    }

    return round().catch(function (e) {
      if (e instanceof TypeError || !navigator.onLine) setStatus('offline', '沒有網路，資料先存在這台裝置');
      else setStatus('error', e.message);
    }).then(function () {
      syncing = false;
      if (again) { again = false; scheduleSync(300); }
    });
  }

  function commit() {
    saveLocal();
    setDirty(true);
    emit('change', 'local');
    scheduleSync();
  }

  // 頁面切到背景時，馬上把還沒送出的變更送出去
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      if (timer || dirty) sync();
    } else {
      sync();
    }
  });
  window.addEventListener('online', function () { sync(); });

  // ---------- 對外 API ----------
  var Store = {
    on: on,
    uid: uid,
    merge: merge,
    canon: canon,
    get data() { return data; },
    get cfg() { return Object.assign({}, cfg); },
    get status() { return status; },
    get dirty() { return dirty; },

    setCfg: function (patch) {
      cfg = moveOldRepo(Object.assign({}, cfg, patch));
      localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
      emit('cfg', cfg);
    },

    sync: sync,
    reportError: function (msg) { setStatus('error', msg); },

    // 測試連線：真的試寫一次，但故意給錯的版本號（sha），讓 GitHub 一定拒絕、不會改到任何資料。
    // 有寫入權限 → 409（版本不符）；沒有寫入權限 → 403；token 看不到 repo → 404；token 無效 → 401。
    // （不能只看 repo 的 permissions 欄位：那是帳號本身的權限，不是這組 token 的。）
    testConnection: function () {
      if (!cfg.token) return Promise.reject(new Error('還沒有貼上 token'));
      var repoName = cfg.owner + '/' + cfg.repo;
      var unseen = false;
      return getRemote().then(function (remote) {
        if (remote.badToken) throw httpError({ status: 401 });
        unseen = !remote.sha;
        var d = remote.data || emptyData();
        var body = {
          message: '寫入權限測試（版本號是假的，GitHub 會拒絕，不會改到資料）',
          // 內容就是目前的資料：萬一真的被接受，資料也完全不變
          content: b64encode(JSON.stringify(sortKeys(d), null, 1) + '\n'),
          sha: '0000000000000000000000000000000000000000',
          branch: cfg.branch
        };
        return ghFetch('PUT', body, true);
      }).then(function (res) {
        if (res.status === 409 || res.ok) return repoName;
        throw httpError(res, true, unseen);
      });
    },

    decks: function () {
      return Object.keys(data.decks).map(function (k) { return data.decks[k]; })
        .filter(function (d) { return d && !d.del; })
        .sort(function (a, b) { return (b.c || 0) - (a.c || 0); });
    },

    // id → { card, deck }
    cardIndex: function () {
      var idx = {};
      Store.decks().forEach(function (d) {
        (d.cards || []).forEach(function (c) { idx[c.id] = { card: c, deck: d }; });
      });
      return idx;
    },

    saveDeck: function (deck) {
      deck.u = Date.now();
      if (!deck.c) deck.c = deck.u;
      data.decks[deck.id] = deck;
      commit();
    },
    deleteDeck: function (id) {
      data.decks[id] = { id: id, del: true, u: Date.now() };
      commit();
    },

    stat: function (cardId) { return data.stats[cardId] || null; },
    // fn 會拿到目前的統計（可能是新的空物件），直接修改它
    updateStats: function (fn) {
      var now = Date.now();
      fn(function get(cardId) {
        var s = data.stats[cardId];
        s = s ? Object.assign({}, s) : { n: 0, enW: 0, zhW: 0, e2W: 0, weak: 0, streak: 0 };
        s.u = now;
        data.stats[cardId] = s;
        return s;
      });
      commit();
    },

    history: function () {
      return Object.keys(data.history).map(function (k) { return data.history[k]; })
        .sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    },
    saveHistory: function (h) {
      h.u = Date.now();
      data.history[h.id] = h;
      commit();
    },

    clearLocal: function () {
      localStorage.removeItem(DATA_KEY);
      localStorage.removeItem('wc.dirty');
      data = emptyData();
      dirty = false;
      emit('change', 'local');
    }
  };

  // 給測試用
  Store._internals = { b64encode: b64encode, b64decode: b64decode, sortKeys: sortKeys };

  root.Store = Store;
})(this);
