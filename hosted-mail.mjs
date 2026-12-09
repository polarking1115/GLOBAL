// Server-only module. A share token authorizes one sender and one recipient.
// The application keeps the token in a URL fragment and submits it via POST.
const TOKEN_VERSION = "m1";
const TOKEN_PURPOSE = new TextEncoder().encode("moa-settlement/email-capability/v1");
const TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PDF_BYTES = 12 * 1024 * 1024;
const MAX_BASE64 = 4 * Math.ceil(MAX_PDF_BYTES / 3);
const PROVIDER = "https://api.resend.com/emails";
const ADDRESS = /^[A-Z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Z0-9!#$%&'*+\-/=?^_`{|}~]+)*@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?$/i;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

class MailError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(status, body) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function readJson(request, limit) {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    throw new MailError(415, "웹앱에서 다시 시도해 주세요.");
  }
  const tooLarge = () => new MailError(413, "메일에는 12MB 이하의 PDF를 첨부할 수 있어요.");
  if (Number(request.headers.get("Content-Length") || 0) > limit) throw tooLarge();
  if (!request.body) throw new MailError(400, "요청 내용을 확인해 주세요.");
  const reader = request.body.getReader();
  const utf8 = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw tooLarge();
      }
      text += utf8.decode(value, {stream: true});
    }
    const object = JSON.parse(text + utf8.decode());
    if (object && typeof object === "object" && !Array.isArray(object)) return object;
  } catch (error) {
    if (error instanceof MailError) throw error;
  } finally {
    reader.releaseLock();
  }
  throw new MailError(400, "요청 내용을 확인해 주세요.");
}

function singleAddress(value) {
  if (typeof value !== "string" || value.length > 254) return "";
  const address = value.trim();
  return ADDRESS.test(address) && address.split("@")[0].length <= 64 ? address : "";
}

function encodePart(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decodePart(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error("token");
  const bytes = Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  if (encodePart(bytes) !== part) throw new Error("token");
  return bytes;
}

async function encryptionKey(env) {
  if (typeof env?.MOA_MAIL_SECRET !== "string" || env.MOA_MAIL_SECRET.length < 32) {
    throw new MailError(503, "공유용 메일 설정이 준비되지 않았어요. PDF 다운로드를 이용해 주세요.");
  }
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(env.MOA_MAIL_SECRET));
  return crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function issueToken(data, env) {
  const from = singleAddress(data.from);
  const to = singleAddress(data.to);
  if (!from || !to) throw new MailError(400, "발신 주소와 담당자 이메일을 확인해 주세요.");
  const apiKey = typeof data.apiKey === "string" ? data.apiKey.trim() : "";
  if (!/^re_[A-Za-z0-9_-]{8,250}$/.test(apiKey)) {
    throw new MailError(400, "Resend 발송 API 키를 확인해 주세요.");
  }
  const key = await encryptionKey(env);
  const expires = Date.now() + TOKEN_LIFETIME_MS;
  const grant = {from, to, apiKey, expires, id: crypto.randomUUID()};
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    {name: "AES-GCM", iv, additionalData: TOKEN_PURPOSE},
    key,
    encoder.encode(JSON.stringify(grant)),
  );
  const token = [TOKEN_VERSION, encodePart(iv), encodePart(new Uint8Array(cipher))].join(".");
  return {token, recipient: to, expiresAt: new Date(expires).toISOString()};
}

async function verifyToken(token, env) {
  const key = await encryptionKey(env);
  try {
    if (typeof token !== "string" || token.length > 2048) throw new Error("token");
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) throw new Error("token");
    const iv = decodePart(parts[1]);
    if (iv.byteLength !== 12) throw new Error("token");
    const plain = await crypto.subtle.decrypt(
      {name: "AES-GCM", iv, additionalData: TOKEN_PURPOSE},
      key,
      decodePart(parts[2]),
    );
    const grant = JSON.parse(decoder.decode(plain));
    if (!Number.isFinite(grant.expires) || grant.expires <= Date.now()) throw new Error("token");
    return grant;
  } catch {
    throw new MailError(403, "메일 공유 링크가 만료되었거나 올바르지 않아요. 새 링크를 받아 주세요.");
  }
}

function validateAttachment(filename, content) {
  if (typeof filename !== "string" || filename.length > 180 || !/\.pdf$/i.test(filename) ||
      /[\\/<>:|?*"\x00-\x1f\x7f]/.test(filename)) {
    throw new MailError(400, "첨부할 PDF의 이름을 확인해 주세요.");
  }
  if (typeof content !== "string" || content.length > MAX_BASE64) {
    throw new MailError(413, "메일에는 12MB 이하의 PDF를 첨부할 수 있어요.");
  }
  // Decode only the PDF edges; the provider accepts the original Base64 bytes.
  if (content.length < 16 || content.length % 4 !== 0 ||
      /[^A-Za-z\d+/=]/.test(content) || /=.*[^=]|={3}/.test(content) ||
      !atob(content.slice(0, 8)).startsWith("%PDF-") ||
      !atob(content.slice(-1536)).includes("%%EOF")) {
    throw new MailError(400, "첨부할 정산서 PDF를 다시 만들어 주세요.");
  }
}

async function send(data, grant, fetcher) {
  if (typeof data.requestId !== "string" || !/^[A-Za-z0-9-]{16,80}$/.test(data.requestId)) {
    throw new MailError(400, "발송 요청을 다시 시작해 주세요.");
  }
  if (data.to !== undefined && data.to !== grant.to) {
    throw new MailError(403, "공유 링크에 지정된 담당자에게만 보낼 수 있어요.");
  }
  validateAttachment(data.filename, data.pdfBase64);
  let result;
  try {
    result = await fetcher(PROVIDER, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + grant.apiKey,
        "Content-Type": "application/json",
        "Idempotency-Key": grant.id + "/" + data.requestId,
      },
      body: JSON.stringify({
        from: grant.from,
        to: [grant.to],
        subject: "활동지원비 정산서 제출",
        text: "활동지원비 정산서와 영수증 증빙을 PDF로 첨부합니다. 확인 부탁드립니다.",
        attachments: [{filename: data.filename, content: data.pdfBase64}],
      }),
    });
  } catch {
    throw new MailError(502, "메일 서비스의 접수를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.");
  }
  if (result.ok) {
    const accepted = await result.json().catch(() => null);
    if (typeof accepted?.id === "string" && accepted.id.length) return {sent: true};
  }
  if ([401, 403, 422].includes(result.status)) {
    throw new MailError(422, "메일 서비스가 발송을 승인하지 않았어요. 공유자에게 발송 키와 인증된 발신 주소를 확인해 달라고 요청해 주세요.");
  }
  if (result.status === 429) throw new MailError(429, "메일 서비스의 발송 한도에 도달했어요. 잠시 후 다시 시도해 주세요.");
  if (result.status === 409) throw new MailError(409, "같은 발송 요청을 처리 중이에요. 잠시 후 다시 확인해 주세요.");
  throw new MailError(502, "메일 서비스가 발송을 접수하지 못했어요. 잠시 후 다시 시도해 주세요.");
}

export async function handleHostedMail(request, env, fetcher = fetch) {
  try {
    const url = new URL(request.url);
    const route = url.pathname;
    if (!["/api/mail/setup", "/api/mail/status", "/api/mail/send"].includes(route)) {
      return json(404, {error: "요청한 기능을 찾을 수 없어요."});
    }
    if (request.method !== "POST") return json(405, {error: "웹앱에서 다시 시도해 주세요."});
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return json(403, {error: "공유한 웹앱 주소에서 다시 시도해 주세요."});
    const body = await readJson(request, route === "/api/mail/send" ? MAX_BASE64 + 8192 : 4096);
    if (route === "/api/mail/setup") return json(200, await issueToken(body, env));
    if (route === "/api/mail/status" && !body.token) return json(200, {configured: false});
    const grant = await verifyToken(body.token, env);
    if (route === "/api/mail/status") {
      return json(200, {configured: true, recipient: grant.to, expiresAt: new Date(grant.expires).toISOString()});
    }
    return json(200, await send(body, grant, fetcher));
  } catch (error) {
    if (error instanceof MailError) return json(error.status, {error: error.message});
    return json(500, {error: "메일 요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요."});
  }
}
