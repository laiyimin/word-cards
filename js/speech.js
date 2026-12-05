/*
 * 發音：使用瀏覽器內建的語音合成（iPad 上英文預設 Samantha、中文預設美佳 Mei-Jia）。
 */
(function (root) {
  'use strict';

  var synth = root.speechSynthesis;
  var PREF_KEY = 'wc.voice';
  var prefs = { en: '', zh: '', rate: 0.9 };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) { /* 忽略 */ }

  var voices = [];
  function loadVoices() { voices = synth ? synth.getVoices() : []; }
  if (synth) {
    loadVoices();
    if (synth.addEventListener) synth.addEventListener('voiceschanged', loadVoices);
    else synth.onvoiceschanged = loadVoices;
  }

  var PREFER = {
    en: ['Samantha', 'Ava', 'Allison', 'Susan', 'Google US English', 'Microsoft Aria', 'Microsoft Jenny', 'Microsoft Zira', 'Alex'],
    zh: ['Mei-Jia', '美佳', 'Google 國語', 'Microsoft HsiaoChen', 'Microsoft HsiaoYu', 'Microsoft Hanhan', 'Microsoft Yating', 'Ting-Ting', 'Tingting']
  };
  // iOS / macOS 的搞笑語音，不拿來當預設
  var NOVELTY = /Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Deranged|Fred|Good News|Hysterical|Jester|Junior|Kathy|Organ|Ralph|Superstar|Trinoids|Whisper|Wobble|Zarvox|Grandma|Grandpa|Eddy|Flo|Reed|Rocko|Sandy|Shelley/;

  function listFor(lang) {
    return voices.filter(function (v) {
      return lang === 'en' ? /^en[-_]/i.test(v.lang) : /^(zh|cmn)[-_]/i.test(v.lang);
    });
  }

  function pick(lang) {
    var list = listFor(lang);
    if (prefs[lang]) {
      for (var i = 0; i < list.length; i++) if (list[i].voiceURI === prefs[lang]) return list[i];
    }
    var regionRe = lang === 'en' ? /en[-_]US/i : /zh[-_](TW|Hant)/i;
    var normal = list.filter(function (v) { return !NOVELTY.test(v.name); });
    var regional = normal.filter(function (v) { return regionRe.test(v.lang); });
    var pools = [regional, normal, list];
    for (var p = 0; p < pools.length; p++) {
      var pool = pools[p];
      for (var n = 0; n < PREFER[lang].length; n++) {
        for (var k = 0; k < pool.length; k++) if (pool[k].name.indexOf(PREFER[lang][n]) >= 0) return pool[k];
      }
      if (pool.length) return pool[0];
    }
    return null;
  }

  function speak(text, lang, opt) {
    opt = opt || {};
    if (!synth || !text) return;
    var u = new SpeechSynthesisUtterance(text);
    var v = pick(lang);
    if (v) u.voice = v;
    u.lang = v ? v.lang : (lang === 'en' ? 'en-US' : 'zh-TW');
    var base = prefs.rate || 0.9;
    u.rate = opt.rate || (opt.slow ? Math.max(0.4, base * 0.6) : base);
    if (opt.onend) u.onend = opt.onend;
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

  // iOS 規定第一次發音要在使用者點擊時發生：第一次點擊時先送出一段無聲語音解鎖
  var unlocked = false;
  function unlock() {
    if (unlocked || !synth) return;
    unlocked = true;
    var u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    synth.speak(u);
  }
  document.addEventListener('touchend', unlock, { capture: true, once: true });
  document.addEventListener('click', unlock, { capture: true, once: true });

  root.Speech = {
    supported: !!synth,
    speak: speak,
    spell: spell,
    stop: function () { if (synth) synth.cancel(); },
    voices: function (lang) { return listFor(lang); },
    current: function (lang) { return pick(lang); },
    get prefs() { return Object.assign({}, prefs); },
    setPref: function (patch) {
      Object.assign(prefs, patch);
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    },
    onVoices: function (fn) {
      if (!synth) return;
      if (synth.addEventListener) synth.addEventListener('voiceschanged', fn);
    }
  };
})(this);
