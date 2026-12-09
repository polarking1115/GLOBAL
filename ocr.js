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
    const lines = new Map();
    for (const row of (data.tsv || '').split('\n')) {
      const columns = row.split('\t');
      if (columns[0] !== '5' || !columns[11]?.trim()) continue;
      const [x, y, w, h, confidence] = columns.slice(6, 11).map(Number);
      if (!w || !h) continue;
      const word = {x, y, w, h, mid:y+h/2, confidence, text:columns[11].trim().normalize('NFKC')};
      words.push(word);
      const id = columns.slice(2,5).join('/');
      if (!lines.has(id)) lines.set(id, []);
      lines.get(id).push(word);
    }
    // The paper can still curve or lean after the corner crop. Estimate the
    // local text slope from multi-word lines before joining distant price columns.
    const slopes = [];
    for (const line of lines.values()) {
      const letters = line.filter(w => w.confidence >= 40 && /[가-힣A-Za-z0-9]/.test(w.text)).sort((a,b)=>a.x-b.x);
      if (letters.length < 3) continue;
      const left=letters[0], right=letters.at(-1), span=right.x+right.w/2-left.x-left.w/2;
      if (span < 4*Math.max(left.h,right.h)) continue;
      const slope=(right.mid-left.mid)/span;
      if (Math.abs(slope)<.25) slopes.push({y:(left.mid+right.mid)/2, slope});
    }
    const width=words.reduce((max,w)=>Math.max(max,w.x+w.w),0);
    const height=words.reduce((max,w)=>Math.max(max,w.y+w.h),0);
    for (const word of words) {
      const nearby=slopes.filter(s=>Math.abs(s.y-word.mid)<height*.12).map(s=>s.slope).sort((a,b)=>a-b);
      if (nearby.length>=2) word.mid-=nearby[Math.floor(nearby.length/2)]*(word.x+word.w/2-width/2);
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
      let previous = null, segment = '', weightedConfidence = 0, characters = 0;
      const parts=[];
      const flush=()=>{if(segment) parts.push(original.get(compact(segment)) || segment); segment='';};
      for (const word of row.words.sort((a, b) => a.x - b.x)) {
        if (previous) {
          const gap = word.x - previous.x - previous.w;
          if (gap > .9*Math.min(previous.h, word.h)) flush();
          else if (gap > .3 * Math.min(previous.h, word.h)) segment += ' ';
        }
        segment += word.text;
        weightedConfidence += word.confidence * word.text.length;
        characters += word.text.length;
        previous = word;
      }
      flush();
      const text=parts.join(' ');
      return {text: original.get(text.replace(/\s/g,'')) || text, confidence: weightedConfidence / characters};
    });
  }

  const compact = text => text.replace(/\s/g, '');
  // Detection polygons retain the baseline angle even when a long printed row
  // was recognized as separate name, quantity and price blocks.
  function photoRows(data) {
    const boxes = data.items.filter(item => item.poly?.length === 4 && item.text?.trim()).map(item => {
      const [tl,tr,br,bl] = item.poly;
      const x = (tl[0]+bl[0])/2, right = (tr[0]+br[0])/2;
      const y = (tl[1]+tr[1]+br[1]+bl[1])/4;
      const height = (bl[1]+br[1]-tl[1]-tr[1])/2, width=right-x;
      const slope = width > 2*height ? (tr[1]+br[1]-tl[1]-bl[1])/(2*width) : NaN;
      return {x, right, y, height, slope, text:item.text.trim().normalize('NFKC'), confidence:item.score*100};
    }).filter(box => box.height>0);
    const center = data.image.width/2;
    for (const box of boxes) {
      const nearby = boxes.filter(b => Math.abs(b.y-box.y) < Math.max(4*box.height,data.image.height*.07) && Math.abs(b.slope)<.3)
        .map(b => b.slope).sort((a,b)=>a-b);
      const slope=nearby.length ? nearby[Math.floor(nearby.length/2)] : 0;
      box.mid=box.y - slope*((box.x+box.right)/2-center);
    }
    const rows=[];
    for (const box of boxes.sort((a,b)=>a.mid-b.mid)) {
      const row=rows.at(-1);
      if (row && Math.abs(row.mid-box.mid)<.56*Math.min(box.height,row.height)) {
        row.cells.push(box);
        row.mid += (box.mid-row.mid)/row.cells.length;
      } else rows.push({mid:box.mid,height:box.height,cells:[box]});
    }
    return rows.map(row=>{
      row.cells.sort((a,b)=>a.x-b.x);
      row.text=row.cells.map(c=>c.text).join(' ');
      row.confidence=row.cells.reduce((s,c)=>s+c.confidence*c.text.length,0)/row.cells.reduce((s,c)=>s+c.text.length,0);
      return row;
    });
  }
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
      if (/유효|만료|예약|배송|제조|재출력|발행기한|반품기한|교환기한|expiry|expire|delivery/i.test(line)) continue;
      const labelled = /거래(?:일|시간)|승인(?:일|시간)|결제(?:일|시간)|구매(?:일|(?=20\d\d))|판매일|발행일|매출일|일시|일자|transactiondate|paymentdate/i.test(line);
      const dateText = text.replace(/(\d)\s+(?=\d\s*[-/.년월])/g,'$1')
        .replace(/(20\d{2}[-./]\d{1,2}[-./]\d{2})(?=\d{2}:\d{2})/g,'$1 ');
      const structured = [...dateText.matchAll(/(?:^|[^\d])(20\d{2}|\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?!\d)/g)];
      if (labelled) structured.push(...text.matchAll(/(?:^|[^\d])(20\d{2})(\d{2})(\d{2})(?!\d)/g));
      for (const [, yy, mm, dd] of structured) {
        if (yy.length === 2 && !labelled) continue;
        const year = Number(yy.length === 2 ? '20' + yy : yy), month = Number(mm), day = Number(dd);
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getTime()>Date.now()+86400000) continue;
        candidates.push({rank: labelled ? 3 : /\d:\d/.test(line) ? 2 : 1, confidence, value: date.toISOString().slice(0, 10)});
      }
    }
    return onlyBest(candidates);
  }

  const excludedTotal = /소계|누계|수량|공급가|(?:과세|면세|비과세)(?:물품)?(?:금액|합|가액)|세합|부가세|세액|포인트|거스름|할인(?:합계|금액)|적립|잔액|subtotal|saving|cashback|취소|환불/i;
  const totalLabels = [
    /최종(?:결제|지불|승인)(?:금액|액)?|실(?:제)?결제(?:금액|액)|총결제(?:금액|액)?|grandtotal|totalpaid|amountpaid/i,
    /(?:카드)?(?:결제|승인|청구)(?:금액|액)|결제합계|매출합계\((?:카드|현금)\)|받을금액|totalamount|amountdue/i,
    /(?:합계|총판매|총거래|총매출)(?:금액|액)|판매합계|총합계|총금액/i,
    /합계|총액|^total(?=[^a-z]|$)/i
  ];

  function moneyValue(tail) {
    const clean = tail.split(/\[\s*(?:할\s*부|결\s*제\s*수\s*단|승\s*인\s*번\s*호)/)[0]
      .replace(/^[\s\]:=;|＊*·.]+/, '').replace(/[\s|:·^]+$/, '').replace(/\s*([,.])\s*/g,'$1').trim();
    if (/[-−(]|[¥￥$€£]|USD|JPY|EUR|GBP/i.test(clean)) return '';
    const match = clean.match(/^(?:₩|￦|KRW|W)?#?\s*(\d{1,3}(?:[,.]\d{3})+|\d{1,10})\s*(?:원|KRW|₩|￦)?\s*$/i);
    const value = match ? Number(match[1].replace(/[, .]/g,'')) : 0;
    return value > 0 ? value : '';
  }

  function isRefund(rows) {
    return rows.some(({text}) => /(?:매출|카드|거래|결제|승인)취소(?:전표|영수증|일시|일자|금액|$)|(?:취소|환불)(?:영수증|전표)|^\[?(?:취소|환불)\]?$|^refundreceipt/i.test(compact(text)));
  }
  function findAmount(rows) {
    const candidates = [];
    const tenders=[];
    let gross=0;
    rows.forEach(({text, confidence}, index) => {
      const line = compact(text);
      const payment=text.match(/^(?:\d+[.)]\s*)?(?:신용\s*카드|체크\s*카드|현금\s*카드|현금\s*결제)\s*[:：]?\s*([\d,. ]+)$/);
      if (payment && confidence>=50) {
        const value=moneyValue(payment[1]);
        if (value) tenders.push({value,confidence});
      }
      if (/^총합계/.test(line) && rows[index].cells) gross=moneyValue(rows[index].cells.at(-1).text) || 0;
      const discount=line.match(/^총할인.{0,2}[-−]([\d,.]+)$/);
      if (gross && discount && confidence>=50) {
        const due=gross-Number(discount[1].replace(/[,.]/g,''));
        const paid=rows.slice(index+1,index+3).some(r => r.confidence>=55 &&
          (moneyValue(r.text)===due || (r.cells?.length===2 && !excludedTotal.test(compact(r.text)) &&
          /(?:결|제|지불|paid)/i.test(r.cells[0].text) && moneyValue(r.cells[1].text)===due)));
        if (due>0 && paid)
          candidates.push({rank:7,confidence,value:due});
      }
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
    // A single recorded tender is the actual charge after a partner discount.
    // Split tenders require a printed paid total for disambiguation.
    if (tenders.length===1 && !rows.some(r=>/^(?:\d+[.)])?(?:현금|상품권|포인트)[:：]?[\d,.]+$/.test(compact(r.text))))
      candidates.push({...tenders[0],rank:5});
    return onlyBest(candidates);
  }

  const otherFields = /사업자(?:등록|번호)|사업장|대표|전화(?:번호)?\s*[:(\d]|주소|단말기|가맹점번호|판매원|포스번호|승인번호|카드(?:번호|종류)|일시|일자|거래일|전표번호|주문번호|고객(?:명|번호)|고객용|영수증|매출전표|현금영수증|카드매출|합계|총액|부가세|면세금액|(?:과세|면세)물품가액|할인|적립|받은금액|거스름|잔액|사업자등록|매장코드|공급가액|\b(?:receipt|invoice|tel|cashier|subtotal|total|change|payment)\b/i;
  const merchantLabel = /^(?:상\s*호(?:\s*명)?|가\s*맹\s*점(?:\s*명)?|매\s*장(?:\s*명|(?=[\s:：]))|점\s*포\s*명|업\s*체\s*명|판\s*매\s*처|merchant(?:\s*name)?)(?!\s*(?:번|주\s*소|전\s*화|코\s*드))\s*[:：=|\]]?\s*/i;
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
      const address=/(?:로|길)\s*\d+(?:[-(\s]|$)|\d{2,}(?:번길|길|로|동)/.test(candidate);
      if (plausibleName(candidate) && !/^(?:정보|명칭|전화|번호)/.test(candidate) && !address) return {name:candidate,rank:4,confidence:row.confidence};
    }
    const names=[];
    for (const row of rows.slice(0,12)) {
      if (header.test(compact(row.text))) break;
      const candidate=trimEdges(row.text);
      if (row.confidence < 58 || !plausibleName(candidate) ||
        /\d{3}|[^가-힣a-zA-Z0-9]{2}~|[:：~<>=|\\]|["“”]|이용해|감사|환영|반갑|이벤트|구매내역|거래명세|거래내역|신용승인|재발행|재출력|영수증|인증기업|은행|customer|copy|welcome|thank/i.test(candidate)) continue;
      if (/^(?:서울|부산|경기|충청|전라|경상)|(?:시|군)\s*[가-힣]+구\s/.test(candidate)) continue;
      const rank=/(?:지점|본점|점)$/.test(compact(candidate)) ? 3 : /\(주\)|주식회사|마트|카페|상점/.test(compact(candidate)) ? 2 : 1;
      names.push({name:candidate,rank,confidence:row.confidence});
      // A short, unlabelled name is only plausible in the heading.
      if (rank===1 && rows.indexOf(row)>4) names.pop();
    }
    const best=names.sort((a,b)=>b.rank-a.rank || b.confidence-a.confidence)[0];
    if (best?.rank===3) {
      const brand=names.find(n=>/^[A-Z][A-Z0-9]{1,15}$/.test(n.name));
      if (brand && rows.slice(0,6).some(r=>/www\.|https?:\/\//i.test(r.text) && compact(r.text).toLowerCase().includes(brand.name.toLowerCase())))
        best.name=brand.name+' '+best.name;
    }
    return best || null;
  }

  function itemNames(rows) {
    const items=[];
    const repeated=new Map();
    let evidence=0;
    let inTable=false, singlePriceLayout=false;
    for (const [index,row] of rows.entries()) {
      const line=compact(row.text);
      if (header.test(line)) {inTable=true; continue;}
      if ((inTable || items.length) && (totalLabels.some(label=>label.test(line)) || /공급가액|부가세|소계|^상품수[:：]|subtotal|(?:과세|면세)(?:물품)?(?:합|금액|가액)/i.test(line))) break;
      if (items.length && /^0(?:원)?$/.test(line)) break;
      if (row.confidence < 36 || otherFields.test(line) || merchantLabel.test(row.text)) continue;
      const numbered=row.text.match(/^[^\p{L}\d]*\d{3}[.)]?\s*(\p{L}.+)$/u);
      const next=rows[index+1]?.text || '';
      if (numbered && /^\D{0,4}\d{5,14}\s+[\d.,]+\s+[^\s]*\d/.test(next)) {
        if (plausibleName(numbered[1])) {items.push(trimEdges(numbered[1])); evidence+=row.confidence;}
        continue;
      }
      // Some POS formats print the product name on its own line, with all the
      // numeric cells and size/color information on a separate line.
      if (inTable && plausibleName(row.text) && /^\s*[\d,.]+\s+\d+(?:개|EA)?\s+[\d,.]+\s+[\d,.]+\s*$/i.test(next)) {
        const name=trimEdges(row.text), key=compact(name);
        const old=repeated.get(key);
        if (old) {old.count++;items[old.index]=old.name+' × '+old.count;}
        else {repeated.set(key,{name,count:1,index:items.length});items.push(name);}
        evidence+=row.confidence;
        continue;
      }
      if (!inTable && row.cells?.length===2 && plausibleName(row.cells[0].text) && moneyValue(row.cells[1].text) &&
          (singlePriceLayout || /^\d{5,14}\s*[A-Za-z]/.test(next))) {
        const name=row.cells[0].text, options=next.match(/^\d{5,14}\s*([A-Za-z]{1,4})\s*(\p{L}{1,8})$/u);
        items.push(options ? name+' ('+options[1]+' '+options[2]+')' : name);
        evidence+=row.confidence;
        singlePriceLayout=true;
        continue;
      }
      const productRow=row.text.replace(/[\s&|:;_·]+$/,'').trim();
      if (!inTable && !/\d[,.]\d{3}(?:\s*원)?$/.test(productRow)) continue;
      // Match numeric columns at the right; preserve product numbers attached to names.
      const columns = productRow.split(/[\s|:]+/);
      const priceColumn = columns.findIndex((token,i) => i > 0 && /^₩?\d[\d,.]*(?:원|개|EA)?$/i.test(token)
        && columns.slice(i).every(s => /^(?:₩?\d[\d,.]*(?:원|개|EA)?|원|개|EA|[×x])$/i.test(s)));
      if (priceColumn < 1) continue;
      if (!inTable && columns.length-priceColumn<2) continue;
      const name = trimEdges(columns.slice(0,priceColumn).join(' ').replace(/^(?:\d{1,3}[.)]\s*|\d{5,14}\s+)/,''));
      if (plausibleName(name) && !/거래|승인|재발행|환불|거스름|합산|수량|성명|단가|신용카드|카드결제|결제금액|가액|세합|[\d],[\d]{3}/.test(compact(name)) && !items.includes(name)) {
        items.push(name);
        evidence+=row.confidence+(inTable?15:0)+(columns.length-priceColumn>=2?15:0);
      }
    }
    return {items,quality:items.length ? evidence/items.length : 0};
  }

  function parse(data) {
    const rows=data.items ? photoRows(data) : readRows(data);
    const refund = isRefund(rows);
    const merchant=merchantName(rows);
    const products=itemNames(rows);
    return {date:findDate(rows),amount:refund ? null : findAmount(rows),refund,merchant:merchant?.name || '',merchantRank:merchant?.rank || 0,merchantConfidence:merchant?.confidence || 0,items:products.items,itemQuality:products.quality,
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

  async function readLegacy(imageDataUrl, progressCallback, { signal } = {}) {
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
      const passes=[first,retry].filter(Boolean);
      const merchant=passes.slice().sort((a,b)=>b.merchantRank-a.merchantRank || b.merchantConfidence-a.merchantConfidence)[0].merchant;
      const itemScore=result=>result.itemQuality+6*Math.min(4,result.items.length);
      const items=passes.slice().sort((a,b)=>itemScore(b)-itemScore(a))[0].items;
      const description=[merchant,items.join(', ')].filter(Boolean).join(' · ').slice(0,500);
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

  async function read(image, progress, {signal}={}) {
    if (window.ReceiptPhotoText && location.protocol!=='file:') {
      try {
        const data=await window.ReceiptPhotoText.read(image,progress && (p=>progress(p*.88)),{signal});
        if (data.items.length) {
          const parsed=parse(data);
          const {merchant,items,text}=parsed;
          let date=parsed.date?.value || '';
          if (!date) {
            const printed=[...text.matchAll(/(?:^|[^\d])(\d{4})[-./](\d{1,2})[-./](\d{2})(?!\d)/g)];
            if (printed.length) {
              try {
                const alternate=await readLegacy(image,progress && (p=>progress(.88+.12*p)),{signal});
                const candidate=alternate.date?.slice(2);
                if (candidate && printed.some(([,y,m,d])=>[y.slice(-2),m.padStart(2,'0'),d].join('-')===candidate)) date=alternate.date;
              } catch (error) { if (signal?.aborted || error.name==='AbortError') throw error; }
            }
          }
          progress?.(1);
          return {date, amount:parsed.amount?.value||'', merchant, items, text,
            description:[merchant,items.join(', ')].filter(Boolean).join(' · ').slice(0,500)};
        }
      } catch (error) { if (signal?.aborted || error.name==='AbortError') throw error; }
    }
    return readLegacy(image,progress,{signal});
  }
  window.ReceiptOCR={read};
})();
