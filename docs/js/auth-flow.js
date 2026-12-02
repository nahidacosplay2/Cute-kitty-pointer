// Вход и смена пароля с учётом «сейфов» — паролей, сменённых прямо на сайте.
//
// Встроенные сейфы лежат в js/auth-config.js. Если котик сменил пароль в настройках, его новый
// сейф хранится в записи-хранилище и попадает к нам тремя путями (см. core/vault.js): из файла
// vault.json рядом с сайтом, из памяти этого браузера и напрямую от GitHub.

import { SITE_BASE, apiBase, detectRepo } from './config.js';
import { normalizePassword } from './core/crypto.js';
import { GitHubApi, publishEnvelope, readVault } from './core/github.js';
import {
  WrongPasswordError, buildEnvelope, deriveAppKeys, effectiveAuth, openToken, unlockRaw, unlockUser, userKeyFromPassword,
} from './core/keys.js';
import { discoverVault, readCache, rememberVault } from './core/vault.js';
import { mergeEnvelopes } from './core/vault-format.js';

export const MIN_PASSWORD = 6;

const storage = () => {
  try { return globalThis.localStorage; } catch { return null; }
};

function knownEnvelopes() {
  const store = storage();
  if (!store) return null;
  try { return readCache(store, detectRepo())?.keys ?? null; } catch { return null; }
}

/** Настройки входа по тому, что этот браузер уже знает о сменённых паролях. */
export function knownAuth() {
  return effectiveAuth(knownEnvelopes());
}

let lastFreshLook = 0;

/**
 * Узнаёт, не появились ли новые сейфы: перечитывает vault.json, а если попросили — спрашивает у GitHub.
 * Запросы к GitHub без ключа ограничены, поэтому не чаще раза в полминуты.
 */
async function lookForFreshEnvelopes({ viaApi }) {
  if (viaApi && Date.now() - lastFreshLook < 30_000) return;
  if (viaApi) lastFreshLook = Date.now();
  try {
    await discoverVault({ siteBase: SITE_BASE, repo: detectRepo(), apiBase: apiBase(), fresh: true, viaApi });
  } catch { /* нет связи — останемся с тем, что знаем */ }
}

const sameSafe = (a, b) => a.salt === b.salt && a.wrap === b.wrap && a.sign === b.sign;

let freshAt = 0;

/** Когда этот браузер в последний раз сверялся с самой записью-хранилищем (а не с её копией на сайте). */
export const vaultFreshAt = () => freshAt;

/**
 * Пароль подошёл к сейфу, о котором знает этот браузер. Но вдруг слово уже сменили на другом
 * устройстве, а новость сюда ещё не дошла? Ключ доступа к хранилищу у нас теперь есть — спрашиваем
 * у него самого. → false, если нашёлся сейф новее.
 * Нет связи или хранилище не подключено — считаем, что всё в порядке: страничка всё равно сверяется
 * с хранилищем сразу после входа и потом каждые несколько минут (см. checkVault в app.js).
 */
async function safeIsCurrent(user, vk, used) {
  try {
    const repo = detectRepo();
    const base = apiBase();
    const found = await discoverVault({ siteBase: SITE_BASE, repo, apiBase: base });
    if (found.status === 'ready') {
      const { tokenKey } = await deriveAppKeys(vk);
      const api = new GitHubApi({ token: await openToken(tokenKey, found.vault.token), base, timeoutMs: 6000 });
      rememberFreshVault(await readVault(api, repo, found.vault.issue));
    }
  } catch { /* нет связи, ключ доступа не подошёл или запись пропала — с этим разберутся после входа */ }
  return sameSafe((await knownAuth()).users[user], used.users[user]);
}

/**
 * Вход по паролю. → { userKey, vk, signKey }
 * Бросает WrongPasswordError, если пароль не подошёл.
 */
export async function loginWithPassword(user, password) {
  let auth = await knownAuth();
  /** → то, что открыл пароль, либо null, если он не подошёл */
  const attempt = async () => {
    try {
      const userKey = await userKeyFromPassword(user, password, auth);
      return { userKey, ...(await unlockUser(user, userKey, auth)) };
    } catch (err) {
      if (err instanceof WrongPasswordError) return null;
      throw err;
    }
  };

  let opened = await attempt();
  if (opened) {
    if (await safeIsCurrent(user, opened.vk, auth)) return opened;
    // этот сейф уже заменён: старое слово больше не действует, а новое обязано открыть новый сейф
    auth = await knownAuth();
    opened = await attempt();
    if (opened) return opened;
    throw new WrongPasswordError();
  }

  // Не подошёл. Возможно, пароль недавно сменили на другом устройстве, а здесь об этом ещё не знают:
  // ищем свежий сейф и, если он нашёлся, пробуем ещё раз.
  for (const viaApi of [false, true]) {
    await lookForFreshEnvelopes({ viaApi });
    const fresh = await knownAuth();
    if (sameSafe(fresh.users[user], auth.users[user])) continue;
    auth = fresh;
    opened = await attempt();
    if (opened) return opened;
  }
  throw new WrongPasswordError();
}

/** Вход по сохранённому ключу («запомнить меня»). → { vk, signKey } либо WrongPasswordError. */
export async function loginWithKey(user, userKey) {
  return unlockUser(user, userKey, await knownAuth());
}

/** Подходит ли ещё сохранённый ключ? (после смены пароля на другом устройстве — уже нет) */
export async function keyStillFits(user, userKey) {
  try {
    await unlockRaw(user, userKey, await knownAuth());
    return true;
  } catch (err) {
    if (err instanceof WrongPasswordError) return false;
    throw err;
  }
}

/** Запоминает свежие сведения о хранилище (в том числе сейфы), не теряя более новые из уже известных. */
export function rememberFreshVault(vault) {
  const store = storage();
  if (!store) return;
  const repo = detectRepo();
  const cached = readCache(store, repo);
  const keys = cached && cached.issue === vault.issue ? mergeEnvelopes(vault.keys, cached.keys) : (vault.keys ?? null);
  const merged = { issue: vault.issue, token: vault.token };
  if (keys) merged.keys = keys;
  rememberVault(store, repo, merged);
  freshAt = Date.now();
}

/**
 * Смена пароля: те же ключи запираются новым паролем, новый сейф кладётся в запись-хранилище.
 * → { userKey } — новый личный ключ (для «запомнить меня»).
 * Бросает WrongPasswordError, если нынешний пароль не подошёл.
 *
 * @param link  { api, repo, issue } — открытое общее хранилище
 */
export async function changePassword({ user, current, next, link }) {
  if (Array.from(normalizePassword(next)).length < MIN_PASSWORD) throw new Error('the new password is too short');
  const auth = await knownAuth();
  const raw = await unlockRaw(user, await userKeyFromPassword(user, current, auth), auth);
  const n = (auth.users[user].n ?? 0) + 1;
  const { envelope, userKey } = await buildEnvelope({ user, password: next, n, ...raw });

  // проверяем сейф до того, как куда-то его класть: он обязан открываться новым паролем
  const check = await effectiveAuth({ [user]: envelope });
  await unlockRaw(user, await userKeyFromPassword(user, next, check), check);

  const vault = await publishEnvelope(link.api, link.repo, link.issue, user, envelope);
  rememberFreshVault(vault);
  return { userKey };
}
