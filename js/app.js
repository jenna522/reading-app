/*
 * app.js — 책갈피: 원서 읽기
 * 화면 전환, 업로드, 읽기(밑줄 단어·구간 선택), 보관함, 복습을 담당한다.
 */
(function () {
  'use strict';

  /* 조용한 실패를 막기 위한 오류 기록 (콘솔 오류 점검용) */
  window.__readerErrors = [];
  window.addEventListener('error', function (e) {
    try { window.__readerErrors.push(String((e && e.message) || e)); } catch (err) { /* 무시 */ }
  });
  window.addEventListener('unhandledrejection', function (e) {
    try { window.__readerErrors.push('rejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason) || '')); } catch (err) { /* 무시 */ }
  });

  var STORE_KEY = 'bookmark.library.v1';

  var SAMPLE_PARAGRAPHS = [
    'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
    'However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.'
  ];

  var ICONS = {
    speaker: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M15.5 9a4.4 4.4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.4L5 21V4.5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    bookmarkOn: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.4L5 21V4.5a1 1 0 0 1 1-1z" fill="currentColor" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    arrowRight: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  /* ── 작은 도우미 ── */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function h(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k.indexOf('on') === 0 && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      if (Array.isArray(c)) {
        for (var j = 0; j < c.length; j++) {
          if (c[j] == null || c[j] === false) continue;
          node.appendChild(typeof c[j] === 'string' ? document.createTextNode(c[j]) : c[j]);
        }
      } else {
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function icon(name) {
    var holder = document.createElement('div');
    holder.innerHTML = ICONS[name];
    return holder.firstElementChild;
  }

  function prefersReducedMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function cleanName(name) {
    var n = String(name || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!n) return '이름 없는 책';
    return n.length > 60 ? n.slice(0, 58) + '…' : n;
  }

  function isPdfFile(f) {
    return !!f && ((f.type && f.type.indexOf('pdf') !== -1) || /\.pdf$/i.test(f.name || ''));
  }
  function isImageFile(f) {
    return !!f && ((f.type && f.type.indexOf('image/') === 0) || /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(f.name || ''));
  }

  /* ── 상태 ── */
  var state = {
    view: 'home',
    doc: null,          // { kind, title, pageCount, current, pdf?, pages?, cache }
    pageData: null,     // { paragraphs, baseOffsets, plainText }
    words: [],          // [{ index, text, start, end, sent }]
    sentences: [],      // [{ index, text, start, end, para }]
    sel: null,          // { anchor, focus }
    sheetToken: 0,
    pageToken: 0,
    libFilter: 'all',
    libQuery: '',
    review: null,
    cdn: { pdf: 'loading', tess: 'loading' }
  };

  var scrollPos = { home: 0, reader: 0, library: 0, review: 0 };
  var statusRetryHandler = null;
  var toastTimer = null;

  /* ── 토스트 ── */
  function showToast(message, opts) {
    opts = opts || {};
    var toast = $('#toast');
    toast.innerHTML = '';
    toast.appendChild(h('span', { text: message }));
    var hasAction = false;
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      hasAction = true;
      toast.appendChild(h('span', { class: 'sep', 'aria-hidden': 'true' }));
      toast.appendChild(h('button', {
        type: 'button',
        text: opts.actionLabel,
        onclick: function () { hideToast(); opts.onAction(); }
      }));
    }
    toast.classList.toggle('has-action', hasAction);
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, opts.duration || (hasAction ? 6000 : 2800));
  }

  function hideToast() {
    clearTimeout(toastTimer);
    $('#toast').classList.remove('show');
  }

  /* ── 보관함 저장소 ── */
  var library = loadLibrary();

  function loadLibrary() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (x) {
        return x && typeof x === 'object' && x.id && typeof x.text === 'string' && (x.type === 'word' || x.type === 'phrase' || x.type === 'sentence');
      });
    } catch (e) { return []; }
  }

  function saveLibrary() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(library)); }
    catch (e) { showToast('보관함을 저장하지 못했어요. 저장 공간을 확인해 주세요.'); }
  }

  function itemKey(type, text) { return type + '|' + ReaderDict.normalize(text); }

  function findSaved(type, text) {
    var k = itemKey(type, text);
    for (var i = 0; i < library.length; i++) {
      if (library[i].key === k) return library[i];
    }
    return null;
  }

  function saveItem(data) {
    var k = itemKey(data.type, data.text);
    if (findSaved(data.type, data.text)) return null;
    var item = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      key: k,
      type: data.type,
      text: String(data.text).slice(0, 1500),
      ko: data.ko || '',
      source: data.source || '',
      createdAt: new Date().toISOString()
    };
    library.unshift(item);
    saveLibrary();
    updateLibCounts();
    return item;
  }

  function deleteItem(id) {
    for (var i = 0; i < library.length; i++) {
      if (library[i].id === id) {
        var removed = library.splice(i, 1)[0];
        saveLibrary();
        updateLibCounts();
        renderLibrary();
        return { item: removed, index: i };
      }
    }
    return null;
  }

  function restoreItem(entry) {
    if (!entry || !entry.item) return;
    var dup = library.some(function (x) { return x.key === entry.item.key; });
    if (dup) { showToast('이미 보관함에 있어요'); return; }
    var idx = Math.min(entry.index, library.length);
    library.splice(idx, 0, entry.item);
    saveLibrary();
    updateLibCounts();
    renderLibrary();
    showToast('되돌렸어요');
  }

  function updateLibCounts() {
    var total = library.length;
    var words = 0, sentences = 0, phrases = 0;
    for (var i = 0; i < library.length; i++) {
      var t = library[i].type;
      if (t === 'word') words++;
      else if (t === 'sentence') sentences++;
      else phrases++;
    }
    var badge = $('#libCount');
    badge.textContent = String(total);
    badge.hidden = total === 0;
    $('#libTotal').textContent = total ? total + '개' : '';
    $('#chipNall').textContent = String(total);
    $('#chipNword').textContent = String(words);
    $('#chipNsentence').textContent = String(sentences);
    $('#chipNphrase').textContent = String(phrases);
    $('#startReview').disabled = total === 0;
  }

  /* ── 화면 전환 ── */
  function setView(view, opts) {
    opts = opts || {};
    if (state.view !== view) scrollPos[state.view] = window.scrollY;
    state.view = view;
    $('#viewHome').hidden = view !== 'home';
    $('#viewReader').hidden = view !== 'reader';
    $('#viewLibrary').hidden = view !== 'library';
    $('#viewReview').hidden = view !== 'review';
    var onReadTab = (view === 'home' || view === 'reader');
    $('#tabRead').setAttribute('aria-selected', String(onReadTab));
    $('#tabLibrary').setAttribute('aria-selected', String(view === 'library' || view === 'review'));
    if (opts.top) scrollPos[view] = 0;
    window.scrollTo(0, opts.top ? 0 : (scrollPos[view] || 0));
    if (view !== 'reader') closeSheet({ silent: true });
  }

  function goReadTab() {
    state.review = null;
    if (state.doc) setView('reader');
    else setView('home');
  }

  function goHome() {
    state.review = null;
    setView('home', { top: true });
  }

  function openLibrary() {
    state.review = null;
    renderLibrary();
    setView('library', { top: true });
  }

  /* ── CDN 상태 배너 ── */
  function preloadEngines() {
    state.cdn.pdf = 'loading';
    state.cdn.tess = 'loading';
    updateCdnBanner();
    ReaderOCR.ensurePdfJs().then(function () {
      state.cdn.pdf = 'ok';
      updateCdnBanner();
    }, function () {
      state.cdn.pdf = 'error';
      updateCdnBanner();
    });
    ReaderOCR.ensureTesseract().then(function () {
      state.cdn.tess = 'ok';
      updateCdnBanner();
    }, function () {
      state.cdn.tess = 'error';
      updateCdnBanner();
    });
  }

  function updateCdnBanner() {
    var pdf = state.cdn.pdf, tess = state.cdn.tess;
    var wrap = $('#cdnBannerWrap');
    if (pdf === 'error' || tess === 'error') {
      var text;
      if (pdf === 'error' && tess === 'error') {
        text = 'PDF·사진 글자 인식 엔진을 불러오지 못했어요. 인터넷 연결을 확인해 주세요. 샘플 문장과 보관함은 그대로 쓸 수 있어요.';
      } else if (pdf === 'error') {
        text = 'PDF 읽기 엔진을 불러오지 못했어요. 사진과 샘플 문장은 그대로 쓸 수 있어요.';
      } else {
        text = '사진 글자 인식 엔진을 불러오지 못했어요. PDF와 샘플 문장은 그대로 쓸 수 있어요.';
      }
      $('#cdnBannerText').textContent = text;
      wrap.hidden = false;
    } else {
      wrap.hidden = true;
    }
  }

  /* ── 첫 화면 ── */
  function showHomeAlert(title, detail) {
    $('#homeAlertTitle').textContent = title;
    $('#homeAlertDetail').textContent = detail || '';
    $('#homeAlert').hidden = false;
  }

  function hideHomeAlert() { $('#homeAlert').hidden = true; }

  function setBtnBusy(btn, busy, label) {
    if (busy) {
      if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = label || '처리 중…';
    } else {
      btn.disabled = false;
      if (btn.dataset.origHtml) {
        btn.innerHTML = btn.dataset.origHtml;
        delete btn.dataset.origHtml;
      }
    }
  }

  function uploadErrorInfo(err, kind) {
    var code = (err && err.code) || '';
    if (code === 'cdn') {
      if (kind === 'pdf') return { title: 'PDF 읽기 엔진을 불러오지 못했어요', detail: '인터넷 연결을 확인한 뒤 다시 시도해 주세요. 샘플 문장과 보관함은 그대로 쓸 수 있어요.' };
      return { title: '글자 인식 엔진을 불러오지 못했어요', detail: '인터넷 연결을 확인한 뒤 다시 시도해 주세요. 샘플 문장과 보관함은 그대로 쓸 수 있어요.' };
    }
    if (code === 'password') return { title: '암호가 걸린 PDF예요', detail: '암호를 풀어서 저장한 PDF를 다시 올려 주세요.' };
    if (code === 'pdf') return { title: 'PDF를 열지 못했어요', detail: '파일이 손상되었거나 PDF가 아닐 수 있어요. 다른 파일로 다시 시도해 주세요.' };
    if (code === 'image') return { title: '사진을 열지 못했어요', detail: '다른 사진으로 다시 시도해 주세요. 아이폰의 HEIC 사진은 JPEG로 변환하면 잘 열려요.' };
    return { title: '파일을 열지 못했어요', detail: '다른 파일로 다시 시도해 주세요.' };
  }

  function routeFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return false;
    for (var i = 0; i < list.length; i++) {
      if (isPdfFile(list[i])) { openPdfFile(list[i]); return true; }
    }
    var imgs = list.filter(isImageFile);
    if (imgs.length) { openImageFiles(imgs); return true; }
    showHomeAlert('이 파일은 열 수 없어요', 'PDF 파일이나 사진(JPG, PNG 등)을 올려 주세요.');
    return false;
  }

  function openPdfFile(file) {
    hideHomeAlert();
    var btn = $('#pdfBtn');
    setBtnBusy(btn, true, 'PDF 여는 중…');
    ReaderOCR.openPdf(file).then(function (pdf) {
      if (state.doc && state.doc.pdf) { try { state.doc.pdf.destroy(); } catch (e) { /* 무시 */ } }
      state.doc = {
        kind: 'pdf',
        title: cleanName(file.name),
        pageCount: pdf.numPages,
        current: 0,
        pdf: pdf,
        cache: {}
      };
      setBtnBusy(btn, false);
      renderDocHeader();
      setView('reader', { top: true });
      showPage(0);
    }, function (err) {
      setBtnBusy(btn, false);
      var info = uploadErrorInfo(err, 'pdf');
      showHomeAlert(info.title, info.detail);
    });
  }

  function openImageFiles(files) {
    hideHomeAlert();
    if (state.doc && state.doc.pdf) { try { state.doc.pdf.destroy(); } catch (e) { /* 무시 */ } }
    var title = files.length === 1 ? cleanName(files[0].name) : '사진 ' + files.length + '장';
    state.doc = {
      kind: 'images',
      title: title,
      pageCount: files.length,
      current: 0,
      pages: files.map(function (f) { return { file: f, name: f.name || '' }; }),
      cache: {}
    };
    renderDocHeader();
    setView('reader', { top: true });
    showPage(0);
  }

  function openSample() {
    hideHomeAlert();
    if (state.doc && state.doc.pdf) { try { state.doc.pdf.destroy(); } catch (e) { /* 무시 */ } }
    state.doc = {
      kind: 'sample',
      title: '샘플 문장 · 오만과 편견',
      pageCount: 1,
      current: 0,
      cache: {}
    };
    renderDocHeader();
    setView('reader', { top: true });
    showPage(0);
  }

  /* ── 읽기 화면 머리말 / 쪽 이동 ── */
  function renderDocHeader() {
    var doc = state.doc;
    if (!doc) return;
    $('#docTitle').textContent = doc.title;
    document.title = doc.title + ' — 책갈피';
    var multi = doc.pageCount > 1;
    $('#pageNavTop').hidden = !multi;
    $('#pagerBottom').hidden = !multi;
    updatePageNav();
  }

  function updatePageNav() {
    var doc = state.doc;
    if (!doc) return;
    var label = (doc.current + 1) + ' / ' + doc.pageCount;
    $('#pageLabel').textContent = label;
    $('#pageLabelBottom').textContent = label;
    var atStart = doc.current <= 0;
    var atEnd = doc.current >= doc.pageCount - 1;
    $('#prevTop').disabled = atStart;
    $('#prevBottom').disabled = atStart;
    $('#nextTop').disabled = atEnd;
    $('#nextBottom').disabled = atEnd;
  }

  function goPage(delta) {
    var doc = state.doc;
    if (!doc) return;
    var next = doc.current + delta;
    if (next < 0 || next >= doc.pageCount) return;
    showPage(next);
  }

  /* ── 쪽 상태 표시 ── */
  function showStatus(opts) {
    var box = $('#pageStatus');
    box.hidden = false;
    box.classList.toggle('is-error', !!opts.error);
    box.classList.toggle('is-empty', !!opts.empty);
    $('#statusSpinner').style.display = opts.spinner === false ? 'none' : '';
    $('#statusTitle').textContent = opts.title || '';
    $('#statusDetail').textContent = opts.detail || '';
    $('#statusNote').textContent = opts.note || '';
    var progWrap = $('#statusProgressWrap');
    if (typeof opts.progress === 'number' && isFinite(opts.progress)) {
      progWrap.hidden = false;
      var pct = Math.round(Math.max(0, Math.min(1, opts.progress)) * 100);
      $('#statusProgressFill').style.width = pct + '%';
      progWrap.setAttribute('aria-label', '진행 ' + pct + '%');
    } else {
      progWrap.hidden = true;
    }
    var retry = $('#statusRetry');
    retry.hidden = !opts.retry;
    statusRetryHandler = opts.retry || null;
  }

  function ocrStatusText(info, isPdf) {
    var phase = info && info.phase;
    var ratio = (info && typeof info.ratio === 'number') ? info.ratio : null;
    var pct = ratio == null ? '' : ' ' + Math.round(ratio * 100) + '%';
    if (phase === 'render') {
      return { title: '글자를 읽을 그림을 준비하고 있어요', detail: isPdf ? '스캔한 쪽을 그림으로 그려서 인식해요' : '사진을 정리하고 있어요', ratio: null };
    }
    if (phase === 'core') return { title: '글자 인식 엔진을 준비하고 있어요', detail: '처음 한 번만 잠시 걸려요' + pct, ratio: ratio };
    if (phase === 'lang') return { title: '영어 글자 데이터를 불러오고 있어요', detail: '처음 한 번만 잠시 걸려요' + pct, ratio: ratio };
    if (phase === 'init') return { title: '글자 인식 엔진을 준비하고 있어요', detail: '이제 곧 읽기 시작해요' + pct, ratio: ratio };
    if (phase === 'recognize') return { title: '사진에서 글자를 읽고 있어요', detail: '인식한 부분' + pct, ratio: ratio };
    return { title: '사진에서 글자를 읽고 있어요', detail: pct, ratio: ratio };
  }

  function pageErrorInfo(code) {
    if (code === 'cdn') return { title: '글자 인식 엔진을 불러오지 못했어요', detail: '인터넷 연결을 확인한 뒤 다시 시도해 주세요.' };
    if (code === 'image') return { title: '사진을 열지 못했어요', detail: '다른 사진으로 다시 시도해 주세요. 아이폰의 HEIC 사진은 JPEG로 변환하면 잘 열려요.' };
    if (code === 'ocr-timeout') return { title: '글자 인식이 오래 걸리고 있어요', detail: '사진이 너무 크거나 인터넷이 느릴 수 있어요. 잠시 뒤 다시 시도해 주세요.' };
    if (code === 'password') return { title: '암호가 걸린 PDF예요', detail: '암호를 풀어 저장한 PDF로 다시 시도해 주세요.' };
    if (code === 'pdf') return { title: 'PDF 쪽을 열지 못했어요', detail: '파일이 손상되었을 수 있어요. 다른 PDF로 다시 시도해 주세요.' };
    return { title: '글자를 읽지 못했어요', detail: '인터넷 연결을 확인한 뒤 다시 시도해 주세요. 사진이 흐리거나 기울어졌다면 밝게 다시 찍어 보세요.' };
  }

  function showPageEmpty() {
    $('#pageText').innerHTML = '';
    $('#paper').setAttribute('aria-busy', 'false');
    showStatus({
      title: '이 쪽에서는 글자를 찾지 못했어요',
      detail: '사진이 흐리거나 기울어졌다면 밝게 다시 찍어 보세요. 스캔한 PDF는 해상도가 높을수록 잘 읽혀요.',
      spinner: false,
      empty: true,
      retry: function () { showPage(state.doc.current, true); }
    });
  }

  function showPageError(err, retry) {
    var info = pageErrorInfo(err && err.code);
    $('#pageText').innerHTML = '';
    $('#paper').setAttribute('aria-busy', 'false');
    showStatus({ title: info.title, detail: info.detail, spinner: false, error: true, retry: retry });
  }

  /* ── 쪽 불러오기 ── */
  function buildPageData(paragraphs) {
    var clean = paragraphs.map(function (p) { return String(p || '').replace(/\s+/g, ' ').trim(); }).filter(Boolean);
    var baseOffsets = [];
    var plain = '';
    for (var i = 0; i < clean.length; i++) {
      baseOffsets.push(plain.length);
      plain += clean[i];
      if (i < clean.length - 1) plain += '\n\n';
    }
    return { paragraphs: clean, baseOffsets: baseOffsets, plainText: plain };
  }

  function showPage(n, force) {
    var doc = state.doc;
    if (!doc) return;
    n = Math.max(0, Math.min(doc.pageCount - 1, n));
    doc.current = n;
    closeSheet({ silent: true });
    clearSelection();
    updatePageNav();
    var token = ++state.pageToken;
    var cached = doc.cache[n];
    if (cached && cached.status === 'ready' && !force) {
      renderPageText(cached.data);
      return;
    }

    $('#pageText').innerHTML = '';
    $('#paper').setAttribute('aria-busy', 'true');
    var isPdf = doc.kind === 'pdf';
    var genericTitle = doc.kind === 'images' ? '사진을 준비하고 있어요' : '쪽을 준비하고 있어요';
    showStatus({ title: genericTitle, detail: '잠시만 기다려 주세요…', spinner: true });

    var onStatus = function (info) {
      if (token !== state.pageToken) return;
      var t = ocrStatusText(info, isPdf);
      var note = '';
      if (info && info.phase && info.phase !== 'render') {
        note = '처음 인식할 때는 엔진을 준비하느라 몇 초 걸려요. 한 번 읽은 쪽은 다시 열 때 바로 나와요.';
      }
      showStatus({ title: t.title, detail: t.detail, progress: t.ratio, note: note, spinner: true });
    };

    var work;
    if (doc.kind === 'sample') {
      work = Promise.resolve({ paragraphs: SAMPLE_PARAGRAPHS.slice() });
    } else if (doc.kind === 'pdf') {
      work = ReaderOCR.getPdfPageText(doc.pdf, n + 1, onStatus).then(function (res) {
        return { paragraphs: ReaderOCR.textToParagraphs(res.text) };
      });
    } else {
      work = ReaderOCR.ocrImageFile(doc.pages[n].file, onStatus).then(function (text) {
        return { paragraphs: ReaderOCR.textToParagraphs(text) };
      });
    }

    work.then(function (res) {
      if (token !== state.pageToken) return;
      var paragraphs = (res.paragraphs || []).filter(function (p) { return p && p.trim(); });
      if (!paragraphs.length) {
        doc.cache[n] = { status: 'empty' };
        showPageEmpty();
        return;
      }
      var data = buildPageData(paragraphs);
      doc.cache[n] = { status: 'ready', data: data };
      renderPageText(data);
    }, function (err) {
      if (token !== state.pageToken) return;
      showPageError(err, function () { showPage(n, true); });
    });
  }

  var WORD_SOURCE = '[A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u00FF]+(?:[\\u2019\'\\-][A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u00FF]+)*';
  var NON_WORD_CHAR = /[^\sA-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/;

  /* 문단을 문장 경계(. ! ? …)로 나눈다. 반환값은 문단 안 글자 위치(0부터) */
  function findSentenceSpans(para) {
    var spans = [];
    var n = para.length;
    var i = 0;
    while (i < n) {
      while (i < n && /\s/.test(para[i])) i++;
      if (i >= n) break;
      var start = i;
      var end = n;
      while (i < n) {
        var ch = para[i];
        if (ch === '.' || ch === '!' || ch === '?' || ch === '\u2026') {
          var j = i + 1;
          while (j < n && '.!?\u2026'.indexOf(para[j]) !== -1) j++;
          while (j < n && /["'\u201d\u2019)\]]/.test(para[j])) j++;
          end = j;
          i = j;
          break;
        }
        i++;
      }
      spans.push({ start: start, end: end });
    }
    return spans;
  }

  /* 문단의 [from, to) 글자들을 단어 버튼과 글자 노드로 붙인다 */
  function appendSentenceText(p, para, base, from, to, sentIndex) {
    var re = new RegExp(WORD_SOURCE, 'g');
    var chunk = para.slice(from, to);
    var last = 0;
    var m;
    while ((m = re.exec(chunk))) {
      var between = chunk.slice(last, m.index);
      var prefix = '';
      if (between) {
        var lead = /["'“‘(\[{]+$/.exec(between);
        if (lead) {
          var beforeLead = between.slice(0, between.length - lead[0].length);
          if (beforeLead === '' || /\s$/.test(beforeLead)) {
            prefix = lead[0];
            between = beforeLead;
          }
        }
        if (between) p.appendChild(document.createTextNode(between));
      }
      var startPos = from + m.index;
      var endPos = from + m.index + m[0].length;
      while (endPos < to && NON_WORD_CHAR.test(para[endPos])) endPos++;
      var suffix = para.slice(from + m.index + m[0].length, endPos);
      var idx = state.words.length;
      state.words.push({
        index: idx,
        text: m[0],
        start: base + startPos,
        end: base + endPos,
        sent: sentIndex
      });
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'w';
      b.dataset.i = String(idx);
      b.textContent = prefix + m[0] + suffix;
      p.appendChild(b);
      last = endPos - from;
    }
    if (last < chunk.length) p.appendChild(document.createTextNode(chunk.slice(last)));
  }

  function renderPageText(pageData) {
    $('#pageStatus').hidden = true;
    $('#paper').setAttribute('aria-busy', 'false');
    var host = $('#pageText');
    host.innerHTML = '';
    state.pageData = pageData;
    state.words = [];
    state.sentences = [];
    state.sel = null;

    for (var pi = 0; pi < pageData.paragraphs.length; pi++) {
      var para = pageData.paragraphs[pi];
      var base = pageData.baseOffsets[pi];
      var p = document.createElement('p');
      p.className = 'para';
      var spans = findSentenceSpans(para);
      var cursor = 0;
      for (var si = 0; si < spans.length; si++) {
        var sp = spans[si];
        if (sp.start > cursor) p.appendChild(document.createTextNode(para.slice(cursor, sp.start)));
        var sentText = para.slice(sp.start, sp.end).trim();
        if (!/[A-Za-z]/.test(sentText)) {
          // 영문 글자가 없는 조각은 문장으로 세지 않고 그대로 붙인다
          if (sp.end > sp.start) p.appendChild(document.createTextNode(para.slice(sp.start, sp.end)));
          cursor = sp.end;
          continue;
        }
        var sentIdx = state.sentences.length;
        state.sentences.push({
          index: sentIdx,
          text: sentText,
          start: base + sp.start,
          end: base + sp.end,
          para: pi
        });
        appendSentenceText(p, para, base, sp.start, sp.end, sentIdx);
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 's-btn';
        chip.dataset.s = String(sentIdx);
        chip.setAttribute('aria-label', '이 문장 해석');
        chip.title = '이 문장 해석';
        chip.textContent = '해석';
        p.appendChild(chip);
        cursor = sp.end;
      }
      if (cursor < para.length) p.appendChild(document.createTextNode(para.slice(cursor)));
      host.appendChild(p);
    }
  }

  /* ── 선택 강조 ── */
  function clearSelection() {
    state.sel = null;
    applySelectionClasses();
  }

  function applySelectionClasses() {
    var host = $('#pageText');
    var prev = host.querySelectorAll('.w.sel, .w.inrange');
    for (var i = 0; i < prev.length; i++) prev[i].classList.remove('sel', 'inrange');
    if (!state.sel) return;
    var lo = Math.min(state.sel.anchor, state.sel.focus);
    var hi = Math.max(state.sel.anchor, state.sel.focus);
    var nodes = host.querySelectorAll('.w');
    for (var k = lo; k <= hi; k++) {
      var node = nodes[k];
      if (!node) continue;
      node.classList.add(lo === hi ? 'sel' : 'inrange');
    }
  }

  function onWordTap(idx) {
    if (!state.pageData || !state.words[idx]) return;
    var sel = state.sel;
    if (!sel) {
      state.sel = { anchor: idx, focus: idx };
      applySelectionClasses();
      openWordSheet(idx);
      return;
    }
    var lo = Math.min(sel.anchor, sel.focus);
    var hi = Math.max(sel.anchor, sel.focus);
    if (lo === hi) {
      if (idx === lo) {
        closeSheet();
      } else {
        state.sel = { anchor: sel.anchor, focus: idx };
        applySelectionClasses();
        openRangeSheet();
      }
    } else {
      // 구간이 선택된 상태에서 다른 단어를 누르면 그 단어부터 새로 시작
      state.sel = { anchor: idx, focus: idx };
      applySelectionClasses();
      openWordSheet(idx);
    }
  }

  /* ── 시트(뜻 패널) ── */
  function openSheet() {
    var s = $('#sheet');
    s.classList.add('open');
    s.setAttribute('aria-hidden', 'false');
    // 실제 시트 높이를 CSS 변수에 넣어 본문 아래 여백을 시트 높이에 맞춘다
    document.documentElement.style.setProperty('--sheet-live-h', s.offsetHeight + 'px');
    // 시트가 열린 동안에는 본문 아래에 시트 높이만큼 여백을 두어,
    // 선택한 단어를 시트 위로 스크롤해 올릴 수 있게 한다 (짧은 페이지에서도 구간 선택 가능).
    document.body.classList.add('sheet-open');
  }

  function closeSheet(opts) {
    opts = opts || {};
    state.sheetToken++;
    var s = $('#sheet');
    var wasOpen = s.classList.contains('open');
    s.classList.remove('open');
    s.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('sheet-open');
    if (opts.clearSel !== false) clearSelection();
    if (wasOpen || !opts.silent) {
      setTimeout(function () {
        if (!$('#sheet').classList.contains('open')) $('#sheetBody').innerHTML = '';
      }, 320);
    }
  }

  function ensureSelectionVisible() {
    var selEl = $('#pageText .w.sel') || $('#pageText .w.inrange');
    if (!selEl) return;
    var sheet = $('#sheet');
    var sheetH = sheet.offsetHeight || 0;
    var rect = selEl.getBoundingClientRect();
    var head = document.querySelector('.reader-head');
    var topLimit = (head ? head.getBoundingClientRect().bottom : 56) + 12;
    var bottomLimit = window.innerHeight - sheetH - 14;
    var delta = 0;
    if (rect.bottom > bottomLimit) delta = rect.bottom - bottomLimit;
    else if (rect.top < topLimit) delta = rect.top - topLimit;
    if (delta) {
      try { window.scrollBy({ top: delta, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); }
      catch (e) { window.scrollBy(0, delta); }
    }
  }

  function ensureSelectionVisibleSoon() {
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(function () { ensureSelectionVisible(); });
    } else {
      setTimeout(ensureSelectionVisible, 16);
    }
  }

  function appendLoading(container, text) {
    container.appendChild(h('div', { class: 'sheet-loading' }, h('span', { class: 'mini-spinner', 'aria-hidden': 'true' }), h('span', { text: text })));
  }

  function renderSheetError(container, onRetry) {
    container.innerHTML = '';
    var box = h('div', { class: 'sheet-error', role: 'alert' },
      h('p', { text: '뜻을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.' }),
      h('button', { type: 'button', class: 'btn btn-ghost btn-small', text: '다시 시도', onclick: onRetry })
    );
    container.appendChild(box);
  }

  function sourceLabel() {
    var doc = state.doc;
    if (!doc) return '';
    var parts = [doc.title];
    if (doc.pageCount > 1) parts.push((doc.current + 1) + '쪽');
    return parts.join(' · ');
  }

  function speakOrToast(text) {
    if (!ReaderDict.speak(text)) showToast('이 기기에서는 발음을 재생할 수 없어요');
  }

  function openWordSheet(idx) {
    var wordObj = state.words[idx];
    if (!wordObj) return;
    var word = wordObj.text;
    var sentIdx = wordObj.sent;
    var token = ++state.sheetToken;
    var body = $('#sheetBody');
    body.innerHTML = '';
    body.scrollTop = 0;
    var row = h('div', { class: 'mini-row' });
    row.appendChild(h('h2', { class: 'mini-word', text: word }));
    var tools = h('div', { class: 'mini-tools' });
    row.appendChild(tools);
    body.appendChild(row);
    var content = h('div', { class: 'mini-content' });
    body.appendChild(content);
    appendLoading(content, '뜻을 찾고 있어요…');
    openSheet();
    ensureSelectionVisibleSoon();

    ReaderDict.lookupWord(word).then(function (data) {
      if (token !== state.sheetToken) return;
      renderWordSheet(tools, content, word, sentIdx, data);
    }, function () {
      if (token !== state.sheetToken) return;
      renderSheetError(content, function () {
        if (state.view === 'reader' && state.sel && state.sel.anchor === state.sel.focus && state.words[idx]) openWordSheet(idx);
      });
    });
  }

  function renderWordSheet(tools, content, word, sentIdx, data) {
    tools.innerHTML = '';
    var savedNow = !!findSaved('word', word);
    tools.appendChild(h('button', {
      type: 'button',
      class: 'mini-btn mini-icon',
      'aria-label': '발음 듣기',
      title: '발음 듣기',
      onclick: function () { speakOrToast(word); }
    }, icon('speaker')));

    var saveBtn = h('button', {
      type: 'button',
      class: 'mini-btn mini-save' + (savedNow ? ' saved' : ''),
      'aria-label': savedNow ? '보관함에 저장됨' : '보관함에 저장',
      title: '보관함에 저장'
    });
    function paintSave(saved) {
      saveBtn.innerHTML = '';
      saveBtn.appendChild(icon(saved ? 'bookmarkOn' : 'bookmark'));
      saveBtn.appendChild(h('span', { text: saved ? '저장됨' : '저장' }));
      saveBtn.classList.toggle('saved', saved);
      saveBtn.setAttribute('aria-label', saved ? '보관함에 저장됨' : '보관함에 저장');
    }
    paintSave(savedNow);
    saveBtn.addEventListener('click', function () {
      if (findSaved('word', word)) { showToast('이미 보관함에 있어요'); return; }
      var item = saveItem({ type: 'word', text: word, ko: data.ko || '', source: sourceLabel() });
      if (!item) { showToast('이미 보관함에 있어요'); return; }
      paintSave(true);
      showToast('보관함에 저장했어요');
    });
    tools.appendChild(saveBtn);

    content.innerHTML = '';
    content.appendChild(h('div', { class: 'mini-ko', text: data.ko || '한국어 뜻을 찾지 못했어요' }));
    if (typeof sentIdx === 'number' && state.sentences && state.sentences[sentIdx]) {
      content.appendChild(h('div', { class: 'mini-actions' },
        h('button', {
          type: 'button',
          class: 'mini-sentence-btn',
          onclick: function () { openSentenceSheet(sentIdx); }
        }, '이 문장 해석', icon('arrowRight'))
      ));
    }
    ensureSelectionVisibleSoon();
  }

  function openRangeSheet() {
    var sel = state.sel;
    if (!sel) return;
    var lo = Math.min(sel.anchor, sel.focus);
    var hi = Math.max(sel.anchor, sel.focus);
    var first = state.words[lo];
    var last = state.words[hi];
    if (!first || !last) return;
    var raw = state.pageData.plainText.slice(first.start, last.end).replace(/\s+/g, ' ').trim();
    var count = hi - lo + 1;
    var token = ++state.sheetToken;

    var body = $('#sheetBody');
    body.innerHTML = '';
    body.scrollTop = 0;
    body.appendChild(h('div', { class: 'sheet-kicker', text: '구간 해석 · 단어 ' + count + '개' }));
    body.appendChild(h('blockquote', { class: 'sheet-quote', text: '“' + raw + '”' }));
    var content = h('div', { class: 'sheet-content' });
    body.appendChild(content);
    appendLoading(content, '구간을 해석하고 있어요…');
    openSheet();
    ensureSelectionVisibleSoon();

    ReaderDict.lookupText(raw).then(function (data) {
      if (token !== state.sheetToken) return;
      renderRangeSheet(content, raw, data);
    }, function () {
      if (token !== state.sheetToken) return;
      renderSheetError(content, function () {
        if (state.view === 'reader' && state.sel && state.sel.anchor !== state.sel.focus) openRangeSheet();
      });
    });
  }

  function renderRangeSheet(content, raw, data) {
    content.innerHTML = '';
    content.appendChild(h('div', { class: 'sheet-label', text: '해석' }));
    content.appendChild(h('div', { class: 'sheet-ko', text: data.ko || '해석을 찾지 못했어요' }));
    content.appendChild(buildTextActions({
      type: 'phrase',
      text: raw,
      ko: data.ko || '',
      saveLabel: '구간 저장',
      savedToast: '구간을 보관함에 저장했어요',
      truncated: !!data.truncated,
      truncNote: '구간이 길어 앞부분만 해석했어요.'
    }));
    ensureSelectionVisibleSoon();
  }

  /* 구간·문장 시트의 발음/저장 버튼 묶음 */
  function buildTextActions(opts) {
    var wrap = h('div', {});
    var savedNow = !!findSaved(opts.type, opts.text);
    var speakBtn = h('button', {
      type: 'button',
      class: 'btn btn-ghost sheet-icon-btn',
      'aria-label': '발음 듣기',
      title: '발음 듣기',
      onclick: function () { speakOrToast(opts.text); }
    }, icon('speaker'));
    var saveBtn = h('button', {
      type: 'button',
      class: 'btn btn-primary sheet-save' + (savedNow ? ' saved' : ''),
      text: savedNow ? '✓ 보관함에 저장됨' : opts.saveLabel
    });
    saveBtn.addEventListener('click', function () {
      if (findSaved(opts.type, opts.text)) { showToast('이미 보관함에 있어요'); return; }
      var item = saveItem({ type: opts.type, text: opts.text, ko: opts.ko, source: sourceLabel() });
      if (!item) { showToast('이미 보관함에 있어요'); return; }
      saveBtn.classList.add('saved');
      saveBtn.textContent = '✓ 보관함에 저장됨';
      showToast(opts.savedToast);
    });
    wrap.appendChild(h('div', { class: 'sheet-actions' }, speakBtn, saveBtn));
    if (opts.truncated) {
      wrap.appendChild(h('p', { class: 'sheet-note', text: opts.truncNote || '내용이 길어 앞부분만 해석했어요.' }));
    }
    return wrap;
  }

  function openSentenceSheet(sentIdx) {
    var sent = state.sentences && state.sentences[sentIdx];
    if (!sent) return;
    var raw = sent.text.replace(/\s+/g, ' ').trim();
    var token = ++state.sheetToken;
    var body = $('#sheetBody');
    body.innerHTML = '';
    body.scrollTop = 0;
    body.appendChild(h('div', { class: 'sheet-kicker', text: '문장 해석' }));
    body.appendChild(h('blockquote', { class: 'sheet-quote', text: '“' + raw + '”' }));
    var content = h('div', { class: 'sheet-content' });
    body.appendChild(content);
    appendLoading(content, '문장을 해석하고 있어요…');
    openSheet();
    ensureSelectionVisibleSoon();

    ReaderDict.lookupText(raw).then(function (data) {
      if (token !== state.sheetToken) return;
      renderSentenceSheet(content, raw, data);
    }, function () {
      if (token !== state.sheetToken) return;
      renderSheetError(content, function () {
        if (state.view === 'reader' && state.sentences && state.sentences[sentIdx]) openSentenceSheet(sentIdx);
      });
    });
  }

  function renderSentenceSheet(content, raw, data) {
    content.innerHTML = '';
    content.appendChild(h('div', { class: 'sheet-label', text: '해석' }));
    content.appendChild(h('div', { class: 'sheet-ko', text: data.ko || '해석을 찾지 못했어요' }));
    content.appendChild(buildTextActions({
      type: 'sentence',
      text: raw,
      ko: data.ko || '',
      saveLabel: '문장 저장',
      savedToast: '문장을 보관함에 저장했어요',
      truncated: !!data.truncated,
      truncNote: '문장이 길어 앞부분만 해석했어요.'
    }));
    ensureSelectionVisibleSoon();
  }

  /* ── 보관함 화면 ── */
  function renderLibrary() {
    updateLibCounts();
    var list = $('#libItems');
    var empty = $('#libEmpty');
    list.innerHTML = '';

    if (library.length === 0) {
      empty.hidden = false;
      $('#libEmptyTitle').textContent = '아직 보관함이 비어 있어요';
      $('#libEmptyText').textContent = '읽다가 밑줄 친 단어·문장·구간을 저장하면 여기에 모여요.';
      $('#libEmptyGo').hidden = false;
      return;
    }

    var q = state.libQuery.trim().toLowerCase();
    var items = library.filter(function (it) {
      if (state.libFilter !== 'all' && it.type !== state.libFilter) return false;
      if (!q) return true;
      var hay = it.text + ' ' + (it.ko || '') + ' ' + (it.source || '');
      return hay.toLowerCase().indexOf(q) !== -1;
    });

    if (items.length === 0) {
      empty.hidden = false;
      $('#libEmptyTitle').textContent = '찾는 항목이 없어요';
      $('#libEmptyText').textContent = q ? '다른 낱말로 검색하거나 종류 필터를 바꿔 보세요.' : '이 종류로 저장한 항목이 아직 없어요.';
      $('#libEmptyGo').hidden = true;
      return;
    }
    empty.hidden = true;
    items.forEach(function (it) { list.appendChild(buildLibItem(it)); });
  }

  function typeLabel(type) {
    if (type === 'word') return '단어';
    if (type === 'sentence') return '문장';
    return '구간';
  }

  function buildLibItem(item) {
    var type = (item.type === 'word' || item.type === 'sentence') ? item.type : 'phrase';
    var top = h('div', { class: 'lib-item-top' },
      h('span', { class: 'lib-type ' + type, text: typeLabel(type) }),
      h('span', { class: 'lib-source', text: item.source || '' })
    );
    var children = [top];
    children.push(h('div', { class: 'lib-item-text' + (type === 'word' ? '' : ' phrase'), text: item.text }));
    children.push(h('div', { class: 'lib-item-ko', text: item.ko || '뜻을 찾지 못했어요' }));
    children.push(h('div', { class: 'lib-item-actions' },
      h('button', {
        type: 'button',
        class: 'pill-btn',
        'aria-label': item.text + ' 발음 듣기',
        onclick: function () { speakOrToast(item.text); }
      }, icon('speaker'), '발음'),
      h('button', {
        type: 'button',
        class: 'icon-btn danger',
        'aria-label': item.text + ' 삭제',
        title: '삭제',
        onclick: function () { removeWithUndo(item); }
      }, icon('trash'))
    ));
    return h('li', { class: 'lib-item', dataset: { id: item.id } }, children);
  }

  function removeWithUndo(item) {
    var entry = deleteItem(item.id);
    if (!entry) return;
    showToast('보관함에서 삭제했어요', {
      actionLabel: '되돌리기',
      duration: 6500,
      onAction: function () { restoreItem(entry); }
    });
  }

  /* ── 복습 ── */
  function startReview(items) {
    var src = (items && items.length) ? items.slice() : library.slice();
    if (!src.length) { showToast('보관함이 비어 있어요'); return; }
    state.review = { queue: shuffle(src), index: 0, known: [], again: [], flipped: false };
    setView('review', { top: true });
    $('#reviewResult').hidden = true;
    $('#reviewStage').hidden = false;
    renderReviewCard();
  }

  function renderReviewCard() {
    var r = state.review;
    if (!r) return;
    if (r.index >= r.queue.length) { showReviewResult(); return; }
    var item = r.queue[r.index];
    r.flipped = false;

    $('#reviewCount').textContent = (r.index + 1) + ' / ' + r.queue.length;
    $('#reviewProgressFill').style.width = Math.round((r.index / r.queue.length) * 100) + '%';

    var fcType = $('#fcType');
    fcType.textContent = typeLabel(item.type);
    fcType.className = 'fc-type ' + ((item.type === 'word' || item.type === 'sentence') ? item.type : 'phrase');
    var fcText = $('#fcText');
    fcText.textContent = item.text;
    fcText.className = 'fc-text' + (item.type === 'word' ? '' : ' phrase');
    $('#fcSource').textContent = item.source || '';
    $('#fcKo').textContent = item.ko || '뜻을 찾지 못했어요';
    $('#fcDivider').hidden = true;
    $('#fcAnswer').hidden = true;
    $('#fcHint').hidden = false;
    $('#fcHint').textContent = '카드를 눌러 뜻 보기';
    $('#reviewActions').hidden = true;
    $('#reviewKeys').hidden = true;
    $('#flashcard').setAttribute('aria-label', item.text + ' — 카드를 눌러 뜻 보기');
  }

  function flipReviewCard() {
    var r = state.review;
    if (!r || r.flipped || r.index >= r.queue.length) return;
    r.flipped = true;
    $('#fcDivider').hidden = false;
    $('#fcAnswer').hidden = false;
    $('#fcHint').hidden = true;
    $('#reviewActions').hidden = false;
    $('#reviewKeys').hidden = false;
    $('#flashcard').setAttribute('aria-label', $('#fcText').textContent + ' — 뜻이 보이고 있어요');
    var card = $('#flashcard');
    var rect = card.getBoundingClientRect();
    if (rect.top < 8) {
      try { card.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); }
      catch (e) { card.scrollIntoView(); }
    }
  }

  function answerReview(knew) {
    var r = state.review;
    if (!r || !r.flipped) return;
    var item = r.queue[r.index];
    if (knew) r.known.push(item); else r.again.push(item);
    r.index++;
    if (r.index >= r.queue.length) showReviewResult();
    else renderReviewCard();
  }

  function showReviewResult() {
    var r = state.review;
    if (!r) return;
    var known = r.known.length;
    var again = r.again.length;
    $('#reviewStage').hidden = true;
    $('#reviewResult').hidden = false;
    $('#reviewProgressFill').style.width = '100%';
    $('#reviewCount').textContent = r.queue.length + ' / ' + r.queue.length;

    if (again === 0) {
      $('#resultTitle').textContent = '모두 외웠어요!';
      $('#resultSummary').textContent = '이번 복습 ' + r.queue.length + '개를 모두 외웠어요.\n기억이 흐려질 때쯤 다시 복습해 보세요.';
    } else {
      $('#resultTitle').textContent = '복습 끝!';
      $('#resultSummary').textContent = '외운 항목 ' + known + '개 · 다시 볼 항목 ' + again + '개\n다시 볼 항목만 한 번 더 볼 수 있어요.';
    }
    $('#reviewAgainBtn').hidden = again === 0;
    $('#reviewAgainBtn').textContent = '다시 볼 항목만 한 번 더 (' + again + '개)';
    $('#reviewRestartBtn').hidden = again === 0;
    window.scrollTo(0, 0);
  }

  function repeatAgain() {
    var r = state.review;
    if (!r || !r.again.length) return;
    state.review = { queue: shuffle(r.again), index: 0, known: [], again: [], flipped: false };
    $('#reviewResult').hidden = true;
    $('#reviewStage').hidden = false;
    window.scrollTo(0, 0);
    renderReviewCard();
  }

  function restartReview() {
    var r = state.review;
    var ids = r ? r.queue.concat(r.known, r.again).map(function (x) { return x.id; }) : [];
    var items = library.filter(function (x) { return ids.indexOf(x.id) !== -1; });
    if (!items.length) items = library.slice();
    startReview(items.length ? items : library);
  }

  /* ── 이벤트 연결 ── */
  function bindEvents() {
    // 첫 화면
    $('#pdfBtn').addEventListener('click', function () { $('#pdfInput').click(); });
    $('#photoBtn').addEventListener('click', function () { $('#photoInput').click(); });
    $('#sampleBtn').addEventListener('click', openSample);
    $('#pdfInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) openPdfFile(f);
    });
    $('#photoInput').addEventListener('change', function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = '';
      var imgs = files.filter(isImageFile);
      if (!imgs.length) {
        showHomeAlert('사진 파일이 아니에요', 'JPG, PNG 같은 사진 파일을 골라 주세요.');
        return;
      }
      openImageFiles(imgs);
    });
    $('#homeAlertClose').addEventListener('click', hideHomeAlert);

    // 끌어다 놓기 (데스크톱)
    var sheet = $('.home-sheet');
    ['dragenter', 'dragover'].forEach(function (evt) {
      sheet.addEventListener(evt, function (e) { e.preventDefault(); sheet.classList.add('dragging'); });
    });
    ['dragleave', 'dragend'].forEach(function (evt) {
      sheet.addEventListener(evt, function (e) { e.preventDefault(); sheet.classList.remove('dragging'); });
    });
    sheet.addEventListener('drop', function (e) {
      e.preventDefault();
      sheet.classList.remove('dragging');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) routeFiles(e.dataTransfer.files);
    });

    // 상단 탭
    $('#brandBtn').addEventListener('click', goReadTab);
    $('#tabRead').addEventListener('click', goReadTab);
    $('#tabLibrary').addEventListener('click', openLibrary);
    $('#cdnRetry').addEventListener('click', preloadEngines);

    // 읽기 화면
    $('#backHome').addEventListener('click', goHome);
    $('#prevTop').addEventListener('click', function () { goPage(-1); });
    $('#nextTop').addEventListener('click', function () { goPage(1); });
    $('#prevBottom').addEventListener('click', function () { goPage(-1); });
    $('#nextBottom').addEventListener('click', function () { goPage(1); });

    $('#pageText').addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var sBtn = t.closest('.s-btn');
      if (sBtn) {
        var si = parseInt(sBtn.dataset.s, 10);
        if (!isNaN(si)) {
          clearSelection();
          openSentenceSheet(si);
        }
        return;
      }
      var w = t.closest('.w');
      if (!w) return;
      var idx = parseInt(w.dataset.i, 10);
      if (!isNaN(idx)) onWordTap(idx);
    });
    // 시트 밖(본문 빈 곳, 안내 문구 등)을 누르면 선택을 풀고 시트를 닫는다
    document.addEventListener('click', function (e) {
      var s = $('#sheet');
      if (!s.classList.contains('open')) return;
      // 시트 안 버튼을 눌러 시트 내용이 통째로 바뀌면 e.target이 DOM에서 떨어져 나가므로,
      // 클릭이 시작된 경로(composedPath)로 시트 안 클릭인지 판단한다
      var path = (typeof e.composedPath === 'function') ? e.composedPath() : [];
      if (path.length && path.indexOf(s) !== -1) return;
      var t = e.target;
      if (t && t.closest && (t.closest('#sheet') || t.closest('.w') || t.closest('.s-btn'))) return;
      closeSheet();
    });
    $('#sheetClose').addEventListener('click', function () { closeSheet(); });
    $('#statusRetry').addEventListener('click', function () {
      if (typeof statusRetryHandler === 'function') statusRetryHandler();
    });

    // 보관함
    $('#libSearch').addEventListener('input', function (e) {
      state.libQuery = e.target.value || '';
      renderLibrary();
    });
    $$('.chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.libFilter = chip.dataset.filter || 'all';
        $$('.chip').forEach(function (c) { c.setAttribute('aria-pressed', String(c === chip)); });
        renderLibrary();
      });
    });
    $('#startReview').addEventListener('click', function () { startReview(library); });
    $('#libEmptyGo').addEventListener('click', goReadTab);

    // 복습
    $('#exitReview').addEventListener('click', openLibrary);
    $('#flashcard').addEventListener('click', function () {
      var r = state.review;
      if (!r) return;
      if (!r.flipped) flipReviewCard();
    });
    $('#againBtn').addEventListener('click', function () { answerReview(false); });
    $('#knowBtn').addEventListener('click', function () { answerReview(true); });
    $('#reviewAgainBtn').addEventListener('click', repeatAgain);
    $('#reviewRestartBtn').addEventListener('click', restartReview);
    $('#reviewDoneBtn').addEventListener('click', openLibrary);

    // 키보드
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if ($('#sheet').classList.contains('open')) {
          e.preventDefault();
          closeSheet();
          return;
        }
        if (state.view === 'review') {
          e.preventDefault();
          openLibrary();
        }
        return;
      }
      if (state.view !== 'review') return;
      var r = state.review;
      if (!r || $('#reviewResult').hidden === false) return;
      var t = e.target;
      var inField = t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]');
      if (inField) return;
      var onButton = t && t.closest && t.closest('button, a');
      if ((e.key === 'Enter' || e.key === ' ') && !onButton) {
        if (!r.flipped) { e.preventDefault(); flipReviewCard(); }
        return;
      }
      if (r.flipped) {
        if (e.key === '1' || e.key === 'ArrowLeft') { e.preventDefault(); answerReview(false); }
        else if (e.key === '2' || e.key === 'ArrowRight') { e.preventDefault(); answerReview(true); }
      }
    });
  }

  function init() {
    bindEvents();
    updateLibCounts();
    setView('home', { top: true });
    preloadEngines();
    if (typeof ResizeObserver === 'function') {
      try {
        var sheetEl = $('#sheet');
        var ro = new ResizeObserver(function () {
          if (document.body.classList.contains('sheet-open')) {
            document.documentElement.style.setProperty('--sheet-live-h', sheetEl.offsetHeight + 'px');
          }
        });
        ro.observe(sheetEl);
      } catch (e) { /* 무시 */ }
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.getVoices(); } catch (e) { /* 무시 */ }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
