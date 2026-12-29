/*
 * dict.js — 한국어 뜻 / 영어 정의 / 발음 조회
 * 외부 무료 API를 브라우저에서 직접 호출하고, 결과는 localStorage에 캐시한다.
 *  - 한국어 번역: Google translate gtx 엔드포인트 (실패 시 MyMemory로 보조 시도)
 *  - 영어 정의·발음: Datamuse (api.dictionaryapi.dev는 서버 요청에서 Cloudflare 챌린지가 떠서 사용하지 않음)
 *  - 발음 듣기: Web Speech API (speechSynthesis)
 */
(function () {
  'use strict';

  var CACHE_KEY = 'bookmark.dict.v1';
  var MAX_CACHE = 400;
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
        // 먼저 들어온 것부터 조금 지운다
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

  /* ── 영어 정의 + 발음기호 (Datamuse) ── */
  var POS_KO = {
    n: '명사', v: '동사', adj: '형용사', adv: '부사',
    u: '기타', prep: '전치사', conj: '접속사', pron: '대명사',
    det: '한정사', intj: '감탄사', num: '수사', art: '관사', aux: '조동사'
  };

  var ARPA_TO_IPA = {
    AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'aʊ', AY: 'aɪ', B: 'b', CH: 'tʃ', D: 'd', DH: 'ð',
    EH: 'e', ER: 'ɜr', EY: 'eɪ', F: 'f', G: 'ɡ', HH: 'h', IH: 'ɪ', IY: 'i', JH: 'dʒ', K: 'k',
    L: 'l', M: 'm', N: 'n', NG: 'ŋ', OW: 'oʊ', OY: 'ɔɪ', P: 'p', R: 'r', S: 's', SH: 'ʃ', T: 't',
    TH: 'θ', UH: 'ʊ', UW: 'u', V: 'v', W: 'w', Y: 'j', Z: 'z', ZH: 'ʒ'
  };

  function arpabetToIpa(pron) {
    if (!pron) return '';
    var tokens = String(pron).trim().split(/\s+/);
    var out = '';
    for (var i = 0; i < tokens.length; i++) {
      var m = /^([A-Z]+)([012])?$/.exec(tokens[i]);
      if (!m) continue;
      var ph = ARPA_TO_IPA[m[1]];
      if (!ph) continue;
      var stress = m[2];
      if (m[1] === 'AH' && stress === '0') ph = 'ə';
      if (m[1] === 'ER' && stress === '0') ph = 'ər';
      if (stress === '1') out += 'ˈ';
      else if (stress === '2') out += 'ˌ';
      out += ph;
    }
    return out ? '/' + out + '/' : '';
  }

  function cleanDefinition(def) {
    var s = String(def || '').replace(/\s+/g, ' ').trim();
    if (s.length > 240) s = s.slice(0, 237).replace(/\s+\S*$/, '') + '…';
    return s;
  }

  function parseDatamuse(data) {
    var entry = Array.isArray(data) ? data[0] : null;
    if (!entry) return { defs: [], pron: '' };
    var defs = [];
    var list = Array.isArray(entry.defs) ? entry.defs : [];
    for (var i = 0; i < list.length && defs.length < 3; i++) {
      var raw = String(list[i] || '');
      var tab = raw.indexOf('\t');
      var pos = tab > 0 ? raw.slice(0, tab).trim() : '';
      var text = cleanDefinition(tab > 0 ? raw.slice(tab + 1) : raw);
      if (!text) continue;
      // 같은 정의가 반복되는 경우를 거른다
      var dup = defs.some(function (d) { return d.text === text; });
      if (dup) continue;
      defs.push({ pos: POS_KO[pos] || pos || '', text: text });
    }
    var pron = '';
    if (Array.isArray(entry.tags)) {
      for (var j = 0; j < entry.tags.length; j++) {
        if (typeof entry.tags[j] === 'string' && entry.tags[j].indexOf('pron:') === 0) {
          pron = entry.tags[j].slice(5).trim();
          break;
        }
      }
    }
    return { defs: defs, pron: pron };
  }

  function fetchDatamuse(word) {
    var w = normalize(word).replace(/[^a-z'\- ]/g, '');
    if (!w) return Promise.resolve({ defs: [], pron: '' });
    var url = 'https://api.datamuse.com/words?sp=' + encodeURIComponent(w) + '&md=dr&max=1';
    return fetchJson(url, 8000).then(function (data) {
      var entry = Array.isArray(data) ? data[0] : null;
      // 정확히 같은 단어의 결과만 쓴다 (비슷한 철자 단어의 정의가 섞이지 않게)
      if (entry && entry.word && normalize(entry.word) !== w) return { defs: [], pron: '' };
      return parseDatamuse(data);
    });
  }

  /* 단어 조회: { ko, defs:[{pos,text}], ipa, pron } */
  function lookupWord(word) {
    var key = 'w:' + normalize(word);
    var cached = cacheGet(key);
    if (cached) return Promise.resolve(cached);

    return Promise.allSettled([translate(word), fetchDatamuse(word)]).then(function (results) {
      var ko = results[0].status === 'fulfilled' ? results[0].value : '';
      var dm = results[1].status === 'fulfilled' ? results[1].value : { defs: [], pron: '' };
      if (!ko && !dm.defs.length) throw new Error('lookup failed');

      var result = {
        ko: ko,
        defs: dm.defs,
        ipa: arpabetToIpa(dm.pron),
        pron: dm.pron || ''
      };
      // 소유격/복수형이라 정의가 없으면 기본형으로 한 번 더 정의를 찾아 본다
      if (!result.defs.length) {
        var base = normalize(word).replace(/['’]s$/, '').replace(/s$/, '');
        if (base && base !== normalize(word) && base.length > 2) {
          return fetchDatamuse(base).then(function (baseDm) {
            if (baseDm.defs.length) { result.defs = baseDm.defs; if (!result.ipa && baseDm.pron) { result.ipa = arpabetToIpa(baseDm.pron); result.pron = baseDm.pron; } }
            result.baseForm = base;
            cacheSet(key, result);
            return result;
          }, function () {
            cacheSet(key, result);
            return result;
          });
        }
      }
      cacheSet(key, result);
      return result;
    });
  }

  var PHRASE_LIMIT = 1000;

  /* 구간 조회: { ko, truncated } */
  function lookupPhrase(text) {
    var full = String(text || '').replace(/\s+/g, ' ').trim();
    var truncated = full.length > PHRASE_LIMIT;
    var q = truncated ? full.slice(0, PHRASE_LIMIT) : full;
    var key = 'p:' + normalize(q);
    var cached = cacheGet(key);
    if (cached) return Promise.resolve({ ko: cached.ko, truncated: truncated });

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
    lookupPhrase: lookupPhrase,
    speak: speak,
    normalize: normalize,
    arpabetToIpa: arpabetToIpa
  };
})();
