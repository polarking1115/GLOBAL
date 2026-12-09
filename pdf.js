/* Render the app's HWPX package into a self-contained, searchable A4 PDF. */
(() => {
  "use strict";

  const writer = new TextEncoder();
  const reader = new TextDecoder();
  const PAGE_W = 595.28, PAGE_H = 841.89;
  const LEFT = 56.69, TOP = 42.52, BOTTOM = 782, WIDTH = PAGE_W - LEFT * 2;
  const ink = "0.086 0.176 0.161", accent = "0.094 0.243 0.212";
  const rule = "0.573 0.667 0.643", pale = "0.898 0.937 0.918";
  const number = n => String(Number(n.toFixed(3)));
  const hex = n => n.toString(16).padStart(2, "0");

  // The app's HWPX exporter uses uncompressed ZIP members. Read the directory
  // so the renderer and editable document always use the same content.
  async function readPackage(blob) {
    const data = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(data.buffer);
    const u16 = p => view.getUint16(p, true), u32 = p => view.getUint32(p, true);
    let end = data.length - 22;
    while (end >= Math.max(0, data.length - 65557) && u32(end) !== 0x06054b50) end--;
    if (end < 0 || u32(end) !== 0x06054b50) throw new Error("한글 문서의 압축 구조를 확인할 수 없습니다.");
    let offset = u32(end + 16);
    const files = new Map();
    for (let i = 0; i < u16(end + 10); i++) {
      if (u32(offset) !== 0x02014b50 || u16(offset + 10) !== 0) {
        throw new Error("이 앱에서 작성한 한글 문서로 PDF를 만들어 주세요.");
      }
      const nameSize = u16(offset + 28), start = u32(offset + 42);
      const name = reader.decode(data.subarray(offset + 46, offset + 46 + nameSize));
      const content = start + 30 + u16(start + 26) + u16(start + 28);
      files.set(name, data.subarray(content, content + u32(offset + 20)));
      offset += 46 + nameSize + u16(offset + 30) + u16(offset + 32);
    }
    return files;
  }

  function xmlFile(files, path) {
    if (!files.has(path)) throw new Error("한글 문서의 본문 또는 증빙 목록이 비어 있습니다.");
    const xml = new DOMParser().parseFromString(reader.decode(files.get(path)), "application/xml");
    if (xml.getElementsByTagName("parsererror").length) throw new Error("한글 문서 본문을 읽을 수 없습니다.");
    return xml;
  }
  const descendants = (node, name) => Array.from(node.getElementsByTagNameNS("*", name));
  const children = (node, name) => Array.from(node.children).filter(n => n.localName === name);
  function paragraphText(paragraph) {
    const pieces = [];
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.parentNode.localName === "t") pieces.push(node.nodeValue);
        return;
      }
      if (node.localName === "tbl" || node.localName === "pic") return;
      if (node.localName === "lineBreak") pieces.push("\n");
      else if (node.localName === "tab") pieces.push("    ");
      else for (const child of node.childNodes) visit(child);
    }
    visit(paragraph);
    return pieces.join("").trim();
  }
  function tableData(table) {
    const cells = children(table, "tr").map(row => children(row, "tc"));
    const widths = (cells[0] || []).map(cell => Number(children(cell, "cellSz")[0]?.getAttribute("width")));
    return {
      rows: cells.map(row => row.map(cell => descendants(cell, "p").map(paragraphText).join("\n"))),
      align: cells.map(row => row.map(cell => descendants(cell, "p")[0]?.getAttribute("paraPrIDRef"))),
      widths
    };
  }

  class PdfFile {
    objects = [null];
    reserve() { return this.objects.push(null) - 1; }
    add(data) { return this.objects.push(Array.isArray(data) ? data : [data]) - 1; }
    stream(attributes, data) {
      const bytes = typeof data === "string" ? writer.encode(data) : data;
      return this.add([`<< ${attributes} /Length ${bytes.length} >>\nstream\n`, bytes, "\nendstream"]);
    }
    finish(root) {
      const chunks = [];
      let length = 0;
      const append = part => {
        const bytes = typeof part === "string" ? writer.encode(part) : part;
        chunks.push(bytes);
        length += bytes.length;
      };
      append("%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n");
      const positions = [0];
      for (let i = 1; i < this.objects.length; i++) {
        positions.push(length);
        append(`${i} 0 obj\n`);
        for (const part of this.objects[i]) append(part);
        append("\nendobj\n");
      }
      const xref = length;
      append(`xref\n0 ${positions.length}\n0000000000 65535 f \n`);
      for (const pos of positions.slice(1)) append(`${String(pos).padStart(10, "0")} 00000 n \n`);
      append(`trailer\n<< /Size ${positions.length} /Root ${root} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
      return new Blob(chunks, {type: "application/pdf"});
    }
  }

  // Embed only the glyphs actually used, at 128 pixels per em, as portable
  // Type 3 stencil glyphs with Unicode mappings. No downloaded fonts, font
  // installation, PDF viewer CJK font pack, or remote service is required.
  const EM = 128, ORIGIN_X = 48, BASELINE = 160;
  const segmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("ko", {granularity: "grapheme"}) : null;
  const chars = text => segmenter ? Array.from(segmenter.segment(text), s => s.segment) : Array.from(text);
  class EmbeddedFonts {
    faces = new Map();
    groups = [];
    constructor() {
      const canvas = document.createElement("canvas");
      canvas.width = 380;
      canvas.height = 224;
      this.ctx = canvas.getContext("2d", {willReadFrequently: true});
    }
    glyph(character, weight) {
      if (!this.faces.has(weight)) this.faces.set(weight, {letters: new Map(), last: null});
      const face = this.faces.get(weight);
      if (face.letters.has(character)) return face.letters.get(character);
      if (!face.last || face.last.glyphs.length === 250) {
        face.last = {name: "F" + (this.groups.length + 1), glyphs: []};
        this.groups.push(face.last);
      }
      const ctx = this.ctx;
      ctx.font = `${weight} ${EM}px "Apple SD Gothic Neo","Malgun Gothic","Noto Sans CJK KR","Noto Sans KR",sans-serif`;
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.fillText(character, ORIGIN_X, BASELINE);
      const m = ctx.measureText(character);
      const left = Math.max(0, Math.floor(ORIGIN_X - m.actualBoundingBoxLeft) - 1);
      const right = Math.min(ctx.canvas.width, Math.ceil(ORIGIN_X + m.actualBoundingBoxRight) + 1);
      const top = Math.max(0, Math.floor(BASELINE - m.actualBoundingBoxAscent) - 1);
      const bottom = Math.min(ctx.canvas.height, Math.ceil(BASELINE + m.actualBoundingBoxDescent) + 1);
      const width = Math.max(1, right-left), height = Math.max(1, bottom-top);
      const advance = Math.round(m.width * 1000 / EM);
      const box = [left - ORIGIN_X, BASELINE - bottom, left + width - ORIGIN_X, BASELINE - top]
        .map(n => number(n * 1000 / EM));
      const steps = [`${advance} 0 ${box.join(" ")} d1`];
      if (character.trim()) {
        const rgba = ctx.getImageData(left, top, width, height).data;
        const stride = Math.ceil(width/8), mask = new Uint8Array(stride * height);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (rgba[(y * width + x)*4 + 3] >= 112) mask[y * stride + (x >> 3)] |= 128 >> (x & 7);
        }
        steps.push(`q ${number(width*1000/EM)} 0 0 ${number(height*1000/EM)} ${box[0]} ${box[1]} cm`,
          `BI /W ${width} /H ${height} /IM true /D [1 0] /BPC 1 /F /AHx ID`,
          Array.from(mask, hex).join("") + ">\nEI Q");
      }
      const glyph = {character, advance, stream: steps.join("\n"),
        name: face.last.name, code: face.last.glyphs.length + 1};
      face.last.glyphs.push(glyph);
      face.letters.set(character, glyph);
      return glyph;
    }
    measure(text, size, weight) {
      return chars(text).reduce((w, ch) => w + this.glyph(ch, weight).advance * size / 1000, 0);
    }
    resources(pdf) {
      return this.groups.map(group => {
        const names = [], widths = [], procs = [], mappings = [];
        for (const g of group.glyphs) {
          const name = "/g" + g.code;
          names.push(name);
          widths.push(g.advance);
          procs.push(`${name} ${pdf.stream("", g.stream)} 0 R`);
          let unicode = "";
          for (let i=0; i<g.character.length; i++) unicode += g.character.charCodeAt(i).toString(16).padStart(4, "0");
          mappings.push(`<${hex(g.code)}> <${unicode}>`);
        }
        const mapBlocks = [];
        for (let i=0; i<mappings.length; i+=100) {
          const group = mappings.slice(i, i+100);
          mapBlocks.push(`${group.length} beginbfchar\n${group.join("\n")}\nendbfchar`);
        }
        const unicode = pdf.stream("", `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /ToUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${mapBlocks.join("\n")}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend end`);
        const id = pdf.add(`<< /Type /Font /Subtype /Type3 /Name /${group.name} /FontBBox [-500 -500 2600 1400] /FontMatrix [0.001 0 0 0.001 0 0] /Resources << >> /Encoding << /Type /Encoding /Differences [1 ${names.join(" ")}] >> /CharProcs << ${procs.join(" ")} >> /FirstChar 1 /LastChar ${names.length} /Widths [${widths.join(" ")}] /ToUnicode ${unicode} 0 R >>`);
        return `/${group.name} ${id} 0 R`;
      }).join(" ");
    }
  }

  class Report {
    pdf = new PdfFile();
    fonts = new EmbeddedFonts();
    pages = [];
    images = new Map();
    constructor() { this.newPage(); }
    newPage() {
      this.page = [];
      this.pages.push(this.page);
      this.y = TOP;
    }
    line(x1, y1, x2, y2, color = rule, thickness = 0.6) {
      this.page.push(`q ${color} RG ${thickness} w ${number(x1)} ${number(PAGE_H-y1)} m ${number(x2)} ${number(PAGE_H-y2)} l S Q`);
    }
    fill(x,y,w,h,color) {
      this.page.push(`q ${color} rg ${number(x)} ${number(PAGE_H-y-h)} ${number(w)} ${number(h)} re f Q`);
    }
    text(value, x, baseline, size = 10, weight = 400, color = ink) {
      if (!value) return;
      const ops = [`BT ${color} rg 1 0 0 1 ${number(x)} ${number(PAGE_H-baseline)} Tm`];
      let current = "", run = "";
      for (const ch of chars(value)) {
        const g = this.fonts.glyph(ch, weight);
        if (current !== g.name) {
          if (run) ops.push(`<${run}> Tj`);
          current = g.name;
          run = "";
          ops.push(`/${current} ${size} Tf`);
        }
        run += hex(g.code);
      }
      if (run) ops.push(`<${run}> Tj`);
      this.page.push(ops.join(" ") + " ET");
    }
    wrap(value, max, size, weight) {
      const result = [];
      for (const part of String(value).split(/\r?\n/)) {
        let row = "", width = 0;
        for (const ch of chars(part)) {
          const advance = this.fonts.glyph(ch, weight).advance * size / 1000;
          if (width + advance > max && row) {
            result.push(row);
            row = "";
            width = 0;
          }
          row += ch;
          width += advance;
        }
        result.push(row);
      }
      return result;
    }
    ensure(space) { if (this.y + space > BOTTOM) this.newPage(); }
    paragraph(value, size = 10, weight = 400, color = ink, gap = 7, align = "left") {
      const leading = size * 1.57;
      for (const line of this.wrap(value, WIDTH, size, weight)) {
        this.ensure(leading);
        const free = WIDTH-this.fonts.measure(line,size,weight);
        const offset = align === "center" ? free/2 : align === "right" ? free : 0;
        this.text(line, LEFT+offset, this.y + size, size, weight, color);
        this.y += leading;
      }
      this.y += gap;
    }
    heading(text, level) {
      const size = level === 1 ? 19 : 13;
      this.ensure(level === 1 ? 58 : 80);
      if (this.y > TOP) this.y += 4;
      this.paragraph(text, size, 700, accent, level === 1 ? 6 : 3, level === 1 ? "center" : "left");
      if (level === 1) {
        this.line(LEFT,this.y,LEFT+WIDTH,this.y,accent,1.25);
        this.y += 15;
      }
    }
    table({rows,align: paragraphAlign,widths: sourceWidths}) {
      if (!rows.length) return;
      const count = rows[0].length;
      const fractions = count === 6 ? [.105,.155,.085,.365,.17,.12]
        : count === 4 ? [.13,.37,.15,.35] : Array(count).fill(1/count);
      const sourceTotal=sourceWidths.reduce((sum,value)=>sum+value,0);
      const widths = sourceTotal>0 ? sourceWidths.map(w=>w/sourceTotal*WIDTH) : fractions.map(f => f*WIDTH);
      const size = count === 6 ? 9.2 : 10;
      const leading = 14, pad = 6;
      const prepare = (row, header) => row.map((v,i) =>
        this.wrap(v, widths[i]-2*pad, size, header || (count === 4 && i%2 === 0) ? 700 : 400));
      const draw = (lines, alignments, header, start, length) => {
        const h = length*leading+2*pad;
        let x = LEFT;
        for (let i = 0; i < widths.length; i++) {
          const label = header || (count === 4 && i%2 === 0), weight = label ? 700 : 400;
          if (label) this.fill(x,this.y,widths[i],h,pale);
          const align = label || alignments?.[i] === "3" ? "center" : alignments?.[i] === "4" ? "right" : "left";
          for (const [j,line] of (lines[i] || []).slice(start,start+length).entries()) {
            const w = this.fonts.measure(line,size,weight);
            const offset = align === "center" ? (widths[i]-w)/2 : align === "right" ? widths[i]-w-pad : pad;
            this.text(line,x+offset,this.y+pad+size+j*leading,size,weight);
          }
          this.line(x,this.y,x,this.y+h);
          x += widths[i];
        }
        this.line(x,this.y,x,this.y+h);
        this.line(LEFT,this.y,x,this.y);
        this.y += h;
        this.line(LEFT,this.y,x,this.y);
      };
      const header = count !== 4 ? prepare(rows[0],true) : null;
      const headerLines = header ? Math.max(...header.map(c=>c.length)) : 0;
      this.ensure(header ? (headerLines+1)*leading+4*pad : leading+2*pad);
      if (header) draw(header,paragraphAlign[0],true,0,headerLines);
      for (let rowIndex=header ? 1 : 0; rowIndex<rows.length; rowIndex++) {
        const row=rows[rowIndex];
        const lines = prepare(row,false), total = Math.max(1,...lines.map(c=>c.length));
        let start = 0;
        while (start < total) {
          let available = Math.floor((BOTTOM-this.y-2*pad)/leading);
          const freshPageLines = Math.floor((BOTTOM-TOP-(header?headerLines*leading+2*pad:0)-2*pad)/leading);
          if (available < 1 || (start === 0 && total > available && total <= freshPageLines)) {
            this.newPage();
            if (header) draw(header,paragraphAlign[0],true,0,headerLines);
            available = Math.floor((BOTTOM-this.y-2*pad)/leading);
          }
          const length = Math.min(total-start,Math.max(1,available));
          draw(lines,paragraphAlign[rowIndex],false,start,length);
          start += length;
        }
      }
      this.y += 13;
    }
    async loadImage(id, data) {
      if (this.images.has(id)) return this.images.get(id);
      if (!data) throw new Error("한글 문서에서 첨부된 영수증이나 서명 그림을 찾을 수 없습니다.");
      const jpeg = data[0] === 255 && data[1] === 216;
      const url = URL.createObjectURL(new Blob([data],{type:jpeg?"image/jpeg":"image/png"}));
      try {
        const img = new Image();
        await new Promise((resolve,reject) => {img.onload=resolve; img.onerror=()=>reject(new Error("증빙 사진을 읽을 수 없습니다.")); img.src=url;});
        let bytes = data;
        if (!jpeg) {
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "white";
          ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(img,0,0);
          const encoded = await new Promise(resolve => canvas.toBlob(resolve,"image/jpeg",.96));
          if (!encoded) throw new Error("증빙 이미지를 변환할 수 없습니다.");
          bytes = new Uint8Array(await encoded.arrayBuffer());
          canvas.width = canvas.height = 1;
        }
        const w=img.naturalWidth, h=img.naturalHeight;
        const object=this.pdf.stream(`/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,bytes);
        const image={w,h,object,name:"Im"+(this.images.size+1)};
        this.images.set(id,image);
        return image;
      } finally { URL.revokeObjectURL(url); }
    }
    paint(image,x,y,w,h,slice=0,visible=h) {
      this.page.push(`q ${number(x)} ${number(PAGE_H-y-visible)} ${number(w)} ${number(visible)} re W n ${number(w)} 0 0 ${number(h)} ${number(x)} ${number(PAGE_H-y-h+slice)} cm /${image.name} Do Q`);
    }
    evidence(image,title) {
      if (BOTTOM-this.y < 110) {
        this.newPage();
        this.heading(title,1);
      }
      const available = BOTTOM-this.y;
      const natural = Math.min(WIDTH,image.w*.75);
      const width = Math.min(natural,Math.max(Math.min(225,natural),available*image.w/image.h));
      const height = width*image.h/image.w;
      let slice=0;
      while (slice < height-.001) {
        const visible = Math.min(BOTTOM-this.y,height-slice);
        this.paint(image,LEFT+(WIDTH-width)/2,this.y,width,height,slice,visible);
        this.y += visible;
        slice += visible;
        if (slice < height-.001) { this.newPage(); this.heading(title+" (계속)",1); }
      }
    }
    signature(text,image) {
      const scale=Math.min(95/image.w,36/image.h);
      const w=image.w*scale, h=image.h*scale;
      const lines=this.wrap(text,WIDTH-w-12,11,700);
      for (const line of lines.slice(0,-1)) this.paragraph(line,11,700,ink,0);
      const last=lines[lines.length-1];
      const row=Math.max(25,h);
      this.ensure(row+8);
      const x=LEFT+WIDTH-w;
      this.text(last,x-10-this.fonts.measure(last,11,700),this.y+row/2+4,11,700);
      this.paint(image,x,this.y+(row-h)/2,w,h);
      this.y+=row+8;
    }
    finish() {
      const tree = this.pdf.reserve();
      const total = this.pages.length;
      for (const [i,page] of this.pages.entries()) {
        this.page=page;
        this.line(LEFT,800,LEFT+WIDTH,800,rule,.5);
        const label=`${i+1} / ${total}`;
        this.text(label,LEFT+WIDTH-this.fonts.measure(label,9,400),817,9,400,accent);
      }
      const resources = this.pdf.add(`<< /Font << ${this.fonts.resources(this.pdf)} >> /XObject << ${Array.from(this.images.values(),im=>`/${im.name} ${im.object} 0 R`).join(" ")} >> >>`);
      const pages = this.pages.map(page => {
        const stream = this.pdf.stream("",page.join("\n"));
        return this.pdf.add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources ${resources} 0 R /Contents ${stream} 0 R >>`);
      });
      this.pdf.objects[tree]=[`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map(id=>id+" 0 R").join(" ")}] >>`];
      return this.pdf.finish(this.pdf.add(`<< /Type /Catalog /Pages ${tree} 0 R /Lang (ko-KR) >>`));
    }
  }

  async function buildPdf(hwpxBlob) {
    const files = await readPackage(hwpxBlob);
    const section = xmlFile(files,"Contents/section0.xml");
    const manifest = xmlFile(files,"Contents/content.hpf");
    const imagePaths = new Map(descendants(manifest,"item").map(node=>[node.getAttribute("id"), node.getAttribute("href")]));
    const report = new Report();
    let evidenceTitle = "영수증 증빙";
    for (const paragraph of children(section.documentElement,"p")) {
      const text = paragraphText(paragraph);
      const table = descendants(paragraph,"tbl")[0];
      const imageNode = descendants(paragraph,"img")[0];
      if (paragraph.getAttribute("pageBreak") === "1" && report.y > TOP) report.newPage();
      if (table) { report.table(tableData(table)); continue; }
      if (imageNode) {
        const id = imageNode.getAttribute("binaryItemIDRef");
        const path = imagePaths.get(id);
        const image = await report.loadImage(id, files.get(path) || files.get("Contents/"+path));
        if (id === "signature") report.signature(text,image);
        else {
          if (text) report.paragraph(text);
          report.evidence(image,evidenceTitle);
        }
        continue;
      }
      if (!text) continue;
      const style = paragraph.getAttribute("paraPrIDRef");
      if (style === "1" || style === "2") {
        if (style === "1") evidenceTitle=text;
        report.heading(text,Number(style));
      } else report.paragraph(text,10,400,ink,7,style === "3" ? "center" : style === "4" ? "right" : "left");
    }
    return report.finish();
  }
  window.SettlementPDF=Object.freeze({buildPdf});
})();
