import * as faceapi from '@vladmandic/face-api';

// Models are copied to public/models by scripts/copy-face-models.mjs (runs on npm install / build).
const MODEL_URL = `${import.meta.env.BASE_URL || '/'}models`;
let modelsPromise = null;

export const loadFaceModels = () => {
  if (!modelsPromise) {
    modelsPromise = Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
    ]).catch((error) => { modelsPromise = null; throw error; });
  }
  return modelsPromise;
};

const loadImage = (source) => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('Unable to read the photo.'));
  image.src = source;
});

// Detects the face, aligns it with 68 landmarks and returns a 128-number embedding as "v2:[...]".
// Throws Error with message NO_FACE / MULTIPLE_FACES / MODELS_FAILED so the UI can show a clear message.
export const computeFaceSignature = async (dataUrl) => {
  try { await loadFaceModels(); } catch { throw new Error('MODELS_FAILED'); }
  const image = await loadImage(dataUrl);
  const faces = await faceapi
    .detectAllFaces(image, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.6 }))
    .withFaceLandmarks()
    .withFaceDescriptors();
  if (faces.length === 0) throw new Error('NO_FACE');
  if (faces.length > 1) throw new Error('MULTIPLE_FACES');
  return `v2:${JSON.stringify(Array.from(faces[0].descriptor, (v) => Math.round(v * 10000) / 10000))}`;
};

export const faceErrorMessage = (error) => ({
  NO_FACE: 'No face found. Face the camera in good light and try again.',
  MULTIPLE_FACES: 'More than one face found. Only one person should be in the photo.',
  MODELS_FAILED: 'Face models could not be loaded. Run "npm install" in the frontend folder so public/models is created.'
}[error?.message] || 'Unable to read the face photo.');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Live camera scan: samples several frames and averages their embeddings.
// One blurry or oddly lit frame no longer decides the result (this is what makes phone face-unlock stable).
export const computeFaceSignatureFromVideo = async (video, frames = 6, delayMs = 150) => {
  try { await loadFaceModels(); } catch { throw new Error('MODELS_FAILED'); }
  const descriptors = [];
  let sawMultiple = false;
  for (let i = 0; i < frames; i += 1) {
    const faces = await faceapi
      .detectAllFaces(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.6 }))
      .withFaceLandmarks()
      .withFaceDescriptors();
    if (faces.length === 1) descriptors.push(faces[0].descriptor);
    else if (faces.length > 1) sawMultiple = true;
    if (i < frames - 1) await sleep(delayMs);
  }
  if (descriptors.length < 2) throw new Error(sawMultiple ? 'MULTIPLE_FACES' : 'NO_FACE');
  const mean = new Array(128).fill(0);
  descriptors.forEach((d) => d.forEach((v, k) => { mean[k] += v / descriptors.length; }));
  return `v2:${JSON.stringify(mean.map((v) => Math.round(v * 10000) / 10000))}`;
};
