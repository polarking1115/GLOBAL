(() => {
  'use strict';

  const vendor = new URL('vendor/ocr/', document.currentScript.src);
  const asset = (name) => new URL(name, vendor).href;
  let enginePromise;

  function loadEngine() {
    if (!enginePromise) {
      enginePromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = asset('tesseract.min.js');
        script.onload = () => resolve(window.Tesseract);
        script.onerror = () => {
          enginePromise = null;
          script.remove();
          reject(new Error('영수증 인식 기능을 불러오지 못했습니다.'));
        };
        document.head.append(script);
      });
    }
    return enginePromise;
  }

  // Select a value only if the best matching labels agree.
  function agreedValue(candidates) {
    if (!candidates.length) return '';
    const best = Math.max(...candidates.map(({ rank }) => rank));
    const values = new Set(candidates.filter(({ rank }) => rank === best).map(({ value }) => value));
    return values.size === 1 ? values.values().next().value : '';
  }

  function findDate(lines) {
    const candidates = [];
    const datePattern = /(?:^|[^\d])(20\d{2}|\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?!\d)/g;
    for (const line of lines) {
      const compact = line.replace(/\s/g, '');
      if (/유효|만료|예약|배송|제조|발행기한|expiry|expire|delivery/i.test(compact)) continue;
      const labelled = /(?:거래|승인|결제|구매|판매|매출)(?:일|시각)|거래시간|transactiondate|paymentdate/i.test(compact);
      for (const match of line.matchAll(datePattern)) {
        const [, yearText, monthText, dayText] = match;
        if (yearText.length === 2 && !labelled) continue;
        const year = Number(yearText.length === 2 ? '20' + yearText : yearText);
        const month = Number(monthText);
        const day = Number(dayText);
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) continue;
        const rank = labelled ? 3 : /\d{1,2}:\d{2}/.test(line) ? 2 : 1;
        candidates.push({ rank, value: date.toISOString().slice(0, 10) });
      }
    }
    return agreedValue(candidates);
  }

  function amountOnLine(text) {
    // Ignore foreign-currency totals, negative amounts and mixed-number lines.
    if (/[-−]\s*\d|\(\s*\d|[¥￥$€£]|USD|JPY|EUR|GBP/i.test(text)) return '';
    const tail = text.match(/(?:^|[^\d.,])(?:₩|￦|KRW|W)?\s*(\d{1,3}(?:,\s*\d{3})+|\d{1,9})\s*(?:원|KRW|₩|￦)?\s*$/i);
    if (!tail || /\d/.test(text.slice(0, tail.index))) return '';
    const number = Number(tail[1].replace(/[,\s]/g, ''));
    return number > 0 ? number : '';
  }

  function findAmount(lines) {
    const candidates = [];
    const totals = [
      /최종(?:결제|지불|승인)금액|실(?:제)?결제(?:금액|액)|총결제(?:금액|액)|grandtotal|totalpaid|amountpaid/i,
      /(?:결제|승인|청구|합계|총판매|총거래|총매출)금액|총합계|총금액|totalamount|amountdue/i,
      /합계|총액|^total(?=[^a-z]|$)/i
    ];
    lines.forEach((line, index) => {
      const compact = line.replace(/\s/g, '');
      if (/소계|누계|수량|공급가|부가세액|포인트|거스름|할인합계|적립|subtotal|saving|cancel|취소|환불/i.test(compact)) return;
      const rankIndex = totals.findIndex((label) => label.test(compact));
      if (rankIndex < 0) return;
      let value = amountOnLine(line);
      if (!value && !/\d/.test(line) && lines[index + 1] && /^[₩￦\d]/.test(lines[index + 1])) {
        value = amountOnLine(lines[index + 1]);
      }
      if (value) candidates.push({ value, rank: totals.length - rankIndex });
    });
    return agreedValue(candidates);
  }

  async function read(imageDataUrl, progressCallback, { signal } = {}) {
    if (signal?.aborted) throw new DOMException('인식이 취소되었습니다.', 'AbortError');
    if (location.protocol === 'file:') throw new Error('자동 인식은 웹앱 주소로 접속하면 사용할 수 있습니다.');
    let worker;
    let stopped = false;
    let rejectStopped;
    const stopPromise = new Promise((_, reject) => { rejectStopped = reject; });
    const abort = () => rejectStopped(new DOMException('인식이 취소되었습니다.', 'AbortError'));
    const timer = setTimeout(() => rejectStopped(new Error('영수증 인식 시간이 초과되었습니다.')), 90000);
    signal?.addEventListener('abort', abort, { once: true });
    const run = async () => {
      const engine = await loadEngine();
      if (stopped) return;
      worker = await engine.createWorker('kor+eng', engine.OEM.LSTM_ONLY, {
        workerPath: asset('worker.min.js'),
        corePath: asset('tesseract-core-lstm.wasm.js'),
        langPath: vendor.href,
        workerBlobURL: false,
        gzip: false,
        cacheMethod: 'none',
        errorHandler: (error) => rejectStopped(new Error(String(error))),
        logger: ({ status, progress }) => {
          if (!stopped && typeof progressCallback === 'function') {
            if (status === 'loading language traineddata') progressCallback(0.05 + 0.15 * progress);
            if (status === 'recognizing text') progressCallback(0.2 + 0.8 * progress);
          }
        }
      });
      if (stopped) {
        await worker.terminate();
        return;
      }
      await worker.setParameters({ tessedit_pageseg_mode: engine.PSM.SINGLE_BLOCK });
      const { data } = await worker.recognize(imageDataUrl);
      const lines = data.text.normalize('NFKC').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      return { date: findDate(lines), amount: findAmount(lines) };
    };
    try {
      return await Promise.race([run(), stopPromise]);
    } finally {
      stopped = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (worker) await worker.terminate();
    }
  }

  window.ReceiptOCR = { read };
})();
