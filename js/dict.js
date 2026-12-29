/*
 * dict.js — 한국어 뜻 / 해석 조회와 발음 듣기
 * 외부 무료 API를 브라우저에서 직접 호출하고, 결과는 localStorage에 캐시한다.
 *  - 한국어 번역: Google translate gtx 엔드포인트 (실패 시 MyMemory로 보조 시도)
 *  - 발음 듣기: Web Speech API (speechSynthesis)
 */
(function () {
  'use strict';

  var CACHE_KEY = 'bookmark.dict.v2';
  var MAX_CACHE = 400;
  var PHRASE_LIMIT = 1000; // 번역 API에 보낼 수 있는 최대 글자 수 (URL 길이 한도)
  var memCache = null;

  function loadCache() {
    if (memCache) return memCache;
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      memCache = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
      memCache = {};
    }
    return memCache;
  }

  function saveCache() {
    try {
      var c = loadCache();
      var keys = Object.keys(c);
      if (keys.length > MAX_CACHE) {
        for (var i = 0; i < keys.length - MAX_CACHE + 20; i++) delete c[keys[i]];
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(c));
    } catch (e) { /* 저장 공간이 없으면 이번 세션 메모리 캐시만 쓴다 */ }
  }

  function cacheGet(key) {
    var c = loadCache();
    return Object.prototype.hasOwnProperty.call(c, key) ? c[key] : null;
  }

  function cacheSet(key, value) {
    var c = loadCache();
    c[key] = value;
    saveCache();
  }

  function normalize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[\u2018\u2019\u02bc`´]/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function fetchJson(url, timeoutMs) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 9000);
    return fetch(url, { method: 'GET', signal: ctrl.signal, credentials: 'omit' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) { clearTimeout(timer); return data; },
            function (err) { clearTimeout(timer); throw err; });
  }

  /* ── 한국어 번역 ── */
  function googleTranslate(text) {
    var url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ko&dt=t&q=' +
      encodeURIComponent(text);
    return fetchJson(url, 9000).then(function (data) {
      if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('bad google response');
      var out = data[0].map(function (seg) {
        return (seg && typeof seg[0] === 'string') ? seg[0] : '';
      }).join('').trim();
      if (!out) throw new Error('empty google response');
      return out;
    });
  }

  function myMemoryTranslate(text) {
    var url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) + '&langpair=en|ko';
    return fetchJson(url, 9000).then(function (data) {
      var out = data && data.responseData && data.responseData.translatedText;
      if (!out || typeof out !== 'string') throw new Error('bad mymemory response');
      if (/MYMEMORY WARNING|QUERY LENGTH LIMIT|PLEASE SELECT|INVALID/i.test(out)) throw new Error('mymemory quota');
      return out.trim();
    });
  }

  function translate(text) {
    return googleTranslate(text).catch(function (err) {
      return myMemoryTranslate(text).catch(function () { throw err; });
    });
  }

  /* 단어 조회: { ko } */
  function lookupWord(word) {
    var key = 'w:' + normalize(word);
    var cached = cacheGet(key);
    if (cached && cached.ko) return Promise.resolve({ ko: cached.ko });

    return translate(word).then(function (ko) {
      var result = { ko: ko };
      cacheSet(key, result);
      return result;
    });
  }

  /* 구간·문장 조회: { ko, truncated } */
  function lookupText(text) {
    var full = String(text || '').replace(/\s+/g, ' ').trim();
    var truncated = full.length > PHRASE_LIMIT;
    var q = truncated ? full.slice(0, PHRASE_LIMIT) : full;
    var key = 'p:' + normalize(q);
    var cached = cacheGet(key);
    if (cached && cached.ko) return Promise.resolve({ ko: cached.ko, truncated: truncated });

    return translate(q).then(function (ko) {
      cacheSet(key, { ko: ko });
      return { ko: ko, truncated: truncated };
    });
  }

  /* ── 발음 듣기 ── */
  var voicesWarmed = false;
  function speak(text) {
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
      return false;
    }
    try {
      var synth = window.speechSynthesis;
      if (!voicesWarmed) {
        voicesWarmed = true;
        try { synth.getVoices(); } catch (e) { /* 무시 */ }
      }
      synth.cancel();
      var utter = new window.SpeechSynthesisUtterance(String(text));
      utter.lang = 'en-US';
      utter.rate = 0.92;
      utter.pitch = 1;
      var voices = [];
      try { voices = synth.getVoices() || []; } catch (e) { voices = []; }
      var voice = null;
      for (var i = 0; i < voices.length; i++) {
        if (/^en[-_]US/i.test(voices[i].lang)) { voice = voices[i]; break; }
      }
      if (!voice) {
        for (var j = 0; j < voices.length; j++) {
          if (/^en/i.test(voices[j].lang)) { voice = voices[j]; break; }
        }
      }
      if (voice) utter.voice = voice;
      synth.speak(utter);
      return true;
    } catch (e) {
      return false;
    }
  }

  window.ReaderDict = {
    lookupWord: lookupWord,
    lookupText: lookupText,
    speak: speak,
    normalize: normalize
  };
})();
