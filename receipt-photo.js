(() => {
  'use strict';

  const workerUrl = new URL('vendor/photo-ocr-v1/worker.mjs', document.currentScript.src);
  const abortError = () => new DOMException('인식을 취소했습니다.', 'AbortError');

  function formatResult(items, image) {
    const lines = [];
    let totalScore = 0, characters = 0;
    for (const {poly, text, score} of items) {
      if (!text || !Array.isArray(poly) || poly.length !== 4) continue;
      const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
      const left = Math.floor(Math.min(...xs)), top = Math.floor(Math.min(...ys));
      const width = Math.max(1, Math.ceil(Math.max(...xs)) - left);
      const height = Math.max(1, Math.ceil(Math.max(...ys)) - top);
      const confidence = Math.round(score * 100);
      const clean = text.replace(/[\t\r\n]/g, ' ').trim();
      const columns = [5, 1, 1, 1, lines.length + 1, 1, left, top, width, height, confidence, clean];
      lines.push(columns.join('\t'));
      characters += clean.length;
      totalScore += clean.length * confidence;
    }
    return {tsv: lines.join('\n'), text: items.map(item => item.text).join('\n'),
      confidence: characters ? totalScore / characters : 0, items, image};
  }

  async function read(image, onProgress, {signal} = {}) {
    if (signal?.aborted) throw abortError();
    const blob = image instanceof Blob ? image : await (async () => {
      if (typeof image !== 'string' || !image.startsWith('data:image/')) throw new Error('영수증 사진을 읽지 못했습니다.');
      return (await fetch(image, {signal})).blob();
    })();
    if (signal?.aborted) throw abortError();
    const worker = new Worker(workerUrl, {type: 'module'});
    return new Promise((resolve, reject) => {
      const done = (callback, value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        worker.terminate();
        callback(value);
      };
      const abort = () => done(reject, abortError());
      const timer = setTimeout(() => done(reject, new Error('사진 인식 시간이 초과되었습니다.')), 65000);
      signal?.addEventListener('abort', abort, {once: true});
      worker.onerror = () => done(reject, new Error('사진 인식 기능을 불러오지 못했습니다.'));
      worker.onmessageerror = () => done(reject, new Error('사진 인식 결과를 읽지 못했습니다.'));
      worker.onmessage = ({data}) => {
        if (data.error) return done(reject, new Error(data.error));
        if (typeof data.progress === 'number') { onProgress?.(data.progress); return; }
        if (Array.isArray(data.items)) done(resolve, formatResult(data.items, data.image));
      };
      try { worker.postMessage(blob); }
      catch (error) { done(reject, error); }
    });
  }
  window.ReceiptPhotoText = {read};
})();
