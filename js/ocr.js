/*
 * ocr.js — PDF 텍스트 추출, 스캔 쪽/사진 OCR
 *  - PDF.js: 글자가 있는 쪽은 텍스트 레이어를 먼저 꺼내고, 글자가 거의 없는 쪽만 캔버스로 그려 OCR.
 *  - Tesseract.js: 실물 책 사진(또는 스캔한 PDF 쪽 그림)에서 영어 글자를 인식.
 *  - 모든 처리는 브라우저 안에서만 한다. 파일은 어디에도 업로드하지 않는다.
 *  - CDN 스크립트는 필요할 때 불러오며, 실패하면 코드가 붙은 Error('cdn')를 던진다.
 */
(function () {
  'use strict';

  var PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  var PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  var TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

  var MIN_TEXT_LETTERS = 40;   // 이보다 영문 글자가 적으면 스캔 쪽으로 보고 OCR
  var MAX_IMAGE_SIDE = 2400;   // OCR 전에 사진 긴 변을 이 픽셀 수 이하로 줄인다
  var MIN_IMAGE_SIDE = 900;

  /* ── CDN 스크립트 로더 ── */
  var scriptState = {};

  function loadScript(src) {
    var entry = scriptState[src];
    if (entry) {
      if (entry.status === 'ok') return Promise.resolve();
      if (entry.status === 'loading') return entry.promise;
    }
    entry = { status: 'loading' };
    entry.promise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      var finished = false;
      var timer = setTimeout(function () {
        if (finished) return;
        finished = true;
        entry.status = 'error';
        try { s.remove(); } catch (e) { /* 무시 */ }
        reject(makeErr('cdn', 'script timeout'));
      }, 20000);
      s.onload = function () {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        entry.status = 'ok';
        resolve();
      };
      s.onerror = function () {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        entry.status = 'error';
        try { s.remove(); } catch (e) { /* 무시 */ }
        reject(makeErr('cdn', 'script error: ' + src));
      };
      document.head.appendChild(s);
    });
    scriptState[src] = entry;
    return entry.promise;
  }

  function makeErr(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  function ensurePdfJs() {
    if (window.pdfjsLib && window.pdfjsLib.getDocument) {
      try {
        if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        }
      } catch (e) { /* 무시 */ }
      return Promise.resolve();
    }
    return loadScript(PDFJS_URL).then(function () {
      if (!window.pdfjsLib || !window.pdfjsLib.getDocument) throw makeErr('cdn', 'pdf.js missing');
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    }).catch(function (err) {
      throw (err && err.code) ? err : makeErr('cdn', 'pdf.js load failed');
    });
  }

  function ensureTesseract() {
    if (window.Tesseract && typeof window.Tesseract.createWorker === 'function') return Promise.resolve();
    return loadScript(TESS_URL).then(function () {
      if (!window.Tesseract || typeof window.Tesseract.createWorker !== 'function') {
        throw makeErr('cdn', 'tesseract missing');
      }
    }).catch(function (err) {
      throw (err && err.code) ? err : makeErr('cdn', 'tesseract load failed');
    });
  }

  /* ── Tesseract 작업자 (한 번 만들어 재사용) ── */
  var workerPromise = null;
  var currentLogger = null;

  function getWorker() {
    if (workerPromise) return workerPromise;
    workerPromise = ensureTesseract().then(function () {
      return window.Tesseract.createWorker('eng', 1, {
        logger: function (m) {
          if (currentLogger) {
            try { currentLogger(m); } catch (e) { /* 무시 */ }
          }
        },
        errorHandler: function (e) { console.warn('[tesseract]', e); }
      });
    }).then(function (worker) {
      return worker;
    }, function (err) {
      workerPromise = null;
      throw (err && err.code) ? err : makeErr('cdn', 'tesseract worker failed');
    });
    return workerPromise;
  }

  function resetWorker() {
    var p = workerPromise;
    workerPromise = null;
    if (p) {
      p.then(function (w) { try { w.terminate(); } catch (e) { /* 무시 */ } }, function () { /* 무시 */ });
    }
  }

  function mapTessProgress(m) {
    var status = String((m && m.status) || '');
    var p = (m && typeof m.progress === 'number') ? Math.max(0, Math.min(1, m.progress)) : 0;
    if (status === 'loading tesseract core') return { phase: 'core', ratio: 0.03 + p * 0.14 };
    if (status === 'initializing tesseract') return { phase: 'init', ratio: 0.17 + p * 0.03 };
    if (status === 'loading language traineddata') return { phase: 'lang', ratio: 0.2 + p * 0.18 };
    if (status === 'initializing api') return { phase: 'init', ratio: 0.38 + p * 0.04 };
    if (status === 'recognizing text') return { phase: 'recognize', ratio: 0.42 + p * 0.58 };
    return null;
  }

  function ocrImageBlob(blob, onStatus, timeoutMs) {
    // 엔진/데이터를 처음 내려받는 단계(core·lang·init)부터 진행률을 받으려면
    // 작업자를 만들기 전에 로거를 달아 두어야 한다.
    currentLogger = onStatus ? function (m) {
      var info = mapTessProgress(m);
      if (info) onStatus({ phase: info.phase, ratio: info.ratio });
    } : null;

    return getWorker().then(function (worker) {
      var timedOut = false;
      var timer = null;
      var recognition = worker.recognize(blob);
      var guard = new Promise(function (_, reject) {
        timer = setTimeout(function () {
          timedOut = true;
          reject(makeErr('ocr-timeout', 'ocr timeout'));
        }, timeoutMs || 150000);
      });

      return Promise.race([recognition, guard]).then(function (res) {
        clearTimeout(timer);
        return (res && res.data && typeof res.data.text === 'string') ? res.data.text : '';
      }, function (err) {
        clearTimeout(timer);
        if (timedOut) {
          resetWorker();
          throw makeErr('ocr-timeout', 'ocr timeout');
        }
        // 작업자가 죽었을 수 있으니 다음 시도에서 새로 만든다
        resetWorker();
        throw (err && err.code) ? err : makeErr('ocr', (err && err.message) || 'ocr failed');
      });
    }).then(function (text) {
      currentLogger = null;
      return text;
    }, function (err) {
      currentLogger = null;
      throw err;
    });
  }

  /* ── 이미지 파일 → OCR ── */
  function loadImageElement(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(makeErr('image', 'image decode failed')); };
      img.decoding = 'async';
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      try {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(makeErr('image', 'toBlob failed'));
        }, type, quality);
      } catch (e) {
        reject(makeErr('image', 'toBlob threw'));
      }
    });
  }

  function prepareImageFile(file) {
    var url = URL.createObjectURL(file);
    return loadImageElement(url).then(function (img) {
      var w = img.naturalWidth || img.width;
      var h = img.naturalHeight || img.height;
      if (!w || !h) throw makeErr('image', 'empty image');
      var longest = Math.max(w, h);
      var scale = 1;
      if (longest > MAX_IMAGE_SIDE) scale = MAX_IMAGE_SIDE / longest;
      else if (longest < MIN_IMAGE_SIDE) scale = Math.min(2, MIN_IMAGE_SIDE / longest);
      var cw = Math.max(1, Math.round(w * scale));
      var ch = Math.max(1, Math.round(h * scale));
      var canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, cw, ch);
      return canvasToBlob(canvas, 'image/jpeg', 0.92).then(function (blob) {
        canvas.width = 1;
        canvas.height = 1;
        return blob;
      });
    }).catch(function (err) {
      throw (err && err.code) ? err : makeErr('image', 'image load failed');
    }).then(function (blob) {
      URL.revokeObjectURL(url);
      return blob;
    }, function (err) {
      URL.revokeObjectURL(url);
      throw err;
    });
  }

  function ocrImageFile(file, onStatus) {
    if (onStatus) onStatus({ phase: 'render', ratio: null });
    return prepareImageFile(file).then(function (blob) {
      return ocrImageBlob(blob, onStatus);
    });
  }

  /* ── PDF ── */
  function openPdf(file) {
    return ensurePdfJs().then(function () {
      return file.arrayBuffer();
    }).then(function (buffer) {
      var task = window.pdfjsLib.getDocument({ data: buffer });
      return task.promise.catch(function (err) {
        if (err && (err.name === 'PasswordException' || err.code === 1)) {
          throw makeErr('password', 'password protected pdf');
        }
        throw makeErr('pdf', (err && err.message) || 'pdf open failed');
      });
    }, function (err) {
      throw (err && err.code) ? err : makeErr('cdn', 'pdf.js load failed');
    });
  }

  function countLetters(text) {
    var m = String(text || '').match(/[A-Za-z]/g);
    return m ? m.length : 0;
  }

  /* PDF 텍스트 아이템(줄 단위) → 빈 줄로 문단이 나뉜 텍스트 */
  function pdfItemsToText(items) {
    var lines = [];
    var cur = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || typeof it.str !== 'string') continue;
      var t = it.transform || [1, 0, 0, 1, 0, 0];
      var h = it.height || Math.abs(t[3]) || Math.abs(t[0]) || 12;
      var y = t[5];
      var x = t[4];
      if (it.str === '') {
        if (it.hasEOL) cur = null;
        continue;
      }
      if (!cur || Math.abs(cur.y - y) > Math.max(cur.h, h) * 0.55) {
        cur = { text: '', y: y, h: h, lastEndX: null };
        lines.push(cur);
      }
      var str = it.str;
      if (cur.text && !/\s$/.test(cur.text) && !/^\s/.test(str)) {
        var gap = cur.lastEndX === null ? 999 : (x - cur.lastEndX);
        if (gap > 0.13 * h) cur.text += ' ';
      }
      cur.text += str;
      cur.lastEndX = x + (typeof it.width === 'number' ? it.width : 0);
      if (it.hasEOL) cur = null;
    }

    var outLines = [];
    for (var j = 0; j < lines.length; j++) {
      var text = lines[j].text.replace(/\s+/g, ' ').trim();
      if (text) outLines.push({ text: text, y: lines[j].y, h: lines[j].h });
    }

    var result = [];
    var prev = null;
    for (var k = 0; k < outLines.length; k++) {
      var L = outLines[k];
      if (prev) {
        var delta = Math.abs(prev.y - L.y);
        var hh = Math.max(prev.h, L.h, 6);
        var prevEnds = /[.!?…]["'”’)\]]*$/.test(prev.text);
        var prevShort = prev.text.length < 50;
        if (delta > hh * 1.75 || (prevEnds && prevShort && delta > hh * 1.25)) result.push('');
      }
      result.push(L.text);
      prev = L;
    }
    return result.join('\n');
  }

  function renderPageAndOcr(page, onStatus) {
    var base = page.getViewport({ scale: 1 });
    var scale = Math.min(2.6, Math.max(1.3, 1700 / base.width));
    var longest = Math.max(base.width, base.height) * scale;
    if (longest > 2600) scale = 2600 / Math.max(base.width, base.height);
    var viewport = page.getViewport({ scale: scale });

    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
      return canvasToBlob(canvas, 'image/jpeg', 0.92);
    }).then(function (blob) {
      canvas.width = 1;
      canvas.height = 1;
      if (onStatus) onStatus({ phase: 'render', ratio: null });
      return ocrImageBlob(blob, onStatus);
    });
  }

  function getPdfPageText(pdf, pageNumber, onStatus) {
    return pdf.getPage(pageNumber).then(function (page) {
      return page.getTextContent().then(function (content) {
        var text = pdfItemsToText((content && content.items) || []);
        if (countLetters(text) >= MIN_TEXT_LETTERS) {
          try { if (page.cleanup) page.cleanup(); } catch (e) { /* 무시 */ }
          return { text: text, didOcr: false };
        }
        // 글자가 거의 없는 쪽 = 스캔한 면 → 그림으로 그려 OCR
        if (onStatus) onStatus({ phase: 'render', ratio: null });
        return renderPageAndOcr(page, onStatus).then(function (ocrText) {
          try { if (page.cleanup) page.cleanup(); } catch (e) { /* 무시 */ }
          return { text: ocrText, didOcr: true };
        }, function (err) {
          try { if (page.cleanup) page.cleanup(); } catch (e) { /* 무시 */ }
          throw err;
        });
      });
    });
  }

  /* ── 줄 → 문단 ── */
  function linesToParagraphs(lines) {
    var paras = [];
    var cur = '';

    function flush() {
      var t = cur.replace(/\s+/g, ' ').trim();
      if (t) paras.push(t);
      cur = '';
    }

    for (var i = 0; i < lines.length; i++) {
      var ln = String(lines[i] == null ? '' : lines[i]).replace(/\s+/g, ' ').trim();
      if (!ln) { flush(); continue; }

      if (cur) {
        if (/[-\u2010\u2011\u2013]$/.test(cur) && /^[a-z]/.test(ln)) {
          cur = cur.replace(/[-\u2010\u2011\u2013]$/, '') + ln;
        } else {
          cur += ' ' + ln;
        }
      } else {
        cur = ln;
      }

      var next = (i + 1 < lines.length) ? String(lines[i + 1] == null ? '' : lines[i + 1]).trim() : '';
      var endsSentence = /[.!?…]["'”’)\]]*$/.test(ln);
      if (!next) { flush(); continue; }
      if (endsSentence && (cur.length > 220 || (cur.length > 90 && cur.split(' ').length >= 24))) flush();
      else if (endsSentence && /^\s*[A-Z"“‘]/.test(next) && cur.length > 300) flush();
      else if (cur.length > 1200) flush();
    }
    flush();
    return paras;
  }

  function textToParagraphs(text) {
    return linesToParagraphs(String(text || '').split(/\r?\n/));
  }

  window.ReaderOCR = {
    ensurePdfJs: ensurePdfJs,
    ensureTesseract: ensureTesseract,
    openPdf: openPdf,
    getPdfPageText: getPdfPageText,
    ocrImageFile: ocrImageFile,
    ocrImageBlob: ocrImageBlob,
    textToParagraphs: textToParagraphs,
    linesToParagraphs: linesToParagraphs,
    pdfItemsToText: pdfItemsToText,
    resetWorker: resetWorker
  };
})();
