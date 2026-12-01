// Маленькие помощники поверх WebCrypto. Работают и в браузере, и в Node ≥ 20
// (там есть такой же глобальный `crypto`), поэтому покрыты тестами.

const subtle = globalThis.crypto?.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const utf8 = {
  encode: (s) => enc.encode(s),
  decode: (b) => dec.decode(b),
};

/** WebCrypto доступен только в «безопасном контексте» (https или localhost). */
export function cryptoAvailable() {
  return Boolean(subtle && globalThis.crypto.getRandomValues);
}

// ---------- base64url ----------

export function toB64u(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const B64U_RE = /^[A-Za-z0-9_-]+$/;

export function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

// ---------- пароль → ключ ----------

/** Пароль не зависит от регистра и случайных пробелов по краям (телефоны любят их добавлять). */
export function normalizePassword(password) {
  return String(password ?? '').normalize('NFKC').trim().toLowerCase();
}

/** PBKDF2-HMAC-SHA256 → 32 байта. Специально медленная функция: мешает перебору. */
export async function derivePasswordKey(password, salt, iterations) {
  const base = await subtle.importKey('raw', enc.encode(normalizePassword(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256);
  return new Uint8Array(bits);
}

/** HKDF-SHA256: из одного секрета делаем несколько независимых ключей. */
export async function hkdf(secret, info, length = 32) {
  const base = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) },
    base,
    length * 8,
  );
  return new Uint8Array(bits);
}

// ---------- AES-256-GCM ----------

export function importAesKey(raw) {
  return subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Шифрует байты. Результат: base64url( iv(12) ‖ шифртекст+тег ). `aad` привязывает данные к их назначению. */
export async function seal(key, plaintext, aad) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, plaintext));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return toB64u(out);
}

/** Расшифровывает то, что сделал `seal`. Бросает ошибку, если ключ не тот или данные подменили. */
export async function open(key, blob, aad) {
  const raw = fromB64u(blob);
  if (raw.length < 12 + 16) throw new Error('ciphertext too short');
  const iv = raw.subarray(0, 12);
  const ct = raw.subarray(12);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, ct);
  return new Uint8Array(pt);
}

export async function sealJson(key, value, aad) {
  return seal(key, enc.encode(JSON.stringify(value)), aad);
}

export async function openJson(key, blob, aad) {
  return JSON.parse(dec.decode(await open(key, blob, aad)));
}

// ---------- подписи ECDSA P-256 ----------
// Каждый котик подписывает свою ведомость личным ключом. Проверить подпись может кто угодно,
// а вот подделать — только тот, кто знает пароль этого котика.

const EC = { name: 'ECDSA', namedCurve: 'P-256' };
const EC_SIGN = { name: 'ECDSA', hash: 'SHA-256' };

/** → { publicRaw: Uint8Array(65), privatePkcs8: Uint8Array } */
export async function generateSigningPair() {
  const pair = await subtle.generateKey(EC, true, ['sign', 'verify']);
  const [pub, priv] = await Promise.all([subtle.exportKey('raw', pair.publicKey), subtle.exportKey('pkcs8', pair.privateKey)]);
  return { publicRaw: new Uint8Array(pub), privatePkcs8: new Uint8Array(priv) };
}

export function importSignKey(pkcs8) {
  return subtle.importKey('pkcs8', pkcs8, EC, false, ['sign']);
}

export function importVerifyKey(raw) {
  return subtle.importKey('raw', raw, EC, false, ['verify']);
}

export async function signBytes(signKey, bytes) {
  return new Uint8Array(await subtle.sign(EC_SIGN, signKey, bytes));
}

export function verifyBytes(verifyKey, signature, bytes) {
  return subtle.verify(EC_SIGN, verifyKey, signature, bytes);
}
