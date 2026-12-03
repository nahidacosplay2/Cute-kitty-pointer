// Красота: мерцающий фон, салют из звёздочек, летающие наклейки, звуки.

import { appBuzz } from '../bridge.js';
import { reducedMotion } from './dom.js';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const centerOf = (el) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
};

/** Фоновые мерцающие искорки (чистый CSS, почти не грузит телефон). */
export function ambient(container, {
  count = 34, colors = ['#fff'], shapes = ['star4', 'dot'], anim = 'twinkle', size = [4, 14],
} = {}) {
  const n = reducedMotion() ? Math.round(count / 3) : count;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < n; i++) {
    const el = document.createElement('i');
    el.className = `spark spark--${pick(shapes)}`;
    el.style.cssText = [
      `--x:${rand(0, 100).toFixed(1)}%`, `--y:${rand(0, 100).toFixed(1)}%`,
      `--s:${rand(size[0], size[1]).toFixed(1)}px`, `--c:${pick(colors)}`,
      `--d:${rand(2.6, 7).toFixed(2)}s`, `--delay:${(-rand(0, 7)).toFixed(2)}s`,
      `--o:${rand(0.45, 1).toFixed(2)}`, `--anim:${anim}`,
    ].join(';');
    frag.append(el);
  }
  container.append(frag);
}

/** Салют из звёздочек из точки (x, y) в координатах окна. */
export function burst(layer, x, y, {
  count = 28, colors = ['#ffd43b'], shapes = ['star5', 'star4', 'dot'], power = 1, size = [10, 26],
} = {}) {
  const n = reducedMotion() ? Math.min(count, 6) : count;
  for (let i = 0; i < n; i++) {
    const el = document.createElement('i');
    el.className = `fx-piece fx-piece--${pick(shapes)}`;
    el.style.cssText = `--s:${rand(size[0], size[1]).toFixed(0)}px;--c:${pick(colors)}`;
    layer.append(el);
    const angle = rand(0, Math.PI * 2);
    const dist = rand(70, 250) * power;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist - rand(30, 130) * power;
    const fall = rand(120, 300);
    const spin = rand(-540, 540);
    const at = (px, py, scale, rot) => `translate(${px}px, ${py}px) translate(-50%, -50%) scale(${scale}) rotate(${rot}deg)`;
    el.animate([
      { transform: at(x, y, 0.2, 0), opacity: 1 },
      { transform: at(x + dx, y + dy, 1, spin * 0.6), opacity: 1, offset: 0.38, easing: 'cubic-bezier(.4, 0, .9, .6)' },
      { transform: at(x + dx * 1.12, y + dy + fall, 0.55, spin), opacity: 0 },
    ], { duration: rand(950, 1700), easing: 'cubic-bezier(.15, .8, .3, 1)', fill: 'forwards' })
      .finished.then(() => el.remove(), () => el.remove());
  }
}

/** Грустный «дождик»: кусочки осыпаются вниз из точки. */
export function crumble(layer, x, y, { count = 14, colors = ['#fbb600'], shapes = ['star5', 'dot'] } = {}) {
  const n = reducedMotion() ? 4 : count;
  for (let i = 0; i < n; i++) {
    const el = document.createElement('i');
    el.className = `fx-piece fx-piece--${pick(shapes)}`;
    el.style.cssText = `--s:${rand(8, 18).toFixed(0)}px;--c:${pick(colors)}`;
    layer.append(el);
    const dx = rand(-70, 70);
    const at = (px, py, scale, rot) => `translate(${px}px, ${py}px) translate(-50%, -50%) scale(${scale}) rotate(${rot}deg)`;
    el.animate([
      { transform: at(x + dx * 0.2, y, 0.4, 0), opacity: 1 },
      { transform: at(x + dx * 0.7, y - rand(10, 40), 1, rand(-90, 90)), opacity: 1, offset: 0.25 },
      { transform: at(x + dx, y + rand(120, 240), 0.5, rand(-260, 260)), opacity: 0 },
    ], { duration: rand(900, 1500), delay: rand(0, 160), easing: 'cubic-bezier(.5, 0, .8, .5)', fill: 'both' })
      .finished.then(() => el.remove(), () => el.remove());
  }
}

/** Большая надпись («+1»), всплывающая из точки. */
export function floatText(layer, x, y, text, { rise = 150 } = {}) {
  const el = document.createElement('b');
  el.className = 'fx-text';
  el.textContent = text;
  layer.append(el);
  const at = (py, scale, rot) => `translate(${x}px, ${py}px) translate(-50%, -50%) scale(${scale}) rotate(${rot}deg)`;
  return el.animate([
    { transform: at(y, 0.3, -14), opacity: 0 },
    { transform: at(y - rise * 0.25, 1.3, 7), opacity: 1, offset: 0.22 },
    { transform: at(y - rise * 0.75, 1, -3), opacity: 1, offset: 0.78 },
    { transform: at(y - rise, 0.85, 0), opacity: 0 },
  ], { duration: reducedMotion() ? 700 : 1500, easing: 'cubic-bezier(.2, .8, .3, 1)', fill: 'forwards' })
    .finished.then(() => el.remove(), () => el.remove());
}

/**
 * Наклейка «перелетает» от одного элемента к другому (например, от кнопки к аватарке).
 * Возвращает Promise, который выполняется в момент «приземления».
 */
export function fly(layer, src, fromEl, toEl) {
  const from = centerOf(fromEl);
  const to = centerOf(toEl);
  if (reducedMotion()) return Promise.resolve(to);
  const img = document.createElement('img');
  img.src = src;
  img.alt = '';
  img.style.cssText = `position:absolute;left:0;top:0;width:${from.w}px;height:auto;will-change:transform;` +
    'filter:drop-shadow(0 14px 18px rgba(0,0,0,.3));';
  layer.append(img);
  const scale = Math.max(0.28, Math.min(0.6, (to.w * 1.1) / from.w));
  const lift = Math.min(170, Math.abs(to.y - from.y) * 0.5 + 70);
  const at = (px, py, s, rot) => `translate(${px}px, ${py}px) translate(-50%, -50%) scale(${s}) rotate(${rot}deg)`;
  const midX = (from.x + to.x) / 2;
  const midY = Math.min(from.y, to.y) - lift;
  return img.animate([
    { transform: at(from.x, from.y, 1, -5), offset: 0 },
    { transform: at(from.x, from.y + 14, 1.16, 4), offset: 0.16, easing: 'cubic-bezier(.3, 0, .2, 1)' },
    { transform: at(midX, midY, (1 + scale) / 2 + 0.1, 200), offset: 0.6, easing: 'cubic-bezier(.5, 0, .7, .4)' },
    { transform: at(to.x, to.y, scale, 360), offset: 0.94 },
    { transform: at(to.x, to.y, scale * 0.2, 380), opacity: 0, offset: 1 },
  ], { duration: 900, fill: 'forwards' }).finished.then(() => { img.remove(); return to; }, () => { img.remove(); return to; });
}

/** Маленькие искорки под «лапкой» при клике мышкой. */
export function clickSparkles(layer, colors) {
  if (reducedMotion()) return;
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') return;
    burst(layer, e.clientX, e.clientY, { count: 5, colors, shapes: ['star4', 'dot'], power: 0.28, size: [6, 11] });
  }, { passive: true });
}

export const centre = centerOf;

// ---------- звуки (крошечный синтезатор, без файлов) ----------

const SOUND_KEY = 'gkp.sound';
let ctx = null;

const readPref = () => {
  try { return localStorage.getItem(SOUND_KEY) !== '0'; } catch { return true; }
};

export const sound = {
  enabled: readPref(),
  wave: 'triangle', // тема murk ставит 'square' — получается как в 8-битной игре

  set(on) {
    this.enabled = Boolean(on);
    try { localStorage.setItem(SOUND_KEY, on ? '1' : '0'); } catch { /* ok */ }
  },

  /** Браузеры разрешают звук только после нажатия — вызываем это в обработчиках кликов. */
  unlock() {
    if (!this.enabled) return;
    try {
      ctx ??= new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
    } catch { /* без звука тоже хорошо */ }
  },

  play(name) {
    if (!this.enabled || !ctx || ctx.state !== 'running') return;
    const t0 = ctx.currentTime + 0.01;
    const soft = this.wave === 'square' ? 0.5 : 1;
    const tone = (freq, at, dur, { type = this.wave, gain = 0.11, to = null } = {}) => {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0 + at);
      if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + at + dur);
      amp.gain.setValueAtTime(0.0001, t0 + at);
      amp.gain.exponentialRampToValueAtTime(gain * (type === 'square' ? soft : 1), t0 + at + 0.012);
      amp.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
      osc.connect(amp).connect(ctx.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + dur + 0.03);
    };
    switch (name) {
      case 'plus': // радостное арпеджио вверх
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, i * 0.085, 0.24));
        tone(1568, 0.36, 0.32, { type: 'sine', gain: 0.07 });
        break;
      case 'minus': // «бу-у» вниз
        tone(392, 0, 0.2, { to: 300 });
        tone(277, 0.19, 0.34, { to: 185 });
        break;
      case 'tap':
        tone(880, 0, 0.07, { type: 'sine', gain: 0.05 });
        break;
      case 'nope':
        tone(196, 0, 0.09, { gain: 0.06 });
        tone(165, 0.1, 0.13, { gain: 0.06 });
        break;
      case 'hello': // вход выполнен
        tone(659.25, 0, 0.14);
        tone(987.77, 0.11, 0.26);
        break;
      case 'wrong':
        tone(233, 0, 0.16, { to: 196, gain: 0.07 });
        break;
      case 'ready': // звёздочки зарядились
        tone(783.99, 0, 0.12, { type: 'sine' });
        tone(1174.66, 0.1, 0.12, { type: 'sine' });
        tone(1568, 0.2, 0.3, { type: 'sine', gain: 0.08 });
        break;
      default:
    }
  },
};

export function buzz(pattern) {
  // Внутри приложения для Android вибрацию даёт мост: WebView не умеет navigator.vibrate,
  // а отклик на тап пальцем — половина того, ради чего окошко «оживало».
  if (appBuzz(pattern)) return;
  try { navigator.vibrate?.(pattern); } catch { /* не на всех устройствах */ }
}

// ---------- звук просыпается от первого же касания ----------
// Браузеры разрешают звук только после жеста. Раньше контекст «отпирался» лишь в форме входа
// и в кнопках «подарить/забрать», поэтому при входе по запомненному паролю (обычное дело)
// тап по облачку, смена картинки и «звёздочки готовы» молчали, пока не нажмёшь ±.
const wakeSound = () => {
  sound.unlock();
  window.removeEventListener('pointerdown', wakeSound);
  window.removeEventListener('keydown', wakeSound);
};
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pointerdown', wakeSound, { passive: true });
  window.addEventListener('keydown', wakeSound);
}
