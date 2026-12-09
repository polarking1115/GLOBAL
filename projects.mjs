import { createHash, randomBytes, randomUUID } from 'node:crypto';

const bodyLimit = 16 * 1024 * 1024;
const maxMoney = 99999999999;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const hash = text => createHash('sha256').update(text).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
let databasePromise, activeUploads = 0;

class RequestError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const invalid = message => new RequestError(400, message || '입력 내용을 확인해 주세요.');
const forbidden = () => new RequestError(403, '이 요청에 사용할 수 있는 사업 링크를 확인해 주세요.');

const schema = [
  `CREATE TABLE IF NOT EXISTS moa_projects (
    id TEXT PRIMARY KEY, admin_hash TEXT NOT NULL, invite_hash TEXT NOT NULL,
    activity_name TEXT NOT NULL, country TEXT NOT NULL, support_amount BIGINT, email TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS moa_submissions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES moa_projects(id), request_id TEXT NOT NULL,
    submitted_at TEXT NOT NULL, reviewed INTEGER NOT NULL DEFAULT 0, author TEXT NOT NULL,
    total BIGINT NOT NULL, entry_count INTEGER NOT NULL, payload_hash TEXT NOT NULL, payload TEXT NOT NULL,
    UNIQUE(project_id, request_id))`,
  'CREATE INDEX IF NOT EXISTS moa_submissions_by_project ON moa_submissions(project_id, submitted_at DESC, id DESC)',
  'CREATE TABLE IF NOT EXISTS moa_project_limits (bucket TEXT PRIMARY KEY, hour BIGINT NOT NULL, hits INTEGER NOT NULL)',
];

async function transact(query, begin, lock, work) {
  await query(begin);
  try {
    const result = await work(query, lock);
    await query('COMMIT');
    return result;
  } catch (error) {
    await query('ROLLBACK');
    throw error;
  }
}

async function openDatabase() {
  let query, transaction, close;
  if (process.env.DATABASE_URL) {
    const { Pool } = await import('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 8000 });
    pool.on('error', () => {}); // Idle connections can disappear while a free service sleeps.
    const rows = connection => async (sql, params = []) => {
      let index = 0;
      return (await connection.query(sql.replace(/\?/g, () => '$' + ++index), params)).rows;
    };
    query = rows(pool);
    transaction = async work => {
      const client = await pool.connect();
      let broken;
      try {
        return await transact(rows(client), 'BEGIN', ' FOR UPDATE', work);
      } catch (error) {
        if (!(error instanceof RequestError)) broken=error;
        throw error;
      } finally { client.release(broken); }
    };
    close = () => pool.end();
  } else if (process.env.MOA_PROJECT_DB_FILE && !process.env.RENDER && process.env.NODE_ENV !== 'production') {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(process.env.MOA_PROJECT_DB_FILE);
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
    const rows = (sql, params = []) => db.prepare(sql).all(...params);
    // All requests share this local connection. Keep unrelated requests from
    // executing inside another request's transaction between awaited statements.
    let tail=Promise.resolve();
    const enqueue = operation => {
      const next=tail.then(operation);
      tail=next.catch(()=>{});
      return next;
    };
    query = (sql, params) => enqueue(()=>rows(sql,params));
    transaction = work => enqueue(()=>transact(rows,'BEGIN IMMEDIATE','',work));
    close = () => db.close();
  } else {
    throw new Error('Database unavailable');
  }
  try {
    for (const sql of schema) await query(sql);
    return {query,transaction};
  } catch (error) {
    await close();
    throw error;
  }
}

function database() {
  databasePromise ??= openDatabase().catch(error => { databasePromise = null; throw error; });
  return databasePromise;
}

function field(value, max, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b-\u000c\u000e-\u001f]/.test(value) ||
      (required && !value.trim())) throw invalid();
  return value.trim();
}

function won(value, min) {
  if (typeof value !== 'number' && typeof value !== 'string') throw invalid('금액을 확인해 주세요.');
  const str = String(value ?? '').replaceAll(',', '');
  if (!/^\d{1,11}$/.test(str) || Number(str) < min || Number(str) > maxMoney) throw invalid('금액을 확인해 주세요.');
  return Number(str);
}

function projectFields(body) {
  const activityName = field(body.activityName, 100, true), country = field(body.country, 50);
  const supportAmount = body.supportAmount == null || body.supportAmount === '' ? null : won(body.supportAmount, 0);
  return {activityName, country, supportAmount};
}

function publicProject(row) {
  return {id: row.id, activityName: row.activity_name, country: row.country,
    supportAmount: row.support_amount == null ? '' : Number(row.support_amount)};
}

function fullProjectFields(body) {
  if (!object(body) || !['activityName','country','supportAmount'].every(key=>Object.hasOwn(body,key)))
    throw invalid('사업 기본정보를 확인해 주세요.');
  const fields=projectFields(body);
  return {...fields,supportAmount:fields.supportAmount ?? ''};
}

function sameProjectFields(a,b) {
  return a.activityName===b.activityName && a.country===b.country && a.supportAmount===b.supportAmount;
}

function imageData(value, isSignature = false) {
  if (typeof value !== 'string' || (isSignature && value.length > 1024 * 1024)) throw invalid('서명과 영수증 이미지를 확인해 주세요.');
  const prefix = value.startsWith('data:image/png;base64,') ? 'data:image/png;base64,' :
    (!isSignature && value.startsWith('data:image/jpeg;base64,') ? 'data:image/jpeg;base64,' : '');
  if (!prefix) throw invalid('PNG 또는 JPEG 이미지를 사용해 주세요.');
  const data = value.slice(prefix.length);
  if (data.length < 32 || data.length % 4 !== 0 || /[^a-zA-Z0-9+/=]/.test(data) ||
      data.slice(0, -2).includes('=') || (data.at(-2) === '=' && data.at(-1) !== '=')) throw invalid('이미지 파일을 확인해 주세요.');
  const head = Buffer.from(data.slice(0, prefix.includes('png') ? 64 : 131072), 'base64');
  let width, height;
  if (prefix.includes('png')) {
    if (head.length < 24 || head.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || head.toString('ascii', 12, 16) !== 'IHDR')
      throw invalid('PNG 이미지를 확인해 주세요.');
    width = head.readUInt32BE(16);
    height = head.readUInt32BE(20);
  } else {
    if (head.readUIntBE(0, 3) !== 0xffd8ff) throw invalid('JPEG 이미지를 확인해 주세요.');
    let pos = 2;
    while (pos + 8 < head.length && head[pos] === 255) {
      while (head[pos] === 255) pos++;
      const marker = head[pos++];
      if (pos + 7 > head.length || marker === 0xda || marker === 0xd9) break;
      const length = head.readUInt16BE(pos);
      if (length < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker) && length >= 7) {
        height = head.readUInt16BE(pos+3);
        width = head.readUInt16BE(pos+5);
        break;
      }
      pos += length;
    }
  }
  if (!width || !height || width * height > 20000000) throw invalid('이미지 크기를 확인해 주세요.');
  return value;
}

function submissionData(body, project) {
  if (!uuid.test(body.requestId) || !object(body.meta) || !Array.isArray(body.entries) ||
      !body.entries.length || body.entries.length > 100) throw invalid('서명과 영수증 내역을 확인해 주세요.');
  const {activityName, country, supportAmount} = project;
  const meta = {activityName, country, supportAmount};
  for (const key of ['author', 'accountHolder', 'bankName', 'accountNumber']) meta[key] = field(body.meta[key], 50, true);
  const entries = body.entries.map(entry => {
    if (!object(entry) || !['사전', '사후'].includes(entry.category) || typeof entry.date !== 'string' ||
        !/^(19|20|21)\d{2}-\d\d-\d\d$/.test(entry.date)) throw invalid('날짜와 지출 구분을 확인해 주세요.');
    const date = new Date(entry.date + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== entry.date) throw invalid('영수증 날짜를 확인해 주세요.');
    const id = entry.id == null ? '' : field(entry.id, 128);
    const created = Number.isSafeInteger(entry.created) ? entry.created : 0;
    return {id, created, category:entry.category, date:entry.date, amount:won(entry.amount,1),
      description:field(entry.description,500,true), note:field(entry.note,140), imageDataUrl:imageData(entry.imageDataUrl)};
  });
  return {meta, entries, signature:imageData(body.signature,true)};
}

function readSubmission(payload) {
  const data=JSON.parse(payload);
  // Historical signed records retain the original payload in storage.
  delete data.meta.email;
  return data;
}

async function readBody(req, limit) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new RequestError(415, 'JSON 요청을 확인해 주세요.');
  const tooLarge = () => new RequestError(413, '제출 용량을 초과했어요. 사진 크기를 줄여 다시 제출해 주세요.');
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    if (object(parsed)) return parsed;
  } catch {}
  throw invalid();
}

async function checkLimit(query, key, limit) {
  const hour = Math.floor(Date.now() / 3600000);
  await query('DELETE FROM moa_project_limits WHERE hour < ?', [hour - 1]);
  const rows = await query(`INSERT INTO moa_project_limits(bucket,hour,hits) VALUES(?,?,1)
    ON CONFLICT(bucket) DO UPDATE SET hour=excluded.hour, hits=CASE WHEN moa_project_limits.hour=excluded.hour
      THEN moa_project_limits.hits+1 ELSE 1 END WHERE moa_project_limits.hour<>excluded.hour OR moa_project_limits.hits<?
    RETURNING hits`, [hash(key), hour, limit]);
  if (!rows.length) throw new RequestError(429, '요청이 많아요. 잠시 후 다시 시도해 주세요.');
}

function caller(req) {
  const forwarded = process.env.RENDER ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() : '';
  return forwarded || req.socket.remoteAddress || 'local';
}

async function authorize(query, req, id, role, lock='') {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
  if (!match) throw forbidden();
  const digest = hash(match[1]);
  const condition = role === 'admin' ? 'admin_hash=?' : role === 'invite' ? 'invite_hash=?' : '(admin_hash=? OR invite_hash=?)';
  const args = role === 'either' ? [id,digest,digest] : [id,digest];
  const [row] = await query(`SELECT id,activity_name,country,support_amount FROM moa_projects WHERE id=? AND ${condition}${lock}`, args);
  if (!row) throw forbidden();
  return publicProject(row);
}

async function submit(database, req, project) {
  if (activeUploads >= 3) throw new RequestError(503, '다른 제출을 처리 중이에요. 잠시 후 다시 시도해 주세요.');
  activeUploads++;
  try {
    const body = await readBody(req, bodyLimit);
    const signedFields = fullProjectFields(body.meta);
    const data = submissionData(body, signedFields);
    const payload = JSON.stringify(data), digest = hash(payload);
    const args = [project.id, body.requestId];
    const previousSql = `SELECT id,submitted_at,CASE WHEN payload_hash<>? THEN payload END AS prior_payload
      FROM moa_submissions WHERE project_id=? AND request_id=?`;
    return await database.transaction(async (query,lock) => {
      // Serialize the signed snapshot with edits and deletion of this project.
      const current = await authorize(query,req,project.id,'invite',lock);
      let [row] = await query(previousSql,[digest,...args]);
      if (row) {
        // A pre-removal digest also covered the retired metadata field.
        if (row.prior_payload && JSON.stringify(readSubmission(row.prior_payload)) !== payload)
          throw new RequestError(409, '이 제출 번호로 다른 내용이 이미 접수됐어요.');
      } else {
        if (!sameProjectFields(current,signedFields)) throw new RequestError(409,'사업 정보가 변경됐어요. 바뀐 내용을 확인한 뒤 다시 서명해 주세요.','PROJECT_CHANGED');
        await checkLimit(query, 'submit/'+project.id+'/'+caller(req), 60);
        const total = data.entries.reduce((sum, item) => sum + item.amount, 0);
        [row] = await query(`INSERT INTO moa_submissions
        (id,project_id,request_id,submitted_at,author,total,entry_count,payload_hash,payload)
        VALUES(?,?,?,?,?,?,?,?,?) RETURNING id,submitted_at`,
          [randomUUID(), ...args, new Date().toISOString(), data.meta.author, total, data.entries.length, digest, payload]);
      }
      return {id:row.id, submittedAt:row.submitted_at};
    });
  } finally { activeUploads--; }
}

async function changeProject(db,req,id) {
  await authorize(db.query,req,id,'admin');
  const body=await readBody(req,4096);
  if (req.method==='PATCH') {
    const previous=fullProjectFields(body.previous), next=fullProjectFields(body);
    return db.transaction(async (query,lock)=>{
      const current=await authorize(query,req,id,'admin',lock);
      if (!sameProjectFields(previous,current)) throw new RequestError(409,'사업 정보가 변경됐어요. 최신 정보를 확인한 뒤 다시 저장해 주세요.');
      const [updated]=await query(`UPDATE moa_projects SET activity_name=?,country=?,support_amount=? WHERE id=?
        RETURNING id,activity_name,country,support_amount`,
        [next.activityName,next.country,next.supportAmount==='' ? null : next.supportAmount,id]);
      return {project:publicProject(updated)};
    });
  }
  const {submissionCount}=body;
  if (!Number.isSafeInteger(submissionCount) || submissionCount<0) throw invalid('삭제할 정산서 건수를 확인해 주세요.');
  return db.transaction(async (query,lock)=>{
    await authorize(query,req,id,'admin',lock);
    const [row]=await query('SELECT COUNT(*) AS count FROM moa_submissions WHERE project_id=?',[id]);
    if (Number(row.count)!==submissionCount) throw new RequestError(409,'제출된 정산서 건수가 변경됐어요. 최신 목록을 확인하고 다시 삭제해 주세요.');
    await query('DELETE FROM moa_submissions WHERE project_id=?',[id]);
    await query('DELETE FROM moa_projects WHERE id=?',[id]);
    return {id,deleted:true};
  });
}

const missing = () => new RequestError(404, '제출 내역을 찾을 수 없어요.');
const wrongMethod = () => new RequestError(405, '요청 방식을 확인해 주세요.');

async function route(req) {
  const parts = req.url.split('?',1)[0].split('/').slice(3);
  const [id, submissions, sid] = parts;
  if (parts.length > 3 || (id && !uuid.test(id)) || (parts.length >= 2 && submissions !== 'submissions') ||
      (parts.length === 3 && !uuid.test(sid))) throw missing();
  if (req.headers.origin) {
    let expectedHost = req.headers.host, origin;
    try { origin = new URL(req.headers.origin); } catch { throw forbidden(); }
    if (origin.host !== expectedHost && origin.origin !== process.env.RENDER_EXTERNAL_URL) throw forbidden();
  }
  const db = await database();
  const {query} = db;
  if (!id) {
    if (parts.length > 1 || req.method !== 'POST') throw wrongMethod();
    const data = projectFields(await readBody(req, 4096));
    await checkLimit(query, 'create/'+caller(req), 30);
    const projectId = randomUUID(), adminToken = token(), inviteToken = token();
    await query(`INSERT INTO moa_projects(id,admin_hash,invite_hash,activity_name,country,support_amount,email)
      VALUES(?,?,?,?,?,?,'')`, [projectId,hash(adminToken),hash(inviteToken),data.activityName,data.country,data.supportAmount]);
    return {projectId, adminToken, inviteToken};
  }
  if (!submissions) {
    if (req.method==='PATCH' || req.method==='DELETE') return changeProject(db,req,id);
    if (req.method !== 'GET') throw wrongMethod();
    return {project:await authorize(query,req,id,'either')};
  }
  if (!sid && req.method === 'POST') return submit(db,req,await authorize(query,req,id,'invite'));
  await authorize(query,req,id,'admin');
  if (!sid && req.method === 'GET') {
    const rows = await query('SELECT id,author,total,entry_count,submitted_at,reviewed FROM moa_submissions WHERE project_id=? ORDER BY submitted_at DESC,id DESC',[id]);
    return {submissions:rows.map(row => ({id:row.id,author:row.author,total:Number(row.total),count:row.entry_count,
      submittedAt:row.submitted_at,reviewed:!!row.reviewed}))};
  }
  if (sid && req.method === 'GET') {
    const [row] = await query('SELECT submitted_at,reviewed,payload FROM moa_submissions WHERE project_id=? AND id=?',[id,sid]);
    if (!row) throw missing();
    return {id:sid, submittedAt:row.submitted_at, reviewed:!!row.reviewed, ...readSubmission(row.payload)};
  }
  if (sid && req.method === 'PATCH') {
    const {reviewed} = await readBody(req, 1024);
    if (typeof reviewed !== 'boolean') throw invalid();
    const [row] = await query('UPDATE moa_submissions SET reviewed=? WHERE project_id=? AND id=? RETURNING id',[reviewed?1:0,id,sid]);
    if (!row) throw missing();
    return {id:sid, reviewed};
  }
  throw wrongMethod();
}

export async function handleProjects(req, res) {
  let status = 200, data;
  try { data = await route(req); }
  catch (error) {
    status = error instanceof RequestError ? error.status : 503;
    data = {error:error instanceof RequestError ? error.message : '사업 저장소에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.'};
    if (error instanceof RequestError && error.code) data.code=error.code;
    req.resume();
  }
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
}
