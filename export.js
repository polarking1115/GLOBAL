/* Offline HWPX writer for the activity support settlement form (양식 11). */
(() => {
  "use strict";

  const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const fileType = 'application/hwp+zip';
  const encoder = new TextEncoder();

  function xml(value) {
    return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Store entries directly. JPEG and PNG data are already compressed.
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < crcTable.length; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xEDB88320 : value >>> 1;
    crcTable[i] = value;
  }

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function zip(files) {
    const contents = [];
    const central = [];
    let offset = 0;
    let directorySize = 0;
    for (const [name, content] of files) {
      const filename = encoder.encode(name);
      const bytes = typeof content === "string" ? encoder.encode(content) : content;
      const checksum = crc32(bytes);
      const local = new Uint8Array(30);
      const localView = new DataView(local.buffer);
      localView.setUint32(0, 0x04034B50, true);
      localView.setUint16(4, 20, true);
      localView.setUint16(12, 33, true); // 1980-01-01, the first ZIP date
      localView.setUint32(14, checksum, true);
      localView.setUint32(18, bytes.length, true);
      localView.setUint32(22, bytes.length, true);
      localView.setUint16(26, filename.length, true);
      contents.push(local, filename, bytes);

      const entry = new Uint8Array(46);
      const directoryView = new DataView(entry.buffer);
      directoryView.setUint32(0, 0x02014B50, true);
      directoryView.setUint16(4, 20, true);
      directoryView.setUint16(6, 20, true);
      directoryView.setUint16(14, 33, true);
      directoryView.setUint32(16, checksum, true);
      directoryView.setUint32(20, bytes.length, true);
      directoryView.setUint32(24, bytes.length, true);
      directoryView.setUint16(28, filename.length, true);
      directoryView.setUint32(42, offset, true);
      central.push(entry, filename);
      directorySize += entry.length + filename.length;
      offset += local.length + filename.length + bytes.length;
    }
    if (files.length > 65535 || offset + directorySize > 0xFFFFFFFF) {
      throw new Error("사진 용량이 너무 커서 정산서를 만들 수 없습니다. 사진 크기를 줄여 주세요.");
    }
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054B50, true);
    view.setUint16(8, files.length, true);
    view.setUint16(10, files.length, true);
    view.setUint32(12, directorySize, true);
    view.setUint32(16, offset, true);
    return new Blob([...contents, ...central, end], {type: fileType});
  }

  // Read dimensions from the actual file so photos retain their aspect ratio.
  function decodeImage(url) {
    const match = /^data:image\/(?:png|jpe?g);base64,([a-z\d+/=\s]+)$/i.exec(url || "");
    if (!match) throw new Error("영수증 사진을 JPG 또는 PNG 형식으로 다시 등록해 주세요.");
    const raw = atob(match[1]);
    const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    if (bytes.length >= 24 && view.getUint32(0) === 0x89504E47 && view.getUint32(4) === 0x0D0A1A0A) {
      const width = view.getUint32(16);
      const height = view.getUint32(20);
      if (width && height) return {bytes, extension: "png", width, height};
    }
    if (bytes[0] === 255 && bytes[1] === 216) {
      let pos = 2;
      while (pos + 4 < bytes.length && bytes[pos] === 255) {
        while (bytes[pos] === 255) pos++;
        const marker = bytes[pos++];
        if (marker === 217 || marker === 218 || pos + 2 > bytes.length) break;
        const length = view.getUint16(pos);
        if (length < 2 || pos + length > bytes.length) break;
        if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker) && length >= 7) {
          const height = view.getUint16(pos + 3);
          const width = view.getUint16(pos + 5);
          if (width && height) return {bytes, extension: "jpeg", width, height};
        }
        pos += length;
      }
    }
    throw new Error("영수증 사진을 읽을 수 없습니다. 다른 사진으로 다시 등록해 주세요.");
  }

  const nsBase = "http://www.hancom.co.kr/hwpml/2011/";
  const namespaces = `xmlns:hs="${nsBase}section" xmlns:hp="${nsBase}paragraph" xmlns:hc="${nsBase}core" xmlns:hh="${nsBase}head"`;
  const languages = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"];
  const axes = ["left", "right", "top", "bottom"];
  const bodyWidth = 48180;

  function margin(tag, horizontal, vertical) {
    return `<hp:${tag} left="${horizontal}" right="${horizontal}" top="${vertical}" bottom="${vertical}"/>`;
  }

  function charStyle(id, size, bold, color) {
    const properties = [["fontRef", 0], ["ratio", 100], ["spacing", 0], ["relSz", 100], ["offset", 0]];
    return `<hh:charPr id="${id}" height="${size}" textColor="${color}" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">` +
      properties.map(([name, value]) => `<hh:${name} ${languages.map(lang => `${lang}="${value}"`).join(" ")}/>`).join("") +
      (bold ? "<hh:bold/>" : "") +
      '<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#AAAAAA" offsetX="0" offsetY="0"/></hh:charPr>';
  }

  function paragraphStyle(id, alignment, before, after) {
    return `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="0" suppressLineNumbers="0" checked="0">
      <hh:align horizontal="${alignment}" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/>
      <hh:breakSetting breakLatinWord="BREAK_WORD" breakNonLatinWord="BREAK_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>
      <hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="${before}" unit="HWPUNIT"/><hc:next value="${after}" unit="HWPUNIT"/></hh:margin>
      <hh:lineSpacing type="PERCENT" value="145" unit="HWPUNIT"/><hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>`;
  }

  function borderStyle(id, color) {
    const shape = id === 1 ? "NONE" : "SOLID";
    const edges = axes.map(side => `<hh:${side}Border type="${shape}" width="0.12 mm" color="#92AAA4"/>`).join("");
    const fill = color ? `<hc:fillBrush><hc:winBrush faceColor="${color}" hatchColor="#000000" alpha="0"/></hc:fillBrush>` : "";
    return `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>${edges}<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>${fill}</hh:borderFill>`;
  }

  function headerXml() {
    const fontFaces = languages.map(lang => `<hh:fontface lang="${lang.toUpperCase()}" fontCnt="1"><hh:font id="0" face="맑은 고딕" type="TTF" isEmbedded="0"/></hh:fontface>`).join("");
    const characterStyles = [
      charStyle(0, 1050, false, "#162D29"), charStyle(1, 2000, true, "#183E36"),
      charStyle(2, 1350, true, "#28594B"), charStyle(3, 1000, true, "#183F36"),
      charStyle(4, 950, false, "#3D534D")
    ];
    const paraStyles = [paragraphStyle(0, "LEFT", 0, 120), paragraphStyle(1, "CENTER", 0, 550),
      paragraphStyle(2, "LEFT", 750, 240), paragraphStyle(3, "CENTER", 0, 0), paragraphStyle(4, "RIGHT", 0, 120)];
    return xmlHeader + `<hh:head ${namespaces} version="1.4" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>
      <hh:fontfaces itemCnt="7">${fontFaces}</hh:fontfaces><hh:borderFills itemCnt="3">${borderStyle(1)}${borderStyle(2)}${borderStyle(3,"#E5EFEA")}</hh:borderFills>
      <hh:charProperties itemCnt="${characterStyles.length}">${characterStyles.join("")}</hh:charProperties>
      <hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>
      <hh:paraProperties itemCnt="${paraStyles.length}">${paraStyles.join("")}</hh:paraProperties>
      <hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>
      </hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption></hh:head>`;
  }

  const sectionProperties = `<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">
    <hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>
    <hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>
    <hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>
    <hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY"><hp:margin header="2834" footer="2834" gutter="0" left="5669" right="5669" top="4252" bottom="4252"/></hp:pagePr>
    </hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`;

  function paragraph(content, style = 0, pageBreak = false) {
    return `<hp:p id="0" paraPrIDRef="${style}" styleIDRef="0" pageBreak="${Number(pageBreak)}" columnBreak="0" merged="0">${content}</hp:p>`;
  }

  function run(content, style = 0) {
    return `<hp:run charPrIDRef="${style}">${content}</hp:run>`;
  }

  function textNode(value) {
    const lines = String(value ?? "").split(/\r\n|\r|\n/);
    return "<hp:t>" + lines.map(xml).join("<hp:lineBreak/>") + "</hp:t>";
  }

  function objectPlacement(width, height, inline) {
    return `<hp:sz width="${width}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>
      <hp:pos treatAsChar="${inline ? 1 : 0}" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>
      ${margin("outMargin", 0, 0)}`;
  }

  function estimateLines(value, available) {
    return String(value ?? "").split(/\r\n|\r|\n/).reduce((total, line) => {
      let units = 0;
      for (const ch of line) units += ch.codePointAt(0) < 128 ? 570 : 1050;
      return total + Math.max(1, Math.ceil(units / available));
    }, 0);
  }

  function table(id, widths, rows, options = {}) {
    let totalHeight = 0;
    const data = rows.map((values, rowIndex) => {
      const header = options.header && rowIndex === 0;
      const lines = Math.max(...values.map((v,i) => estimateLines(v, widths[i] - 520)));
      const height = Math.max(2500, lines * 1550 + 680);
      totalHeight += height;
      const cells = values.map((value, col) => {
        const label = header || options.labelCols?.includes(col);
        const align = label ? 3 : options.align?.[col] ?? 3;
        const cellText = String(value ?? "").split(/\r\n|\r|\n/).map(line =>
          paragraph(run(textNode(line), label ? 3 : 0), align)).join("");
        return `<hp:tc name="" header="${header ? 1 : 0}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="${label ? 3 : 2}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${cellText}</hp:subList>
          <hp:cellAddr colAddr="${col}" rowAddr="${rowIndex}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${widths[col]}" height="${height}"/>${margin("cellMargin", 210, 190)}</hp:tc>`;
      });
      return "<hp:tr>" + cells.join("") + "</hp:tr>";
    });
    return paragraph(run(`<hp:tbl id="${id}" zOrder="${id}" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="TABLE" repeatHeader="${options.header ? 1 : 0}" rowCnt="${rows.length}" colCnt="${widths.length}" cellSpacing="0" borderFillIDRef="2" noAdjust="0">
      ${objectPlacement(bodyWidth, totalHeight, false)}${margin("inMargin", 210, 190)}${data.join("")}</hp:tbl><hp:t/>`));
  }

  function picture(image, index, maxWidth, maxHeight, caption) {
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
    const w = Math.max(1, Math.round(image.width * scale));
    const h = Math.max(1, Math.round(image.height * scale));
    const transform = 'e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"';
    return `<hp:pic id="${index}" zOrder="${index}" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${index}" reverse="0">
      <hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.floor(w / 2)}" centerY="${Math.floor(h / 2)}" rotateimage="1"/>
      <hp:renderingInfo><hc:transMatrix ${transform}/><hc:scaMatrix ${transform}/><hc:rotMatrix ${transform}/></hp:renderingInfo>
      <hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect>
      <hp:imgClip left="0" right="${w}" top="0" bottom="${h}"/>${margin("inMargin", 0, 0)}<hp:imgDim dimwidth="${w}" dimheight="${h}"/>
      <hc:img binaryItemIDRef="${image.id}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:effects/>${objectPlacement(w,h,true)}<hp:shapeComment>${xml(caption)}</hp:shapeComment></hp:pic>`;
  }

  const money = value => new Intl.NumberFormat("ko-KR").format(value) + "원";

  function wonValue(input, label) {
    const value = Number(input);
    if (input === "" || input == null || !Number.isSafeInteger(value) || value < 0) {
      throw new Error(label + "을 원 단위로 확인해 주세요.");
    }
    return value;
  }

  function documentSection(data, receipts, signature) {
    const total = receipts.reduce((sum, receipt) => sum + receipt.amount, 0);
    if (!Number.isSafeInteger(total)) throw new Error("사용금액 합계를 확인해 주세요.");
    const hasSupport = data.supportAmount !== "" && data.supportAmount != null;
    const support = hasSupport ? wonValue(data.supportAmount, "지원금액") : null;
    const heading = text => paragraph(run(textNode(text), 2), 2);
    const expenseRows = [["증빙번호", "영수증일자", "구분", "세부지출내역", "지출금액", "비고"],
      ...receipts.map((r,i) => [i + 1, r.date, r.category, r.description, money(r.amount), r.note])];
    const content = [
      paragraph(run(sectionProperties) + run(textNode("활동지원비 정산서"), 1), 1),
      heading("세부 지출사항"),
      table(1, [6600, 20400, 7500, 13680], [["사업명", data.activityName, "파견국가", data.country]], {labelCols:[0,2]}),
      table(2, [4950, 7900, 4100, 17400, 8450, 5380], expenseRows, {header:true, align:[3,3,3,0,4,0]}),
      table(3, [16060,16060,16060], [["사용금액","지원금액","초과금액"],
        [money(total), hasSupport ? money(support) : "미입력", hasSupport ? money(Math.max(0,total - support)) : "—"]], {header:true}),
      paragraph(run(textNode("※ 초과금액은 본인 부담입니다."), 4)),
      heading("지급 계좌번호"),
      table(4, [13800, 13800, 20580], [["예금주명","은행","계좌번호"],
        [data.accountHolder, data.bankName, data.accountNumber]], {header:true}),
      paragraph(run(textNode("정산자   " + (data.author || "") + "   ")) +
        run(signature ? picture(signature, 5, 9200, 3300, "정산자 서명") + "<hp:t/>" : textNode("(인)")), 4)
    ];
    receipts.forEach((r,i) => {
      content.push(
        paragraph(run(textNode(`지출증빙  ·  증빙번호 ${i + 1}`), 1), 1, true),
        paragraph(run(textNode(`${r.date}   |   ${r.category}   |   ${money(r.amount)}`), 3), 3),
        paragraph(run(textNode(r.description)), 3),
        paragraph(run(picture(r.image, i + 6, 43900, 48000, `증빙번호 ${i + 1} 영수증`) + "<hp:t/>"), 3)
      );
    });
    return xmlHeader + `<hs:sec ${namespaces}>${content.join("")}</hs:sec>`;
  }

  function manifest(images) {
    const imageItems = images.map(image => `<opf:item id="${image.id}" href="BinData/${image.id}.${image.extension}" media-type="image/${image.extension}" isEmbeded="1"/>`).join("");
    return xmlHeader + `<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">
      <opf:metadata><opf:title>활동지원비 정산서</opf:title><opf:language>ko</opf:language></opf:metadata>
      <opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${imageItems}<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0"/></opf:spine></opf:package>`;
  }

  function buildHwpx(data) {
    if (!Array.isArray(data?.receipts) || !data.receipts.length) throw new Error("영수증을 먼저 등록해 주세요.");
    const receipts = data.receipts.map((receipt, i) => {
      const image = decodeImage(receipt.imageDataUrl);
      image.id = `image${i + 1}`;
      return {...receipt, amount: wonValue(receipt.amount, "지출금액"), image};
    });
    const signature = data.signatureDataUrl ? {...decodeImage(data.signatureDataUrl), id:"signature"} : null;
    const images = receipts.map(receipt => receipt.image);
    if (signature) images.push(signature);
    const preview = ["활동지원비 정산서", data.activityName, data.country,
      ...receipts.map((r,i) => `${i + 1}. ${r.date} ${r.category} ${r.description} ${money(r.amount)}`)].join("\r\n");
    return zip([
      ["mimetype", fileType],
      ["version.xml", xmlHeader + '<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="활동지원비 정산" appVersion="1.0"/>'],
      ["Contents/header.xml", headerXml()],
      ["Contents/section0.xml", documentSection(data, receipts, signature)],
      ...images.map(image => [`BinData/${image.id}.${image.extension}`, image.bytes]),
      ["Preview/PrvText.txt", preview],
      ["settings.xml", xmlHeader + `<ha:HWPApplicationSetting xmlns:ha="${nsBase}app"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`],
      ["Contents/content.hpf", manifest(images)],
      ["META-INF/container.xml", xmlHeader + '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>'],
      ["META-INF/manifest.xml", xmlHeader + '<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>']
    ]);
  }

  function downloadHwpx(data) {
    const url = URL.createObjectURL(buildHwpx(data));
    const anchor = document.createElement("a");
    anchor.href = url;
    const label = String(data.activityName || "").trim().replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").slice(0, 76);
    anchor.download = "활동지원비 정산서" + (label ? "_" + label : "") + ".hwpx";
    document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  }

  globalThis.SettlementExport = Object.freeze({buildHwpx, downloadHwpx});
})();
