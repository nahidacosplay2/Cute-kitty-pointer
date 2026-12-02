// «Я в сети»: пока страничка открыта, котик время от времени обновляет в хранилище маленькую
// зашифрованную отметку. Напарник видит, когда она обновлялась в последний раз (это время
// ставит сам сервер), и понимает: котик сейчас тут или заходил давно.

import { openJson, randomBytes, sealJson, toB64u } from './crypto.js';

const aad = (user) => `kitty/pulse/v1/${user}`;

/** @param on  true — «я тут», false — «я ушёл» (страничку свернули или закрыли) */
export function sealPulse(dataKey, user, on) {
  // случайная добавка нужна, чтобы текст отметки каждый раз менялся — иначе сервер не обновит её время
  return sealJson(dataKey, { on: Boolean(on), r: toB64u(randomBytes(6)) }, aad(user));
}

export async function openPulse(dataKey, user, blob) {
  const data = await openJson(dataKey, blob, aad(user));
  return { on: data?.on === true };
}

/**
 * @param pulse  { on, at } — последняя отметка и время её обновления (мс) либо null
 * @param now    текущее время по серверу
 * @param ttlMs  сколько отметка считается свежей
 * @returns 'online' | 'offline' | 'unknown'
 */
export function presenceOf(pulse, now, ttlMs) {
  if (!pulse || !Number.isFinite(pulse.at) || pulse.at <= 0) return 'unknown';
  return pulse.on && now - pulse.at < ttlMs ? 'online' : 'offline';
}
