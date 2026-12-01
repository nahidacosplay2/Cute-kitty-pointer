// Сборка экранов: вход, главная, диалог подтверждения. Здесь только разметка и мелкие анимации —
// вся логика (пароли, очки, связь) живёт в app.js.

import { PROFILES, STICKERS, asset } from '../config.js';
import { NOTE_LIMIT } from '../core/ledger.js';
import { NOTE_CHIPS, T, formatAgo, formatCountdown, formatScore, rankOf } from '../text.js';
import { $, clear, h, reducedMotion, replay, svg } from './dom.js';
import { HALOS, ICONS } from './icons.js';

/** Круглая аватарка с нимбом. */
export function avatar(who, { size = '', sad = false } = {}) {
  const p = PROFILES[who];
  return h('div', { class: `avatar ${size}`.trim(), 'data-who': who },
    h('div', { class: 'avatar__halo' }, svg(HALOS[who])),
    h('div', { class: 'avatar__ring' },
      h('img', {
        class: 'avatar__img', src: asset(sad ? p.faceSad : p.face), alt: `${p.character} — аватарка ${p.nick}`,
        width: 192, height: 192, draggable: 'false', decoding: 'async',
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

  /** → Promise<{ note } | null> */
  function ask(delta) {
    const kind = delta > 0 ? 'plus' : 'minus';
    img.src = asset(STICKERS[kind]);
    const [before, , after] = kind === 'plus' ? T.confirmPlus(partner) : T.confirmMinus(partner);
    clear(title).append(before, h('b', null, partner), after);
    note.value = '';
    clear(chips).append(...NOTE_CHIPS[kind].map((text) => h('button', {
      class: 'chip', type: 'button', onClick: () => { note.value = text; ok.focus(); },
    }, text)));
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

function typeLine(el, text, state) {
  clearInterval(state.timer);
  const chars = Array.from(text);
  if (reducedMotion()) {
    el.textContent = text;
    return;
  }
  const caret = h('span', { class: 'caret', 'aria-hidden': 'true' });
  const node = document.createTextNode('');
  clear(el).append(node, caret);
  el.setAttribute('aria-label', text);
  let i = 0;
  state.timer = setInterval(() => {
    i += 1;
    node.data = chars.slice(0, i).join('');
    if (i >= chars.length) clearInterval(state.timer);
  }, 32);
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
 * @param on        обработчики: { give(delta, button), logout(), toggleSound() → bool, retry() }
 */
export function mainView({ me, speaker, typewriter, on }) {
  const profile = PROFILES[me];
  const partner = PROFILES[profile.to];
  const { minus } = profile; // знак «минус», который есть в шрифте темы
  const typing = { timer: 0 };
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

  const top = h('header', { class: 'top' },
    h('a', { class: 'brand', href: asset('?choose'), title: T.switchKitty },
      sticker('plus', { width: 46, height: 45 }), h('span', null, 'Good Kitty', h('br'), 'Points')),
    h('div', { class: 'top__actions' },
      h('span', { class: 'who' }, h('img', { src: asset(profile.face), alt: '', width: 34, height: 34 }), h('span', null, me), syncDot),
      soundBtn, logoutBtn));

  // --- герой
  const line = h('p', { class: 'hero__line' });
  const hero = h('section', { class: 'hero', 'aria-label': speaker },
    h('div', { class: 'hero__art' }, h('img', {
      src: asset(profile.hero.src), width: profile.hero.width, height: profile.hero.height,
      alt: `${profile.character} из Blue Archive`, draggable: 'false', fetchpriority: 'high',
    })),
    h('div', { class: 'hero__bubble', 'data-speaker': speaker }, h('p', { class: 'hero__hello' }, `Привет, ${me}!`), line));

  // --- плашка
  const banner = h('div', { class: 'banner', hidden: true, role: 'status' });

  // --- подарить / забрать
  const partnerNum = h('span', { class: 'score__num' }, '0');
  const partnerAvatar = avatar(partner.nick);
  const stickerButton = (kind, delta) => {
    const btn = h('button', {
      class: `sticker-btn sticker-btn--${kind}`, type: 'button',
      'aria-label': kind === 'plus' ? `Подарить ${partner.nick} плюс одно очко` : `Забрать у ${partner.nick} одно очко`,
    },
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

  const give = h('section', { class: 'card give', 'aria-labelledby': 'give-name' },
    h('header', { class: 'give__head' },
      partnerAvatar,
      h('div', { class: 'give__who' }, h('p', { class: 'eyebrow' }, T.partnerPoints), h('h2', { class: 'give__name', id: 'give-name' }, partner.nick)),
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
      h('p', { class: 'mine__hint' }, T.mineHint(partner.nick))));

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

  const [made, forWhom] = T.footer;
  const foot = h('footer', { class: 'foot' },
    made, svg(ICONS.heart, 'heart'), forWhom, ' · ',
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
            h('span', { class: e.by === me ? 'is-me' : '' }, e.by),
            h('span', { class: 'sr-only' }, ' для '),
            svg(ICONS.arrow, 'arrow'),
            h('span', { class: e.to === me ? 'is-me' : '' }, e.to)),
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
    el: { give, plusBtn, minusBtn, partnerNum, partnerAvatar, myNum, myAvatar, cooldown },
    setSoundIcon,

    /** Реплика персонажа в облачке. */
    say(text) {
      if (typewriter) typeLine(line, text, typing);
      else {
        line.textContent = text;
        replay(line, 'is-popping');
      }
    },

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
    },
  };
}
