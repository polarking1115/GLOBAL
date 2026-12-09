import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, copyFile, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';

const project = path.dirname(fileURLToPath(import.meta.url));
const destination = path.join(project, 'vendor', 'photo-ocr-v1');
const runtime = path.join(project, 'node_modules', 'onnxruntime-web', 'dist');
const modelBase = 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/';
const models = {
  'PP-OCRv5_mobile_det': '781056046c9ed77a15c94681605db6a0f62317c2e9cce6931c71da2478d4bc30',
  'korean_PP-OCRv5_mobile_rec': '568ed8b43a260adc9f484d92105e425ea8cddf8ce16940c177bc12864cfb0eb0',
};
const runtimeFiles = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];
const hash = data => createHash('sha256').update(data).digest('hex');

async function fetchModel(name, expectedHash) {
  const file = path.join(destination, name + '.tar');
  try {
    if (hash(await readFile(file)) === expectedHash) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(modelBase + name + '_onnx_infer.tar', {signal: AbortSignal.timeout(60000)});
      if (!response.ok) throw new Error(name + ' download failed: HTTP ' + response.status);
      const data = Buffer.from(await response.arrayBuffer());
      if (hash(data) !== expectedHash) throw new Error(name + ' SHA-256 mismatch');
      await writeFile(file + '.tmp', data);
      await rename(file + '.tmp', file);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await delay(1000 * attempt);
    }
  }
}

await mkdir(destination, {recursive: true});
await Promise.all(Object.entries(models).map(([name, expected]) => fetchModel(name, expected)));
await Promise.all(runtimeFiles.map(file => copyFile(path.join(runtime, file), path.join(destination, file))));
await build({
  entryPoints: [path.join(project, 'photo-ocr-worker.mjs')],
  bundle: true, platform: 'browser', target: 'es2022', format: 'esm',
  alias: {'onnxruntime-web': path.join(runtime, 'ort.wasm.min.mjs')},
  external: ['fs', 'path', 'crypto'], minify: true, legalComments: 'inline',
  outfile: path.join(destination, 'worker.mjs'),
});
for (const filename of ['worker.mjs', ...runtimeFiles, ...Object.keys(models).map(n => n + '.tar')]) {
  const file = path.join(destination, filename);
  const packed = brotliCompressSync(await readFile(file), {params: {[constants.BROTLI_PARAM_QUALITY]: 5}});
  await writeFile(file + '.br', packed);
  console.log(filename + ' (' + Math.ceil(packed.length / 1024) + ' KiB transferred with Brotli)');
}
