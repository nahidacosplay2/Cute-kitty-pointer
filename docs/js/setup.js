// Страница настройки: один раз подключает общее хранилище очков (Issues репозитория на GitHub).

import { AUTH } from './auth-config.js';
import { loginWithKey, loginWithPassword, rememberFreshVault } from './auth-flow.js';
import { PROFILES, SITE_BASE, apiBase, asset, detectRepo } from './config.js';
import { cryptoAvailable } from './core/crypto.js';
import { GitHubApi } from './core/github.js';
import { WrongPasswordError, deriveAppKeys, openToken, pubFingerprint } from './core/keys.js';
import { SetupError, connectStorage } from './core/storage-setup.js';
import { discoverVault } from './core/vault.js';
import { loadSession } from './session.js';
import { $, clear, h, replay, svg } from './ui/dom.js';
import { ambient, burst, centre, clickSparkles, sound } from './ui/fx.js';
import { ICONS } from './ui/icons.js';
import { toast } from './ui/toast.js';

const USERS = ['murk', 'rere'];
const repo = detectRepo();
const [owner] = repo.split('/');
const base = apiBase();

const el = {
  status: $('#status'),
  stepLogin: $('#step-login'),
  loginSlot: $('#login-slot'),
  stepToken: $('#step-token'),
  stepConnect: $('#step-connect'),
  stepDone: $('#step-done'),
  form: $('#connect-form'),
  token: $('#token'),
  eye: $('#token-eye'),
  button: $('#connect-btn'),
  progress: $('#progress'),
  error: $('#connect-error'),
  fx: $('#fx'),
};

/** Кто вошёл и его ключи: { me, keys } — живёт только в памяти этой вкладки. */
let auth = null;
let busy = false;

const COLORS = ['#7c5cff', '#ff7ab8', '#ffd84a', '#63e6ff', '#ffffff'];

// ---------------------------------------------------------------- оформление

ambient($('#ambient'), { count: 22, colors: ['#ffffff', '#b9a4ff', '#ff9ccb', '#ffd84a'], shapes: ['star5', 'star4'], size: [8, 18], anim: 'drift' });
clickSparkles(el.fx, COLORS);
$('.setup__back').prepend(svg(ICONS.arrow));
el.eye.append(svg(ICONS.eye));
for (const node of document.querySelectorAll('.js-owner')) node.textContent = owner;
for (const node of document.querySelectorAll('.js-repo')) node.textContent = repo;

// Ссылка, которая открывает на GitHub форму создания ключа с уже выставленными правами.
const patUrl = new URL('https://github.com/settings/personal-access-tokens/new');
patUrl.search = new URLSearchParams({
  name: 'Good Kitty Points',
  description: `Очки котиков murk и rere: доступ только к Issues репозитория ${repo}`,
  target_name: owner,
  expires_in: 'none',
  issues: 'write',
}).toString();
$('#pat-link').href = patUrl.href;
$('#pat-link').append(svg(ICONS.external));

el.eye.addEventListener('click', () => {
  const show = el.token.type === 'password';
  el.token.type = show ? 'text' : 'password';
  el.eye.setAttribute('aria-pressed', String(show));
  el.eye.setAttribute('aria-label', show ? 'Скрыть ключ' : 'Показать ключ');
  clear(el.eye).append(svg(show ? ICONS.eyeOff : ICONS.eye));
});

// ---------------------------------------------------------------- состояние хранилища

function setStatus(state, icon, title, text = '') {
  el.status.dataset.state = state;
  clear(el.status).append(
    state === 'wait' ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : h('span', { class: 'status__icon', 'aria-hidden': 'true' }, icon),
    h('span', null, title, text ? h('small', null, text) : null));
}

async function checkStatus() {
  setStatus('wait', '', 'Проверяю, подключено ли хранилище…');
  // спрашиваем напрямую у GitHub: файл на сайте мог ещё не обновиться
  const found = await discoverVault({ siteBase: SITE_BASE, repo, apiBase: base, viaApi: true });

  if (found.status === 'unconfigured') {
    return setStatus('none', '🧪', 'Хранилище ещё не подключено', 'Пока сайт работает в демо-режиме: очки видны только в одном браузере.');
  }
  if (found.status !== 'ready') {
    return setStatus('bad', '📡', 'Не получилось связаться с GitHub', 'Проверь интернет и обнови страницу.');
  }
  const where = `Запись №${found.vault.issue} в Issues.`;
  if (!auth) return setStatus('ok', '🔐', 'Хранилище уже подключено', `${where} Войди, чтобы проверить, работает ли ключ.`);

  let token;
  try {
    token = await openToken(auth.keys.tokenKey, found.vault.token);
  } catch {
    return setStatus('bad', '🔑', 'Хранилище зашифровано другими секретными словами', 'Похоже, пароли меняли «с нуля». Подключи хранилище заново — шаги ниже.');
  }
  try {
    await new GitHubApi({ token, base }).request('GET', `/repos/${repo}/issues/${found.vault.issue}`);
    return setStatus('ok', '✅', 'Хранилище подключено и работает', `${where} Повторять настройку не нужно — разве что хочешь заменить ключ.`);
  } catch (err) {
    if (err?.kind === 'network' || err?.kind === 'rate') {
      return setStatus('ok', '🔐', 'Хранилище подключено', `${where} Проверить ключ сейчас не вышло — нет связи с GitHub.`);
    }
    return setStatus('bad', '🔑', 'Ключ доступа больше не работает', 'Создай новый ключ и подключи его — шаги ниже. Очки при этом сохранятся.');
  }
}

// ---------------------------------------------------------------- шаг 1: вход

function setLocked(locked) {
  for (const step of [el.stepToken, el.stepConnect]) {
    step.classList.toggle('is-locked', locked);
    step.toggleAttribute('inert', locked);
  }
  el.stepLogin.classList.toggle('is-done', !locked);
}

/** unlocked — то, что открыл пароль или сохранённый вход: { vk, … } */
async function signIn(user, unlocked) {
  auth = { me: user, keys: await deriveAppKeys(unlocked.vk) };
}

/**
 * При повторной настройке пароли, сменённые котиками на сайте, остаются в силе — кроме тех, что
 * относятся к прежнему поколению ключей (если пароли создавали заново через «npm run passwords»).
 */
async function keepCurrentEnvelopes(envelopes) {
  const kept = {};
  for (const [user, envelope] of Object.entries(envelopes ?? {})) {
    if (AUTH.users[user] && envelope.for === await pubFingerprint(AUTH.users[user].pub)) kept[user] = envelope;
  }
  return Object.keys(kept).length ? kept : null;
}

function renderLogin() {
  clear(el.loginSlot);
  if (auth) {
    const p = PROFILES[auth.me];
    el.loginSlot.append(h('div', { class: 'me' },
      h('img', { src: asset(p.face), alt: '', width: 44, height: 44 }),
      h('span', null, 'Вход выполнен: ', h('b', null, auth.me)),
      h('button', { type: 'button', onClick: () => { auth = null; renderLogin(); checkStatus(); } }, 'это не я')));
    setLocked(false);
    return;
  }
  setLocked(true);

  const radios = USERS.map((user, i) => h('label', null,
    h('input', { type: 'radio', name: 'who', value: user, checked: i === 0 }),
    h('span', null, h('img', { src: asset(PROFILES[user].face), alt: '', width: 40, height: 40 }), user)));
  const password = h('input', {
    class: 'input', id: 'setup-password', type: 'password', autocomplete: 'current-password', autocapitalize: 'none',
    autocorrect: 'off', spellcheck: 'false', placeholder: 'секретное слово', required: true,
  });
  const error = h('p', { class: 'setup__error', role: 'alert' });
  const button = h('button', { class: 'btn btn--block', type: 'submit' }, 'Войти');
  const form = h('form', { class: 'login-form', novalidate: true },
    h('div', { class: 'who-pick', role: 'radiogroup', 'aria-label': 'Кто ты' }, radios),
    h('label', { class: 'sr-only', for: 'setup-password' }, 'Секретное слово'),
    password, error, button);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const user = new FormData(form).get('who');
    if (!password.value.trim()) {
      error.textContent = 'Сначала напиши секретное слово';
      return;
    }
    button.disabled = true;
    error.textContent = '';
    try {
      await signIn(user, await loginWithPassword(user, password.value));
      renderLogin();
      checkStatus();
    } catch (err) {
      if (!(err instanceof WrongPasswordError)) throw err;
      error.textContent = `Это не секретное слово ${user}. Попробуй ещё разок`;
      password.classList.add('is-bad');
      replay(el.stepLogin, 'is-shaking');
      password.select();
    } finally {
      button.disabled = false;
    }
  });
  password.addEventListener('input', () => password.classList.remove('is-bad'));
  el.loginSlot.append(form);
}

// ---------------------------------------------------------------- шаг 3: подключение

const ERRORS = {
  'bad-token': () => 'GitHub не узнал этот ключ. Скопируй его ещё раз целиком — он начинается с github_pat_.',
  'not-owner': (who) => `Этот ключ создан аккаунтом «${who}», а нужен ключ хозяина репозитория — «${owner}».`,
  'no-repo-access': () => `У ключа нет доступа к репозиторию ${repo}. При создании выбери «Only select repositories» и отметь его.`,
  'no-issues-permission': () => 'Ключу не разрешено писать в Issues. В блоке Permissions нужно «Issues — Read and write».',
  'issues-disabled': () => 'В репозитории выключен раздел Issues. Включи его: Settings › General › Features › Issues.',
  rate: () => 'GitHub просит подождать пару минут. Потом попробуй ещё раз.',
  network: () => 'Нет связи с GitHub. Проверь интернет и попробуй ещё раз.',
  github: (detail) => `GitHub ответил ошибкой${detail ? `: ${detail}` : ''}. Попробуй ещё раз чуть позже.`,
  unknown: () => 'Что-то пошло не так. Попробуй ещё раз.',
};

function setProgress(active, failed = false) {
  let seen = false;
  for (const item of el.progress.children) {
    const isActive = item.dataset.step === active;
    item.className = isActive ? (failed ? 'is-failed' : 'is-active') : seen || active === null ? '' : 'is-done';
    if (isActive) seen = true;
  }
}

el.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy || !auth) return;
  const token = el.token.value.trim();
  el.error.textContent = '';
  if (!token || /\s/.test(token)) {
    el.error.textContent = 'Вставь сюда ключ, который показал GitHub (одной строкой, без пробелов).';
    el.token.classList.add('is-bad');
    return;
  }

  busy = true;
  el.button.disabled = true;
  el.token.classList.remove('is-bad');
  el.progress.hidden = false;
  let step = 'token';
  setProgress(step);
  try {
    const result = await connectStorage({
      api: new GitHubApi({ token, base }),
      repo,
      token,
      keys: auth.keys,
      onStep: (name) => { step = name; setProgress(name); },
      keepEnvelopes: keepCurrentEnvelopes,
    });
    for (const item of el.progress.children) item.className = 'is-done';
    // этот браузер сразу знает, где хранилище; остальные найдут его сами
    const vault = { issue: result.issue, token: result.token };
    if (result.keys) vault.keys = result.keys;
    rememberFreshVault(vault);
    el.token.value = '';
    showDone(result);
  } catch (err) {
    const problem = err instanceof SetupError ? err : new SetupError('unknown', String(err?.message ?? err));
    if (!(err instanceof SetupError)) console.error(err);
    setProgress(step, true);
    el.error.textContent = (ERRORS[problem.code] ?? ERRORS.unknown)(problem.detail);
    replay(el.stepConnect, 'is-shaking');
    sound.unlock();
    sound.play('wrong');
  } finally {
    busy = false;
    el.button.disabled = false;
  }
});
el.token.addEventListener('input', () => el.token.classList.remove('is-bad'));

function showDone(result) {
  el.stepConnect.classList.add('is-done');
  el.stepToken.classList.add('is-done');
  el.stepDone.hidden = false;
  if (!result.created) {
    $('#done-text').textContent = 'Ключ заменён, очки остались на месте. Можно возвращаться к звёздочкам!';
  }
  el.stepDone.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setStatus('ok', '✅', 'Хранилище подключено и работает', `Запись №${result.issue} в Issues.`);
  sound.unlock();
  sound.play('plus');
  setTimeout(() => {
    const c = centre($('.done__star'));
    burst(el.fx, c.x, c.y, { count: 46, colors: COLORS, power: 1.2 });
  }, 450);
  toast($('#toasts'), { kind: 'ok', icon: '🎉', title: 'Хранилище подключено!', text: 'Теперь очки общие.' });
}

// ---------------------------------------------------------------- запуск

async function start() {
  if (!cryptoAvailable()) {
    setStatus('bad', '🔒', 'Эту страничку нужно открыть по защищённой ссылке (https) в современном браузере.');
    return;
  }
  // если котик уже входил на своей страничке — пароль заново не спрашиваем
  for (const user of USERS) {
    const saved = loadSession(user);
    if (!saved) continue;
    try {
      await signIn(user, await loginWithKey(user, saved));
      break;
    } catch (err) {
      if (!(err instanceof WrongPasswordError)) throw err;
    }
  }
  renderLogin();
  await checkStatus();
}

start().catch((err) => {
  console.error(err);
  setStatus('bad', '🙀', 'Что-то пошло не так', 'Обнови страницу и попробуй ещё раз.');
});
