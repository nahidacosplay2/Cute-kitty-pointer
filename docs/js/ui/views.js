// Сборка экранов: вход, главная, диалог подтверждения. Здесь только разметка и мелкие анимации —
// вся логика (пароли, очки, связь) живёт в app.js.

import { PROFILES, STICKERS, asset } from '../config.js';
import { NOTE_LIMIT } from '../core/ledger.js';
import { NOTE_CHIPS, T, formatAgo, formatCountdown, formatScore, rankOf } from '../text.js';
import { aimPosition } from './aim.js';
import { $, clear, h, reducedMotion, replay, svg } from './dom.js';
import { sound } from './fx.js';
import { ICONS } from './icons.js';

// ---------------------------------------------------------------- имена и аватарки
// Имя и аватарку котик может поменять в настройках, поэтому все места, где они показаны,
// помечены (data-name / data-face) и обновляются разом.

const names = { murk: PROFILES.murk.nick, rere: PROFILES.rere.nick };
const faces = { murk: null, rere: null }; // null — обычная аватарка персонажа

export const nameOf = (user) => names[user];
const defaultFace = (user, sad = false) => asset(sad ? PROFILES[user].faceSad : PROFILES[user].face);
const faceOf = (user) => faces[user] ?? defaultFace(user);

/** Элемент с именем котика: сам обновится, когда имя поменяют. */
export function nameEl(user, tag = 'span', props = {}) {
  return h(tag, { ...props, 'data-name': user }, names[user]);
}

/** next: { murk, rere } — пустое имя означает «как раньше» (ник). → true, если что-то изменилось */
export function setNames(next) {
  let changed = false;
  for (const user of Object.keys(names)) {
    const value = next?.[user] || PROFILES[user].nick;
    if (value === names[user]) continue;
    names[user] = value;
    changed = true;
    for (const el of document.querySelectorAll(`[data-name="${user}"]`)) el.textContent = value;
  }
  return changed;
}

/** url — адрес своей аватарки или null (вернуть обычную). */
export function setFace(user, url) {
  faces[user] = url || null;
  refreshFaces(document, user);
}

/**
 * Проставляет нынешние аватарки всем картинкам внутри root. Нужно тем, кто на время убирал
 * свою разметку со странички (её setFace не видит) и теперь возвращает обратно.
 */
export function refreshFaces(root = document, only = null) {
  for (const el of root.querySelectorAll('img[data-face]')) {
    const user = el.dataset.face;
    if (only && user !== only) continue;
    if (!(user in faces)) continue;
    const src = faceOf(user);
    if (el.getAttribute('src') !== src) el.src = src;
  }
}

/** Круглая аватарка с нимбом. */
export function avatar(who, { size = '', sad = false } = {}) {
  const p = PROFILES[who];
  return h('div', { class: `avatar ${size}`.trim(), 'data-who': who },
    h('img', {
      class: 'avatar__halo', src: asset(p.halo.src), width: p.halo.width, height: p.halo.height, alt: '', draggable: 'false',
    }),
    h('div', { class: 'avatar__ring' },
      h('img', {
        class: 'avatar__img', 'data-face': who, src: sad ? defaultFace(who, true) : faceOf(who),
        alt: `${p.character} — аватарка ${p.nick}`, width: 192, height: 192, draggable: 'false', decoding: 'async',
      })));
}

const sticker = (kind, attrs = {}) => h('img', {
  src: asset(STICKERS[kind]), alt: '', width: 320, height: 313, draggable: 'false', decoding: 'async', ...attrs,
});

// ---------------------------------------------------------------- заставка и ошибки

export function bootView(text = '') {
  return h('div', { class: 'boot' }, sticker('plus', { class: 'boot__star' }), text ? h('p', null, text) : null);
}

// ---------------------------------------------------------------- вход

/**
 * @param me        чей это вход
 * @param onSubmit  async (password, remember) → true, если пустили; иначе false
 */
export function loginView({ me, onSubmit }) {
  const profile = PROFILES[me];
  const other = PROFILES[profile.to];
  let attempts = 0;
  let lockedUntil = 0;

  const face = avatar(me, { size: 'avatar--xl' });
  const faceImg = $('.avatar__img', face);
  const input = h('input', {
    class: 'input', id: 'password', name: 'password', type: 'password', autocomplete: 'current-password',
    autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go',
    placeholder: T.loginPlaceholder, 'aria-describedby': 'login-error', required: true,
  });
  const eye = h('button', { class: 'field__eye', type: 'button', 'aria-label': 'Показать пароль', 'aria-pressed': 'false' }, svg(ICONS.eye));
  const error = h('p', { class: 'login__error', id: 'login-error', role: 'alert' });
  const remember = h('input', { type: 'checkbox', name: 'remember', checked: true });
  const button = h('button', { class: 'btn btn--block', type: 'submit' }, T.loginButton, svg(ICONS.paw));

  eye.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.setAttribute('aria-pressed', String(show));
    eye.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
    clear(eye).append(svg(show ? ICONS.eyeOff : ICONS.eye));
    input.focus();
  });

  const setBusy = (busy) => {
    button.disabled = busy;
    clear(button);
    if (busy) button.append(h('span', { class: 'spinner', 'aria-hidden': 'true' }), T.loginChecking);
    else button.append(T.loginButton, svg(ICONS.paw));
  };

  const fail = (message) => {
    error.textContent = message;
    input.classList.add('is-bad');
    faceImg.src = asset(profile.faceSad);
    replay(card, 'is-shaking');
    input.select();
  };

  const form = h('form', { class: 'login__form', novalidate: true, autocomplete: 'on' },
    // скрытое поле с ником — чтобы менеджер паролей сохранил murk и rere отдельно
    h('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: me, readonly: true, tabindex: '-1', 'aria-hidden': 'true' }),
    h('label', { class: 'sr-only', for: 'password' }, 'Пароль'),
    h('div', { class: 'field field--password' }, input, eye),
    error,
    h('label', { class: 'check' }, remember, h('span', { class: 'check__box' }, svg(ICONS.check)), T.loginRemember),
    button);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const wait = Math.ceil((lockedUntil - Date.now()) / 1000);
    if (wait > 0) return fail(T.loginLocked(wait));
    if (!input.value.trim()) return fail(T.loginEmpty);

    setBusy(true);
    error.textContent = '';
    input.classList.remove('is-bad');
    let ok = false;
    try {
      ok = await onSubmit(input.value, remember.checked);
    } finally {
      if (!ok) setBusy(false);
    }
    if (!ok) {
      attempts += 1;
      // после пяти промахов подряд — небольшая пауза, которая растёт
      if (attempts >= 5) lockedUntil = Date.now() + Math.min(300, 15 * 2 ** (attempts - 5)) * 1000;
      fail(T.loginWrong[(attempts - 1) % T.loginWrong.length]);
    }
  });
  input.addEventListener('input', () => {
    input.classList.remove('is-bad');
    faceImg.src = asset(profile.face);
  });

  const card = h('div', { class: 'login__card card' },
    face,
    h('p', { class: 'eyebrow' }, T.brand),
    h('h1', { class: 'login__title' }, 'Привет, ', h('span', { class: 'nick' }, me), '!'),
    h('p', { class: 'login__lead' }, T.loginLead),
    form,
    h('a', { class: 'login__switch', href: asset(`${other.nick}/`) }, `Я не ${me} — я ${other.nick}`));

  const root = h('main', { class: 'login' }, card);
  return { root, focus: () => input.focus({ preventScroll: true }) };
}

// ---------------------------------------------------------------- диалог «точно?»

/** Сколько подсказок «за что» показывать за раз (остальные ждут своего часа в списке). */
const CHIPS_SHOWN = { plus: 5, minus: 4 };

/** Перемешивает список наугад (копия Фишера—Йетса): подсказки каждый раз новые. */
const shuffled = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

export function confirmDialog({ partner }) {
  const img = sticker('plus', { class: 'confirm__sticker' });
  const title = h('h2', { class: 'confirm__title', id: 'confirm-title' });
  const note = h('input', {
    class: 'input', id: 'note', type: 'text', maxlength: String(NOTE_LIMIT), autocomplete: 'off',
    enterkeyhint: 'done', placeholder: T.notePlaceholder,
  });
  const chips = h('div', { class: 'chips' });
  const cancel = h('button', { class: 'btn btn--ghost', type: 'button' }, T.cancel);
  const ok = h('button', { class: 'btn', type: 'submit' });
  const form = h('form', { class: 'sheet__card', method: 'dialog' },
    img, title,
    h('p', { class: 'confirm__text' }, T.confirmText),
    h('label', { class: 'sr-only', for: 'note' }, 'За что?'),
    note, chips,
    h('div', { class: 'sheet__actions' }, cancel, ok));
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'confirm-title' }, form);

  // клик по затемнению закрывает окно
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  cancel.addEventListener('click', () => dialog.close());

  // Подсказки «за что» каждый раз новые: берём несколько наугад из большого списка, а кубик
  // «🎲 ещё» перемешивает заново, не закрывая окно. Прежний набор запоминаем, чтобы подряд
  // не выпадал один и тот же.
  let chipKind = 'plus';
  let lastChips = [];
  const dice = h('button', {
    class: 'chip chip--dice', type: 'button', title: T.noteDiceMore, 'aria-label': T.noteDiceMore,
    onClick: () => {
      paintChips();
      replay(dice, 'is-rolling');
    },
  }, h('span', { class: 'chip__die', 'aria-hidden': 'true' }, '🎲'), T.noteDice);
  function paintChips() {
    const pool = NOTE_CHIPS[chipKind];
    const want = Math.min(CHIPS_SHOWN[chipKind] ?? 5, pool.length);
    let picked = lastChips;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      picked = shuffled(pool).slice(0, want);
      if (picked.join('|') !== lastChips.join('|')) break;
    }
    lastChips = picked;
    clear(chips).append(...picked.map((text) => h('button', {
      class: 'chip', type: 'button', onClick: () => { note.value = text; ok.focus(); },
    }, text)), dice);
  }

  /** → Promise<{ note } | null> */
  function ask(delta) {
    const kind = delta > 0 ? 'plus' : 'minus';
    img.src = asset(STICKERS[kind]);
    const [before, , after] = kind === 'plus' ? T.confirmPlus(partner) : T.confirmMinus(partner);
    clear(title).append(before, h('b', null, nameOf(partner)), after);
    note.value = '';
    chipKind = kind;
    paintChips();
    ok.className = `btn btn--${kind}`;
    ok.textContent = kind === 'plus' ? T.okPlus : T.okMinus;

    // совсем старый браузер без <dialog> — спросим по-простому
    if (typeof dialog.showModal !== 'function') {
      return Promise.resolve(window.confirm(title.textContent) ? { note: '' } : null);
    }
    return new Promise((resolve) => {
      let result = null;
      form.onsubmit = (e) => {
        e.preventDefault();
        result = { note: note.value };
        dialog.close();
      };
      dialog.addEventListener('close', () => resolve(result), { once: true });
      dialog.showModal();
      ok.focus({ preventScroll: true });
    });
  }

  return { dialog, ask };
}

// ---------------------------------------------------------------- главная

// Как быстро печатается реплика. Потолок TYPE_MAX_MS нужен, чтобы длинная фраза не ползла
// несколько секунд (при 32 мс на букву 140 символов — это 4,5 с, и окошко казалось «мёртвым»).
const TYPE_STEP_MS = 20;
const TYPE_MIN_MS = 9;
const TYPE_MAX_MS = 1400;

/**
 * Печатает реплику по букве, как в диалогах старых RPG, и сообщает, когда закончил (`onDone`).
 * `state.finish()` — досказать мгновенно: так работает тап по облачку во время печати.
 */
function typeLine(el, text, state, onDone) {
  clearInterval(state.timer);
  state.timer = 0;
  const chars = Array.from(text);
  const finish = () => {
    clearInterval(state.timer);
    state.timer = 0;
    state.finish = null; // реплика досказана — тап по облачку снова зовёт новую
    el.textContent = text;
    // текст показан целиком — метка не нужна, иначе осталась бы от прошлой реплики
    el.removeAttribute('aria-label');
    onDone?.();
  };
  if (reducedMotion() || chars.length <= 1) {
    finish();
    return;
  }
  const caret = h('span', { class: 'caret', 'aria-hidden': 'true' });
  const node = document.createTextNode('');
  clear(el).append(node, caret);
  el.setAttribute('aria-label', text);
  state.finish = finish;
  let i = 0;
  const step = Math.max(TYPE_MIN_MS, Math.min(TYPE_STEP_MS, Math.round(TYPE_MAX_MS / chars.length)));
  state.timer = setInterval(() => {
    i += 1;
    node.data = chars.slice(0, i).join('');
    if (i >= chars.length) finish();
  }, step);
}

/** Плавно «докручивает» число до нового значения. */
function tweenNumber(el, to, minus) {
  const from = Number(el.dataset.value ?? to);
  const put = (n) => {
    const text = formatScore(n, minus);
    el.textContent = text;
    el.dataset.len = String(Math.min(4, text.length)); // для длинных чисел шрифт помельче (см. app.css)
  };
  el.dataset.value = String(to);
  cancelAnimationFrame(Number(el.dataset.raf || 0));
  if (from === to || reducedMotion() || Math.abs(to - from) > 60) {
    put(to);
    return;
  }
  const start = performance.now();
  const duration = Math.min(900, 220 + Math.abs(to - from) * 90);
  const step = (t) => {
    const k = Math.min(1, (t - start) / duration);
    put(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
    if (k < 1) el.dataset.raf = String(requestAnimationFrame(step));
  };
  el.dataset.raf = String(requestAnimationFrame(step));
}

const HISTORY_SHORT = 6;

/**
 * @param me        кто вошёл
 * @param speaker   имя персонажа, который «говорит» в облачке
 * @param on        обработчики: { give(delta, button), logout(), toggleSound() → bool, settings(), gallery(), lines(), nextHero() }
 */
export function mainView({ me, speaker, typewriter, on }) {
  const profile = PROFILES[me];
  const partner = profile.to; // чьи очки я меняю
  const { minus } = profile; // знак «минус», который есть в шрифте темы
  const typing = { timer: 0, finish: null }; // finish — досказать реплику мгновенно (см. typeLine)
  let historyOpen = false;
  let lastHistory = [];
  let seenEvents = null; // ключи уже показанных событий — чтобы анимировать только новые

  // --- шапка
  const syncDot = h('i', { class: 'sync', 'data-state': 'wait', role: 'img', 'aria-label': '' });
  const soundBtn = h('button', { class: 'icon-btn', type: 'button' });
  const setSoundIcon = (enabled) => {
    clear(soundBtn).append(svg(enabled ? ICONS.soundOn : ICONS.soundOff));
    soundBtn.setAttribute('aria-pressed', String(enabled));
    soundBtn.setAttribute('aria-label', enabled ? 'Выключить звук' : 'Включить звук');
    soundBtn.title = enabled ? T.soundOn : T.soundOff;
  };
  soundBtn.addEventListener('click', () => setSoundIcon(on.toggleSound()));
  const logoutBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': T.logout, title: T.logout, onClick: on.logout }, svg(ICONS.logout));
  const galleryBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': T.galTitle, title: T.galTitle, onClick: on.gallery }, svg(ICONS.image));
  const linesBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': T.linesTitle, title: T.linesTitle, onClick: on.lines }, svg(ICONS.paw));

  // «я» в шапке — это кнопка настроек: аватарка (с огоньком связи), имя и шестерёнка
  const whoBtn = h('button', { class: 'who', type: 'button', title: T.settings, 'aria-label': T.settings, onClick: on.settings },
    h('span', { class: 'who__face' }, h('img', { 'data-face': me, src: faceOf(me), alt: '', width: 34, height: 34 }), syncDot),
    nameEl(me),
    svg(ICONS.gear, 'who__gear'));
  const top = h('header', { class: 'top' },
    h('a', { class: 'brand', href: asset('?choose'), title: T.switchKitty },
      sticker('plus', { width: 46, height: 45 }), h('span', null, 'Good Kitty', h('br'), 'Points')),
    h('div', { class: 'top__actions' }, whoBtn, galleryBtn, linesBtn, soundBtn, logoutBtn));

  // --- герой: две картинки одна над другой, чтобы плавно сменять их
  const line = h('p', { class: 'hero__line' });
  const heroAlt = `${profile.character} из Blue Archive`;
  const heroImg = () => h('img', { class: 'hero__img', alt: '', draggable: 'false', decoding: 'async' });
  const heroLayers = [heroImg(), heroImg()];
  const heroPics = new WeakMap(); // какая картинка в каком слое — чтобы заново «навести» её при смене размеров окна
  let heroFront = -1; // какая из двух картинок сейчас видна (-1 — ещё никакая)
  let heroSrc = '';

  /**
   * Наводит картинку на главное: точка focus (обычно лицо) встаёт туда, где её хорошо видно, —
   * по центру, а если низ кадра прикрыт окошком с репликой, то повыше (см. --focus-y в стилях).
   */
  const aimHero = (layer) => {
    const pic = heroPics.get(layer);
    const fw = art.clientWidth;
    const fh = art.clientHeight;
    const iw = pic?.width || layer.naturalWidth;
    const ih = pic?.height || layer.naturalHeight;
    if (!pic || pic.cutout || !fw || !fh || !iw || !ih) {
      layer.style.objectPosition = '';
      return;
    }
    const aimY = Number(getComputedStyle(art).getPropertyValue('--focus-y')) || 0.5;
    const at = aimPosition({ w: fw, h: fh }, { w: iw, h: ih }, pic.focus, aimY);
    layer.style.objectPosition = `${at.x.toFixed(1)}px ${at.y.toFixed(1)}px`;
  };
  const heroResize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => heroLayers.forEach(aimHero)) : null;
  const art = h('div', { class: 'hero__art', role: 'button', tabindex: '0', title: T.nextHero, 'aria-label': T.nextHero }, ...heroLayers);
  heroResize?.observe(art);
  // Картинку можно листать не только тапом, но и свайпом — на телефоне так удобнее.
  // `touch-action: pan-y` в стилях оставляет страничке вертикальную прокрутку, а нам — горизонталь.
  const SWIPE_PX = 44;
  let drag = null;    // откуда повели пальцем
  let swiped = false; // свайп уже сменил картинку: клик, который браузер даст следом, не нужен
  art.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY };
    swiped = false;
  });
  art.addEventListener('pointerup', (e) => {
    const from = drag;
    drag = null;
    if (!from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy)) return; // это был тап или прокрутка
    swiped = true;
    on.nextHero();
  });
  art.addEventListener('pointercancel', () => { drag = null; });
  art.addEventListener('click', (e) => {
    if (swiped) { // свайп уже всё сделал — не меняем картинку второй раз
      swiped = false;
      e.preventDefault();
      return;
    }
    on.nextHero();
  });
  art.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    on.nextHero();
  });
  // стрелки — тоже «листать картинку»: с клавиатуры это привычнее, чем Enter
  art.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    on.nextHero();
  });
  // Облачко с репликой — тоже кнопка: нажал (или тапнул) — герой скажет что-нибудь другое.
  // Значок «обновить» в уголке убрали: он читался как индикатор загрузки и мешал. Подсказкой
  // осталась всплывающая, а для клавиатуры и скринридера — невидимая кнопка с тем же действием.
  // Своего обработчика у неё нет: Enter/Space дают клик, он всплывает до облачка — иначе
  // реплика менялась бы дважды.
  const againKey = h('button', { class: 'sr-only', type: 'button', 'aria-label': T.nextLine }, T.nextLine);
  const bubble = h('div', { class: 'hero__bubble', 'data-speaker': speaker, title: T.nextLine },
    h('p', { class: 'hero__hello' }, 'Привет, ', nameEl(me), '!'), line, againKey);
  bubble.addEventListener('click', () => {
    // как в RPG: тап во время печати досказывает реплику целиком, а следующий тап зовёт новую
    if (typing.finish) {
      sound.play('tap');
      typing.finish();
      return;
    }
    on.nextLine?.();
  });

  /**
   * Окошко «оживает»: облачко вздрагивает, а герой откликается — так сразу видно, что тап
   * сработал. kind: 'tap' — котик нажал сам, 'line' — фоновая реплика (только облачко: герой
   * прыгает раз в 11 секунд — это уже не мило, а назойливо), 'swap' — сменилась картинка,
   * 'happy' — радость (подарок, напарник пришёл, новое звание).
   */
  const react = (kind = 'tap') => {
    if (reducedMotion()) return;
    replay(bubble, 'is-speaking');
    if (kind === 'line') return;
    // «прыжок» и «влетание» картинки анимируют одно и то же свойство, поэтому второй класс
    // снимаем: иначе побеждал бы тот, что объявлен в стилях позже, а не тот, что нужен сейчас
    art.classList.remove(kind === 'swap' ? 'is-happy' : 'is-swap');
    replay(art, kind === 'swap' ? 'is-swap' : 'is-happy');
  };
  const hero = h('section', { class: 'hero', 'aria-label': speaker }, art, bubble);

  // --- плашка
  const banner = h('div', { class: 'banner', hidden: true, role: 'status' });

  // --- подарить / забрать
  const partnerNum = h('span', { class: 'score__num' }, '0');
  const partnerAvatar = avatar(partner);
  const stickerLabel = (kind) => (kind === 'plus'
    ? `Подарить ${nameOf(partner)} плюс одно очко`
    : `Забрать у ${nameOf(partner)} одно очко`);
  const stickerButton = (kind, delta) => {
    const btn = h('button', { class: `sticker-btn sticker-btn--${kind}`, type: 'button', 'aria-label': stickerLabel(kind) },
      h('span', { class: 'sticker-btn__img' }, sticker(kind)),
      h('span', { class: 'sticker-btn__label' }, kind === 'plus' ? T.give : T.take));
    btn.addEventListener('click', () => on.give(delta, btn));
    return btn;
  };
  const plusBtn = stickerButton('plus', 1);
  const minusBtn = stickerButton('minus', -1);

  const ringIcon = h('span', { 'aria-hidden': 'true' }, '⭐');
  const coolTitle = h('p', { class: 'cooldown__title' });
  const coolText = h('p', { class: 'cooldown__text' });
  const ring = h('div', { class: 'cooldown__ring' },
    svg('<svg viewBox="0 0 52 52"><circle class="track" cx="26" cy="26" r="22"/><circle class="bar" cx="26" cy="26" r="22"/></svg>'),
    ringIcon);
  const cooldown = h('div', { class: 'cooldown is-ready' }, ring, coolTitle, coolText);

  // «в сети» / «последний визит — …»
  const presence = h('p', { class: 'presence', hidden: true });
  let presenceInfo = null;
  const paintPresence = (now) => {
    const info = presenceInfo;
    const known = info && info.state !== 'unknown';
    presence.hidden = !known;
    partnerAvatar.classList.toggle('is-online', Boolean(known && info.state === 'online'));
    if (!known) return;
    presence.dataset.state = info.state;
    presence.textContent = info.state === 'online' ? T.online : T.lastSeen(formatAgo(info.at, now));
  };

  const give = h('section', { class: 'card give', 'aria-labelledby': 'give-name' },
    h('header', { class: 'give__head' },
      partnerAvatar,
      h('div', { class: 'give__who' },
        h('p', { class: 'eyebrow' }, T.partnerPoints),
        nameEl(partner, 'h2', { class: 'give__name', id: 'give-name' }),
        presence),
      h('div', { class: 'score', 'aria-live': 'polite', 'aria-label': T.pointsLabel }, partnerNum)),
    h('div', { class: 'stickers' }, plusBtn, minusBtn),
    cooldown);

  // --- мои очки
  const myNum = h('div', { class: 'mine__num', 'aria-live': 'polite' }, '0');
  const rankBadge = h('b', { class: 'rank__badge' });
  const rankTitle = h('span');
  const rank = h('span', { class: 'rank' }, rankBadge, rankTitle);
  const meterBar = h('span');
  const toNext = h('p', { class: 'mine__hint' });
  const myAvatar = avatar(me);
  const mine = h('section', { class: 'card mine', 'aria-label': T.myPoints },
    myAvatar,
    h('div', { class: 'mine__head' }, h('p', { class: 'eyebrow' }, T.myPoints), myNum),
    h('div', { class: 'mine__meta' },
      rank,
      h('div', { class: 'meter', role: 'presentation' }, meterBar),
      toNext,
      h('p', { class: 'mine__hint' }, T.mineHint[0], nameEl(partner), T.mineHint[1])));

  // --- история
  const list = h('ol', { class: 'history__list' });
  const empty = h('p', { class: 'history__empty' }, T.historyEmpty);
  const moreBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, T.more);
  const more = h('div', { class: 'history__more', hidden: true }, moreBtn);
  moreBtn.addEventListener('click', () => {
    historyOpen = !historyOpen;
    renderHistory(lastHistory, Date.now(), true);
  });
  const history = h('section', { class: 'card history', 'aria-labelledby': 'history-title' },
    h('div', { class: 'history__head' }, h('h2', { id: 'history-title' }, T.history)),
    list, empty, more);

  const [made, forWhom, and] = T.footer;
  const foot = h('footer', { class: 'foot' },
    made, svg(ICONS.heart, 'heart'), forWhom, nameEl('murk'), and, nameEl('rere'), ' · ',
    h('a', { href: asset('?choose') }, T.switchKitty));

  const root = h('div', { class: 'shell' },
    top,
    h('div', { class: 'layout' }, hero, h('main', { class: 'stack' }, banner, give, mine, history)),
    foot);

  // ---------- обновления ----------

  function renderHistory(items, now, keepSeen = false) {
    lastHistory = items;
    const shown = historyOpen ? items : items.slice(0, HISTORY_SHORT);
    const firstPaint = seenEvents === null;
    const nextSeen = new Set();
    clear(list);
    for (const e of shown) {
      const key = `${e.by}:${e.s}`;
      nextSeen.add(key);
      const kind = e.d > 0 ? 'plus' : 'minus';
      const isNew = !firstPaint && !keepSeen && !seenEvents.has(key);
      list.append(h('li', { class: `event event--${kind}${isNew ? ' is-new' : ''}` },
        sticker(kind, { class: 'event__icon', width: 44, height: 43 }),
        h('div', { class: 'event__body' },
          h('span', { class: 'event__who' },
            nameEl(e.by, 'span', { class: e.by === me ? 'is-me' : '' }),
            h('span', { class: 'sr-only' }, ' для '),
            svg(ICONS.arrow, 'arrow'),
            nameEl(e.to, 'span', { class: e.to === me ? 'is-me' : '' })),
          e.n ? h('span', { class: 'event__note' }, `«${e.n}»`) : null,
          h('time', { class: 'event__time', datetime: new Date(e.t).toISOString(), 'data-t': String(e.t) }, formatAgo(e.t, now))),
        h('span', { class: 'event__delta' }, e.d > 0 ? '+1' : `${minus}1`)));
    }
    // запоминаем и те события, что сейчас скрыты под «Показать ещё»
    for (const e of items) nextSeen.add(`${e.by}:${e.s}`);
    seenEvents = nextSeen;
    empty.hidden = items.length > 0;
    more.hidden = items.length <= HISTORY_SHORT;
    moreBtn.textContent = historyOpen ? T.less : `${T.more} (${items.length - HISTORY_SHORT})`;
  }

  return {
    root,
    el: { give, plusBtn, minusBtn, partnerNum, partnerAvatar, myNum, myAvatar, cooldown, bubble, line },
    setSoundIcon,

    /** Огоньки «там новое» на кнопках галереи и реплик. */
    setFresh({ pics = 0, lines = 0 } = {}) {
      galleryBtn.classList.toggle('is-new', pics > 0);
      linesBtn.classList.toggle('is-new', lines > 0);
      galleryBtn.setAttribute('aria-label', pics ? `${T.galTitle}: ${T.freshNew(pics)}` : T.galTitle);
      linesBtn.setAttribute('aria-label', lines ? `${T.linesTitle}: ${T.freshNew(lines)}` : T.linesTitle);
    },

    /**
     * Реплика персонажа в облачке.
     * `strong` = true, когда её позвали нарочно (тап, подарок, «сказать сейчас»): тогда герой
     * откликается всем телом, а не только облачком.
     */
    say(text, strong = false) {
      react(strong ? 'tap' : 'line'); // облачко отвечает на реплику в обеих темах
      if (!typewriter) {
        line.textContent = text;
        replay(line, 'is-popping');
        return;
      }
      // реплика печатается: подсказка облачка меняется на «досказать», а «дальше» ждёт
      bubble.classList.add('is-typing');
      bubble.title = T.lineSkip;
      againKey.setAttribute('aria-label', T.lineSkip); // скринридер должен слышать то же, что видит глаз
      typeLine(line, text, typing, () => {
        bubble.classList.remove('is-typing');
        bubble.title = T.nextLine;
        againKey.setAttribute('aria-label', T.nextLine);
        if (!reducedMotion()) replay(line, 'is-typed'); // «динь» — реплика досказана
      });
    },

    /** Герой ещё договаривает реплику по букве — фоновым репликам лучше подождать. */
    isSpeaking: () => Boolean(typing.finish),

    /** Окошко радуется: подарок, приход напарника, новое звание. */
    react,

    /** Очки. `animate` = 'up' | 'down' | null для каждого из чисел. */
    setScores({ partnerPoints, myPoints }) {
      const prevPartner = Number(partnerNum.dataset.value ?? partnerPoints);
      const prevMine = Number(myNum.dataset.value ?? myPoints);
      tweenNumber(partnerNum, partnerPoints, minus);
      tweenNumber(myNum, myPoints, minus);
      if (partnerPoints !== prevPartner) replay(partnerNum, partnerPoints > prevPartner ? 'is-popping' : 'is-dropping');
      if (myPoints !== prevMine) replay(myNum, myPoints > prevMine ? 'is-popping' : 'is-dropping');

      const r = rankOf(myPoints);
      rankBadge.textContent = profile.rankStyle === 'level' ? `LV.${r.level}` : r.emoji;
      rankTitle.textContent = r.title;
      meterBar.style.setProperty('--p', `${Math.round(r.progress * 100)}%`);
      toNext.textContent = r.next ? T.toNext(r.toNext, r.next.title) : T.maxRank;
    },

    setHistory(items, now) {
      renderHistory(items, now);
    },

    /** Раз в полминуты освежаем подписи «5 минут назад». */
    refreshTimes(now) {
      for (const el of list.querySelectorAll('time[data-t]')) el.textContent = formatAgo(Number(el.dataset.t), now);
      paintPresence(now);
    },

    /** info: { state: 'online' | 'offline' | 'unknown', at } — когда напарника видели в последний раз */
    setPresence(info, now) {
      presenceInfo = info;
      paintPresence(now);
    },

    /** Имена поменялись — обновляем подписи, которые не обновляются сами. */
    namesChanged() {
      plusBtn.setAttribute('aria-label', stickerLabel('plus'));
      minusBtn.setAttribute('aria-label', stickerLabel('minus'));
    },

    /**
     * Картинка в окошке с репликами; сменяется плавно.
     * pic: { src, width, height, focus: [x, y] | undefined, cutout: bool }
     */
    async setHero(pic) {
      if (!pic || pic.src === heroSrc) return;
      heroSrc = pic.src;
      const first = heroFront < 0;
      const next = heroLayers[first ? 0 : 1 - heroFront];
      next.src = pic.src;
      next.alt = heroAlt;
      heroPics.set(next, pic);
      next.classList.toggle('is-cutout', Boolean(pic.cutout));
      if (!first) {
        try { await next.decode(); } catch { /* покажем как получится */ }
        if (heroSrc !== pic.src) return; // пока грузили, уже попросили другую
      } else if (!pic.width) {
        next.addEventListener('load', () => aimHero(next), { once: true });
      }
      // картинка не загрузилась (сеть моргнула, ссылка на свои байты ожила): скажем приложению,
      // чтобы показало другую — иначе окошко осталось бы пустым (слой прозрачный)
      next.addEventListener('error', () => on.heroError?.(pic), { once: true });
      hero.classList.toggle('hero--photo', !pic.cutout);
      for (const layer of heroLayers) layer.classList.toggle('is-on', layer === next);
      heroFront = heroLayers.indexOf(next);
      react('swap'); // новая картинка «влетает» — смену видно даже без звука
      aimHero(next);
      requestAnimationFrame(() => aimHero(next)); // рамка могла сменить размер вместе с видом картинки
    },

    /** left — сколько мс осталось ждать; total — длина паузы. */
    setCooldown(left, total) {
      const cooling = left > 0;
      give.classList.toggle('is-cooling', cooling);
      cooldown.classList.toggle('is-ready', !cooling);
      ring.style.setProperty('--p', cooling ? String(1 - left / total) : '1');
      ringIcon.textContent = cooling ? '💤' : '⭐';
      if (cooling) {
        clear(coolTitle).append(`${T.coolingTitle} · `, h('span', { class: 'cooldown__time' }, formatCountdown(left)));
        coolText.textContent = T.coolingText;
      } else {
        coolTitle.textContent = T.readyTitle;
        coolText.textContent = T.readyText;
      }
      for (const btn of [plusBtn, minusBtn]) btn.setAttribute('aria-disabled', String(cooling));
    },

    setBusy(busy) {
      give.classList.toggle('is-busy', busy);
    },

    /** state: 'ok' | 'demo' | 'off' | 'wait' */
    setSync(state) {
      syncDot.dataset.state = state;
      const label = { ok: T.syncOk, demo: T.syncDemo, off: T.syncOff, wait: '…' }[state];
      syncDot.setAttribute('aria-label', label);
      syncDot.title = label;
    },

    /** spec: null | { kind: 'info' | 'bad', icon, title, text, action: { label, href } | { label, onClick } } */
    setBanner(spec) {
      clear(banner);
      banner.hidden = !spec;
      if (!spec) return;
      banner.className = `banner${spec.kind === 'bad' ? ' banner--bad' : ''}`;
      const action = spec.action && (spec.action.href
        ? h('a', { class: 'btn btn--sm', href: spec.action.href }, spec.action.label)
        : h('button', { class: 'btn btn--sm', type: 'button', onClick: spec.action.onClick }, spec.action.label));
      banner.append(
        h('span', { class: 'banner__icon', 'aria-hidden': 'true' }, spec.icon),
        h('p', { class: 'banner__title' }, spec.title),
        h('p', { class: 'banner__text' }, spec.text),
        action ? h('div', { class: 'banner__actions' }, action) : null);
    },

    destroy() {
      clearInterval(typing.timer);
      heroResize?.disconnect();
    },
  };
}
