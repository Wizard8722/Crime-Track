// Pure helpers (no dependencies) shared by the online and offline search paths.
// A face signature is "v2:" + JSON array of 128 numbers (a face embedding).
export const FACE_MATCH_THRESHOLD = 0.55; // lower = stricter. 0.45-0.55 is a sensible range; 0.6 is face-api's default.

export const parseSignature = (signature) => {
  if (typeof signature !== 'string' || !signature.startsWith('v2:')) return null;
  try {
    const values = JSON.parse(signature.slice(3));
    return Array.isArray(values) && values.length === 128 && values.every((v) => Number.isFinite(v)) ? values : null;
  } catch { return null; }
};

export const isValidSignature = (signature) => parseSignature(signature) !== null;

export const faceDistance = (left, right) => {
  const a = parseSignature(left), b = parseSignature(right);
  if (!a || !b) return Infinity;
  let sum = 0;
  for (let i = 0; i < 128; i += 1) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
};
