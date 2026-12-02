// «Запомнить меня»: после входа личный ключ (не пароль!) кладётся в cookie этого сайта,
// чтобы не вводить пароль заново. Дубль в localStorage — на случай, если браузер режет cookie.

import { SITE_BASE } from './config.js';
import { fromB64u, toB64u } from './core/crypto.js';

const MAX_AGE = 400 * 24 * 60 * 60; // 400 дней — максимум, который разрешают браузеры
const cookieName = (user) => `gkp_${user}`;
const storeKey = (user) => `gkp.session.${user}`;

function cookieAttrs(maxAge) {
  const path = new URL(SITE_BASE).pathname || '/';
  const secure = location.protocol === 'https:';
  // Внутри чужого iframe (предпросмотр) обычные cookie недоступны — там нужен SameSite=None; Partitioned.
  let embedded = false;
  try { embedded = window.top !== window.self; } catch { embedded = true; }
  const sameSite = embedded && secure ? 'SameSite=None; Partitioned' : 'SameSite=Strict';
  return `Path=${path}; Max-Age=${maxAge}; ${sameSite}${secure ? '; Secure' : ''}`;
}

function readCookie(name) {
  try {
    for (const part of document.cookie.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === name) return v.join('=');
    }
  } catch { /* cookie выключены */ }
  return null;
}

function writeCookie(name, value, maxAge) {
  try {
    document.cookie = `${name}=${value}; ${cookieAttrs(maxAge)}`;
  } catch { /* cookie выключены */ }
}

const safe = (fn) => {
  try { return fn(); } catch { return null; }
};

function decode(value) {
  if (!value) return null;
  try {
    const bytes = fromB64u(value);
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

/** remember=false — помнить только до закрытия вкладки. */
export function saveSession(user, userKey, { remember = true } = {}) {
  const value = toB64u(userKey);
  if (remember) {
    writeCookie(cookieName(user), value, MAX_AGE);
    safe(() => localStorage.setItem(storeKey(user), value));
    safe(() => sessionStorage.removeItem(storeKey(user)));
  } else {
    safe(() => sessionStorage.setItem(storeKey(user), value));
  }
}

/** → Uint8Array(32) | null. Заодно продлевает cookie ещё на 400 дней. */
export function loadSession(user) {
  const fromCookie = decode(readCookie(cookieName(user)));
  const fromLocal = decode(safe(() => localStorage.getItem(storeKey(user))));
  const persistent = fromCookie ?? fromLocal;
  if (persistent) {
    saveSession(user, persistent, { remember: true });
    return persistent;
  }
  return decode(safe(() => sessionStorage.getItem(storeKey(user))));
}

/** Стоит ли у этого котика «запомнить меня» (а не вход только до закрытия вкладки)? */
export function isRemembered(user) {
  return Boolean(decode(readCookie(cookieName(user))) ?? decode(safe(() => localStorage.getItem(storeKey(user)))));
}

export function hasSession(user) {
  return Boolean(
    decode(readCookie(cookieName(user)))
    ?? decode(safe(() => localStorage.getItem(storeKey(user))))
    ?? decode(safe(() => sessionStorage.getItem(storeKey(user)))),
  );
}

export function clearSession(user) {
  writeCookie(cookieName(user), '', 0);
  safe(() => localStorage.removeItem(storeKey(user)));
  safe(() => sessionStorage.removeItem(storeKey(user)));
}
