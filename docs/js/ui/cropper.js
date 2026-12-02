// Инструмент для аватарки: картинку можно двигать и приближать, а круг показывает, что останется.
// Работает и пальцами (двигать одним, приближать двумя), и мышкой (тянуть, крутить колёсико).

import { T } from '../text.js';
import { h } from './dom.js';
import { drawPart } from './imaging.js';

const MAX_ZOOM = 6; // во сколько раз можно приблизить по сравнению с «вся картинка в круге»

/**
 * @param picture  { source, width, height } — из readImage()
 * @param view     сторона окошка в пикселях
 * @returns { el, result(size) → холст size × size, destroy() }
 */
export function createCropper({ picture, view = 280 }) {
  const { source, width, height } = picture;
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  const canvas = h('canvas', { class: 'cropper__canvas', width: String(Math.round(view * dpr)), height: String(Math.round(view * dpr)) });
  const ctx = canvas.getContext('2d');
  const zoom = h('input', { class: 'cropper__zoom', type: 'range', min: '0', max: '1000', value: '0', 'aria-label': T.cropZoom });
  const stage = h('div', { class: 'cropper__stage', style: { '--view': `${view}px` }, tabindex: '0', 'aria-label': T.cropTitle },
    canvas, h('div', { class: 'cropper__ring', 'aria-hidden': 'true' }));

  // масштаб: при minScale картинка целиком закрывает окошко
  const minScale = Math.max(view / width, view / height);
  const maxScale = minScale * MAX_ZOOM;
  let scale = minScale;
  let x = (view - width * scale) / 2; // где левый верхний угол картинки внутри окошка
  let y = (view - height * scale) / 2;

  const clamp = () => {
    x = Math.min(0, Math.max(view - width * scale, x));
    y = Math.min(0, Math.max(view - height * scale, y));
  };
  const draw = () => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, view, view);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, x, y, width * scale, height * scale);
  };
  /** Меняет масштаб так, чтобы точка (cx, cy) окошка осталась на месте. */
  const zoomAt = (next, cx, cy) => {
    const s = Math.min(maxScale, Math.max(minScale, next));
    x = cx - (cx - x) * (s / scale);
    y = cy - (cy - y) * (s / scale);
    scale = s;
    clamp();
    zoom.value = String(Math.round(1000 * Math.log(scale / minScale) / Math.log(MAX_ZOOM)));
    draw();
  };

  // --- пальцы и мышка
  const pointers = new Map();
  const local = (e) => {
    const box = stage.getBoundingClientRect();
    return { x: (e.clientX - box.left) * (view / box.width), y: (e.clientY - box.top) * (view / box.height) };
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  };
  let pinch = null;
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, local(e));
    pinch = pointers.size === 2 ? { ...spread(), scale } : null;
  });
  stage.addEventListener('pointermove', (e) => {
    const before = pointers.get(e.pointerId);
    if (!before) return;
    const now = local(e);
    pointers.set(e.pointerId, now);
    if (pointers.size === 1) {
      x += now.x - before.x;
      y += now.y - before.y;
      clamp();
      draw();
    } else if (pointers.size === 2 && pinch) {
      const s = spread();
      zoomAt(pinch.scale * (s.d / pinch.d), s.cx, s.cy);
    }
  });
  const release = (e) => {
    pointers.delete(e.pointerId);
    pinch = null;
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const at = local(e);
    zoomAt(scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1), at.x, at.y);
  }, { passive: false });
  stage.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [24, 0], ArrowRight: [-24, 0], ArrowUp: [0, 24], ArrowDown: [0, -24] }[e.key];
    if (step) {
      e.preventDefault();
      x += step[0];
      y += step[1];
      clamp();
      draw();
    } else if (e.key === '+' || e.key === '=' || e.key === '-') {
      e.preventDefault();
      zoomAt(scale * (e.key === '-' ? 1 / 1.15 : 1.15), view / 2, view / 2);
    }
  });
  zoom.addEventListener('input', () => {
    zoomAt(minScale * MAX_ZOOM ** (Number(zoom.value) / 1000), view / 2, view / 2);
  });

  draw();

  return {
    el: h('div', { class: 'cropper' },
      stage,
      h('label', { class: 'cropper__zoom-row' }, h('span', null, T.cropZoom), zoom)),
    /** То, что сейчас видно в окошке, — квадратным холстом size × size. */
    result(size = 256) {
      return drawPart(source, -x / scale, -y / scale, view / scale, view / scale, size, size);
    },
    destroy() {
      pointers.clear();
    },
  };
}
