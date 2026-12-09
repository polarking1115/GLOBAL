import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { handleHostedMail } from './hosted-mail.mjs';

const port = Number(process.env.PORT || 10000);
const origin = process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`;
const assets = new Map([
  ['/', 'index.html'],
  ...['index.html', 'app.js', 'style.css', 'export.js', 'pdf.js', 'ocr.js', 'scan.js', 'receipt-entry.js', 'hero.webp'].map(file => ['/' + file, file]),
]);
const ocrAssets = [
  'eng.traineddata', 'kor.traineddata', 'LICENCE-models.txt',
  'LICENSE-core.txt', 'LICENSE-tesseract.txt', 'NOTICE.txt',
  'tesseract-core-lstm.wasm.js', 'tesseract.min.js', 'tesseract.min.js.LICENSE.txt',
  'worker.min.js', 'worker.min.js.LICENSE.txt',
];
for (const file of ocrAssets) {
  const relative = `vendor/ocr/${file}`;
  assets.set('/' + relative, relative);
}
const types = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  webp: 'image/webp', txt: 'text/plain; charset=utf-8', traineddata: 'application/octet-stream',
};
const mailRoutes = new Set(['/api/mail/status', '/api/mail/setup', '/api/mail/send']);

async function dispatch(req, res) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!req.url.startsWith('/') || req.url.startsWith('//')) {
    res.writeHead(400).end();
    return;
  }
  const pathname = req.url.split('?', 1)[0];
  if (mailRoutes.has(pathname)) {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const headers = new Headers();
    for (const key of ['origin', 'content-type', 'content-length']) {
      if (req.headers[key] !== undefined) headers.set(key, req.headers[key]);
    }
    const request = new Request(new URL(pathname, origin), { method: 'POST', headers, body: Readable.toWeb(req), duplex: 'half' });
    const response = await handleHostedMail(request, { MOA_MAIL_SECRET: process.env.MOA_MAIL_SECRET });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
    return;
  }
  const file = assets.get(pathname);
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const location = new URL(file, import.meta.url);
  const info = await stat(location);
  res.writeHead(200, {
    'Content-Type': types[file.split('.').pop()],
    'Content-Length': info.size,
    'Cache-Control': file.startsWith('vendor/') ? 'public, max-age=86400' : 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(location), res);
}

const server = createServer((req, res) => {
  dispatch(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});
server.listen(port, '0.0.0.0', () => console.log(`Moa settlement listening on ${port}`));
