// Страничка одного котика (murk или rere): вход по паролю, очки, +1 / −1 раз в 30 минут.

import { CONFIG, PROFILES, SITE_BASE, STICKERS, asset } from './config.js';
import { linkProblem, openBook } from './connection.js';
import { now, syncClock } from './core/clock.js';
import { cryptoAvailable } from './core/crypto.js';
import { WrongPasswordError, deriveAppKeys, loadVerifyKeys, unlockUser, userKeyFromPassword } from './core/keys.js';
import { CooldownError } from './core/ledger.js';
import { clearSession, loadSession, saveSession } from './session.js';
import { T, formatCountdown, formatWait, voice as makeVoice } from './text.js';
import { $, clear, h, replay } from './ui/dom.js';
import { ambient, burst, buzz, centre, clickSparkles, crumble, floatText, fly, sound } from './ui/fx.js';
import { toast } from './ui/toast.js';
import { bootView, confirmDialog, loginView, mainView } from './ui/views.js';

const me = document.body.dataset.user;
const profile = PROFILES[me];
const partner = profile.to;
const voice = makeVoice(me, { me, partner });

const appEl = $('#app');
const toastsEl = $('#toasts');
const fxEl = $('#fx');
const notify = (spec) => toast(toastsEl, spec);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const baseTitle = document.title;

sound.wave = profile.wave;
ambient($('#ambient'), me === 'murk'
  ? { count: 46, colors: profile.sparkle, shapes: ['star4', 'dot', 'dot'], size: [3, 13] }
  : { count: 26, colors: ['#ffffff', '#ffc21a', '#ff9d0a', '#ff7b6b'], shapes: ['star5', 'star4'], size: [8, 20], anim: 'drift' });
clickSparkles(fxEl, profile.sparkle);

function show(node) {
  clear(appEl).append(node);
}

// ============================================================ вход

async function start() {
  if (!cryptoAvailable()) {
    show(h('div', { class: 'boot' }, h('p', null, T.noCrypto)));
    return;
  }
  const saved = loadSession(me);
  if (saved) {
    try {
      return await enter(await unlockUser(me, saved), { greet: false });
    } catch (err) {
      if (!(err instanceof WrongPasswordError)) throw err;
      clearSession(me); // пароль с тех пор сменили — попросим ввести заново
    }
  }
  showLogin();
}

function showLogin() {
  document.title = baseTitle;
  const view = loginView({
    me,
    onSubmit: async (password, remember) => {
      sound.unlock();
      const startedAt = performance.now();
      try {
        const userKey = await userKeyFromPassword(me, password);
        const unlocked = await unlockUser(me, userKey);
        saveSession(me, userKey, { remember });
        sound.play('hello');
        await enter(unlocked, { greet: true });
        return true;
      } catch (err) {
        if (!(err instanceof WrongPasswordError)) throw err;
        // одинаковая небольшая задержка и для верных, и для неверных попыток
        await sleep(Math.max(0, 450 - (performance.now() - startedAt)));
        sound.play('wrong');
        buzz(60);
        return false;
      }
    },
  });
  show(view.root);
  // на телефоне не открываем клавиатуру сами — пусть сначала увидят страничку
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) view.focus();
}

// ============================================================ главная

async function enter({ vk, signKey }, { greet }) {
  const [keys, verifyKeys] = await Promise.all([deriveAppKeys(vk), loadVerifyKeys()]);
  const session = { me, keys, signKey, verifyKeys };

  const state = {
    session,
    book: null,
    mode: null,          // 'shared' | 'demo' | 'locked' | 'unknown'
    scope: null,
    problem: null,       // null | 'offline' | 'rate' | 'broken'
    busy: false,
    alive: true,
    syncing: null,
    probedAt: 0,         // когда в последний раз искали хранилище (см. mayProbe)
    wasCooling: null,
    lineHoldUntil: 0,
    title: '',
    timers: [],
    cleanup: [],
  };

  const confirm = confirmDialog({ partner });
  const view = mainView({
    me,
    speaker: voice.speaker,
    typewriter: me === 'murk',
    on: {
      give: (delta, button) => onGive(state, view, confirm, delta, button),
      logout: () => logout(state, view),
      toggleSound: () => {
        sound.set(!sound.enabled);
        sound.unlock();
        sound.play('tap');
        return sound.enabled;
      },
    },
  });
  state.view = view;
  view.setSoundIcon(sound.enabled);
  view.setSync('wait');
  view.setCooldown(0, CONFIG.cooldownMs);
  show(view.root);
  appEl.append(confirm.dialog);
  say(state, greet ? voice.say('welcome') : voice.say('idle'), 6000);

  // Часы сверяем с сервером, чтобы 30 минут были честными, даже если на телефоне время сбито.
  await Promise.race([syncClock(new URL('vault.json', SITE_BASE).href), sleep(2500)]);
  if (!state.alive) return;
  await connect(state);
  if (!state.alive) return;

  // --- фоновые дела
  const every = (ms, fn) => state.timers.push(setInterval(fn, ms));
  every(250, () => tickCooldown(state));
  every(30_000, () => view.refreshTimes(now()));
  every(11_000, () => {
    if (!document.hidden && Date.now() > state.lineHoldUntil) say(state, voice.say('idle'));
  });
  every(10 * 60_000, () => syncClock(new URL('vault.json', SITE_BASE).href));
  pollLoop(state);

  const listen = (target, type, fn) => {
    target.addEventListener(type, fn);
    state.cleanup.push(() => target.removeEventListener(type, fn));
  };
  const wake = () => sync(state, { eager: true });
  listen(document, 'visibilitychange', () => {
    if (document.hidden) return;
    announceNews(state); // новости, пришедшие, пока вкладка была свёрнута
    wake();
  });
  listen(window, 'online', wake);
  listen(window, 'focus', wake);
  listen(window, 'storage', (e) => {
    if (e.key === 'gkp.vault' && e.newValue) {
      // в соседней вкладке только что подключили хранилище (страница настройки) — ищем сразу
      Promise.resolve(state.syncing).then(() => {
        state.probedAt = 0;
        wake();
      });
    } else if (e.key?.startsWith('gkp.demo.ledger.')) {
      sync(state); // демо-режим: другая вкладка этого же браузера изменила очки
    }
  });
}

function say(state, text, holdMs = 0) {
  state.view.say(text);
  if (holdMs) state.lineHoldUntil = Date.now() + holdMs;
}

/**
 * Находит хранилище и загружает очки.
 * Если ключ доступа не подошёл, пробуем ещё раз со свежими данными: сначала не веря памяти
 * браузера, потом спрашивая напрямую у GitHub — вдруг хозяин уже подключил хранилище заново.
 */
async function connect(state) {
  let last = null;
  for (const options of [{}, { fresh: true }, { viaApi: true }]) {
    if (options.viaApi && last.source === 'api') break; // у GitHub только что спрашивали
    const opened = await openBook(state.session, options);
    if (!state.alive) return;
    // нашёлся тот же самый ключ, который не подошёл секунду назад, — заново его не пробуем
    const same = last && opened.mode === last.mode && opened.scope === last.scope && opened.tokenBlob === last.tokenBlob;
    last = opened;
    if (same) continue;
    await adopt(state, opened);
    if (!state.alive) return;
    if (state.mode !== 'locked' && state.problem !== 'broken') break;
  }
  state.probedAt = Date.now();
  showStatus(state);
}

/**
 * Пора ли снова искать хранилище? Нужно в двух состояниях: демо-режим (вдруг хранилище уже подключили)
 * и «ключ не подходит» (вдруг его уже заменили). Чтобы не тратить попусту анонимные запросы
 * к GitHub, сам сайт ищет раз в CONFIG.probeMs, а по возвращению котика на вкладку — впятеро чаще.
 */
function mayProbe(state, eager) {
  const wait = eager ? CONFIG.probeMs / 5 : CONFIG.probeMs;
  if (Date.now() - state.probedAt < wait) return false;
  state.probedAt = Date.now();
  return true;
}

/** Принимает результат openBook: запоминает книгу и загружает в неё данные. */
async function adopt(state, opened) {
  if (!state.alive) return;
  state.mode = opened.mode;
  state.scope = opened.scope ?? null;
  state.book = opened.book ?? null;
  state.problem = opened.mode === 'unknown' ? linkProblem(opened.error) : null;
  state.wasCooling = null;
  if (!state.book) return;

  // сначала — то, что помнит это устройство (мгновенно), потом — свежее из сети
  if (await state.book.restoreFromCache()) render(state);
  try {
    await state.book.refresh({ force: true });
  } catch (err) {
    state.problem = linkProblem(err);
  }
  if (!state.alive) return;
  render(state);
  if (!state.problem) announceNews(state);
}

function showStatus(state) {
  const { view, mode, problem } = state;
  const setup = asset('setup/');
  if (mode === 'demo') {
    view.setSync('demo');
    view.setBanner({ icon: '🧪', title: T.demoTitle, text: T.demoText, action: { label: T.demoButton, href: setup } });
  } else if (mode === 'locked' || problem === 'broken') {
    view.setSync('off');
    view.setBanner({ kind: 'bad', icon: '🔑', title: T.brokenTitle, text: T.brokenText, action: { label: T.brokenButton, href: setup } });
  } else if (problem === 'rate') {
    view.setSync('off');
    view.setBanner({ icon: '⏳', title: T.rateTitle, text: T.rateText });
  } else if (problem === 'offline' || mode === 'unknown') {
    view.setSync('off');
    view.setBanner({ icon: '📡', title: T.offlineTitle, text: T.offlineText, action: { label: T.retry, onClick: () => sync(state, { loud: true }) } });
  } else {
    view.setSync('ok');
    view.setBanner(null);
  }
}

function render(state) {
  const { book, view } = state;
  if (!book) return;
  view.setScores({ partnerPoints: book.points(partner), myPoints: book.points(me) });
  view.setHistory(book.history(), now());
  tickCooldown(state);
}

function tickCooldown(state) {
  const { book, view } = state;
  if (!book) return;
  const left = book.cooldownLeft();
  view.setCooldown(left, CONFIG.cooldownMs);
  const cooling = left > 0;
  const title = cooling ? `⏳ ${formatCountdown(left)} · ${baseTitle}` : `⭐ ${baseTitle}`;
  if (title !== state.title) document.title = state.title = title;
  if (state.wasCooling === true && !cooling) {
    // дождались!
    sound.play('ready');
    say(state, voice.say('ready'), 7000);
    notify({ kind: 'ok', icon: '⭐', title: T.readyTitle, text: T.readyText });
    const c = centre(view.el.cooldown);
    burst(fxEl, c.x, c.y, { count: 14, colors: profile.sparkle, power: 0.6 });
  }
  state.wasCooling = cooling;
}

// ---------- синхронизация ----------

/** Обновляет данные из хранилища. Одновременно идёт не больше одного обновления. */
function sync(state, options = {}) {
  if (!state.alive) return Promise.resolve();
  if (!state.syncing) {
    // .finally срабатывает уже после присваивания — даже если обновление закончилось мгновенно
    const run = runSync(state, options).finally(() => {
      if (state.syncing === run) state.syncing = null;
    });
    state.syncing = run;
  }
  return state.syncing;
}

/**
 * @param loud   сообщить о неудаче всплывашкой (когда котик сам нажал «попробовать ещё раз»)
 * @param eager  котик только что вернулся на вкладку — хранилище можно поискать пораньше (см. mayProbe)
 */
async function runSync(state, { loud = false, eager = false } = {}) {
  try {
    if (state.mode === 'locked' || state.problem === 'broken') {
      // ключ доступа не подходит — ждём, пока хранилище подключат заново
      if (mayProbe(state, eager)) await connect(state);
    } else if (!state.book) {
      await connect(state); // в прошлый раз не было связи
    } else if (state.mode === 'demo' && mayProbe(state, eager) && await leaveDemo(state)) {
      // пока мы были в демо-режиме, хозяин подключил настоящее хранилище
    } else {
      const { changed } = await state.book.refresh();
      const recovered = state.problem !== null;
      state.problem = null;
      if (changed) {
        render(state);
        announceNews(state);
      }
      if (recovered) showStatus(state);
    }
  } catch (err) {
    const problem = linkProblem(err);
    if (problem !== state.problem) {
      state.problem = problem;
      showStatus(state);
    }
  }
  if (loud && state.problem) {
    notify({ kind: 'bad', icon: '📡', title: state.problem === 'rate' ? T.errRate : T.errNetwork });
  }
}

/** Демо-режим: проверяем, не появилось ли настоящее хранилище. → true, если переключились на него. */
async function leaveDemo(state) {
  const opened = await openBook(state.session);
  if (opened.mode !== 'shared' && opened.mode !== 'locked') return false; // всё ещё демо (или нет связи)
  await adopt(state, opened);
  showStatus(state);
  return true;
}

async function pollLoop(state) {
  while (state.alive) {
    // когда что-то не так — проверяем реже, чтобы не надоедать серверу
    let pause = CONFIG.pollMs;
    if (state.mode === 'locked' || state.problem === 'broken' || state.mode === 'demo') pause = CONFIG.probeMs / 5;
    else if (state.problem || state.mode === 'unknown') pause = 45_000;
    await sleep(pause);
    if (!state.alive) return;
    if (document.hidden || state.busy) continue;
    await sync(state);
  }
}

// ---------- новости от напарника ----------

/** Показывает, что напарник подарил или забрал, пока мы не смотрели. */
function announceNews(state) {
  const { book, view, scope } = state;
  // пока вкладка свёрнута, молчим — расскажем, когда котик вернётся и сможет это увидеть
  if (!book || !scope || document.hidden) return;
  const ledger = book.ledger(partner);
  const key = `gkp.seen.${scope}.${me}`;
  let seen = null;
  try {
    const raw = localStorage.getItem(key);
    seen = raw === null ? null : Number(raw);
    localStorage.setItem(key, String(ledger.seq));
  } catch { /* без памяти просто не показываем новости */ }
  // первое знакомство с этим устройством — не вываливаем всю историю разом
  if (seen === null || !Number.isFinite(seen) || ledger.seq <= seen) return;

  const fresh = ledger.log.filter((e) => e.s > seen);
  if (!fresh.length) return;
  const plus = fresh.filter((e) => e.d > 0).length;
  const minus = fresh.length - plus;
  const last = fresh[fresh.length - 1];
  const good = plus >= minus;
  const target = centre(view.el.myNum);

  if (fresh.length === 1) {
    notify({
      kind: good ? 'plus' : 'minus',
      icon: { img: asset(STICKERS[good ? 'plus' : 'minus']) },
      title: voice.say(good ? 'gotPlus' : 'gotMinus'),
      text: last.n ? `«${last.n}»` : '',
      ms: 7000,
    });
  } else {
    notify({
      kind: good ? 'plus' : 'minus',
      icon: { img: asset(STICKERS[good ? 'plus' : 'minus']) },
      title: T.away(plus, minus, partner),
      text: last.n ? `последнее: «${last.n}»` : '',
      ms: 8000,
    });
  }
  say(state, voice.say(good ? 'gotPlus' : 'gotMinus'), 9000);
  sound.play(good ? 'plus' : 'minus');
  buzz(good ? [30, 40, 30] : 80);
  if (good) burst(fxEl, target.x, target.y, { colors: profile.sparkle, count: 30 });
  else crumble(fxEl, target.x, target.y, { colors: ['#fbb600', '#ffd43b', '#f08c00'] });
}

// ---------- подарить / забрать ----------

async function onGive(state, view, confirm, delta, button) {
  sound.unlock();
  if (state.busy) return;
  const { book } = state;
  const kind = delta > 0 ? 'plus' : 'minus';

  if (!book || state.mode === 'locked' || state.problem === 'broken') {
    sound.play('nope');
    replay(button, 'is-nope');
    notify({ kind: 'bad', icon: '🔑', title: state.book ? T.brokenTitle : T.offlineTitle });
    return;
  }
  const left = book.cooldownLeft();
  if (left > 0) {
    sound.play('nope');
    buzz(40);
    replay(button, 'is-nope');
    notify({ icon: '💤', title: T.nope(formatWait(left)) });
    return;
  }

  sound.play('tap');
  const answer = await confirm.ask(delta);
  if (!answer || !state.alive) return;

  state.busy = true;
  view.setBusy(true);
  try {
    await book.give(delta, answer.note);
    state.problem = null;
    showStatus(state);
    await celebrate(state, view, kind, button);
  } catch (err) {
    if (err instanceof CooldownError) {
      // пока думали, действие уже совершили с другого устройства
      sound.play('nope');
      notify({ icon: '💤', title: T.otherDevice(formatWait(err.remainingMs)) });
    } else {
      const problem = linkProblem(err);
      state.problem = problem;
      showStatus(state);
      sound.play('nope');
      notify({
        kind: 'bad',
        icon: problem === 'broken' ? '🔑' : '📡',
        title: problem === 'rate' ? T.errRate : problem === 'broken' ? T.brokenTitle : T.errNetwork,
      });
    }
  } finally {
    state.busy = false;
    view.setBusy(false);
    render(state);
  }
}

async function celebrate(state, view, kind, button) {
  const plus = kind === 'plus';
  const stickerEl = $('.sticker-btn__img', button);
  buzz(plus ? [20, 30, 20, 30, 60] : [70, 40, 70]);
  sound.play(plus ? 'plus' : 'minus');
  say(state, voice.say(plus ? 'gavePlus' : 'gaveMinus'), 9000);

  // наклейка летит к аватарке напарника…
  const landed = await fly(fxEl, asset(STICKERS[kind]), stickerEl, view.el.partnerAvatar);
  render(state); // …и в момент приземления меняется счёт
  floatText(fxEl, landed.x, landed.y - 10, plus ? '+1' : '−1');
  if (plus) {
    burst(fxEl, landed.x, landed.y, { colors: [...profile.sparkle, '#c9e5fb', '#ffd43b'], count: 34 });
    replay(view.el.partnerAvatar, 'is-popping');
  } else {
    crumble(fxEl, landed.x, landed.y, { colors: ['#fbb600', '#ffd43b', '#f08c00'], count: 16 });
    replay(view.el.partnerAvatar, 'is-shaking');
  }
  notify({
    kind,
    icon: { img: asset(STICKERS[kind]) },
    title: plus ? `${partner}: +1 good kitty point!` : `${partner}: −1 good kitty point`,
    text: T.confirmText,
  });
}

// ---------- выход ----------

function logout(state, view) {
  state.alive = false;
  state.timers.forEach(clearInterval);
  state.cleanup.forEach((off) => off());
  view.destroy();
  clearSession(me);
  showLogin();
  notify({ icon: '👋', title: T.bye });
}

show(bootView());
start().catch((err) => {
  console.error(err);
  show(h('div', { class: 'boot' },
    h('p', null, T.errGeneric),
    h('button', { class: 'btn', type: 'button', onClick: () => location.reload() }, T.retry)));
});
