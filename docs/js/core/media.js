// Картинки котиков (аватарки и картинки для диалога) в хранилище.
//
// Картинка шифруется общим ключом и режется на кусочки: один кусочек — один комментарий
// в служебной записи «kitty-album» (GitHub не принимает комментарии длиннее 65 536 символов).
// Номер кусочка и номер картинки вшиты в шифр, поэтому кусочки нельзя переставить или подменить,
// а в профиле хозяина записан отпечаток (sha-256) картинки целиком.

import { open, randomBytes, seal, toB64u } from './crypto.js';

/** Сколько байт картинки помещается в один комментарий (после шифрования и base64 — около 60 000 символов). */
export const PART_BYTES = 45_000;

const aad = (id, index, total) => `kitty/pic/v1/${id}/${index}/${total}`;

export function newPicId() {
  return Array.from(randomBytes(6), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256(bytes) {
  return toB64u(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)));
}

export function splitBytes(bytes, size = PART_BYTES) {
  const parts = [];
  for (let at = 0; at < bytes.length; at += size) parts.push(bytes.subarray(at, Math.min(bytes.length, at + size)));
  return parts.length ? parts : [bytes];
}

export function joinBytes(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function sealPart(dataKey, id, index, total, bytes) {
  return seal(dataKey, bytes, aad(id, index, total));
}

export function openPart(dataKey, id, index, total, blob) {
  return open(dataKey, blob, aad(id, index, total));
}
