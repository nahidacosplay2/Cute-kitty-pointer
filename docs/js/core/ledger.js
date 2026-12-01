// «Ведомость» (ledger) — запись о том, сколько good kitty points один котик выдал другому.
//
// У каждого своя ведомость, и пишет в неё только он сам:
//   ведомость murk → очки, которые murk подарил/забрал у rere
//   ведомость rere → очки, которые rere подарил/забрал у murk
// Поэтому «мои очки» = то, что записано в ведомости моего напарника. Себе начислить нельзя
// в принципе — такой операции просто не существует.

import { fromB64u, openJson, sealJson, signBytes, toB64u, utf8, verifyBytes } from './crypto.js';

export const USERS = ['murk', 'rere'];
export const partnerOf = (user) => (user === 'murk' ? 'rere' : 'murk');

export const LOG_LIMIT = 60; // сколько последних действий каждого котика храним в истории
export const NOTE_LIMIT = 80; // длина подписи «за что»

export class CooldownError extends Error {
  constructor(remainingMs) {
    super('cooldown is not over yet');
    this.name = 'CooldownError';
    this.remainingMs = remainingMs;
  }
}

export function emptyLedger(by) {
  return { v: 1, by, seq: 0, plus: 0, minus: 0, lastAt: 0, log: [] };
}

/** Итог ведомости: сколько очков её автор выдал напарнику. */
export const pointsGiven = (ledger) => ledger.plus - ledger.minus;

export function cleanNote(note) {
  const text = String(note ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, NOTE_LIMIT).join('').trim();
}

/** Сколько миллисекунд осталось до следующего действия (0 — уже можно). */
export function cooldownLeft(ledger, now, cooldownMs) {
  if (!ledger.lastAt) return 0;
  const left = ledger.lastAt + cooldownMs - now;
  // Если часы на устройстве когда-то «убежали вперёд», не заставляем ждать дольше одного полного круга.
  return Math.max(0, Math.min(cooldownMs, left));
}

/** Возвращает новую ведомость с добавленным действием. Бросает CooldownError, если ещё рано. */
export function applyAction(ledger, { delta, note, at }, cooldownMs) {
  if (delta !== 1 && delta !== -1) throw new TypeError('delta must be +1 or -1');
  if (!Number.isFinite(at)) throw new TypeError('bad timestamp');
  const left = cooldownLeft(ledger, at, cooldownMs);
  if (left > 0) throw new CooldownError(left);

  const seq = ledger.seq + 1;
  const entry = { s: seq, t: Math.round(at), d: delta };
  const n = cleanNote(note);
  if (n) entry.n = n;
  return {
    v: 1,
    by: ledger.by,
    seq,
    plus: ledger.plus + (delta > 0 ? 1 : 0),
    minus: ledger.minus + (delta < 0 ? 1 : 0),
    lastAt: entry.t,
    log: [...ledger.log, entry].slice(-LOG_LIMIT),
  };
}

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

/** Проверяет расшифрованную ведомость и приводит её к аккуратному виду. */
export function validateLedger(raw, user) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1 || raw.by !== user) throw new Error('not a ledger of ' + user);
  if (!isCount(raw.seq) || !isCount(raw.plus) || !isCount(raw.minus)) throw new Error('bad ledger counters');
  const lastAt = Number.isFinite(raw.lastAt) && raw.lastAt > 0 ? raw.lastAt : 0;
  const log = [];
  for (const e of Array.isArray(raw.log) ? raw.log : []) {
    if (!e || !isCount(e.s) || !Number.isFinite(e.t) || (e.d !== 1 && e.d !== -1)) continue;
    const entry = { s: e.s, t: e.t, d: e.d };
    const n = cleanNote(e.n);
    if (n) entry.n = n;
    log.push(entry);
  }
  log.sort((a, b) => a.s - b.s);
  return { v: 1, by: user, seq: raw.seq, plus: raw.plus, minus: raw.minus, lastAt, log: log.slice(-LOG_LIMIT) };
}

// Имя автора вшито и в шифр, и в подпись: ведомость murk нельзя выдать за ведомость rere.
const aad = (user) => `kitty/ledger/v1/${user}`;
const signedBytes = (user, payload) => utf8.encode(`${aad(user)}\n${payload}`);

/** Подписывает ведомость ключом автора и шифрует общим ключом. */
export async function sealLedger(dataKey, signKey, ledger) {
  const payload = JSON.stringify(ledger);
  const signature = await signBytes(signKey, signedBytes(ledger.by, payload));
  return sealJson(dataKey, { l: payload, s: toB64u(signature) }, aad(ledger.by));
}

/** Расшифровывает ведомость и проверяет подпись автора. Бросает ошибку, если что-то не сходится. */
export async function openLedger(dataKey, verifyKey, user, blob) {
  const box = await openJson(dataKey, blob, aad(user));
  if (typeof box?.l !== 'string' || typeof box?.s !== 'string') throw new Error('bad ledger box');
  const genuine = await verifyBytes(verifyKey, fromB64u(box.s), signedBytes(user, box.l));
  if (!genuine) throw new Error('bad ledger signature');
  return validateLedger(JSON.parse(box.l), user);
}

/** Общая лента событий из двух ведомостей, новые сверху. */
export function mergeHistory(ledgers) {
  const out = [];
  for (const user of USERS) {
    for (const e of ledgers[user]?.log ?? []) out.push({ ...e, by: user, to: partnerOf(user) });
  }
  return out.sort((a, b) => b.t - a.t || b.s - a.s);
}
