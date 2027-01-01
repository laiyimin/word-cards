/*
 * 發音
 * - 英文單字：優先播放真人錄音（Wiktionary / Wikimedia Commons，美式優先），找不到時改用合成語音。
 * - 合成語音：瀏覽器內建語音合成，自動挑這台裝置上最清楚的語音
 *   （高品質 Premium > 加強版 Enhanced > 一般），英文優先美式、中文優先台灣。
 */
(function (root) {
  'use strict';

  var synth = root.speechSynthesis;
  var PREF_KEY = 'wc.voice';
  var prefs = { en: '', zh: '', rate: 0.9, human: true };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) { /* 忽略 */ }

  // ======================================================================
  // 合成語音
  // ======================================================================
  var voices = [];
  function loadVoices() { voices = synth ? synth.getVoices() : []; }
  if (synth) {
    loadVoices();
    if (synth.addEventListener) synth.addEventListener('voiceschanged', loadVoices);
    else synth.onvoiceschanged = loadVoices;
  }

  var PREFER = {
    en: ['Ava', 'Zoe', 'Samantha', 'Allison', 'Evan', 'Nathan', 'Susan', 'Tom',
      'Microsoft Ava', 'Microsoft Jenny', 'Microsoft Aria', 'Google US English', 'Microsoft Zira'],
    zh: ['Mei-Jia', 'Meijia', '美佳', 'Microsoft HsiaoChen', 'Microsoft HsiaoYu', 'Google 國語',
      'Microsoft Hanhan', 'Microsoft Yating']
  };
  // 搞笑或特效語音，不拿來當預設
  var NOVELTY = /Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Deranged|Fred|Good News|Hysterical|Jester|Junior|Kathy|Organ|Ralph|Superstar|Trinoids|Whisper|Wobble|Zarvox|Grandma|Grandpa|Eddy|Flo|Reed|Rocko|Sandy|Shelley/;

  function listFor(lang) {
    return voices.filter(function (v) {
      return lang === 'en' ? /^en[-_]/i.test(v.lang) : /^(zh|cmn)[-_]/i.test(v.lang);
    });
  }

  // 3 = 高品質（Premium / 雲端 Natural），2 = 加強版，1 = 一般，0 = 精簡版
  function quality(v) {
    var s = v.name + ' ' + v.voiceURI;
    if (/premium|高品質|natural|neural/i.test(s)) return 3;
    if (/enhanced|加強/i.test(s)) return 2;
    if (/compact|精簡/i.test(s)) return 0;
    return 1;
  }

  function score(v, lang) {
    var regionRe = lang === 'en' ? /en[-_]US/i : /zh[-_](TW|Hant)/i;
    var names = PREFER[lang];
    var idx = -1;
    for (var i = 0; i < names.length; i++) if (v.name.indexOf(names[i]) >= 0) { idx = i; break; }
    return (regionRe.test(v.lang) ? 1000 : 0) + quality(v) * 100 + (idx >= 0 ? 50 - idx : 0) + (v.localService ? 1 : 0);
  }

  function pick(lang) {
    var list = listFor(lang);
    if (prefs[lang]) {
      for (var i = 0; i < list.length; i++) if (list[i].voiceURI === prefs[lang]) return list[i];
    }
    var normal = list.filter(function (v) { return !NOVELTY.test(v.name); });
    if (!normal.length) return list[0] || null;
    return normal.slice().sort(function (a, b) { return score(b, lang) - score(a, lang); })[0];
  }

  function speak(text, lang, opt) {
    opt = opt || {};
    if (!synth || !text) return;
    stopAudio();
    var u = new SpeechSynthesisUtterance(text);
    var v = pick(lang);
    if (v) u.voice = v;
    u.lang = v ? v.lang : (lang === 'en' ? 'en-US' : 'zh-TW');
    var base = prefs.rate || 0.9;
    u.rate = opt.rate || (opt.slow ? Math.max(0.4, base * 0.6) : base);
    // Safari 在 cancel 之後立刻 speak 偶爾會沒聲音，所以正在講話時稍等一下
    if (synth.speaking || synth.pending) {
      synth.cancel();
      setTimeout(function () { synth.speak(u); }, 60);
    } else {
      synth.speak(u);
    }
  }

  // 逐字母念：apple → A, P, P, L, E（大寫才會念成字母名稱）
  function spell(word) {
    var parts = String(word).split(/\s+/).map(function (w) {
      return w.replace(/[^A-Za-z]/g, '').toUpperCase().split('').join(', ');
    }).filter(Boolean);
    if (parts.length) speak(parts.join('. '), 'en', { rate: 0.7 });
  }

  // ======================================================================
  // 真人錄音：英文維基詞典（Wiktionary）頁面上的發音檔，存放在 Wikimedia Commons（CC 授權）
  // ======================================================================
  var WIKT_API = 'https://en.wiktionary.org/w/api.php?action=query&format=json&formatversion=2&origin=*' +
    '&redirects=1&generator=images&gimlimit=100&prop=imageinfo&iiprop=url&titles=';
  var CACHE_KEY = 'wc.rec';
  var RETRY_MISSING = 30 * 864e5; // 查不到的字，30 天後再查一次
  var RETRY_BAD = 864e5;          // 檔案播放失敗，1 天後再試
  var cache = {};
  try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { cache = {}; }
  var saveTimer = null;
  function saveCache() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (e) { /* 存不下就算了 */ }
    }, 300);
  }

  var audio = typeof Audio !== 'undefined' ? new Audio() : null;
  if (audio) audio.preload = 'auto';
  var pending = {};
  var playToken = 0;

  function keyOf(text) { return String(text || '').trim().toLowerCase().replace(/\s+/g, ' '); }
  function lookupable(k) { return /^[a-z][a-z' -]{0,40}$/.test(k) && k.split(' ').length <= 3; }

  function known(k) {
    var c = cache[k];
    if (!c) return null;
    if (c.u) return c.u;
    return Date.now() - c.t < (c.bad ? RETRY_BAD : RETRY_MISSING) ? '' : null;
  }

  function norm(s) { return s.toLowerCase().replace(/[_\s-]+/g, ' ').trim(); }

  // 從詞典頁面用到的檔案中挑發音檔：美式 > Lingua Libre 英語 > 其他英語口音 > 英式
  function pickAudio(pages, k) {
    var want = norm(k);
    var best = null;
    (pages || []).forEach(function (p) {
      var name = String(p.title || '').replace(/^File:/i, '');
      var url = p.imageinfo && p.imageinfo[0] && p.imageinfo[0].url;
      if (!url || !/\.(ogg|oga|wav|mp3|flac|opus)$/i.test(name)) return;
      var rank;
      if (/^en-us-/i.test(name)) rank = 0;
      else if (/^LL-Q1860 \(eng\)/i.test(name)) rank = 1;
      else if (/^en-(uk|gb)-/i.test(name)) rank = 3;
      else if (/^en-/i.test(name)) rank = 2;
      else return; // 其他語言
      var base = norm(name.replace(/\.[a-z0-9]+$/i, ''));
      if (base.indexOf(want) < 0) return; // 檔名要包含這個字，避免拿到別的字
      if (base.slice(-want.length) === want) rank -= 0.5; // 檔名以這個字結尾，最可能就是它
      if (!best || rank < best.rank || (rank === best.rank && name.length < best.name.length)) {
        best = { rank: rank, name: name, url: url.split('?')[0] };
      }
    });
    if (!best) return '';
    // ogg / flac 不是每台 iPad 都能播，改用 Wikimedia 自動轉好的 mp3
    if (/\.(ogg|oga|flac|opus)$/i.test(best.url)) {
      var m = best.url.match(/^(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons)\/(.+\/)([^\/]+)$/);
      if (!m) return '';
      return m[1] + '/transcoded/' + m[2] + m[3] + '/' + m[3] + '.mp3';
    }
    return best.url;
  }

  function lookup(text) {
    var k = keyOf(text);
    if (!lookupable(k)) return Promise.resolve('');
    var hit = known(k);
    if (hit !== null) return Promise.resolve(hit);
    if (pending[k]) return pending[k];
    // 詞典的頁面名稱分大小寫：一般字是小寫，星期、月份等是大寫開頭，兩個都查
    var titles = [k];
    var cap = k.charAt(0).toUpperCase() + k.slice(1);
    if (cap !== k) titles.push(cap);
    pending[k] = fetch(WIKT_API + encodeURIComponent(titles.join('|')))
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (j) {
        var u = pickAudio(j.query && j.query.pages, k);
        cache[k] = { u: u, t: Date.now() };
        saveCache();
        return u;
      })
      .catch(function () { return ''; }) // 網路問題不記錄，下次再查
      .then(function (u) { delete pending[k]; return u; });
    return pending[k];
  }

  // 事先查好一批字，複習時就不用等
  var queue = [];
  var running = 0;
  function prefetch(words) {
    (words || []).forEach(function (w) {
      var k = keyOf(w);
      if (lookupable(k) && known(k) === null && !pending[k] && queue.indexOf(k) < 0) queue.push(k);
    });
    pump();
  }
  function pump() {
    while (running < 3 && queue.length) {
      running++;
      lookup(queue.shift()).then(function () { running--; pump(); });
    }
  }

  function stopAudio() {
    playToken++;
    if (audio && !audio.paused) audio.pause();
  }

  function playUrl(url, text, opt) {
    if (synth && (synth.speaking || synth.pending)) synth.cancel();
    var token = ++playToken;
    var rate = opt.slow ? 0.7 : 1;
    audio.onerror = function () {
      if (token !== playToken) return;
      cache[keyOf(text)] = { u: '', t: Date.now(), bad: true }; // 檔案播不了：先改用合成語音，明天再試
      saveCache();
      speak(text, 'en', opt);
    };
    audio.src = url;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
    if ('preservesPitch' in audio) audio.preservesPitch = true;
    else if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
    var p = audio.play();
    if (p && p.catch) {
      p.catch(function (e) {
        if (token !== playToken || (e && e.name === 'AbortError')) return;
        speak(text, 'en', opt); // 例如瀏覽器不允許自動播放
      });
    }
  }

  // 念英文單字：有真人錄音就放錄音，沒有就用合成語音
  function sayWord(text, opt) {
    opt = opt || {};
    if (!text) return;
    var k = keyOf(text);
    if (!prefs.human || !audio || !lookupable(k)) { speak(text, 'en', opt); return; }
    var hit = known(k);
    if (hit) { playUrl(hit, text, opt); return; }
    if (hit === '') { speak(text, 'en', opt); return; }
    // 還沒查過：最多等 1.2 秒，查不到就先用合成語音
    var token = ++playToken;
    var settled = false;
    var timer = setTimeout(function () {
      if (settled || token !== playToken) return;
      settled = true;
      speak(text, 'en', opt);
    }, 1200);
    lookup(text).then(function (u) {
      if (settled || token !== playToken) return;
      settled = true;
      clearTimeout(timer);
      if (u) playUrl(u, text, opt); else speak(text, 'en', opt);
    });
  }

  function hasRecording(text) { return !!known(keyOf(text)); }

  // ======================================================================
  // iPad 解鎖：第一次點擊時先放一段無聲語音和無聲音檔，
  // 之後換單字時程式才可以直接出聲。
  // ======================================================================
  function silentWavUrl() {
    var n = 400;
    var buf = new Uint8Array(44 + n);
    var dv = new DataView(buf.buffer);
    function str(o, s) { for (var i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); }
    str(0, 'RIFF'); dv.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
    str(36, 'data'); dv.setUint32(40, n, true);
    buf.fill(128, 44);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  var unlocked = false;
  function unlock() {
    if (unlocked) return;
    unlocked = true;
    if (synth) {
      var u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      synth.speak(u);
    }
    if (audio && audio.paused && !audio.src) {
      try {
        audio.src = silentWavUrl();
        var p = audio.play();
        if (p && p.catch) p.catch(function () { /* 忽略 */ });
      } catch (e) { /* 忽略 */ }
    }
  }
  document.addEventListener('touchend', unlock, { capture: true, once: true });
  document.addEventListener('click', unlock, { capture: true, once: true });

  root.Speech = {
    supported: !!synth,
    speak: speak,
    sayWord: sayWord,
    spell: spell,
    prefetch: prefetch,
    hasRecording: hasRecording,
    stop: function () { stopAudio(); if (synth) synth.cancel(); },
    voices: function (lang) { return listFor(lang); },
    current: function (lang) { return pick(lang); },
    quality: quality,
    get prefs() { return Object.assign({}, prefs); },
    setPref: function (patch) {
      Object.assign(prefs, patch);
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    },
    onVoices: function (fn) {
      if (synth && synth.addEventListener) synth.addEventListener('voiceschanged', fn);
    }
  };
})(this);
