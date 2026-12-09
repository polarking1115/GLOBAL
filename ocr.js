(() => {
  'use strict';

  const vendor = new URL('vendor/ocr/', document.currentScript.src);
  const asset = name => new URL(name, vendor).href;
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

  // Tesseract's layout modes sometimes read price columns as separate paragraphs.
  // Recover the paper's physical rows from its word coordinates.
  function readRows(data) {
    const words = [];
    for (const row of (data.tsv || '').split('\n')) {
      const columns = row.split('\t');
      if (columns[0] !== '5' || !columns[11]?.trim()) continue;
      const [x, y, w, h, confidence] = columns.slice(6, 11).map(Number);
      if (w && h) words.push({x, y, w, h, mid: y + h / 2, confidence, text: columns[11].trim().normalize('NFKC')});
    }
    const rows = [];
    for (const word of words.sort((a, b) => a.mid - b.mid || a.x - b.x)) {
      const last = rows[rows.length - 1];
      if (last && Math.abs(word.mid - last.mid) < Math.max(3, .53 * Math.min(word.h, last.height))) {
        last.words.push(word);
        last.mid += (word.mid - last.mid) / last.words.length;
        last.height = Math.max(last.height, word.h);
      } else {
        rows.push({words: [word], mid: word.mid, height: word.h});
      }
    }
    if (!rows.length) return (data.text || '').split(/\r?\n/).filter(s => s.trim()).map(text => ({
      text: text.trim().normalize('NFKC'), confidence: data.confidence || 0
    }));
    const original = new Map((data.text || '').normalize('NFKC').split(/\r?\n/).map(line => {
      const text = line.trim().replace(/\s+/g, ' ');
      return [text.replace(/\s/g,''), text];
    }));
    return rows.map(row => {
      let previous = null, text = '', weightedConfidence = 0, characters = 0;
      for (const word of row.words.sort((a, b) => a.x - b.x)) {
        if (previous) {
          const gap = word.x - previous.x - previous.w;
          if (gap > .18 * Math.min(previous.h, word.h)) text += ' ';
        }
        text += word.text;
        weightedConfidence += word.confidence * word.text.length;
        characters += word.text.length;
        previous = word;
      }
      return {text: original.get(text.replace(/\s/g,'')) || text, confidence: weightedConfidence / characters};
    });
  }

  const compact = text => text.replace(/\s/g, '');
  function onlyBest(candidates) {
    if (!candidates.length) return null;
    const rank = Math.max(...candidates.map(c => c.rank));
    const best = candidates.filter(c => c.rank === rank);
    if (new Set(best.map(c => c.value)).size !== 1) return null;
    return best.sort((a, b) => b.confidence - a.confidence)[0];
  }

  function findDate(rows) {
    const candidates = [];
    for (const {text, confidence} of rows) {
      if (confidence < 30) continue;
      const line = compact(text);
      if (/유효|만료|예약|배송|제조|재출력|발행기한|expiry|expire|delivery/i.test(line)) continue;
      const labelled = /거래(?:일|시간)|승인(?:일|시간)|결제(?:일|시간)|구매일|판매일|발행일|매출일|일시|일자|transactiondate|paymentdate/i.test(line);
      const dateText = text.replace(/(\d)\s+(?=\d\s*[-/.년월])/g,'$1');
      const structured = [...dateText.matchAll(/(?:^|[^\d])(20\d{2}|\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?!\d)/g)];
      if (labelled) structured.push(...text.matchAll(/(?:^|[^\d])(20\d{2})(\d{2})(\d{2})(?!\d)/g));
      for (const [, yy, mm, dd] of structured) {
        if (yy.length === 2 && !labelled) continue;
        const year = Number(yy.length === 2 ? '20' + yy : yy), month = Number(mm), day = Number(dd);
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) continue;
        candidates.push({rank: labelled ? 3 : /\d:\d/.test(line) ? 2 : 1, confidence, value: date.toISOString().slice(0, 10)});
      }
    }
    return onlyBest(candidates);
  }

  const excludedTotal = /소계|누계|수량|공급가|과세금액|부가세|세액|포인트|거스름|할인(?:합계|금액)|적립|잔액|subtotal|saving|cashback|취소|환불/i;
  const totalLabels = [
    /최종(?:결제|지불|승인)(?:금액|액)?|실(?:제)?결제(?:금액|액)|총결제(?:금액|액)?|grandtotal|totalpaid|amountpaid/i,
    /(?:결제|승인|청구|합계|총판매|총거래|총매출)(?:금액|액)|총합계|총금액|결제합계|받을금액|totalamount|amountdue/i,
    /합계|총액|^total(?=[^a-z]|$)/i
  ];

  function moneyValue(tail) {
    const clean = tail.replace(/^[\s:=;|＊*·.]+/, '').replace(/\s*([,.])\s*/g,'$1').trim();
    if (/[-−(]|[¥￥$€£]|USD|JPY|EUR|GBP/i.test(clean)) return '';
    const match = clean.match(/^(?:₩|￦|KRW|W)?\s*(\d{1,3}(?:[,.]\d{3})+|\d{1,10})\s*(?:원|KRW|₩|￦)?\s*$/i);
    const value = match ? Number(match[1].replace(/[, .]/g,'')) : 0;
    return value > 0 ? value : '';
  }

  function isRefund(rows) {
    return rows.some(({text}) => /(?:매출|카드|거래|결제|승인)취소(?:전표|영수증|일시|일자|금액|$)|(?:취소|환불)(?:영수증|전표)|^\[?(?:취소|환불)\]?$|^refundreceipt/i.test(compact(text)));
  }
  function findAmount(rows) {
    const candidates = [];
    rows.forEach(({text, confidence}, index) => {
      const line = compact(text);
      if (confidence < 30 || excludedTotal.test(line)) return;
      const rankIndex = totalLabels.findIndex(label => label.test(line));
      if (rankIndex < 0) return;
      // Remove the label before parsing so card numbers and other unrelated
      // amounts cannot accidentally become the total.
      const match = totalLabels[rankIndex].exec(line);
      const tail = (text.match(/\S\s*/g) || []).slice(match.index + match[0].length).join('');
      let value = moneyValue(tail);
      if (!value && !/[\d-]/.test(tail) && rows[index+1]?.confidence >= 40) value = moneyValue(rows[index+1].text);
      if (value) candidates.push({rank: totalLabels.length-rankIndex, confidence, value});
    });
    return onlyBest(candidates);
  }

  const otherFields = /사업자(?:등록|번호)|사업장|대표(?:자|명)|전화(?:번호)?\s*[:(\d]|주소|단말기|가맹점번호|판매원|포스번호|승인번호|카드(?:번호|종류)|일시|일자|거래일|전표번호|주문번호|고객(?:명|번호)|고객용|영수증|매출전표|현금영수증|카드매출|합계|총액|부가세|면세|할인|적립|받은금액|거스름|잔액|사업자등록|매장코드|공급가액|\b(?:receipt|invoice|tel|cashier|subtotal|total|change|payment)\b/i;
  const merchantLabel = /^(?:상\s*호(?:\s*명)?|가\s*맹\s*점(?:\s*명)?|매\s*장\s*명|점\s*포\s*명|업\s*체\s*명|판\s*매\s*처|merchant(?:\s*name)?)(?!\s*번)\s*[:：=|\]]?\s*/i;
  const header = /상품명|품목명|품명|메뉴명|메뉴수량|품목수량|항목수량|품목금액|^item(?:qty|price|amount)|^description(?:qty|price|amount)/i;
  const trimEdges = text => text.replace(/^[\s\[\]:|*#·=~]+|[\s\[\]:|*#·=~]+$/g,'').trim();
  function plausibleName(value) {
    return value.length >= 2 && value.length <= 56 && /[가-힣A-Za-z]{2}/.test(compact(value)) &&
      !otherFields.test(compact(value)) && !header.test(compact(value)) &&
      !/[\d*-]{6,}|\d{2}[-./]\d{2}|@|https?:|[\\<>]/i.test(value);
  }

  function merchantName(rows) {
    for (let i=0; i<rows.length; i++) {
      const row=rows[i];
      if (row.confidence < 35 || !merchantLabel.test(trimEdges(row.text))) continue;
      let candidate = trimEdges(row.text).replace(merchantLabel,'');
      if (!candidate && rows[i+1]?.confidence >= 45) candidate = rows[i+1].text;
      candidate = trimEdges(candidate.split(/(?:대표자?|사업자(?:번호|등록)|전화번호|TEL)\s*[:：]/i)[0]);
      if (plausibleName(candidate) && !/^(?:정보|명칭|전화|번호)/.test(candidate)) return candidate;
    }
    for (const row of rows.slice(0,5)) {
      if (header.test(compact(row.text))) break;
      const candidate=trimEdges(row.text);
      if (row.confidence >= 55 && plausibleName(candidate) && !/\d|이용해|감사|환영|반갑|이벤트|구매내역|거래명세|거래내역|신용승인|재발행|재출력|영수증|customer|copy|welcome|thank/i.test(compact(candidate))) return candidate;
    }
    return '';
  }

  function itemNames(rows) {
    const items=[];
    let inTable=false;
    for (const row of rows) {
      const line=compact(row.text);
      if (header.test(line)) {inTable=true; continue;}
      if (totalLabels.some(label=>label.test(line)) || /공급가액|부가세|소계|subtotal|과세금액|면세금액/i.test(line)) break;
      if (row.confidence < 36 || otherFields.test(line) || merchantLabel.test(row.text)) continue;
      if (!inTable && !/\d[,\s]\d{3}(?:\s*원)?$/.test(row.text)) continue;
      // Match numeric columns at the right; preserve product numbers attached to names.
      const columns = row.text.split(/[\s|:]+/);
      const priceColumn = columns.findIndex((token,i) => i > 0 && /^₩?\d[\d,.]*(?:원|개|EA)?$/i.test(token)
        && columns.slice(i).every(s => /^(?:₩?\d[\d,.]*(?:원|개|EA)?|원|개|EA|[×x])$/i.test(s)));
      if (priceColumn < 1) continue;
      const name = trimEdges(columns.slice(0,priceColumn).join(' ').replace(/^(?:\d{1,3}[.)]\s*|\d{5,14}\s+)/,''));
      if (plausibleName(name) && !/거래|승인|재발행|환불|거스름|합산|수량|성명|단가|신용카드|카드결제|결제금액|\d{1,3},\d{3}/.test(compact(name)) && !items.includes(name)) items.push(name);
      if (items.length === 8) break;
    }
    return items;
  }

  function parse(data) {
    const rows=readRows(data);
    const refund = isRefund(rows);
    return {date:findDate(rows),amount:refund ? null : findAmount(rows),refund,merchant:merchantName(rows),items:itemNames(rows),
      text:rows.map(row=>row.text).join('\n'),confidence:data.confidence||0};
  }
  function usableScore(r) {
    return Number(Boolean(r.amount))*4 + Number(Boolean(r.date))*3 + Number(Boolean(r.merchant)) + Math.min(2,r.items.length) + r.confidence/100;
  }

  async function preparePhoto(url) {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale=Math.min(2,Math.max(1,1100/img.width),3500/Math.max(img.width,img.height),Math.sqrt(3000000/(img.width*img.height)));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.width*scale)); canvas.height=Math.max(1,Math.round(img.height*scale));
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='#fff'; ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height), p=pixels.data;
    // Estimate paper white at each tile's 80th percentile, then interpolate
    // between tile centers to compensate for shadows without erasing fine strokes.
    const tile=64, cols=Math.ceil(canvas.width/tile), count=cols*Math.ceil(canvas.height/tile);
    const histogram=new Uint16Array(count*32), sizes=new Uint16Array(count);
    for(let y=0;y<canvas.height;y++) {
      let k=y*canvas.width*4;
      const base=Math.floor(y/tile)*cols;
      for(let x=0;x<canvas.width;x++,k+=4) {
        const v=(p[k]*77+p[k+1]*150+p[k+2]*29)>>8, bin=base+Math.floor(x/tile);
        p[k]=v;histogram[bin*32+(v>>3)]++;sizes[bin]++;
      }
    }
    const bg=new Float32Array(count);
    for(let i=0;i<count;i++){
      let sum=0,bin=0;while(bin<31 && (sum+=histogram[i*32+bin]) < sizes[i]*.8)bin++;
      bg[i]=Math.max(35,Math.min(255,bin*8+4));
    }
    for(let y=0;y<canvas.height;y++){
      const gy=Math.max(0,Math.min(count/cols-1,y/tile-.5)),ay=Math.floor(gy),by=Math.min(ay+1,count/cols-1),fy=gy-ay;
      let k=y*canvas.width*4;
      for(let x=0;x<canvas.width;x++,k+=4){
        const gx=Math.max(0,Math.min(cols-1,x/tile-.5)),ax=Math.floor(gx),bx=Math.min(ax+1,cols-1),fx=gx-ax;
        const upper=bg[ay*cols+ax]*(1-fx)+bg[ay*cols+bx]*fx;
        const lower=bg[by*cols+ax]*(1-fx)+bg[by*cols+bx]*fx;
        const white=upper*(1-fy)+lower*fy;
        const adjusted=252-(white-p[k])*1.35*(240/Math.max(110,white));
        p[k]=p[k+1]=p[k+2]=adjusted;
      }
    }
    ctx.putImageData(pixels,0,0);
    return canvas;
  }

  function chooseField(passA,passB,key) {
    const a=passA[key],b=passB?.[key];
    if(!b)return a?.value || '';
    if(!a||a.value===b.value)return b.value;
    if(a.rank!==b.rank)return (a.rank>b.rank?a:b).value;
    if(Math.abs(a.confidence-b.confidence)>=24)return (a.confidence>b.confidence?a:b).value;
    return '';
  }

  async function read(imageDataUrl, progressCallback, { signal } = {}) {
    const aborted=()=>new DOMException('인식이 취소되었습니다.','AbortError');
    if(signal?.aborted)throw aborted();
    if(location.protocol==='file:')throw new Error('자동 인식은 웹앱 주소로 접속하면 사용할 수 있습니다.');
    let worker, canvas, stopped=false, rejectStopped, pass=0, lastProgress=0;
    const stopPromise=new Promise((_,reject)=>{rejectStopped=reject;});
    const abort=()=>rejectStopped(aborted());
    const timer=setTimeout(()=>rejectStopped(new Error('영수증 인식 시간이 초과되었습니다.')),90000);
    signal?.addEventListener('abort',abort,{once:true});
    const run=async()=>{
      const engine=await loadEngine();
      if(stopped)return;
      canvas=await preparePhoto(imageDataUrl);
      if(stopped){canvas.width=canvas.height=1;return;}
      worker=await engine.createWorker('kor+eng',engine.OEM.LSTM_ONLY,{
        workerPath:asset('worker.min.js'),corePath:asset('tesseract-core-lstm.wasm.js'),langPath:vendor.href,
        workerBlobURL:false,gzip:false,cacheMethod:'none',
        errorHandler:error=>rejectStopped(new Error(String(error))),
        logger:({status,progress})=>{
          if(stopped||typeof progressCallback!=='function')return;
          let n=lastProgress;
          if(status==='loading language traineddata')n=.04+.15*progress;
          if(status==='recognizing text')n=pass ? .7+.29*progress : .2+.49*progress;
          lastProgress=Math.max(n,lastProgress);progressCallback(lastProgress);
        }
      });
      if(stopped){await worker.terminate();return;}
      const recognize=async psm=>{
        await worker.setParameters({tessedit_pageseg_mode:psm,user_defined_dpi:'300',preserve_interword_spaces:'1'});
        const {data}=await worker.recognize(canvas,{rotateAuto:true},{text:true,tsv:true});
        return parse(data);
      };
      const first=await recognize(engine.PSM.SINGLE_BLOCK);
      let retry;
      if(!stopped && !first.refund && (!first.date||!first.amount||!first.merchant||(!first.items.length && header.test(compact(first.text)))||first.confidence<55)){
        pass=1;retry=await recognize(engine.PSM.SPARSE_TEXT);
      }
      const best=retry&&usableScore(retry)>usableScore(first)?retry:first;
      const other=best===first?retry:first;
      const merchant=best.merchant||other?.merchant||'';
      const items=best.items.length?best.items:other?.items||[];
      const description=[merchant,items.slice(0,4).join(', ')].filter(Boolean).join(' · ').slice(0,500);
      if(!stopped && typeof progressCallback==='function')progressCallback(1);
      return {date:chooseField(first,retry,'date'),amount:first.refund||retry?.refund ? '' : chooseField(first,retry,'amount'),merchant,items,description,text:best.text};
    };
    try{return await Promise.race([run(),stopPromise]);}
    finally{
      stopped=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      if(worker)await worker.terminate();
      if(canvas)canvas.width=canvas.height=1;
    }
  }

  window.ReceiptOCR={read};
})();
