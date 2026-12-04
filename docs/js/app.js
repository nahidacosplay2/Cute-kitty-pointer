// Страничка одного котика (murk или rere): вход по паролю, очки, +1 / −1 раз в 30 минут,
// а ещё — кто в сети, свои имя, аватарка и картинки.

import { PicCache } from './album.js';
import {
  MIN_PASSWORD, changePassword, keyStillFits, loginWithKey, loginWithPassword, rememberFreshVault, vaultFreshAt,
} from './auth-flow.js';
import { CONFIG, PROFILES, SITE_BASE, STICKERS, asset } from './config.js';
import { linkProblem, openBook, profileMemory } from './connection.js';
import { appHeroPic, appNotify, appScreen, appState, hasAppBridge } from './bridge.js';
import { now, syncClock } from './core/clock.js';
import { cryptoAvailable } from './core/crypto.js';
import { ApiError, readVault } from './core/github.js';
import { WrongPasswordError, deriveAppKeys, loadVerifyKeys } from './core/keys.js';
import { CooldownError, USERS } from './core/ledger.js';
import { FAV_LIMIT, LINE_LIMIT, MIN_PICS_TO_DROP, PIC_LIMIT } from './core/profile.js';
import { candidatesFor, nextTurn, pickHero, slotOf } from './heroes.js';
import {
  BadLineError, MAX_PIC_BYTES, People, PicTooBigError, TooFewPicsError, TooManyDroppedError, TooManyFavsError,
  TooManyLinesError, TooManyPicsError,
} from './people.js';
import { Presence } from './presence.js';
import { clearSession, isRemembered, loadSession, saveSession } from './session.js';
import { T, builtinLines, formatCountdown, formatWait, rankOf, voice as makeVoice } from './text.js';
import { $, clear, h, replay } from './ui/dom.js';
import { ambient, burst, buzz, centre, clickSparkles, crumble, floatText, fly, sound } from './ui/fx.js';
import { gallerySheet } from './ui/gallery.js';
import { linesSheet } from './ui/lines.js';
import { settingsSheet } from './ui/settings.js';
import { toast } from './ui/toast.js';
import { bootView, confirmDialog, loginView, mainView, nameOf, setFace, setNames } from './ui/views.js';

// метка для приложения: скрипты странички действительно запустились (см. проверку моста)
globalThis.KITTY_PAGE = document.body.dataset.user;

const me = document.body.dataset.user;
const profile = PROFILES[me];
const partner = profile.to;
// имена берём каждый раз свежие: их можно поменять в настройках
// speechLines — свои и подаренные напарником реплики (из зашифрованных профилей), подставляются в голос
let speechLines = null;
const voice = makeVoice(me, () => ({ me: nameOf(me), partner: nameOf(partner) }), () => speechLines);

/**
 * Реплика для тоста и уведомления приложения. В облачке герой может и промолчать (если котик
 * спрятал все фразы этого случая), а вот уведомление без подписи оставлять нельзя.
 */
const shout = (kind) => voice.say(kind) || T.voiceFallback[kind] || T.brand;

/** Обрезает длинную цитату, чтобы она влезла в тост. */
const shorten = (text, max = 70) => {
  const chars = Array.from(String(text ?? ''));
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

/** Напарника не было дольше этого — говорим, что скучаем (один раз за сессию). */
const MISS_MS = 12 * 60 * 60_000;

const appEl = $('#app');
const toastsEl = $('#toasts');
const fxEl = $('#fx');
const notify = (spec) => toast(toastsEl, spec);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const baseTitle = document.title;
const pageTitle = () => `${nameOf(me)} · ${T.brand}`;
const builtinHeroes = profile.heroes.map((pic) => ({ ...pic, src: asset(pic.src) }));
// Своя картинка не скачалась: пробуем до PIC_TRIES раз, с растущей паузой. Проверяет это таймер,
// который тикает раз в 20 секунд, так что попытки выходят примерно на 20-й и 60-й секунде.
const PIC_TRIES = 3;
const PIC_RETRY_MS = 15_000;
// Сколько держать реплику, сказанную «нарочно» (тап по облачку, подарок, фраза из листа):
// дольше фонового таймера (11 с), чтобы он не перебивал её через пару секунд.
const LINE_HOLD_MS = 9_000;

sound.wave = profile.wave;
ambient($('#ambient'), me === 'murk'
  ? { count: 46, colors: profile.sparkle, shapes: ['star4', 'dot', 'dot'], size: [3, 13] }
  // у Ибуки в фоне плывут не только звёздочки, но и сердечки с лапками
  : { count: 30, colors: ['#ffffff', '#ffc21a', '#ff9d0a', '#ff7b6b', '#ff8fb1'], shapes: ['heart', 'star5', 'paw', 'star4'], size: [8, 20], anim: 'drift' });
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
      return await enter({ ...(await loginWithKey(me, saved)), userKey: saved }, { greet: false });
    } catch (err) {
      if (!(err instanceof WrongPasswordError)) throw err;
      clearSession(me); // пароль с тех пор сменили — попросим ввести заново
    }
  }
  showLogin();
}

function showLogin() {
  document.title = baseTitle;
  // виджет на домашнем экране: пароль ещё не введён — пусть скажет «войди в приложение»,
  // а не глухое «открой приложение» (котик-то его уже открыл)
  appScreen('login', me);
  const view = loginView({
    me,
    onSubmit: async (password, remember) => {
      sound.unlock();
      const startedAt = performance.now();
      try {
        const unlocked = await loginWithPassword(me, password);
        saveSession(me, unlocked.userKey, { remember });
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

async function enter({ vk, signKey, userKey }, { greet }) {
  appScreen('app', me);
  const [keys, verifyKeys] = await Promise.all([deriveAppKeys(vk), loadVerifyKeys()]);
  const session = { me, keys, signKey, verifyKeys };

  const state = {
    session,
    userKey,             // личный ключ: по нему замечаем, что пароль сменили на другом устройстве
    book: null,
    mode: null,          // 'shared' | 'demo' | 'locked' | 'unknown'
    scope: null,
    link: null,          // { api, repo, issue } — общее хранилище (для смены пароля и сверки)
    problem: null,       // null | 'offline' | 'rate' | 'broken'
    busy: false,
    alive: true,
    syncing: null,
    probedAt: 0,         // когда в последний раз искали хранилище (см. mayProbe)
    vaultCheckedAt: 0,   // когда в последний раз сверялись с записью-хранилищем (см. checkVault)
    wasCooling: null,
    lineHoldUntil: 0,
    title: '',
    timers: [],
    cleanup: [],
    people: null,        // профили обоих котиков
    presence: null,      // кто в сети
    pics: new PicCache(),
    faceKeys: { murk: null, rere: null }, // какая аватарка сейчас показана у каждого
    faceFails: new Map(), // отпечаток аватарки → { count, retryAt }: сколько раз не скачалась и когда пробовать снова
    partnerState: null,  // 'online' | 'offline' | 'unknown' — чтобы заметить, как напарник пришёл
    heroTurn: Math.floor(Date.now() / CONFIG.heroMs), // какая по счёту картинка из ротации показана
    heroAt: Date.now(),  // когда картинку сменили в последний раз: отсюда считаем CONFIG.heroMs
    heroSrc: '',         // какая картинка сейчас на экране — чтобы не «сменить» её на ту же самую
    heroSlot: null,      // время суток показанной картинки: сменился час — картинка тоже сменилась
    heroPinned: null,    // картинка, выбранная в галерее «показать сейчас»
    heroPics: builtinHeroes,
    heroFavs: [],            // избранное котика: такие картинки крутятся в окошке чаще
    heroEntries: new Map(), // свои картинки для диалога: отпечаток → { src, … }
    heroBad: new Map(),     // адрес картинки, которая не загрузилась → когда это случилось
    heroShown: false,
    lines: null,         // лист «Реплики»
    fresh: { pics: 0, lines: 0 }, // сколько подарков ещё не посмотрели (огоньки на кнопках)
    rankLevel: null,     // прежнее звание — чтобы радоваться только новой ступеньке
    missSaid: false,     // уже сказали «я скучаю»?
  };

  const confirm = confirmDialog({ partner });
  const settings = settingsSheet({ me, on: settingsHandlers(state), picBytes: MAX_PIC_BYTES - 4000, minPassword: MIN_PASSWORD });
  const gallery = gallerySheet({ on: galleryHandlers(state), picBytes: MAX_PIC_BYTES - 4000 });
  const lines = linesSheet({ on: linesHandlers(state) });
  const view = mainView({
    me,
    speaker: voice.speaker,
    typewriter: me === 'murk',
    on: {
      give: (delta, button) => onGive(state, view, confirm, delta, button),
      logout: () => logout(state),
      settings: () => {
        sound.play('tap');
        syncSettings(state);
        settings.open();
      },
      nextHero: () => {
        state.heroPinned = null; // листаем дальше — выбор из галереи отцеплен
        advanceHero(state);
        updateHero(state);
        syncGallery(state);
        sound.play('tap');
        buzz(10); // совсем короткий отклик: видно и пальцем, что картинка сменилась
      },
      heroError: (pic) => onHeroError(state, pic),
      gallery: () => {
        sound.play('tap');
        state.fresh.pics = 0; // посмотрели — огонёк гаснет
        view.setFresh(state.fresh);
        pushAppState(state);
        syncGallery(state);
        gallery.open();
      },
      // тап по облачку с репликой — герой говорит что-нибудь другое
      nextLine: () => {
        sound.play('tap');
        buzz(10);
        // явный тап важнее «удержания»: новую реплику показываем сразу и держим её, иначе
        // фоновый таймер (раз в 11 с) перебивал её почти мгновенно — выглядело как две смены подряд
        say(state, voice.chat(slotOf()) || T.lineAllMuted, LINE_HOLD_MS);
        sparkleAt(view.el.bubble, { count: 10, power: 0.4 });
      },
      lines: () => {
        sound.play('tap');
        state.fresh.lines = 0;
        view.setFresh(state.fresh);
        pushAppState(state);
        lines.update(linesModel(state)); // собираем свежий список перед открытием
        lines.open();
      },
      toggleSound: () => {
        sound.set(!sound.enabled);
        sound.unlock();
        sound.play('tap');
        return sound.enabled;
      },
    },
  });
  state.view = view;
  state.settings = settings;
  state.gallery = gallery;
  state.lines = lines;
  view.setSoundIcon(sound.enabled);
  view.setSync('wait');
  view.setCooldown(0, CONFIG.cooldownMs);
  updateHero(state);
  show(view.root);
  appEl.append(confirm.dialog, settings.dialog, gallery.dialog, lines.dialog);
  // после входа — приветствие, а если котика узнали сами — реплика про нынешнее время суток
  say(state, voice.say(greet ? 'welcome' : slotOf()), 6000);
  // милое уведомление при открытии приложения — не чаще раза в день
  if (hasAppBridge()) {
    const dayKey = `gkp.hello.${me}.${new Date().toDateString()}`;
    try {
      if (!localStorage.getItem(dayKey)) {
        localStorage.setItem(dayKey, '1');
        appNotify('hello', shout(greet ? 'welcome' : slotOf()), T.appHelloText);
      }
    } catch { /* без памяти просто не здороваемся */ }
  }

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
    // Герой ещё договаривает прошлую реплику по букве — не перебиваем: иначе фраза обрывалась
    // на полуслове (у Арис печать идёт по буквам, и длинная реплика печатается больше секунды).
    if (document.hidden || Date.now() <= state.lineHoldUntil) return;
    if (state.view?.isSpeaking?.()) return;
    say(state, voice.chat(slotOf()));
  });
  every(20_000, () => {
    // Отсчёт идёт от последней смены — в том числе ручной. Раньше номер «смены» брался из
    // настенных часов, поэтому после своего тапа картинка могла смениться снова через пару
    // секунд (на границе десятиминутки) — выглядело как две смены подряд.
    if (Date.now() - state.heroAt >= CONFIG.heroMs) advanceHero(state);
    updateHero(state);
    applyFaces(state);    // вдруг аватарка в прошлый раз не скачалась
    applyPresence(state); // отметка напарника могла «протухнуть»
  });
  every(10 * 60_000, () => syncClock(new URL('vault.json', SITE_BASE).href));
  every(CONFIG.pulseMs, () => {
    if (!document.hidden) pulse(state, true);
  });
  // виджет на домашнем экране не должен тухнуть: шлём снимок раз в минуту, даже если
  // событий не было, и сразу при возврате в приложение (см. также focus/visibilitychange ниже)
  every(60_000, () => pushAppState(state));
  pollLoop(state);

  const listen = (target, type, fn) => {
    target.addEventListener(type, fn);
    state.cleanup.push(() => target.removeEventListener(type, fn));
  };
  const wake = () => sync(state, { eager: true });
  listen(document, 'visibilitychange', () => {
    // свернули страничку — говорим «я ушёл», вернулись — «я тут»
    pulse(state, !document.hidden, { keepalive: document.hidden });
    if (document.hidden) return;
    announceNews(state); // новости, пришедшие, пока вкладка была свёрнута
    pushAppState(state); // вернулись в приложение — виджет освежился сразу
    wake();
  });
  listen(window, 'focus', () => pushAppState(state));
  listen(window, 'pagehide', () => pulse(state, false, { keepalive: true }));
  listen(window, 'online', () => {
    state.heroBad.clear(); // связь вернулась: картинки, которые не загрузились, пробуем снова
    wake();
  });
  listen(window, 'focus', wake);
  listen(window, 'storage', (e) => {
    if (e.key === 'gkp.vault' && e.newValue) {
      // в соседней вкладке только что подключили хранилище (страница настройки) — ищем сразу
      Promise.resolve(state.syncing).then(() => {
        state.probedAt = 0;
        wake();
      });
    } else if (e.key?.startsWith('gkp.demo.')) {
      sync(state); // демо-режим: другая вкладка этого же браузера что-то изменила
    }
  });
}

/**
 * Искорки над облачком — теми фигурками и цветами, которые любит этот котик
 * (у Ибуки сердечки и лапки, у Арис пиксельные звёздочки).
 */
function sparkleAt(el, { count = 10, power = 0.4, rise = 0.2 } = {}) {
  if (!el || document.hidden) return;
  const at = centre(el);
  burst(fxEl, at.x, at.y - at.h * rise, {
    count, colors: profile.fxColors ?? profile.sparkle, shapes: profile.fxShapes ?? ['star5', 'star4', 'dot'], power,
  });
}

/**
 * Окошко радуется: герой подпрыгивает, из облачка летят сердечки, телефон коротко вибрирует.
 * Так подарок, приход напарника и новое звание видны сразу, а не только в уведомлении.
 */
function cheer(state, { count = 14, power = 0.55, pattern = [12, 34, 12] } = {}) {
  const view = state.view;
  if (!view || !state.alive || document.hidden) return;
  view.react('happy');
  sparkleAt(view.el.bubble, { count, power });
  if (pattern) buzz(pattern);
}

/** Сколько не трогать картинку, которая не загрузилась: вдруг это был один моргнувший запрос. */
const BAD_PIC_MS = 60_000;

/** Адреса картинок, которые сейчас не стоит показывать (старые неудачи сами забываются). */
function badPics(state) {
  const at = Date.now();
  for (const [src, when] of state.heroBad) if (at - when > BAD_PIC_MS) state.heroBad.delete(src);
  return new Set(state.heroBad.keys());
}

/**
 * Картинка не загрузилась (сеть моргнула, а свои байты расшифровались в ссылку, которая ожила).
 * Раньше окошко оставалось пустым: слой прозрачный, а адрес уже записан как «показанный»,
 * поэтому дальше ничего не менялось. Теперь убираем эту картинку и показываем следующую.
 */
function onHeroError(state, pic) {
  if (!state.alive || !pic?.src) return;
  state.heroBad.set(pic.src, Date.now());
  state.heroSrc = ''; // разрешаем показать другую картинку
  state.heroPics = state.heroPics.filter((p) => p !== pic);
  state.heroPinned = null;
  if (pic.pic) {
    // своя картинка: попробуем скачать её заново попозже, а после нескольких неудач махнём лапкой
    pic.src = null;
    pic.fails = (pic.fails ?? 0) + 1;
    if (pic.fails >= PIC_TRIES) pic.broken = true;
    else pic.retryAt = Date.now() + PIC_RETRY_MS * pic.fails;
  }
  advanceHero(state);
  updateHero(state);
}

function say(state, text, holdMs = 0) {
  if (!text) return; // котик спрятал все реплики этого события — молчим
  // holdMs > 0 значит реплику позвали нарочно (тап, подарок, «сказать сейчас») — на такую
  // герой откликается сильнее, чем на фоновую болтовню раз в 11 секунд
  state.view.say(text, holdMs > 0);
  if (holdMs) state.lineHoldUntil = Date.now() + holdMs;
}

// ---------- картинка в окошке с репликами ----------

/**
 * Листает картинку в окошке дальше и сбрасывает отсчёт авто-смены.
 * Если по ротации выпала та же картинка, что уже на экране (например, она в избранном и лежит
 * в «мешке» несколько раз), листаем дальше — иначе тап выглядит мёртвым, а смена не видна.
 */
function advanceHero(state) {
  // если котик спрятал все картинки, листаем встроенные — тап не должен выглядеть мёртвым
  const pics = state.heroPics.length ? state.heroPics : builtinHeroes;
  state.heroTurn = nextTurn(pics, slotOf(), state.heroTurn, state.heroFavs, state.heroSrc).turn;
  state.heroAt = Date.now();
}

/** Зависит от времени суток и сменяется раз в CONFIG.heroMs (или когда котик нажал на неё). */
function updateHero(state) {
  const slot = slotOf();
  // сменился час — картинка всё равно станет другой, поэтому отсчёт десятиминутки начинаем заново
  if (state.heroSlot && state.heroSlot !== slot) state.heroAt = Date.now();
  state.heroSlot = slot;
  // картинка, выбранная в галерее, держится в окошке, пока котик сам не пролистает дальше
  const pick = (state.heroPinned && state.heroPics.find((p) => p.id === state.heroPinned))
    || pickHero(state.heroPics, slot, state.heroTurn, state.heroFavs)
    // спрятаны все картинки до единой: крутим встроенные, чтобы окошко не застывало и не пустовало
    || pickHero(builtinHeroes.filter((b) => !badPics(state).has(b.src)), slot, state.heroTurn, []);
  if (!pick) return;
  if (pick.src) {
    // настоящая смена картинки — отсчёт до следующей идёт от этого момента
    if (pick.src !== state.heroSrc) state.heroAt = Date.now();
    state.heroSrc = pick.src;
    state.heroShown = true;
    state.view.setHero(pick);
    pushHeroPic(state, pick.src); // виджет на домашнем экране показывает ту же картинку
    return;
  }
  // Своя картинка ещё не скачана и не расшифрована: начинаем, а пока показываем что-нибудь готовое.
  if (!pick.loading && state.people && Date.now() >= (pick.retryAt ?? 0)) {
    pick.loading = state.people.url(pick.pic)
      .then((url) => { pick.src = url; }, () => {
        // не скачалась: связь могла моргнуть — попробуем ещё пару раз попозже, потом махнём лапкой
        pick.fails = (pick.fails ?? 0) + 1;
        if (pick.fails >= PIC_TRIES) pick.broken = true;
        else pick.retryAt = Date.now() + PIC_RETRY_MS * pick.fails;
      })
      .finally(() => {
        pick.loading = null;
        if (!state.alive) return;
        if (pick.broken) state.heroPics = state.heroPics.filter((p) => p !== pick);
        updateHero(state);
      });
  }
  if (!state.heroShown) {
    const ready = candidatesFor(builtinHeroes, slot)[0];
    state.heroShown = true;
    if (ready?.src) {
      state.heroSrc = ready.src;
      state.heroAt = Date.now();
    }
    state.view.setHero(ready);
    if (ready?.src) pushHeroPic(state, ready.src);
  }
}

/** Собирает список картинок: свои (из профиля) и встроенные. */
function refreshHeroPics(state) {
  const people = state.people;
  const mine = people?.profile(me);
  const muted = new Set(mine?.muted ?? []);
  const custom = [];
  // свои картинки и подарки от напарника — все зашифрованы в альбоме и расшифровываются на лету
  for (const pic of [...(mine?.pics ?? []), ...(people?.giftsForMe() ?? [])]) {
    let entry = state.heroEntries.get(pic.sha);
    if (!entry) {
      entry = { pic, id: pic.id, src: null, width: pic.w, height: pic.h };
      state.heroEntries.set(pic.sha, entry);
    }
    entry.id = pic.id;
    entry.when = pic.when;
    entry.focus = pic.focus;
    if (!entry.broken && !muted.has(pic.id)) custom.push(entry);
  }
  // встроенные картинки можно выключить совсем (галочка в настройках), спрятать по одной
  // (глазик в галерее) или удалить из галереи совсем (корзинка); если своих нет вовсе —
  // встроенные остаются, чтобы окошко не пустовало
  const dropped = new Set(mine?.dropped ?? []);
  const wantBuiltins = mine?.builtins !== false;
  const builtins = (wantBuiltins || !custom.length ? builtinHeroes : [])
    .filter((b) => !muted.has(b.id) && !dropped.has(b.id));
  state.heroPics = [...custom, ...builtins];
  state.heroFavs = mine?.fav ?? [];
  if (state.heroPinned && !state.heroPics.some((p) => p.id === state.heroPinned)) state.heroPinned = null;
  updateHero(state);
}

// ---------- хранилище ----------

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
  dropPeople(state);
  state.mode = opened.mode;
  state.scope = opened.scope ?? null;
  state.book = opened.book ?? null;
  state.link = opened.link ?? null;
  state.problem = opened.mode === 'unknown' ? linkProblem(opened.error) : null;
  state.wasCooling = null;
  if (!state.book) return;

  // Вместе с очками хранилище приносит профили и отметки «я в сети» — раздаём их тем, кто ими занимается.
  const { keys, signKey, verifyKeys } = state.session;
  const people = new People({
    me, signKey, verifyKeys, dataKey: keys.dataKey,
    store: opened.store,
    album: opened.album,
    pics: state.pics,
    memory: profileMemory(opened.scope),
    pauseMs: opened.mode === 'shared' ? 450 : 0, // GitHub просит не писать слишком часто
    onChange: () => applyPeople(state),
  });
  const presence = new Presence({
    me, partner, dataKey: keys.dataKey,
    store: opened.store,
    now,
    ttlMs: CONFIG.pulseMs * 2 + 20_000,
    onChange: () => applyPresence(state),
    onGone: () => {
      if (!document.hidden) pulse(state, true);
    },
  });
  opened.store.onSnapshot = (snapshot) => {
    people.ingest(snapshot);
    presence.ingest(snapshot);
  };
  state.people = people;
  state.presence = presence;
  await people.restoreFromMemory();

  // сначала — то, что помнит это устройство (мгновенно), потом — свежее из сети
  if (await state.book.restoreFromCache()) render(state);
  try {
    await state.book.refresh({ force: true });
  } catch (err) {
    state.problem = linkProblem(err);
  }
  if (!state.alive) return;
  render(state);
  syncSettings(state);
  if (state.problem) return;
  // Сохранённый вход мог устареть, пока это устройство было выключено, — проверяем сразу.
  await checkVault(state, true);
  if (!state.alive) return;
  announceNews(state);
  announceGifts(state);
  if (!document.hidden) pulse(state, true);
}

/** Хранилище сменилось или котик вышел — прежние профили и аватарки больше не нужны. */
function dropPeople(state) {
  state.people?.dispose();
  state.people = null;
  state.presence = null;
  state.partnerState = null;
  state.heroEntries.clear();
  state.heroPics = builtinHeroes;
  state.faceFails.clear();
  state.faceKeys = { murk: null, rere: null };
  for (const user of USERS) setFace(user, null);
  if (setNames({})) state.view.namesChanged();
  state.view.setPresence(null, now());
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
  const mine = book.points(me);
  view.setScores({ partnerPoints: book.points(partner), myPoints: mine });
  const memo = book.history().length;
  view.setHistory(book.history(), now());
  // юбилей совместных воспоминаний — отдельное милое уведомление
  const mile = Math.floor(memo / 10);
  if (state.mileSeen == null) state.mileSeen = mile;
  else if (mile > state.mileSeen) {
    state.mileSeen = mile;
    appNotify('star', T.mileNews(mile * 10), T.mileText);
  }
  celebrateRank(state, rankOf(mine));
  tickCooldown(state);
  pushAppState(state);
}

/** Звание выросло — герой радуется вслух, а приложение показывает уведомление. */
function celebrateRank(state, rank) {
  const before = state.rankLevel;
  state.rankLevel = rank.level;
  if (before === null || rank.level <= before) return; // первый рендер или ступенька та же
  const line = voice.say('rankUp');
  say(state, line, LINE_HOLD_MS);
  sound.play('hello');
  notify({ kind: 'plus', icon: rank.emoji, title: T.rankNews(rank.title), text: line || undefined, ms: 8000 });
  appNotify('ready', line || T.rankNews(rank.title), T.rankNews(rank.title));
  cheer(state, { count: 18, power: 0.65 }); // новое звание — самая большая радость
}

/**
 * Снимок для виджета на домашнем экране (только внутри приложения для Android):
 * очки обоих котиков, статус напарника и когда закончится заряд звёздочки.
 * Таймер виджет докручивает сам, поэтому часто слать снимок не нужно.
 */
/**
 * Кладём картинку героя в виджет: обрезаем до квадрата 224px, пакуем в JPEG и шлём
 * приложению через мост. Одна и та же картинка повторно не шлётся.
 */
const HERO_PIC_PX = 224;
function pushHeroPic(state, src) {
  if (!src || !hasAppBridge()) return;
  if (state.picSentSrc === src) return;
  state.picSentSrc = src;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = HERO_PIC_PX;
      c.height = HERO_PIC_PX;
      const g = c.getContext('2d');
      g.fillStyle = '#FFF6EC'; // подложка: у JPEG нет прозрачности
      g.fillRect(0, 0, c.width, c.height);
      const k = Math.max(c.width / img.naturalWidth, c.height / img.naturalHeight);
      const w = img.naturalWidth * k;
      const h = img.naturalHeight * k;
      g.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h);
      const data = c.toDataURL('image/jpeg', 0.82);
      appHeroPic(data.slice(data.indexOf(',') + 1));
    } catch {
      // домен картинки не дал CORS — холст «испорчен», виджет останется без фото
      state.picSentSrc = null;
    }
  };
  img.onerror = () => { state.picSentSrc = null; };
  img.src = src;
}

function pushAppState(state) {
  if (!state.book || !hasAppBridge()) return;
  try {
    pushSnapshot(state);
  } catch {
    // любая причуда внутри снимка не должна оставлять виджет без данных:
    // шлём урезанный снимок — очки и имена важнее остального
    try {
      appState({
        v: 1,
        my: state.book.points(me),
        their: state.book.points(partner),
        myName: nameOf(me),
        theirName: nameOf(partner),
        online: false,
        seenAt: 0,
        coolEnd: 0,
        fresh: (state.fresh?.pics ?? 0) + (state.fresh?.lines ?? 0),
        kitty: me,
        mode: state.mode,
        at: Date.now(),
      });
    } catch { /* совсем беда — молча пропускаем */ }
  }
}

function pushSnapshot(state) {
  const info = state.presence?.status() ?? { state: 'unknown', at: 0 };
  const left = state.book.cooldownLeft();
  appState({
    v: 1,
    my: state.book.points(me),
    their: state.book.points(partner),
    myName: nameOf(me),
    theirName: nameOf(partner),
    online: info.state === 'online',
    seenAt: info.state === 'unknown' ? 0 : (info.at ?? 0),
    coolEnd: left > 0 ? Date.now() + left : 0,
    // сколько подарков ещё не посмотрели: виджет покажет огонёк «там новое»
    fresh: (state.fresh?.pics ?? 0) + (state.fresh?.lines ?? 0),
    kitty: me,        // чья это страничка: виджет одевается под профиль (murk — ночь, rere — пастель)
    mode: state.mode,
    at: Date.now(),
  });
}

function tickCooldown(state) {
  const { book, view } = state;
  if (!book) return;
  const left = book.cooldownLeft();
  view.setCooldown(left, CONFIG.cooldownMs);
  const cooling = left > 0;
  const title = cooling ? `⏳ ${formatCountdown(left)} · ${pageTitle()}` : `⭐ ${pageTitle()}`;
  if (title !== state.title) document.title = state.title = title;
  if (state.wasCooling === true && !cooling) {
    // дождались!
    sound.play('ready');
    say(state, voice.say('ready'), 7000);
    notify({ kind: 'ok', icon: '⭐', title: T.readyTitle, text: T.readyText });
    appNotify('ready', shout('ready'), T.appReadyText);
    const c = centre(view.el.cooldown);
    burst(fxEl, c.x, c.y, { count: 14, colors: profile.sparkle, power: 0.6 });
  }
  if (state.wasCooling !== cooling) pushAppState(state); // виджет: таймер появился или кончился
  state.wasCooling = cooling;
}

// ---------- имена, аватарки, «в сети» ----------

/** Чей-то профиль изменился: обновляем имена, аватарки и картинки для диалога. */
function applyPeople(state) {
  const { people, view } = state;
  if (!people || !state.alive) return;
  if (setNames(people.names())) {
    view.namesChanged();
    tickCooldown(state); // в заголовке вкладки тоже есть имя
  }
  applyFaces(state);
  refreshHeroPics(state);
  // свои и подаренные фразы сразу становятся частью голоса героя
  const mine = people.profile(me);
  speechLines = { lines: mine.lines ?? [], gifts: people.giftLinesForMe(), muted: mine.muted ?? [] };
  syncSettings(state);
  syncGallery(state);
  syncLines(state);
  announceGifts(state);
  announceLines(state);
  pushAppState(state); // имена могли поменяться — виджет их показывает
}

/** Аватарки обоих котиков: свои из профиля (их нужно скачать и расшифровать) или обычные. */
function applyFaces(state) {
  const { people } = state;
  if (!people || !state.alive) return;
  for (const user of USERS) {
    const pic = people.profile(user).avatar;
    const key = pic?.sha ?? null;
    if (state.faceKeys[user] === key) continue;
    if (!pic) {
      state.faceKeys[user] = null;
      setFace(user, null);
      continue;
    }
    const failed = state.faceFails.get(key);
    if (failed && (failed.count >= PIC_TRIES || Date.now() < failed.retryAt)) continue;
    state.faceKeys[user] = key;
    people.url(pic).then(
      (url) => { if (state.people === people && state.faceKeys[user] === key) setFace(user, url); },
      () => {
        // Не скачалась — пока остаётся прежняя аватарка. Связь могла моргнуть, поэтому чуть позже
        // попробуем ещё (см. таймер в enter), но не до бесконечности: кусочки могли и удалить.
        if (state.people !== people) return;
        const count = (state.faceFails.get(key)?.count ?? 0) + 1;
        state.faceFails.set(key, { count, retryAt: Date.now() + PIC_RETRY_MS * count });
        if (state.faceKeys[user] === key) state.faceKeys[user] = undefined;
      },
    );
  }
}

/** Напарник в сети? Показываем это и радуемся, когда он появляется. */
function applyPresence(state) {
  const { presence, view } = state;
  if (!presence || !state.alive) return;
  const info = presence.status();
  view.setPresence(info, now());
  const before = state.partnerState;
  state.partnerState = info.state;
  // «пришёл» — это когда мы уже видели его не в сети, а теперь он тут (а не просто открыли страничку)
  if (info.state === 'online' && before === 'offline') {
    if (!document.hidden) {
      notify({ kind: 'ok', icon: '💚', title: shout('online') });
      sound.play('hello');
      cheer(state, { count: 10, power: 0.45, pattern: [10] }); // напарник пришёл — герой подпрыгивает
    }
    // уведомление приложения долетит, даже если окно свёрнуто
    appNotify('online', shout('online'), T.appOnlineText);
  }
  // напарника давно не было — скажем, что скучаем (один раз, пока страничка открыта)
  const awayFor = info.state === 'online' || !info.at ? 0 : now() - info.at;
  if (!state.missSaid && awayFor > MISS_MS) {
    state.missSaid = true;
    const missLine = voice.say('miss');
    say(state, missLine, LINE_HOLD_MS);
    appNotify('miss', T.missNews(nameOf(partner)), T.missText);
  }
  pushAppState(state);
}

/** Моя отметка «я в сети» (on = false — «я ушёл»). */
function pulse(state, on, options) {
  if (!state.alive || !state.presence || state.problem) return;
  if (state.mode !== 'shared' && state.mode !== 'demo') return;
  state.presence.beat(on, options);
}

/**
 * Сверяемся с записью-хранилищем: не сменили ли мой пароль на другом устройстве. Если сменили —
 * сохранённый здесь вход больше не годится, просим войти заново. Проверяем сразу после подключения
 * и потом раз в CONFIG.probeMs (а когда котик возвращается на вкладку — впятеро чаще).
 */
async function checkVault(state, eager) {
  const { link } = state;
  if (!link || state.mode !== 'shared' || state.problem) return;
  const wait = eager ? CONFIG.probeMs / 5 : CONFIG.probeMs;
  if (Date.now() - Math.max(state.vaultCheckedAt, vaultFreshAt()) < wait) return;
  state.vaultCheckedAt = Date.now();
  try {
    rememberFreshVault(await readVault(link.api, link.repo, link.issue));
    if (state.alive && !(await keyStillFits(me, state.userKey))) logout(state, { toastText: T.passChangedElsewhere, icon: '🔑' });
  } catch { /* нет связи или запись недоступна — этим занимается обычная синхронизация */ }
}

// ---------- настройки ----------

function syncSettings(state) {
  const { people } = state;
  const mine = people?.profile(me);
  state.settings.update({
    mode: state.mode,
    nick: profile.nick,
    name: mine?.name ?? '',
    hasAvatar: Boolean(mine?.avatar),
    builtins: mine?.builtins !== false,
    canAddPic: people?.canAddPic() ?? false,
    pics: (mine?.pics ?? []).map((pic) => ({ id: pic.id, when: pic.when, load: () => people.url(pic) })),
  });
}

/** Почему не получилось сохранить: про картинку, лимит или связь. */
function explainError(err) {
  if (err instanceof PicTooBigError) return T.imgHuge;
  if (err instanceof TooManyPicsError) return T.setPicsLimit(PIC_LIMIT);
  if (err instanceof TooManyLinesError) return T.linesLimit(LINE_LIMIT);
  if (err instanceof TooManyFavsError) return T.galFavLimit(FAV_LIMIT);
  if (err instanceof TooFewPicsError) return T.galDropLimit(MIN_PICS_TO_DROP);
  if (err instanceof TooManyDroppedError) return T.galDropCap;
  if (err instanceof BadLineError) return T.linesEmptyText;
  if (!(err instanceof ApiError)) return T.errGeneric; // дело не в связи — не будем на неё наговаривать
  const kind = linkProblem(err);
  return kind === 'rate' ? T.errRate : kind === 'broken' ? T.brokenTitle : T.errNetwork;
}

function settingsHandlers(state) {
  const problem = (text) => {
    sound.play('nope');
    notify({ kind: 'bad', icon: '🙀', title: text });
  };
  const explain = explainError;
  /** Выполняет изменение профиля и рассказывает, чем кончилось. → получилось ли */
  const change = async (action, done) => {
    if (!state.people) {
      problem(T.setOffline);
      return false;
    }
    try {
      await action(state.people);
    } catch (err) {
      problem(explain(err));
      return false;
    }
    if (done) {
      sound.play('ready');
      notify({ kind: 'ok', icon: '✨', title: typeof done === 'function' ? done() : done });
    }
    return true;
  };

  return {
    problem,
    name: (text) => change((people) => people.setName(text), () => T.setNameSaved(nameOf(me))),
    avatar: (image, size) => change((people) => people.setAvatar(image, size), T.setAvatarSaved),
    avatarReset: () => change((people) => people.clearAvatar(), T.setAvatarResetDone),
    picAdd: (image, meta) => change((people) => people.addPic(image, meta), T.setPicsAdded),
    picRemove: (id) => change((people) => people.removePic(id), T.setPicsRemoved),
    picWhen: (id, when) => change((people) => people.setPicWhen(id, when)),
    builtins: (flag) => change((people) => people.setBuiltins(flag)),

    /** → 'ok' | 'wrong' (нынешнее слово не подошло) | 'fail' */
    async password({ current, next }) {
      if (state.mode !== 'shared' || !state.link || state.problem) {
        problem(state.mode === 'demo' ? T.setPassDemo : T.setOffline);
        return 'fail';
      }
      try {
        const { userKey } = await changePassword({ user: me, current, next, link: state.link });
        state.userKey = userKey;
        state.vaultCheckedAt = Date.now();
        saveSession(me, userKey, { remember: isRemembered(me) });
        sound.play('ready');
        notify({ kind: 'ok', icon: '🔑', title: T.setPassDone, ms: 9000 });
        return 'ok';
      } catch (err) {
        if (err instanceof WrongPasswordError) return 'wrong';
        problem(explain(err));
        return 'fail';
      }
    },
  };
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
      await checkVault(state, eager);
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

// ---------- галерея ----------

/** Что показать в галерее: свои, встроенные, подарки мне и мои отправленные. */
function galleryModel(state) {
  const { people } = state;
  const partnerName = nameOf(partner);
  if (!people) {
    return {
      items: [], pinned: state.heroPinned, canSend: false, canAdd: false, canDrop: false, dropped: 0,
      partner: partnerName, mode: state.mode,
    };
  }
  const mine = people.profile(me);
  const muted = mine.muted ?? [];
  const fav = new Set(mine.fav ?? []);
  const dropped = new Set(mine.dropped ?? []);
  const of = (pic, kind) => ({
    id: pic.id, kind, when: pic.when, muted: muted.includes(pic.id), fav: fav.has(pic.id), load: () => people.url(pic),
  });
  return {
    items: [
      ...builtinHeroes
        .filter((b) => !dropped.has(b.id))
        .map((b) => ({ id: b.id, kind: 'builtin', when: b.when, muted: muted.includes(b.id), fav: fav.has(b.id), load: () => Promise.resolve(b.src) })),
      ...people.profile(me).pics.map((pic) => of(pic, 'mine')),
      ...people.giftsForMe().map((pic) => of(pic, 'gift')),
      ...people.sentBy(me).map((pic) => of(pic, 'sent')),
    ],
    pinned: state.heroPinned,
    canSend: people.canSendPic(),
    // места под свою картинку нет — кнопка «Добавить себе» объяснит это сразу, а не после выбора файла
    canAdd: people.canAddPic(),
    // удалять встроенные картинки можно, пока в окошке остаётся минимум пять
    canDrop: people.canDropBuiltin(),
    dropped: dropped.size,
    partner: partnerName,
    mode: state.mode,
  };
}

function syncGallery(state) {
  state.gallery?.update(galleryModel(state));
}

function galleryHandlers(state) {
  const problem = (text) => {
    sound.play('nope');
    notify({ kind: 'bad', icon: '🙀', title: text });
  };
  const change = async (action, done) => {
    if (!state.people) {
      problem(T.setOffline);
      return false;
    }
    try {
      await action(state.people);
    } catch (err) {
      problem(explainError(err));
      return false;
    }
    if (done) {
      sound.play('ready');
      notify({ kind: 'ok', icon: '✨', title: typeof done === 'function' ? done() : done });
    }
    return true;
  };

  return {
    problem,
    pin: (id) => {
      state.heroPinned = id;
      updateHero(state);
      syncGallery(state);
      sound.play('tap');
      notify({ kind: 'ok', icon: '🖼', title: T.galPinned });
      return true;
    },
    toggle: (id, muted) => change((people) => people.setMuted(id, muted), muted ? T.galMutedOn : T.galMutedOff),
    fav: async (id, on) => {
      const ok = await change((people) => people.setFav(id, on), on ? T.galFavAdded : T.galFavRemoved);
      if (ok) {
        state.heroFavs = state.people.profile(me).fav ?? [];
        updateHero(state);
        syncGallery(state);
      }
      return ok;
    },
    dropBuiltin: async (id) => {
      const ok = await change((people) => people.dropBuiltin(id), T.galDropped);
      if (ok) {
        if (state.heroPinned === id) state.heroPinned = null;
        refreshHeroPics(state);
        syncGallery(state);
      }
      return ok;
    },
    restoreBuiltins: async () => {
      const ok = await change((people) => people.restoreDropped(), T.galRestored);
      if (ok) {
        refreshHeroPics(state);
        syncGallery(state);
      }
      return ok;
    },
    removeMine: async (id) => {
      const ok = await change((people) => people.removePic(id), T.galRemoved);
      if (ok && state.heroPinned === id) state.heroPinned = null;
      syncGallery(state);
      return ok;
    },
    removeSent: async (id) => {
      const ok = await change((people) => people.removeSent(id), T.galUnsent);
      syncGallery(state);
      return ok;
    },
    send: (image, meta) => change((people) => people.sendPic(image, meta, partner), () => T.galSentOk(nameOf(partner))),
  };
}

/** Напарник прислал картинку: рассказываем один раз на подарок. */
function announceGifts(state) {
  const { people, scope } = state;
  if (!people || !state.alive || !scope) return;
  const gifts = people.giftsForMe();
  const key = `gkp.gifts.${scope}.${me}`;
  let raw = null;
  try {
    raw = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify(gifts.map((g) => g.id)));
  } catch { /* без памяти просто не рассказываем */ }
  if (raw === null) return; // первое знакомство с устройством — не вываливаем всё разом
  let seen;
  try {
    seen = new Set(JSON.parse(raw));
  } catch {
    seen = new Set();
  }
  const fresh = gifts.filter((g) => !seen.has(g.id));
  if (!fresh.length) return;
  state.fresh.pics += fresh.length;
  state.view?.setFresh(state.fresh);
  pushAppState(state); // виджет: огонёк «там новое» загорается сразу
  notify({ kind: 'plus', icon: '🖼', title: shout('gotPic'), ms: 8000 });
  appNotify('gift', shout('gotPic'), T.galGiftNews(nameOf(partner)));
  sound.play('hello');
  cheer(state); // подарок прилетел — окошко радуется вместе с котиком
  if (!document.hidden) syncGallery(state);
}

// ---------- реплики героя ----------

/** Встроенные реплики героя: с подставленными именами и пометкой, спрятаны ли они. */
function builtinLineItems(muted) {
  return builtinLines(me).map((line) => ({
    id: line.id, kind: 'builtin', ev: line.ev, text: voice.fill(line.text), muted: muted.includes(line.id),
  }));
}

function linesModel(state) {
  const { people } = state;
  const partnerName = nameOf(partner);
  if (!people) return { items: builtinLineItems([]), partner: partnerName, canAdd: false, canSend: false, mine: 0, sent: 0 };
  const muted = people.profile(me).muted ?? [];
  const of = (line, kind) => ({ id: line.id, kind, ev: line.ev ?? 'idle', text: voice.fill(line.text), muted: muted.includes(line.id) });
  return {
    items: [
      ...people.giftLinesForMe().map((line) => of(line, 'gift')),
      ...people.myLines().map((line) => of(line, 'mine')),
      ...people.sentLinesBy(me).map((line) => of(line, 'sent')),
      ...builtinLineItems(muted),
    ],
    partner: partnerName,
    canAdd: people.canAddLine(),
    canSend: people.canSendLine(),
    mine: people.myLines().length,
    sent: people.sentLinesBy(me).length,
  };
}

function syncLines(state) {
  // встроенных реплик у героя несколько сотен: пока лист закрыт, список не пересобираем
  if (state.lines?.isOpen()) state.lines.update(linesModel(state));
}

function linesHandlers(state) {
  const problem = (text) => {
    sound.play('nope');
    notify({ kind: 'bad', icon: '🙀', title: text });
  };
  const change = async (action, done) => {
    if (!state.people) {
      problem(T.setOffline);
      return false;
    }
    try {
      await action(state.people);
    } catch (err) {
      problem(explainError(err));
      return false;
    }
    if (done) {
      sound.play('ready');
      notify({ kind: 'ok', icon: '✨', title: typeof done === 'function' ? done() : done });
    }
    return true;
  };

  return {
    problem,
    add: (text, ev) => change((people) => people.addLine(text, ev), T.linesAdded),
    send: (text, ev) => change((people) => people.sendLine(text, ev, partner), () => T.linesSentOk(nameOf(partner))),
    removeMine: (id) => change((people) => people.removeLine(id), T.linesRemoved),
    removeSent: (id) => change((people) => people.removeSentLine(id), T.linesUnsent),
    removeGift: (id) => change((people) => people.deleteGiftLine(id), T.linesGiftDeleted),
    toggle: (id, muted) => change((people) => people.setMuted(id, muted), muted ? T.linesMutedOn : T.linesMutedOff),
    // «сказать сейчас»: закрываем лист, чтобы реплику было видно в окошке
    say: (item) => {
      state.lines?.close();
      sound.play('tap');
      say(state, item.text, LINE_HOLD_MS);
      return true;
    },
  };
}

/** Напарник прислал фразу: рассказываем один раз на каждую. */
function announceLines(state) {
  const { people, scope } = state;
  if (!people || !state.alive || !scope) return;
  const gifts = people.giftLinesForMe();
  const key = `gkp.lines.${scope}.${me}`;
  let raw = null;
  try {
    raw = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify(gifts.map((g) => g.id)));
  } catch { /* без памяти просто не рассказываем */ }
  if (raw === null) return; // первое знакомство с устройством — не вываливаем всё разом
  let seen;
  try {
    seen = new Set(JSON.parse(raw));
  } catch {
    seen = new Set();
  }
  const fresh = gifts.filter((g) => !seen.has(g.id));
  if (!fresh.length) return;
  state.fresh.lines += fresh.length;
  state.view?.setFresh(state.fresh);
  pushAppState(state);
  const line = voice.say('gotLine');
  say(state, line, LINE_HOLD_MS);
  // в цитате подставляем имена: фраза хранится с {partner} и {me}
  notify({
    kind: 'plus', icon: '💬', ms: 9000,
    title: line || T.linesGiftNews(nameOf(partner)),
    text: `«${shorten(voice.fill(fresh[0].text))}»`,
  });
  appNotify('gift', line || T.linesGiftNews(nameOf(partner)), T.linesGiftNews(nameOf(partner)));
  sound.play('hello');
  cheer(state);
}

// ---------- новости от напарника ----------

/** Показывает, что напарник подарил или забрал, пока мы не смотрели. */
function announceNews(state) {
  const { book, view, scope } = state;
  if (!book || !scope) return;
  // пока вкладка свёрнута: в приложении новости доставит уведомление, а сайт расскажет по возвращении
  if (document.hidden && !hasAppBridge()) return;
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

  // приложение для Android уведомит котика, даже если окно свёрнуто
  if (fresh.length === 1) {
    appNotify(good ? 'plus' : 'minus', shout(good ? 'gotPlus' : 'gotMinus'), last.n ? `«${last.n}»` : '');
  } else {
    appNotify(good ? 'plus' : 'minus', T.away(plus, minus, nameOf(partner)), last.n ? `последнее: «${last.n}»` : '');
  }

  // а страничка рассказывает сама, только когда её видно
  if (document.hidden) return;
  const target = centre(view.el.myNum);

  if (fresh.length === 1) {
    notify({
      kind: good ? 'plus' : 'minus',
      icon: { img: asset(STICKERS[good ? 'plus' : 'minus']) },
      title: shout(good ? 'gotPlus' : 'gotMinus'),
      text: last.n ? `«${last.n}»` : '',
      ms: 7000,
    });
  } else {
    notify({
      kind: good ? 'plus' : 'minus',
      icon: { img: asset(STICKERS[good ? 'plus' : 'minus']) },
      title: T.away(plus, minus, nameOf(partner)),
      text: last.n ? `последнее: «${last.n}»` : '',
      ms: 8000,
    });
  }
  say(state, voice.say(good ? 'gotPlus' : 'gotMinus'), LINE_HOLD_MS);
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
    say(state, voice.say('cooling'), 5000);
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
  say(state, voice.say(plus ? 'gavePlus' : 'gaveMinus'), LINE_HOLD_MS);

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
    title: plus ? `${nameOf(partner)}: +1 good kitty point!` : `${nameOf(partner)}: −1 good kitty point`,
    text: T.confirmText,
  });
}

// ---------- выход ----------

/** @param toastText — что сказать на прощание (по умолчанию «До встречи, котик!») */
function logout(state, { toastText = T.bye, icon = '👋' } = {}) {
  if (!state.alive) return;
  pulse(state, false, { keepalive: true }); // «я ушёл»
  state.alive = false;
  state.timers.forEach(clearInterval);
  state.cleanup.forEach((off) => off());
  state.settings.close();
  dropPeople(state);
  state.view.destroy();
  clearSession(me);
  showLogin();
  notify({ icon, title: toastText, ms: 7000 });
}

show(bootView());
appScreen('boot', me); // страничка открылась в приложении: виджет поймёт, что его уже открыли
start().catch((err) => {
  console.error(err);
  show(h('div', { class: 'boot' },
    h('p', null, T.errGeneric),
    h('button', { class: 'btn', type: 'button', onClick: () => location.reload() }, T.retry)));
});
