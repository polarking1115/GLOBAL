(() => {
  "use strict";
  const wholePage = () => [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}, {x: 0, y: 1}];
  const fieldNames = {date: "날짜", amount: "금액", description: "지출내역"};
  const cornerNames = ["왼쪽 위", "오른쪽 위", "오른쪽 아래", "왼쪽 아래"];
  const clamp = n => Math.max(0, Math.min(1, n));

  const panel = [
    '<section class="receipt-scan" aria-label="영수증 스캔">',
    '<div class="scan-overview"><button class="scan-thumb" type="button" id="viewPhoto" aria-label="스캔 이미지 확대" aria-expanded="false"><img id="smallPhoto" alt="스캔한 영수증"></button>',
    '<div class="scan-summary"><strong id="scanTitle">영수증 스캔</strong><p id="scanStatus" class="hint" role="status"></p><progress id="scanProgress" aria-label="문자 인식 진행률" max="100" hidden></progress></div></div>',
    '<img id="largePhoto" class="photo-full" alt="정산서에 첨부될 영수증" hidden>',
    '<div class="scan-tools"><button type="button" id="adjustCrop">영역 조정</button><button type="button" id="rotateScan">90° 회전</button><button type="button" id="retryOCR">다시 읽기</button></div>',
    '<section id="cropPanel" class="crop-panel" aria-label="영수증 영역 조정" hidden>',
    '<p class="hint">네 모서리를 영수증에 맞추세요.</p><div class="crop-frame"><div class="crop-stage" id="cropStage"><img id="cropSource" draggable="false" alt="자를 범위를 정할 사진">',
    '<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path id="cropShade" fill-rule="evenodd"></path><polygon id="cropOutline"></polygon></svg></div></div>',
    '<button type="button" class="text-button" id="fullCrop">사진 전체 선택</button><div class="actions"><button type="button" class="quiet" id="cancelCrop">취소</button><button type="button" class="primary" id="applyCrop">영역 적용</button></div></section>',
    '<details id="ocrDetails" class="ocr-details" hidden><summary>인식한 글자 보기</summary><pre id="ocrText"></pre></details></section>',
  ].join("");

  function mount({form, original, isNew, touched, onChange}) {
    const section = form.parentNode.querySelector(".receipt-scan");
    const find = id => section.querySelector("#" + id);
    let image = original, corners = null, rotation = 0, editing = null;
    let disposed = false, processing = false, reading = false, controller;
    const suggested = new Map();
    const protectedFields = new Set(Object.keys(fieldNames).filter(key => form.elements[key].value));
    const submit = form.querySelector('button[type="submit"]');
    const controls = section.querySelector(".scan-tools");
    const progress = find("scanProgress");
    const handles = [];

    function toggleControls() {
      submit.disabled = processing || Boolean(editing);
      controls.hidden = Boolean(editing);
      find("adjustCrop").disabled = processing;
      find("rotateScan").disabled = processing;
      find("retryOCR").disabled = processing || reading;
      find("applyCrop").disabled = processing;
      find("cancelCrop").disabled = processing;
      find("fullCrop").disabled = processing;
    }
    function showImage() {
      find("smallPhoto").src = image;
      find("largePhoto").src = image;
    }
    function stopReading() {
      controller?.abort();
      controller = undefined;
      reading = false;
      progress.hidden = true;
      toggleControls();
    }
    async function recognize() {
      stopReading();
      if (!window.ReceiptOCR || location.protocol === "file:") {
        find("scanStatus").textContent = "사진을 보고 지출 내용을 확인해 주세요.";
        return;
      }
      const current = new AbortController();
      controller = current;
      reading = true;
      toggleControls();
      find("ocrDetails").hidden = true;
      find("ocrText").textContent = "";
      progress.value = 0;
      progress.hidden = false;
        find("scanStatus").textContent = "날짜·결제금액·가맹점·품목을 읽고 있어요.";
      try {
        const result = await ReceiptOCR.read(image, ratio => {
          if (!current.signal.aborted) progress.value = Math.round(100 * ratio);
        }, {signal: current.signal});
        if (current.signal.aborted || disposed) return;
        const filled = [];
        for (const [key, label] of Object.entries(fieldNames)) {
          const input = form.elements[key];
          if (protectedFields.has(key) || touched.has(key)) continue;
          if (input.value && input.value !== suggested.get(key)) continue;
          const value = result[key] ? String(result[key]) : "";
          input.value = key === "description" ? value.slice(0, 500) : value;
          suggested.set(key, input.value);
          if (input.value) filled.push(label);
        }
        find("ocrText").textContent = result.text || "";
        find("ocrDetails").hidden = !result.text;
        const missing = ['date','amount'].filter(k => !form.elements[k].value).map(k => fieldNames[k]);
        if (!result.merchant) missing.push('가맹점');
        if (!result.items?.length) missing.push('품목');
        find("scanStatus").textContent = missing.length
          ? "확인이 필요한 항목 · " + missing.join(", ")
          : (filled.length ? "자동 입력값을 영수증과 대조해 주세요." : "영수증과 대조하고 등록하세요.");
      } catch {
        if (!current.signal.aborted && !disposed) find("scanStatus").textContent = "글자를 읽지 못했어요. 영역이나 방향을 조정해 다시 읽을 수 있어요.";
      } finally {
        if (controller === current && !disposed) {
          reading = false;
          progress.hidden = true;
          toggleControls();
        }
      }
    }
    function clearSuggestions() {
      for (const [key, value] of suggested) {
        if (!touched.has(key) && form.elements[key].value === value) form.elements[key].value = "";
      }
      suggested.clear();
    }
    async function setImage(points, degrees, automatic = false) {
      processing = true;
      stopReading();
      let changed = false;
      try {
        const next = !points && degrees === 0 ? original : await ReceiptScan.crop(original, points, degrees);
        if (disposed) return;
        changed = next !== image;
        image = next;
        corners = points;
        rotation = degrees;
        editing = null;
        find("cropPanel").hidden = true;
        find("scanTitle").textContent = points ? "영수증 영역 스캔" : "영수증 사진";
        showImage();
        if (changed) { clearSuggestions(); onChange(); }
      } catch {
        if (!disposed) find("scanStatus").textContent = "영역을 적용하지 못했어요. 네 모서리를 다시 맞춰 주세요.";
        if (!automatic) return;
      } finally {
        processing = false;
        if (!disposed) toggleControls();
      }
      if (!disposed) {
        if (!automatic) find("adjustCrop").focus({preventScroll:true});
        await recognize();
      }
    }
    function drawCorners() {
      const coords = editing.map(p => [100 * p.x, 100 * p.y]);
      find("cropOutline").setAttribute("points", coords.map(p => p.join(",")).join(" "));
      find("cropShade").setAttribute("d", "M0 0H100V100H0Z M" + coords.map(p=>p.join(" ")).join(" L") + " Z");
      handles.forEach((button, i) => {
        button.style.left = coords[i][0] + "%";
        button.style.top = coords[i][1] + "%";
      });
    }
    function moveCorner(index, point) {
      if (!editing || processing) return;
      const next = editing.map((p, i) => i === index ? {x:clamp(point.x), y:clamp(point.y)} : p);
      const valid = next.every((a, i) => {
        const b = next[(i+1)%4], c = next[(i+2)%4];
        return (b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x) > .0003 && Math.hypot(a.x-b.x, a.y-b.y) > .02;
      });
      if (valid) {editing = next; drawCorners();}
    }
    const stage = find("cropStage");
    cornerNames.forEach((name, index) => {
      const button = document.createElement("button");
      button.type = "button"; button.className = "crop-corner";
      button.setAttribute("aria-label", name + " 모서리, 방향키로 조정");
      button.onpointerdown = e => {
        if (processing) return;
        e.preventDefault();
        button.setPointerCapture(e.pointerId);
      };
      button.onpointermove = e => {
        if (!button.hasPointerCapture(e.pointerId)) return;
        const r = stage.getBoundingClientRect();
        moveCorner(index, {x:(e.clientX-r.left)/r.width, y:(e.clientY-r.top)/r.height});
      };
      button.onkeydown = e => {
        if (!editing) return;
        const delta = {ArrowLeft:[-.01,0],ArrowRight:[.01,0],ArrowUp:[0,-.01],ArrowDown:[0,.01]}[e.key];
        if (!delta) return;
        e.preventDefault(); moveCorner(index,{x:editing[index].x+delta[0],y:editing[index].y+delta[1]});
      };
      handles.push(button); stage.append(button);
    });
    find("adjustCrop").onclick = () => {
      editing = (corners || wholePage()).map(p => ({...p}));
      find("cropSource").src = original;
      find("cropPanel").hidden = false;
      find("largePhoto").hidden = true;
      find("viewPhoto").setAttribute("aria-expanded","false");
      drawCorners(); toggleControls(); handles[0].focus({preventScroll:true});
    };
    find("fullCrop").onclick = () => {editing = wholePage(); drawCorners();};
    find("cancelCrop").onclick = () => {editing = null; find("cropPanel").hidden = true; toggleControls(); find("adjustCrop").focus();};
    find("applyCrop").onclick = () => {
      const all = wholePage().every((p,i) => Math.abs(p.x-editing[i].x) < .001 && Math.abs(p.y-editing[i].y) < .001);
      void setImage(all ? null : editing, rotation);
    };
    find("rotateScan").onclick = () => void setImage(corners,(rotation+90)%360);
    find("retryOCR").onclick = () => void recognize();
    find("viewPhoto").onclick = () => {
      if (editing) return;
      const large = find("largePhoto");
      large.hidden = !large.hidden;
      find("viewPhoto").setAttribute("aria-expanded",String(!large.hidden));
    };
    showImage();
    if (isNew && window.ReceiptScan) {
      processing = true; toggleControls();
      find("scanStatus").textContent = "영수증 테두리를 찾고 있어요.";
      (async () => {
        let found = null;
        try { found = (await ReceiptScan.detect(original)).corners; } catch { /* Keep the full image. */ }
        if (!disposed) await setImage(found, 0, true);
      })();
    } else {
      find("scanTitle").textContent = "영수증 사진";
      find("scanStatus").textContent = "사진을 누르면 크게 볼 수 있어요.";
      if (isNew) void recognize();
    }
    return {
      get image() {return image;},
      get canSave() {return !processing && !editing;},
      dispose() {disposed = true; controller?.abort();},
    };
  }
  window.ReceiptEntry = {panel, mount};
})();
