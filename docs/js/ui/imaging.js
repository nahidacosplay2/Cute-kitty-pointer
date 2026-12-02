// Картинки, которые котик выбирает сам: прочитать файл, уменьшить, сжать.
// Всё происходит прямо в браузере; заодно при пересохранении из файла пропадают служебные
// сведения вроде места съёмки.

export const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** code: 'bad' — не картинка или не получилось прочитать; 'huge' — слишком большая */
export class ImageError extends Error {
  constructor(code) {
    super(`image: ${code}`);
    this.name = 'ImageError';
    this.code = code;
  }
}

/** Читает файл как картинку. → { source, width, height, close() } — source можно рисовать на холсте. */
export async function readImage(file) {
  if (!file) throw new ImageError('bad');
  if (file.size > MAX_FILE_BYTES) throw new ImageError('huge');
  let picture = null;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      picture = { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close?.() };
    } catch { /* попробуем по-старинке, через <img> */ }
  }
  if (!picture) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      picture = { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
    } catch {
      URL.revokeObjectURL(url);
      throw new ImageError('bad');
    }
  }
  if (!picture.width || !picture.height) {
    picture.close();
    throw new ImageError('bad');
  }
  return picture;
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/**
 * Рисует кусок картинки (sx, sy, sw, sh) на новом холсте размером outW × outH, на белом фоне.
 * Холст нужен только затем, чтобы потом сохранить его в файл, поэтому просим браузер держать его
 * в обычной памяти (willReadFrequently): забирать картинку обратно у видеокарты бывает очень долго.
 */
export function drawPart(source, sx, sy, sw, sh, outW, outH) {
  const canvas = makeCanvas(outW, outH);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Уменьшает картинку так, чтобы она вписалась в maxW × maxH (маленькие не увеличивает). → холст */
export function drawFitted(picture, maxW, maxH) {
  const k = Math.min(1, maxW / picture.width, maxH / picture.height);
  return drawPart(picture.source, 0, 0, picture.width, picture.height, picture.width * k, picture.height * k);
}

function dataUrlToBlob(url) {
  const [head, data = ''] = url.split(',');
  const type = /^data:([^;,]+)/.exec(head)?.[1] ?? '';
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type });
}

const SLOW_ENCODE_MS = 1200;

/**
 * Сохраняет холст в файл. Браузер делает это «в свободную минутку», а на занятом телефоне она
 * может долго не наступать — тогда, подождав немного, кодируем сами, без очереди.
 */
function toBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (blob) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(blob);
    };
    const timer = setTimeout(() => {
      if (done) return;
      try { finish(dataUrlToBlob(canvas.toDataURL(type, quality))); } catch { /* дождёмся обычного пути */ }
    }, SLOW_ENCODE_MS);
    try {
      canvas.toBlob(finish, type, quality);
    } catch {
      finish(null);
    }
  });
}

let webpSupport = null;
/** Умеет ли браузер сохранять WebP? (Safari — нет: вместо него он молча выдаёт PNG) */
function canSaveWebp() {
  if (!webpSupport) {
    const probe = makeCanvas(2, 2);
    probe.getContext('2d', { willReadFrequently: true })?.fillRect(0, 0, 2, 2);
    webpSupport = toBlob(probe, 'image/webp', 0.8).then((blob) => blob?.type === 'image/webp', () => false);
  }
  return webpSupport;
}

/**
 * Сжимает холст в файл не больше maxBytes: сначала снижает качество, а если не помогает —
 * уменьшает саму картинку. → { blob, width, height }
 */
export async function compress(canvas, maxBytes) {
  const type = (await canSaveWebp()) ? 'image/webp' : 'image/jpeg';
  let current = canvas;
  for (let round = 0; round < 7; round++) {
    for (const quality of [0.86, 0.76, 0.66, 0.56]) {
      const blob = await toBlob(current, type, quality);
      if (blob && blob.type === type && blob.size <= maxBytes) return { blob, width: current.width, height: current.height };
    }
    current = drawPart(current, 0, 0, current.width, current.height, current.width * 0.8, current.height * 0.8);
  }
  throw new ImageError('huge');
}
