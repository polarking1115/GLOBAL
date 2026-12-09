import { PaddleOCR } from '@paddleocr/paddleocr-js';
import cvModule from '@techstark/opencv-js';

const asset = name => new URL(name, self.location.href).href;
const detector = 'PP-OCRv5_mobile_det';
const recognizer = 'korean_PP-OCRv5_mobile_rec';

self.onmessage = async ({data: image}) => {
  let mat;
  let engine;
  try {
    if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
      throw new Error('이 브라우저에서 사진 인식기를 시작할 수 없습니다.');
    }
    self.postMessage({progress: 0.08});
    engine = await PaddleOCR.create({
      textDetectionModelName: detector,
      textDetectionModelAsset: {url: asset(detector + '.tar')},
      textRecognitionModelName: recognizer,
      textRecognitionModelAsset: {url: asset(recognizer + '.tar')},
      textRecognitionBatchSize: 3,
      ortOptions: {backend: 'wasm', wasmPaths: asset('./'), numThreads: 1},
    });
    self.postMessage({progress: 0.35});
    const imageBitmap = await createImageBitmap(image);
    const canvas = new OffscreenCanvas(imageBitmap.width, imageBitmap.height);
    const context = canvas.getContext('2d');
    try {
      context.drawImage(imageBitmap, 0, 0);
    } finally {
      imageBitmap.close();
    }
    // The browser SDK's default image conversion needs a DOM canvas. Give it
    // an OpenCV Mat so all pixel processing stays inside this worker.
    const cv = cvModule instanceof Promise ? await cvModule : cvModule;
    mat = cv.matFromImageData(context.getImageData(0, 0, canvas.width, canvas.height));
    const [result] = await engine.predict(mat, {
      textDetLimitType: 'max', textDetLimitSideLen: 1500, textRecScoreThresh: 0.45,
    });
    self.postMessage({items: result.items, image: result.image});
  } catch (error) {
    self.postMessage({error: String(error?.message || error)});
  } finally {
    mat?.delete();
    await engine?.dispose();
  }
};
