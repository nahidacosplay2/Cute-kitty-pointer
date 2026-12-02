// Инструмент «где главное» для картинок окошка реплик: отмечаем лицо, выбираем время суток.
// Пользуются и настройки (свои картинки), и галерея (подарки напарнику) — поэтому живёт отдельно.

import { SLOTS } from '../core/profile.js';
import { T } from '../text.js';
import { aimPosition } from './aim.js';
import { clear, h, svg } from './dom.js';
import { ICONS } from './icons.js';

const spinner = () => h('span', { class: 'spinner', 'aria-hidden': 'true' });

/**
 * @param picture  прочитанная картинка (imaging.readImage)
 * @param size     сторона квадратной сцены в px
 * @param when0    начальное время суток ('any'…)
 * @param onBack   вернуться назад
 * @param onDone   async (when, focus) → true, если сохранили (кнопка сама покажет колёсико)
 */
export function createFocusTool({ picture, size, when0 = 'any', onBack, onDone }) {
  let focus = [50, 35];
  let when = when0;
  const k = Math.min(size / picture.width, size / picture.height);
  const shown = { w: Math.round(picture.width * k), h: Math.round(picture.height * k) };
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);

  const stageCanvas = h('canvas', { width: String(Math.round(shown.w * dpr)), height: String(Math.round(shown.h * dpr)) });
  stageCanvas.getContext('2d').drawImage(picture.source, 0, 0, stageCanvas.width, stageCanvas.height);
  const marker = h('span', { class: 'focus__marker', 'aria-hidden': 'true' });
  const stage = h('div', { class: 'focus__stage', style: { width: `${shown.w}px`, height: `${shown.h}px` } }, stageCanvas, marker);

  const frame = { w: 168, h: 126 };
  const preview = h('canvas', { class: 'focus__preview', width: String(Math.round(frame.w * dpr)), height: String(Math.round(frame.h * dpr)) });
  const repaint = () => {
    marker.style.left = `${focus[0]}%`;
    marker.style.top = `${focus[1]}%`;
    const image = { w: picture.width, h: picture.height };
    const scale = Math.max(frame.w / image.w, frame.h / image.h);
    const at = aimPosition(frame, image, focus, 0.42);
    const ctx = preview.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, frame.w, frame.h);
    ctx.drawImage(picture.source, at.x, at.y, image.w * scale, image.h * scale);
  };
  const aim = (e) => {
    const box = stage.getBoundingClientRect();
    focus = [
      Math.round(Math.min(100, Math.max(0, ((e.clientX - box.left) / box.width) * 100))),
      Math.round(Math.min(100, Math.max(0, ((e.clientY - box.top) / box.height) * 100))),
    ];
    repaint();
  };
  let dragging = false;
  stage.addEventListener('pointerdown', (e) => {
    dragging = true;
    stage.setPointerCapture?.(e.pointerId);
    aim(e);
  });
  stage.addEventListener('pointermove', (e) => { if (dragging) aim(e); });
  stage.addEventListener('pointerup', () => { dragging = false; });
  stage.addEventListener('pointercancel', () => { dragging = false; });

  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': T.focusWhen },
    ...SLOTS.map((slot) => {
      const chip = h('button', { class: `chip${slot === when ? ' is-on' : ''}`, type: 'button', 'aria-pressed': String(slot === when) }, T.slots[slot]);
      chip.addEventListener('click', () => {
        when = slot;
        for (const other of chips.children) {
          other.classList.toggle('is-on', other === chip);
          other.setAttribute('aria-pressed', String(other === chip));
        }
      });
      return chip;
    }));

  const back = h('button', { class: 'btn btn--ghost', type: 'button' }, T.back);
  const done = h('button', { class: 'btn', type: 'button' }, svg(ICONS.plus), T.focusDone);
  back.addEventListener('click', onBack);
  done.addEventListener('click', async () => {
    if (done.disabled) return;
    const before = [...done.childNodes];
    done.disabled = true;
    clear(done).append(spinner(), T.imgBusy);
    let ok = false;
    try {
      ok = await onDone(when, focus);
    } finally {
      done.disabled = false;
      clear(done).append(...before);
    }
    if (ok) onBack();
  });

  repaint();
  const el = h('div', { class: 'settings__tool' },
    h('p', { class: 'settings__lead' }, T.focusLead),
    stage,
    h('div', { class: 'focus__row' },
      h('div', null, h('p', { class: 'eyebrow' }, T.focusPreview), preview),
      h('div', null, h('p', { class: 'eyebrow' }, T.focusWhen), chips)),
    h('div', { class: 'sheet__actions' }, back, done));

  return { el, destroy: () => picture.close() };
}
