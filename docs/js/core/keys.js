// Как устроена защита (коротко):
//
//   пароль ──PBKDF2──▶ личный ключ ─┬─AES-GCM─▶ общий ключ хранилища (VK)
//                                   │             ├─HKDF─▶ dataKey   (шифрует очки и историю)
//                                   │             └─HKDF─▶ tokenKey  (шифрует ключ доступа к GitHub)
//                                   └─AES-GCM─▶ личный ключ подписи (им котик подписывает свою ведомость)
//
// В коде сайта нет ни паролей, ни ключей — только соль, «сейфы», которые открываются правильным
// паролем, и открытые ключи для проверки подписей (js/auth-config.js). Неправильный пароль просто
// ничего не расшифрует, поэтому проверку нельзя «обойти», поправив пару строк в коде.
//
// Подпись нужна для правила «свои очки менять нельзя»: очки murk записаны в ведомости rere,
// а подписать её может только тот, кто знает пароль rere.
//
// Пароль можно сменить прямо на сайте: те же ключи запираются новым паролем в новый «сейф»
// (см. buildEnvelope), который кладётся в запись-хранилище. Сайт, увидев такой сейф, прежний
// пароль этого котика больше не принимает (см. effectiveAuth).

import { AUTH } from '../auth-config.js';
import {
  derivePasswordKey, fromB64u, generateSigningPair, hkdf, importAesKey, importSignKey, importVerifyKey, open,
  randomBytes, seal, toB64u, utf8,
} from './crypto.js';

export class WrongPasswordError extends Error {
  constructor() {
    super('wrong password');
    this.name = 'WrongPasswordError';
  }
}

const vkAad = (user) => `kitty/vk/v1/${user}`;
const signAad = (user) => `kitty/sign/v1/${user}`;
const TOKEN_AAD = 'kitty/token/v1';

/** Пароль → личный ключ. Его же кладём в cookie, чтобы не спрашивать пароль заново. */
export async function userKeyFromPassword(user, password, auth = AUTH) {
  const entry = auth.users[user];
  if (!entry) throw new WrongPasswordError();
  return derivePasswordKey(password, fromB64u(entry.salt), auth.kdf.iterations);
}

/** Открывает сейфы пользователя «сырыми» байтами. Бросает WrongPasswordError, если ключ (пароль) не подошёл. */
export async function unlockRaw(user, userKey, auth = AUTH) {
  const entry = auth.users[user];
  if (!entry || !(userKey instanceof Uint8Array) || userKey.length !== 32) throw new WrongPasswordError();
  try {
    const key = await importAesKey(userKey);
    const vk = await open(key, entry.wrap, vkAad(user));
    if (vk.length !== 32) throw new Error('bad vault key');
    const signPkcs8 = await open(key, entry.sign, signAad(user));
    return { vk, signPkcs8 };
  } catch {
    throw new WrongPasswordError();
  }
}

/** Личный ключ → { vk, signKey }: общий ключ хранилища и ключ для подписи своей ведомости. */
export async function unlockUser(user, userKey, auth = AUTH) {
  const { vk, signPkcs8 } = await unlockRaw(user, userKey, auth);
  return { vk, signKey: await importSignKey(signPkcs8) };
}

/** Открытые ключи обоих котиков — для проверки подписей. → { murk, rere } */
export async function loadVerifyKeys(auth = AUTH) {
  const out = {};
  for (const [user, entry] of Object.entries(auth.users)) out[user] = await importVerifyKey(fromB64u(entry.pub));
  return out;
}

// ---------- смена пароля на сайте ----------

/** Короткий отпечаток открытого ключа котика: по нему видно, для какого поколения ключей сделан сейф. */
export async function pubFingerprint(pubB64u) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', fromB64u(pubB64u));
  return toB64u(new Uint8Array(hash)).slice(0, 22);
}

/**
 * Запирает ключи котика новым паролем. → { envelope, userKey }
 * envelope — «сейф» для записи-хранилища (см. vault-format.js), userKey — новый личный ключ (для «запомнить меня»).
 */
export async function buildEnvelope({ user, password, vk, signPkcs8, n, auth = AUTH }) {
  const entry = auth.users[user];
  if (!entry) throw new Error(`unknown user: ${user}`);
  const salt = randomBytes(16);
  const userKey = await derivePasswordKey(password, salt, auth.kdf.iterations);
  const key = await importAesKey(userKey);
  const envelope = {
    n,
    for: await pubFingerprint(entry.pub),
    salt: toB64u(salt),
    wrap: await seal(key, vk, vkAad(user)),
    sign: await seal(key, signPkcs8, signAad(user)),
  };
  return { envelope, userKey };
}

/**
 * Настройки входа с учётом паролей, сменённых на сайте: если для котика есть подходящий сейф,
 * он заменяет встроенный (и прежний пароль перестаёт подходить). Не учитываются сейфы:
 *   • от прежнего поколения ключей — например, после «npm run passwords» с нуля;
 *   • старше встроенного (у каждого сейфа есть номер n: больше — новее). Так хозяин сайта может
 *     выдать новый пароль через «npm run passwords», даже если котик забыл тот, что задал на сайте.
 */
export async function effectiveAuth(envelopes, auth = AUTH) {
  if (!envelopes) return auth;
  const users = { ...auth.users };
  for (const [user, entry] of Object.entries(auth.users)) {
    const env = envelopes[user];
    if (!env || !(env.n > (entry.n ?? 0)) || env.for !== await pubFingerprint(entry.pub)) continue;
    users[user] = { ...entry, salt: env.salt, wrap: env.wrap, sign: env.sign, n: env.n };
  }
  return { ...auth, users };
}

/** Общий ключ → рабочие ключи приложения. */
export async function deriveAppKeys(vk) {
  const [dataRaw, tokenRaw] = await Promise.all([hkdf(vk, 'kitty/data/v1'), hkdf(vk, 'kitty/token/v1')]);
  const [dataKey, tokenKey] = await Promise.all([importAesKey(dataRaw), importAesKey(tokenRaw)]);
  return { dataKey, tokenKey };
}

export function sealToken(tokenKey, token) {
  return seal(tokenKey, utf8.encode(token), TOKEN_AAD);
}

export async function openToken(tokenKey, blob) {
  return utf8.decode(await open(tokenKey, blob, TOKEN_AAD));
}

/**
 * Собирает содержимое js/auth-config.js для заданных паролей.
 * `keep` = { vk, sign: { murk: pkcs8, rere: pkcs8 }, pub: { murk, rere } } — если передать прежние ключи,
 * уже накопленные очки останутся на месте после смены паролей.
 * `n` — номер этих сейфов (см. effectiveAuth): они важнее всех сейфов из хранилища с меньшим номером.
 */
export async function buildAuthConfig({ passwords, iterations = 600_000, keep = null, n = 0 }) {
  const vk = keep?.vk ?? randomBytes(32);
  const users = {};
  for (const [user, password] of Object.entries(passwords)) {
    const salt = randomBytes(16);
    const userKey = await importAesKey(await derivePasswordKey(password, salt, iterations));
    let pub;
    let signPkcs8;
    if (keep) {
      pub = keep.pub[user];
      signPkcs8 = keep.sign[user];
    } else {
      const pair = await generateSigningPair();
      pub = toB64u(pair.publicRaw);
      signPkcs8 = pair.privatePkcs8;
    }
    users[user] = {
      salt: toB64u(salt),
      wrap: await seal(userKey, vk, vkAad(user)),
      pub,
      sign: await seal(userKey, signPkcs8, signAad(user)),
    };
    if (n > 0) users[user].n = n;
  }
  return { v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations }, users };
}
