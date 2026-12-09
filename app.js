(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const shapes = {
    brand:
      '<path d="m5 3 2 1.5L9 3l3 1.5L15 3l2 1.5L19 3v18l-2-1.5-2 1.5-3-1.5L9 21l-2-1.5L5 21z" fill="currentColor" stroke="none"/><path d="M8.5 8.5h7m-7 3.5h7m-7 3.5h4" stroke="#4555db"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.6 2.6 0 0 1 5 .9c0 1.9-2.5 2.1-2.5 4M12 17h.01"/>',
    settings:
      '<path d="m9.6 3.3.6-1h3.6l.6 2 1.5.9 2.1-.5 1.8 3.1-1.4 1.6v1.8l1.4 1.6-1.8 3.1-2.1-.4-1.5.9-.6 2h-3.6l-.6-2-1.5-.9-2.1.4-1.8-3.1 1.4-1.6V9.4L4.2 7.8 6 4.7l2.1.5 1.5-.9Z" transform="translate(0 2)"/><circle cx="12" cy="12.4" r="2.8"/>',
    calendar:
      '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/>',
    wallet:
      '<path d="M20 8H5a2 2 0 0 1 0-4h13v4"/><path d="M3 6v12a2 2 0 0 0 2 2h15V8M20 12h-5v4h5"/>',
    receipt:
      '<path d="m5 3 2 1.5L9 3l3 1.5L15 3l2 1.5L19 3v18l-2-1.5-2 1.5-3-1.5L9 21l-2-1.5L5 21z"/><path d="M8.5 8h7m-7 4h7m-7 4h4"/>',
    camera:
      '<path d="M3 7h4l1.4-2.5h7.2L17 7h4v13H3z"/><circle cx="12" cy="13" r="3.3"/>',
    image:
      '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m4 17 5-5 3 3 4-6 5 6"/>',
    chevron: '<path d="m9 5 7 7-7 7"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    filecheck: '<path d="M6 3h8l4 4v14H6zM14 3v5h4m-9 7 2 2 4-5"/>',
    filepen:
      '<path d="M12 21H5V3h9l4 4v3M14 3v5h4"/><path d="m13 17 6-6 2 2-6 6-3 1z"/>',
    device:
      '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
    share: '<path d="M12 15V3m-4 4 4-4 4 4M6 10H4v11h16V10h-2"/>',
  };
  function icons(root = document) {
    for (const el of root.querySelectorAll("[data-icon]"))
      el.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true">' +
        (shapes[el.dataset.icon] || "") +
        "</svg>";
  }
  function escapeHtml(value) {
    return String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  }
  const money = (n) => Number(n || 0).toLocaleString("ko-KR");
  const defaults = {
    activityName: "",
    country: "",
    supportAmount: "",
    accountHolder: "",
    bankName: "",
    accountNumber: "",
    author: "",
  };
  const incomingUrl = new URL(location.href);
  const incomingFragment = new URLSearchParams(incomingUrl.hash.slice(1));
  const projectMode = incomingUrl.searchParams.has("project") || incomingFragment.has("invite");
  const projectId = incomingUrl.searchParams.get("project") || "";
  let project, inviteToken = "", temporarySubmissions = [];
  function projectMeta() {
    if (!project) return {};
    return {
      activityName: project.activityName, country: project.country ?? "",
      supportAmount: project.supportAmount ?? "",
    };
  }
  async function projectApi(suffix = "", body) {
    const headers = {Authorization: "Bearer " + inviteToken};
    if (body) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch("/api/projects/" + encodeURIComponent(projectId) + suffix, {
        method: body ? "POST" : "GET", headers, body, cache: "no-store",
        redirect: "error", referrerPolicy: "no-referrer", credentials: "omit",
      });
    } catch {
      throw new Error(body ? "접수 결과를 확인할 수 없어요. 같은 정산서에서 다시 제출하면 중복 접수를 방지합니다." : "사업 정보를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 다시 열어 주세요.");
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.error) {
      const error = new Error(data?.error || (response.status === 413 ? "영수증 사진의 전체 용량이 커서 제출할 수 없어요." : "참여 링크와 접속 상태를 확인해 주세요."));
      if (response.status === 409 && data?.code === "PROJECT_CHANGED") error.code = data.code;
      throw error;
    }
    return data;
  }
  async function refreshProject() {
    const result = await projectApi();
    if (result.project?.id !== projectId || !result.project.activityName)
      throw new Error("참여 링크의 사업 정보를 확인할 수 없어요.");
    project = result.project;
  }
  async function connectProject() {
    const hasInvite = incomingFragment.has("invite");
    const provided = incomingFragment.get("invite");
    history.replaceState(null, "", incomingUrl.pathname + incomingUrl.search);
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(projectId))
      throw new Error("참여 링크에서 사업을 확인할 수 없어요. 담당자가 공유한 링크를 다시 열어 주세요.");
    const storageKey = "moaProjectInvite:" + projectId;
    try {
      if (hasInvite) sessionStorage.removeItem(storageKey);
      else inviteToken = sessionStorage.getItem(storageKey) || "";
    } catch {}
    if (hasInvite) inviteToken = provided || "";
    if (!/^[!-~]{16,2048}$/.test(inviteToken))
      throw new Error("참여 권한을 확인할 수 없어요. 담당자가 공유한 원래 링크를 다시 열어 주세요.");
    await refreshProject();
    try { sessionStorage.setItem(storageKey, inviteToken); } catch {}
  }
  let meta = { ...defaults },
    entries = [],
    database,
    filter = "전체",
    ready = false;
  let toastTimer;
  let cleanupSheet,
    busy = false,
    dirty = false,
    pendingClose = false;
  const sheet = $("sheet"),
    content = $("dialogContent");
  icons();
  $("today").textContent = new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date());
  function showToast(message) {
    const toast = $("toast");
    (sheet.open ? sheet.querySelector(".dialog-shell") : document.body).append(
      toast,
    );
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3400);
  }
  function fail(message) {
    let el = content.querySelector(".error");
    if (!el) {
      el = document.createElement("p");
      el.className = "error";
      el.setAttribute("role", "alert");
      content.append(el);
    }
    el.textContent = message;
    el.hidden = false;
    el.scrollIntoView({ block: "nearest" });
  }
  function storeMessage(message) {
    $("storageNotice").textContent = message;
    $("storageNotice").hidden = false;
  }
  function reqResult(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function loadSaved() {
    if (!database) return;
    const tx = database.transaction(["receipts", "settings"], "readonly");
    const [rows, saved] = await Promise.all([
      reqResult(tx.objectStore("receipts").getAll()),
      reqResult(tx.objectStore("settings").get("active")),
    ]);
    entries = rows.sort(
      (a, b) => a.created - b.created || a.id.localeCompare(b.id),
    );
    const {email, ...settings} = saved || {};
    const previous = { ...defaults, ...settings };
    meta = { ...previous, ...projectMeta() };
    if (project && typeof email === "string" && rows.length)
      await migrateSubmissionHash(previous, email, entries);
    render();
  }
  async function init() {
    try {
      const request = indexedDB.open(projectMode ? "moaSettlement:project:" + projectId : "moaSettlement", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("receipts", { keyPath: "id" });
        db.createObjectStore("settings");
      };
      database = await reqResult(request);
      await loadSaved();
      database.onversionchange = () => {
        database.close();
        location.reload();
      };
    } catch {
      storeMessage(
        "이 브라우저에서는 저장 공간을 사용할 수 없어 현재 탭에만 보관합니다. 닫기 전에 정산서를 내려받으세요.",
      );
      $("saveLabel").textContent = "현재 탭에 임시 보관";
    } finally {
      if (projectMode) Object.assign(meta, projectMeta());
      ready = true;
      render();
    }
  }
  function write(store, value, key, remove = false) {
    if (!database) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(store, "readwrite"),
        records = tx.objectStore(store);
      if (remove) records.delete(key);
      else if (key === undefined) records.put(value);
      else records.put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () =>
        reject(tx.error || new Error("저장 실패"));
    });
  }
  function render() {
    const sum = (rows) => rows.reduce((n, r) => n + Number(r.amount), 0);
    $("totalAmount").textContent = money(sum(entries));
    $("receiptCount").textContent = entries.length;
    $("preSum").textContent =
      money(sum(entries.filter((r) => r.category === "사전"))) + "원";
    $("postSum").textContent =
      money(sum(entries.filter((r) => r.category === "사후"))) + "원";
    const selected = entries.filter(
      (r) => filter === "전체" || r.category === filter,
    );
    $("listCount").textContent = selected.length;
    const list = $("expenses");
    list.replaceChildren();
    if (!selected.length) {
      list.innerHTML =
        '<div class="empty"><div class="empty-art" aria-hidden="true"><i data-icon="receipt"></i></div><strong>' +
        (!entries.length
          ? "아직 등록된 지출이 없어요"
          : filter + " 지출 내역이 없어요") +
        "</strong><p>" +
        (!entries.length
          ? "첫 영수증을 등록해 정산을 시작하세요."
          : "다른 구분의 내역은 전체에서 확인할 수 있어요.") +
        "</p></div>";
    } else {
      for (const r of [...selected].reverse()) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "expense";
        row.innerHTML =
          '<img alt="" loading="lazy"><span class="item-text"><strong class="item-title">' +
          escapeHtml(r.description) +
          '</strong><span class="meta-row"><span class="category ' +
          (r.category === "사전" ? "pre" : "post") +
          '">' +
          escapeHtml(r.category) +
          "</span>" +
          escapeHtml(r.date.replaceAll("-", ".")) +
          " · 증빙 " +
          (entries.indexOf(r) + 1) +
          '</span></span><strong class="amount">' +
          money(r.amount) +
          '원</strong><i data-icon="chevron"></i>';
        row.querySelector("img").src = r.imageDataUrl;
        row.onclick = () => openReceipt(r, false);
        list.append(row);
      }
    }
    icons(list);
    for (const b of document.querySelectorAll("[data-filter]"))
      b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
  }
  function resetSheet() {
    cleanupSheet?.();
    cleanupSheet = null;
    dirty = false;
    pendingClose = false;
    if ($("toast").parentElement !== document.body)
      document.body.append($("toast"));
    $("toast").hidden = true;
  }
  function openSheet(title, html, kicker = "") {
    resetSheet();
    $("dialogTitle").textContent = title;
    $("dialogKicker").hidden = !kicker;
    $("dialogKicker").textContent = kicker;
    content.innerHTML = html;
    icons(content);
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
    $("closeBtn").focus({ preventScroll: true });
  }
  function closeSheet() {
    resetSheet();
    sheet.close();
  }
  function requestClose() {
    if (busy) return;
    if (dirty && !pendingClose) {
      pendingClose = true;
      const el = document.createElement("div");
      el.className = "notice";
      el.innerHTML =
        '<p>작성 중인 내용을 닫을까요?</p><div class="actions"><button type="button" class="quiet">계속 작성</button><button type="button" class="danger">저장하지 않고 닫기</button></div>';
      content.prepend(el);
      el.children[1].children[0].onclick = () => {
        el.remove();
        pendingClose = false;
      };
      el.children[1].children[1].onclick = closeSheet;
      sheet.scrollTop = 0;
      el.querySelector("button").focus();
      return;
    }
    if (!pendingClose) closeSheet();
  }
  $("closeBtn").onclick = requestClose;
  sheet.addEventListener("cancel", (e) => {
    e.preventDefault();
    requestClose();
  });
  sheet.addEventListener("click", (e) => {
    if (e.target === sheet) requestClose();
  });
  for (const b of document.querySelectorAll("[data-filter]"))
    b.onclick = () => {
      filter = b.dataset.filter;
      render();
    };
  const uid = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
  function field(label, name, value, extra = "", type = "text") {
    return (
      '<label class="field">' +
      label +
      '<input name="' +
      name +
      '" type="' +
      type +
      '" value="' +
      escapeHtml(value) +
      '" ' +
      extra +
      "></label>"
    );
  }
  function imageFrom(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file),
        img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(
              1,
              3200 / Math.max(img.naturalWidth, img.naturalHeight),
            ),
            c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(img.naturalWidth * scale));
          c.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = c.getContext("2d");
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL("image/jpeg", 0.9));
        } catch (e) {
          reject(e);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(
          new Error(
            "JPEG, PNG 또는 브라우저에서 열 수 있는 사진을 선택해 주세요.",
          ),
        );
      };
      img.src = url;
    });
  }
  for (const kind of ["camera", "album"]) {
    const input = $(kind + "File");
    $(kind + "Btn").onclick = () => {
      if (ready && !busy) input.click();
    };
    input.onchange = async () => {
      const file = input.files[0];
      input.value = "";
      if (!file || !ready || busy) return;
      if (file.size > 48 * 1024 * 1024) {
        showToast("48MB 이하의 영수증 사진을 선택해 주세요.");
        return;
      }
      busy = true;
      try {
        const imageDataUrl = await imageFrom(file);
        openReceipt(
          {
            id: uid(),
            created: Date.now(),
            category: "사전",
            date: "",
            description: "",
            amount: "",
            note: "",
            imageDataUrl,
          },
          true,
        );
      } catch (e) {
        showToast(e.message || "사진을 읽지 못했어요.");
      } finally {
        busy = false;
      }
    };
  }
  function openReceipt(record, isNew) {
    const selected = (c) => (record.category === c ? " checked" : "");
    openSheet(
      isNew ? "영수증 등록" : "지출 내역 수정",
      ReceiptEntry.panel + '<form id="receiptForm"><div class="fields"><div class="field"><span>지출 구분</span><div class="seg" role="radiogroup" aria-label="지출 구분"><label><input type="radio" name="category" value="사전"' +
        selected("사전") +
        '><span>사전</span></label><label><input type="radio" name="category" value="사후"' +
        selected("사후") +
        '><span>사후</span></label></div></div><div class="field-grid">' +
        field(
          "영수증일자",
          "date",
          record.date,
          'required min="1900-01-01" max="2199-12-31"',
          "date",
        ) +
        field(
          "지출금액 (원)",
          "amount",
          record.amount,
          'inputmode="numeric" pattern="[0-9,]+" maxlength="14" required',
        ) +
        '</div><label class="field">세부지출내역<textarea name="description" rows="2" maxlength="500" required>' +
        escapeHtml(record.description) +
        "</textarea></label>" +
        field(
          "비고 (선택)",
          "note",
          record.note,
          'maxlength="140" placeholder="추가로 남길 내용"',
        ) +
        '</div><div class="actions"><button class="primary" type="submit">' +
        (isNew ? "지출 내역 등록" : "수정 저장") +
        "</button></div></form>" +
        (!isNew
          ? '<button type="button" class="text-button subtle-danger" id="deleteReceipt">이 내역 삭제</button>'
          : ""),
    );
    const form = $("receiptForm"),
      touched = new Set();
    form.oninput = (e) => {
      dirty = true;
      touched.add(e.target.name);
      e.target.setCustomValidity?.("");
    };
    dirty = isNew;
    const scan = ReceiptEntry.mount({
      form, original: record.imageDataUrl, isNew, touched,
      onChange() { dirty = true; },
    });
    cleanupSheet = scan.dispose;
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (busy || !scan.canSave) return;
      const values = Object.fromEntries(new FormData(form)),
        amount = Number(values.amount.replaceAll(",", ""));
      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount > 99999999999
      ) {
        form.elements.amount.setCustomValidity(
          "1원부터 99,999,999,999원까지 입력해 주세요.",
        );
        form.elements.amount.reportValidity();
        return;
      }
      if (!values.description.trim()) {
        form.elements.description.setCustomValidity(
          "지출 목적을 입력해 주세요.",
        );
        form.elements.description.reportValidity();
        return;
      }
      const item = {
        ...record,
        ...values,
        imageDataUrl: scan.image,
        description: values.description.trim(),
        amount,
      };
      busy = true;
      try {
        await write("receipts", item);
        if (database) await loadSaved();
        else {
          entries = entries
            .filter((r) => r.id !== item.id)
            .concat(item)
            .sort((a, b) => a.created - b.created);
        }
        filter = "전체";
        render();
        closeSheet();
        showToast(isNew ? "영수증을 등록했어요." : "지출 내역을 수정했어요.");
      } catch {
        fail(
          "저장 공간이 부족하거나 브라우저 저장이 차단됐어요. 공간을 확보한 뒤 다시 시도해 주세요.",
        );
      } finally {
        busy = false;
      }
    };
    if (!isNew)
      $("deleteReceipt").onclick = () => {
        openSheet(
          "이 지출 내역을 삭제할까요?",
          '<p class="dialog-help">영수증 사진과 내역을 함께 삭제하고 남은 증빙번호를 다시 매깁니다.</p><div class="actions"><button id="keep" class="quiet">취소</button><button id="remove" class="danger">삭제</button></div>',
        );
        $("keep").onclick = () => openReceipt(record, false);
        $("remove").onclick = async () => {
          if (busy) return;
          busy = true;
          try {
            await write("receipts", null, record.id, true);
            entries = entries.filter((r) => r.id !== record.id);
            render();
            closeSheet();
            showToast("지출 내역을 삭제했어요.");
          } catch {
            fail("삭제하지 못했어요. 다시 시도해 주세요.");
          } finally {
            busy = false;
          }
        };
      };
  }
  function openSettings(report = false, draft = meta) {
    const r = report ? " required" : "";
    const locked = project ? " readonly" : "";
    draft = {...draft, ...projectMeta()};
    openSheet(
      report ? "정산 정보 입력" : "정산 정보 설정",
      '<form id="metaForm"><div class="fields">' +
        (project ? '<p class="hint">사업 정보는 담당자가 설정했습니다.</p>' : "") +
        field(
          "사업명",
          "activityName",
          draft.activityName,
          'maxlength="100" placeholder="사업명을 입력하세요"' + r + locked,
        ) +
        '<div class="field-grid">' +
        field(
          "파견국가",
          "country",
          draft.country,
          'maxlength="50"' + locked,
        ) +
        field(
          "지원금액 (원)",
          "supportAmount",
          draft.supportAmount,
          'inputmode="numeric" pattern="[0-9,]*" maxlength="14" placeholder="선택 입력"' + locked,
        ) +
        "</div>" +
        '<h3 class="field-title form-section">지급 계좌</h3><div class="field-grid">' +
        field(
          "예금주명",
          "accountHolder",
          draft.accountHolder,
          'maxlength="50" placeholder="예금주 성명"' + r,
        ) +
        field(
          "은행명",
          "bankName",
          draft.bankName,
          'maxlength="50" placeholder="은행명"' + r,
        ) +
        "</div>" +
        field(
          "계좌번호",
          "accountNumber",
          draft.accountNumber,
          'inputmode="text" maxlength="50" placeholder="계좌번호 입력"' + r,
        ) +
        field(
          "정산자 이름",
          "author",
          draft.author,
          'maxlength="50" placeholder="서명할 분의 성명"' + r,
        ) +
        '</div><div class="actions"><button class="primary" type="submit">' +
        (report ? '서명 단계로<i data-icon="chevron"></i>' : "설정 저장") +
        "</button></div></form>" +
        (!report && !project
          ? '<button type="button" class="setup-link full" id="openShare">웹 링크 공유</button>'
          : ""),
      report ? "정산서 작성 · 1 / 2" : "",
    );
    const form = $("metaForm");
    const values = () =>
      Object.fromEntries(
        [...new FormData(form)].map(([k, v]) => [k, String(v).trim()]),
      );
    form.oninput = (e) => {
      dirty = true;
      e.target.setCustomValidity?.("");
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (busy) return;
      const data = {...values(), ...projectMeta()};
      const support = String(data.supportAmount).replaceAll(",", "");
      if (
        data.supportAmount &&
        (!/^\d+$/.test(support) ||
          !Number.isSafeInteger(Number(support)) ||
          Number(support) > 99999999999)
      ) {
        form.elements.supportAmount.setCustomValidity(
          "0 이상 99,999,999,999 이하의 지원금액을 입력해 주세요.",
        );
        form.elements.supportAmount.reportValidity();
        return;
      }
      data.supportAmount = support === "" ? "" : Number(support);
      if (report) {
        const missing = [
          "activityName",
          "accountHolder",
          "bankName",
          "accountNumber",
          "author",
        ].find((k) => !data[k]);
        if (missing) {
          form.elements[missing].setCustomValidity("내용을 입력해 주세요.");
          form.elements[missing].reportValidity();
          return;
        }
      }
      busy = true;
      try {
        await write("settings", data, "active");
        meta = { ...defaults, ...data };
        if (report) {
          if (!entries.length) {
            closeSheet();
            showToast("영수증을 먼저 등록해 주세요.");
            return;
          }
          const snapshot = { ...meta, receipts: entries.map((r) => ({ ...r })) };
          const submission = project ? await submissionFor(snapshot) : null;
          openSigning(snapshot, submission);
        } else {
          closeSheet();
          showToast("정산 정보를 저장했어요.");
        }
      } catch {
        fail(
          "정산 정보를 저장할 수 없어요. 브라우저 저장 공간을 확인해 주세요.",
        );
      } finally {
        busy = false;
      }
    };
    if (!report && !project) $("openShare").onclick = () => openShare(values());
  }
  function openShare(draft) {
    openSheet(
      "웹 링크 공유",
      '<p class="hint">사업에 정산서를 제출하려면 담당자가 보낸 참여자 제출 링크로 접속하세요.</p>' +
        '<label class="field">공유 주소<input id="shareUrl" readonly></label>' +
        '<div class="actions"><button class="primary" id="copyUrl">링크 복사</button>' +
        (navigator.share ? '<button class="quiet" id="systemShare">공유하기</button>' : "") + '</div>'
    );
    const urlField = $("shareUrl");
    urlField.value = new URL(location.pathname, location.origin).href;
    $("copyUrl").onclick = async () => {
      try {
        await navigator.clipboard.writeText(urlField.value);
        showToast("공유 링크를 복사했어요.");
      } catch {
        urlField.select();
        showToast("선택된 주소를 복사해 주세요.");
      }
    };
    if ($("systemShare")) $("systemShare").onclick = async () => {
      try {
        await navigator.share({title: "KYWA 참가자 정산 시스템", url: urlField.value});
      } catch (error) {
        if (error.name !== "AbortError") showToast("링크 복사를 이용해 주세요.");
      }
    };
    if (draft) addBack(() => openSettings(false, draft));
  }
  $("shareBtn").onclick = () => { if (ready && !projectMode) openShare(); };
  function addBack(fn, label = "정산 정보로 돌아가기") {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "text-button full";
    back.textContent = label;
    back.onclick = fn;
    content.append(back);
  }
  function signaturePad(canvas, onChange) {
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
    canvas.width = Math.max(1, Math.round(rect.width * scale));
    canvas.height = Math.max(1, Math.round(rect.height * scale));
    canvas.style.height = "auto";
    const ctx = canvas.getContext("2d");
    let bounds = null;
    let path = null,
      drawn = false;
    const coords = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - r.left) / r.width) * canvas.width,
        y: ((e.clientY - r.top) / r.height) * canvas.height,
      };
    };
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = "#17223e";
    canvas.onpointerdown = (e) => {
      if (busy || path || e.button !== 0) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      path = { id: e.pointerId, ...coords(e) };
      ctx.lineWidth = Math.max(
        3,
        (2.4 * canvas.width) / canvas.getBoundingClientRect().width,
      );
    };
    canvas.onpointermove = (e) => {
      if (!path || path.id !== e.pointerId) return;
      e.preventDefault();
      const next = coords(e);
      if (Math.hypot(next.x - path.x, next.y - path.y) < 0.7) return;
      ctx.beginPath();
      ctx.moveTo(path.x, path.y);
      ctx.lineTo(next.x, next.y);
      ctx.stroke();
      if (!bounds) bounds = { left: path.x, top: path.y, right: path.x, bottom: path.y };
      const margin = ctx.lineWidth * 2;
      bounds.left = Math.min(bounds.left, path.x - margin, next.x - margin);
      bounds.right = Math.max(bounds.right, path.x + margin, next.x + margin);
      bounds.top = Math.min(bounds.top, path.y - margin, next.y - margin);
      bounds.bottom = Math.max(bounds.bottom, path.y + margin, next.y + margin);
      Object.assign(path, next);
      drawn = true;
      if (!path.changed) { path.changed = true; onChange(); }
    };
    canvas.onpointerup =
      canvas.onpointercancel =
      canvas.onlostpointercapture =
        (e) => {
          if (path?.id === e.pointerId) path = null;
        };
    return {
      has: () => drawn,
      clear: () => {
        if (busy) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        drawn = false;
        path = null;
        bounds = null;
        onChange();
      },
      image: () => {
        const left = Math.max(0, Math.floor(bounds.left));
        const top = Math.max(0, Math.floor(bounds.top));
        const cropped = document.createElement("canvas");
        cropped.width = Math.max(1, Math.min(canvas.width, Math.ceil(bounds.right)) - left);
        cropped.height = Math.max(1, Math.min(canvas.height, Math.ceil(bounds.bottom)) - top);
        cropped.getContext("2d").drawImage(canvas, -left, -top);
        return cropped.toDataURL("image/png");
      },
    };
  }
  function download(blob, filename) {
    const url = URL.createObjectURL(blob),
      anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // A single IndexedDB transaction lets two tabs reserve the same signed draft safely.
  function submissionRecords(update) {
    if (!database) return Promise.resolve(update(temporarySubmissions));
    return new Promise((resolve, reject) => {
      const tx = database.transaction("settings", "readwrite");
      const store = tx.objectStore("settings");
      const request = store.get("submissions");
      let result, error;
      request.onsuccess = () => {
        try {
          const records = request.result || [];
          result = update(records);
          store.put(records, "submissions");
        } catch (e) { error = e; tx.abort(); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(error || tx.error || new Error("제출 상태를 저장하지 못했어요."));
    });
  }
  async function submissionHash(metadata, entries) {
    const bytes = new TextEncoder().encode(JSON.stringify({meta:metadata, entries}));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
  }
  async function migrateSubmissionHash(metadata, email, entries) {
    const tickets = await reqResult(database.transaction("settings").objectStore("settings").get("submissions"));
    if (!tickets?.some(ticket => !ticket.hashWithoutEmail)) return;
    // Older tickets included the address in their fingerprint. Keep that identifier
    // for already-open older tabs and let the current form reuse the same request.
    const legacyHash = await submissionHash({...metadata, email}, entries);
    if (!tickets.some(ticket => ticket.hash === legacyHash && !ticket.hashWithoutEmail)) return;
    const currentHash = await submissionHash(metadata, entries);
    await submissionRecords(records => {
      const ticket = records.find(item => item.hash === legacyHash);
      if (ticket) ticket.hashWithoutEmail = currentHash;
    });
  }
  async function submissionFor(snapshot) {
    const {receipts, ...metadata} = snapshot;
    const payload = {meta:metadata, entries:receipts};
    const hash = await submissionHash(metadata, receipts);
    const seen = await submissionRecords(records => ({
      existing: records.find(r => r.hash === hash || r.hashWithoutEmail === hash), previous: records.at(-1)?.requestId,
    }));
    return {payload, hash, ...seen};
  }
  async function submitToProject(draft, signature) {
    const reserved = await submissionRecords(records => {
      const existing = records.find(r => r.hash === draft.hash || r.hashWithoutEmail === draft.hash);
      if (existing) return existing;
      if (records.at(-1)?.requestId !== draft.previous)
        throw new Error("다른 탭에서 제출 정보가 변경됐어요. 정산 정보를 다시 열어 접수 상태를 확인해 주세요.");
      const ticket = {hash: draft.hash, requestId: crypto.randomUUID(), signature};
      records.push(ticket);
      return ticket;
    });
    draft.existing = reserved;
    if (reserved.id) return reserved;
    const body = JSON.stringify({requestId:reserved.requestId, ...draft.payload, signature:reserved.signature});
    if (new Blob([body]).size > 16 * 1024 * 1024)
      throw new Error("정산서와 영수증의 합이 제출 한도(16MB)를 넘었어요. 큰 사진을 줄여 다시 등록해 주세요.");
    let result;
    try {
      result = await projectApi("/submissions", body);
    } catch (error) {
      if (error.code === "PROJECT_CHANGED") {
        await submissionRecords(records => {
          const index = records.findIndex(r => r.requestId === reserved.requestId && !r.id);
          if (index !== -1) records.splice(index, 1);
        });
        draft.existing = null;
      }
      throw error;
    }
    if (!result.id || !result.submittedAt)
      throw new Error("접수 확인을 받지 못했어요. 같은 정산서에서 다시 제출해 주세요.");
    reserved.id = result.id;
    reserved.submittedAt = result.submittedAt;
    await submissionRecords(records => {
      const record = records.find(r => r.requestId === reserved.requestId);
      if (record) Object.assign(record, {id:result.id, submittedAt:result.submittedAt});
    });
    return reserved;
  }
  function openSigning(snapshot, submission = null) {
    const total = snapshot.receipts.reduce((n, r) => n + r.amount, 0);
    openSheet(
      "서명 및 정산서 받기",
      '<div class="info-box"><strong>' +
        escapeHtml(snapshot.activityName) +
        "</strong><p>영수증 " +
        snapshot.receipts.length +
        "건 · 사용금액 " +
        money(total) +
        "원</p><p>" +
        escapeHtml(snapshot.bankName) +
        " " +
        escapeHtml(snapshot.accountNumber) +
        " · " +
        escapeHtml(snapshot.accountHolder) +
        '</p></div><div class="signature-title"><h3 class="field-title">정산자 서명 · ' +
        escapeHtml(snapshot.author) +
        '</h3><button type="button" class="text-button" id="clearSign">다시 쓰기</button></div><div class="signature-wrap"><canvas id="signature" width="1000" height="340" aria-label="정산자 서명란. 손가락이나 펜으로 서명하세요."></canvas><span id="signHint" class="signature-hint">여기에 손가락으로 서명하세요</span></div><div class="action-stack"><button class="primary" id="downloadPdf"><i data-icon="download"></i>PDF 다운로드</button><button class="quiet" id="downloadHwpx"><i data-icon="filepen"></i>한글 원본 다운로드</button></div><p id="exportStatus" class="hint" role="status"></p>',
      "정산서 작성 · 2 / 2",
    );
    let cachedHwpx, cachedPdf;
    const pad = signaturePad($("signature"), () => {
      dirty = pad.has();
      $("signHint").hidden = pad.has();
      cachedHwpx = null;
      cachedPdf = null;
      $("exportStatus").textContent = "";
      if (content.querySelector(".error"))
        content.querySelector(".error").hidden = true;
    });
    $("clearSign").onclick = pad.clear;
    const submitButton = submission ? document.createElement("button") : null;
    const signedImage = () => submission?.existing?.signature || (pad.has() ? pad.image() : "");
    if (submitButton) {
      submitButton.type = "button";
      submitButton.id = "submitProject";
      submitButton.className = "primary";
      $("downloadPdf").className = "quiet";
      $("downloadPdf").before(submitButton);
    }
    function syncSubmission() {
      if (!submission) return;
      const record = submission.existing;
      submitButton.disabled = Boolean(record?.id);
      submitButton.textContent = record?.id ? "담당자 제출 완료" : record ? "담당자에게 다시 제출" : submission.previous ? "수정본 별도 제출" : "담당자에게 제출";
      if (!record) return;
      $("clearSign").hidden = true;
      $("signHint").hidden = true;
      const canvas = $("signature");
      if (!canvas.hidden) {
        const img = document.createElement("img");
        img.alt = "제출한 정산자 서명"; img.src = record.signature;
        img.style.cssText = "display:block;max-width:100%;max-height:9rem;margin:1rem auto;object-fit:contain";
        canvas.before(img); canvas.hidden = true;
      }
      if (record.id) {
        $("exportStatus").textContent = "담당자의 사업 제출함에 접수됐어요. 접수번호 " + record.id;
      } else {
        $("exportStatus").textContent = "앞서 서명한 같은 내용으로 접수 상태를 확인할 수 있어요.";
      }
    }
    syncSubmission();
    const suffix = snapshot.activityName
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .slice(0, 60);
    const name = "활동지원비 정산서_" + suffix;
    async function act(kind) {
      if (busy || (kind === "submit" && submission?.existing?.id)) return;
      if (!signedImage()) {
        fail("정산자 서명란에 먼저 서명해 주세요.");
        return;
      }
      if (kind === "submit" && submission.previous && !submission.existing &&
        !window.confirm("이 사업에 앞서 제출을 시도한 정산서가 있어요. 수정한 내용을 관리자 목록에 별도 정산서로 제출할까요?")) return;
      const buttons = [...content.querySelectorAll("button")];
      let reviewChanges = false;
      buttons.forEach((b) => (b.disabled = true));
      busy = true;
      const status = $("exportStatus");
      status.textContent =
        "서명한 정산서를 만드는 중…";
      if (content.querySelector(".error"))
        content.querySelector(".error").hidden = true;
      try {
        if (kind === "submit") {
          status.textContent = "서명과 영수증을 담당자의 사업 제출함으로 보내고 있어요…";
          await submitToProject(submission, signedImage());
          dirty = false;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (!cachedHwpx)
          cachedHwpx = await SettlementExport.buildHwpx({
            ...snapshot,
            signatureDataUrl: signedImage(),
          });
        const isPdf = kind === "pdf";
        if (isPdf && !cachedPdf) cachedPdf = await SettlementPDF.buildPdf(cachedHwpx);
        download(isPdf ? cachedPdf : cachedHwpx, name + (isPdf ? ".pdf" : ".hwpx"));
        status.textContent = (isPdf ? "PDF" : "한글 원본") + " 다운로드를 시작했어요.";
        dirty = false;
      } catch (err) {
        status.textContent = "";
        if (kind === "submit" && err.code === "PROJECT_CHANGED") {
          try {
            await refreshProject();
            Object.assign(meta, projectMeta());
            renderParticipantProject();
            reviewChanges = true;
          } catch {
            fail("사업 정보가 변경됐어요. 페이지를 새로고침한 후 정산 정보를 다시 확인해 주세요.");
          }
        } else {
          fail(err.message || "정산서를 처리하지 못했어요. 다시 시도해 주세요.");
        }
      } finally {
        busy = false;
        buttons.forEach((b) => (b.disabled = false));
        if (kind === "submit") syncSubmission();
        else if (submitButton) submitButton.disabled = Boolean(submission.existing?.id);
      }
      if (reviewChanges) {
        openSettings(true, snapshot);
        const notice = document.createElement("p");
        notice.className = "notice";
        notice.setAttribute("role", "status");
        notice.textContent = "담당자가 사업 정보를 변경했어요. 변경 내용을 확인한 뒤 다시 서명해 주세요.";
        $("metaForm").prepend(notice);
      }
    }
    $("downloadPdf").onclick = () => act("pdf");
    $("downloadHwpx").onclick = () => act("hwpx");
    if (submitButton) submitButton.onclick = () => act("submit");
    addBack(() => openSettings(true, snapshot));
  }
  $("settingsBtn").onclick = () => {
    if (ready) openSettings();
  };
  $("reportBtn").onclick = () => {
    if (!ready) return;
    if (entries.length) {
      openSettings(true);
      return;
    }
    openSheet(
      "첫 영수증을 등록하세요",
      '<p class="dialog-help">영수증을 한 장 이상 등록하면 지출 내역과 증빙 사진이 담긴 정산서를 작성할 수 있어요.</p><div class="actions"><button id="firstCamera" class="primary"><i data-icon="camera"></i>영수증 촬영</button><button id="firstAlbum" class="quiet"><i data-icon="image"></i>앨범에서 선택</button></div>',
    );
    $("firstCamera").onclick = () => {
      closeSheet();
      $("cameraFile").click();
    };
    $("firstAlbum").onclick = () => {
      closeSheet();
      $("albumFile").click();
    };
  };
  $("guideBtn").onclick = () => {
    if (projectMode && !ready) return;
    if (project) {
      openSheet("참여자 이용 안내", '<ol class="guide-list"><li><b>영수증 등록</b><span>영수증을 촬영하거나 앨범에서 고르고 자동 입력된 날짜·금액·내역을 확인하세요.</span></li><li><b>계좌 입력과 서명</b><span>정산서 작성에서 본인의 지급 계좌와 이름을 입력한 뒤 서명하세요.</span></li><li><b>담당자에게 제출</b><span>제출 버튼을 누르면 사업 담당자가 영수증과 서명을 확인할 수 있어요. PDF와 한글 파일도 내려받을 수 있어요.</span></li></ol>');
      return;
    }
    openSheet(
      "이용 안내",
      '<ol class="guide-list"><li><b>영수증 등록</b><span>영수증 네 모서리가 보이도록 촬영하세요. 앱이 영수증을 잘라 날짜·금액·지출내역을 읽습니다. 사전·사후를 고르고 인식한 내용을 확인하세요. 잘린 부분이 있으면 영역 조정에서 네 모서리를 옮길 수 있어요.</span></li><li><b>정산서 작성</b><span>지출 내역을 확인한 뒤 사업 정보와 지급 계좌를 입력하세요.</span></li><li><b>서명과 다운로드</b><span>화면에 서명하면 양식 11의 지출 표, 지급 계좌, 서명과 번호별 영수증이 포함된 PDF와 한글 원본을 받을 수 있어요.</span></li></ol><p class="fineprint">영수증과 지급 정보는 입력한 브라우저에 저장됩니다. 브라우저 데이터를 지우기 전에 필요한 정산서를 내려받으세요.</p>',
    );
  };
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !sheet.open && ready) loadSaved().catch(() => {});
  });
  function renderParticipantProject() {
    let info = $("participantProject");
    if (!info) {
      info = document.createElement("div");
      info.id = "participantProject";
      info.className = "info-box";
      $("home").querySelector(".page-title").after(info);
    }
    const title = document.createElement("strong");
    title.textContent = project.activityName;
    const detail = document.createElement("p");
    detail.textContent = [project.country,
      project.supportAmount != null && project.supportAmount !== "" ? "지원금액 " + money(project.supportAmount) + "원" : "",
    ].filter(Boolean).join(" · ");
    info.replaceChildren(title);
    if (detail.textContent) info.append(detail);
  }
  async function start() {
    if (projectMode) {
      const main = $("home"), top = document.querySelector(".topbar");
      main.hidden = true;
      top.inert = true;
      const state = document.createElement("main");
      state.setAttribute("role", "status");
      state.className = "notice";
      state.textContent = "참여할 사업을 확인하고 있어요…";
      main.before(state);
      try {
        await connectProject();
        await init();
      } catch (error) {
        inviteToken = "";
        state.setAttribute("role", "alert");
        state.textContent = error.message || "참여 링크를 확인할 수 없어요. 담당자가 공유한 원래 링크를 다시 열어 주세요.";
        return;
      }
      renderParticipantProject();
      $("shareBtn").hidden = true;
      if ($("managerEntry")) $("managerEntry").hidden = true;
      state.remove();
      top.inert = false;
      main.hidden = false;
      return;
    }
    if (incomingFragment.has("mail") || incomingFragment.has("to"))
      history.replaceState(null, "", incomingUrl.pathname + incomingUrl.search);
    await init();
  }
  start();
})();
