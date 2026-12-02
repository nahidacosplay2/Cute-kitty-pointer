// Профиль котика: имя, аватарка и картинки для окошка с репликами.
//
// У каждого свой профиль, и подписывает его только хозяин (см. sealed.js) — подменить чужое имя
// или аватарку нельзя. Сами картинки лежат отдельно, зашифрованными кусочками (media.js);
// в профиле — только «адреса» кусочков и отпечаток (sha) каждой картинки.

import { B64U_RE } from './crypto.js';
import { openSigned, sealSigned } from './sealed.js';

export const NAME_LIMIT = 20;       // длина имени
export const PIC_LIMIT = 8;         // сколько своих картинок для диалога можно добавить
export const SENT_LIMIT = 8;        // сколько картинок можно отправить напарнику
export const MUTE_LIMIT = 128;      // сколько картинок и реплик можно убрать из разговора
export const LINE_LIMIT = 24;       // сколько своих реплик можно написать
export const SENT_LINE_LIMIT = 8;   // сколько реплик можно отправить напарнику
export const LINE_CHARS = 140;      // длина одной реплики
export const GONE_LIMIT = 64;       // сколько подарков можно удалить у себя
export const FAV_LIMIT = 12;        // сколько картинок можно держать в избранном
export const DROP_LIMIT = 32;       // сколько встроенных картинок можно удалить из галереи
export const MIN_PICS_TO_DROP = 5;  // минимум картинок, который должен остаться, чтобы удалять встроенные
export const PIC_PARTS_LIMIT = 4;   // из скольких кусочков может состоять одна картинка
/** Когда показывать картинку. Границы времени суток — в js/heroes.js. */
export const SLOTS = ['any', 'morning', 'day', 'evening', 'night'];
/** Когда герой может сказать реплику. Совпадает со списком голосов в js/text.js (есть тест). */
export const LINE_EVENTS = [
  'idle', 'morning', 'day', 'evening', 'night', 'welcome', 'gavePlus', 'gaveMinus', 'gotPlus', 'gotMinus',
  'gotPic', 'gotLine', 'ready', 'online', 'cooling', 'rankUp', 'miss',
];

const PIC_TYPES = ['image/webp', 'image/jpeg', 'image/png'];
const ID_RE = /^[a-z0-9]{8,32}$/;
const REF_RE = /^[A-Za-z0-9:._-]{1,80}$/;

export function emptyProfile(by) {
  return { v: 1, by, seq: 0, name: '', avatar: null, pics: [], sent: [], lines: [], sentLines: [], muted: [], gone: [], fav: [], dropped: [], builtins: true };
}

/** Имя: без управляющих символов и лишних пробелов, не длиннее NAME_LIMIT. Пустая строка — «как раньше». */
export function cleanName(name) {
  const text = String(name ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, NAME_LIMIT).join('').trim();
}

/** Описание отправленной картинки: сама картинка + кому её подарили. → объект | null */
export function cleanSent(item, users) {
  const pic = cleanPic(item);
  if (!pic || !users?.includes(item?.to) || item.to === item.by) return null;
  return { ...pic, to: item.to };
}

/** Текст реплики: без управляющих символов, не длиннее LINE_CHARS. Пустой → null. */
export function cleanLineText(text) {
  const clean = String(text ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(clean).slice(0, LINE_CHARS).join('').trim();
  return chars || null;
}

/** Описание своей реплики: { id, text, ev? } → объект | null */
export function cleanLine(item) {
  if (!item || typeof item.id !== 'string' || !ID_RE.test(item.id)) return null;
  const text = cleanLineText(item.text);
  if (!text) return null;
  const out = { id: item.id, text };
  if (LINE_EVENTS.includes(item.ev) && item.ev !== 'idle') out.ev = item.ev;
  return out;
}

/** Реплика, отправленная напарнику: своя + кому. → объект | null */
export function cleanSentLine(item, users) {
  const line = cleanLine(item);
  if (!line || !users?.includes(item?.to) || item.to === item.by) return null;
  return { ...line, to: item.to };
}

// В «убрано из разговора» попадают и id картинок (bbbb1234…), и id встроенных (arisu-day…).
const MUTE_ID_RE = /^[a-z0-9-]{8,32}$/;

const isRef = (r) => (Number.isSafeInteger(r) && r > 0) || (typeof r === 'string' && REF_RE.test(r));
const clampPercent = (n) => Math.min(100, Math.max(0, Math.round(Number(n))));

/** Проверяет описание одной картинки и приводит его к аккуратному виду. → объект | null */
export function cleanPic(pic) {
  if (!pic || typeof pic.id !== 'string' || !ID_RE.test(pic.id)) return null;
  if (!Array.isArray(pic.refs) || pic.refs.length < 1 || pic.refs.length > PIC_PARTS_LIMIT || !pic.refs.every(isRef)) return null;
  if (typeof pic.sha !== 'string' || pic.sha.length !== 43 || !B64U_RE.test(pic.sha)) return null;
  if (!PIC_TYPES.includes(pic.type)) return null;
  const w = Number(pic.w);
  const h = Number(pic.h);
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 || w > 4096 || h > 4096) return null;
  const out = { id: pic.id, refs: [...pic.refs], sha: pic.sha, type: pic.type, w, h };
  if (SLOTS.includes(pic.when) && pic.when !== 'any') out.when = pic.when;
  if (Array.isArray(pic.focus) && pic.focus.length === 2 && pic.focus.every((n) => Number.isFinite(Number(n)))) {
    out.focus = pic.focus.map(clampPercent);
  }
  return out;
}

/** Проверяет расшифрованный профиль и приводит его к аккуратному виду. */
export function validateProfile(raw, user) {
  if (!raw || raw.v !== 1 || raw.by !== user) throw new Error('bad profile header');
  if (!Number.isSafeInteger(raw.seq) || raw.seq < 0) throw new Error('bad profile seq');
  const pics = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.pics) ? raw.pics : []) {
    const pic = cleanPic(item);
    if (!pic || seen.has(pic.id) || pics.length >= PIC_LIMIT) continue;
    seen.add(pic.id);
    pics.push(pic);
  }
  // подарки напарнику: лежат в профиле отправителя (он их подписывает), кусочки — в альбоме
  const sent = [];
  for (const item of Array.isArray(raw.sent) ? raw.sent : []) {
    const pic = cleanSent({ ...item, by: user }, USERS_OF(user));
    if (!pic || seen.has(pic.id) || sent.length >= SENT_LIMIT) continue;
    seen.add(pic.id);
    sent.push(pic);
  }
  // реплики героя: свои фразы и отправленные напарнику (всё это — просто текст в профиле)
  const lines = [];
  for (const item of Array.isArray(raw.lines) ? raw.lines : []) {
    const line = cleanLine(item);
    if (!line || seen.has(line.id) || lines.length >= LINE_LIMIT) continue;
    seen.add(line.id);
    lines.push(line);
  }
  const sentLines = [];
  for (const item of Array.isArray(raw.sentLines) ? raw.sentLines : []) {
    const line = cleanSentLine({ ...item, by: user }, USERS_OF(user));
    if (!line || seen.has(line.id) || sentLines.length >= SENT_LINE_LIMIT) continue;
    seen.add(line.id);
    sentLines.push(line);
  }
  // «убрано из разговора»: свои, встроенные и подаренные картинки можно выключить, не удаляя
  const muted = [];
  for (const id of Array.isArray(raw.muted) ? raw.muted : []) {
    if (typeof id === 'string' && MUTE_ID_RE.test(id) && !muted.includes(id) && muted.length < MUTE_LIMIT) muted.push(id);
  }
  // удалённые подарки: получатель стирает их у себя (и кусочки из альбома), а отправитель
  // видит это и убирает подарок из своей галереи — описание лежит в чужом подписанном профиле
  const gone = [];
  for (const id of Array.isArray(raw.gone) ? raw.gone : []) {
    if (typeof id === 'string' && ID_RE.test(id) && !gone.includes(id) && gone.length < GONE_LIMIT) gone.push(id);
  }
  // избранное: такие картинки чаще выпадают в окошке с репликами
  const fav = [];
  for (const id of Array.isArray(raw.fav) ? raw.fav : []) {
    if (typeof id === 'string' && MUTE_ID_RE.test(id) && !fav.includes(id) && fav.length < FAV_LIMIT) fav.push(id);
  }
  // удалённые встроенные картинки: их больше нет в галерее и в окошке (пока котик не вернёт)
  const dropped = [];
  for (const id of Array.isArray(raw.dropped) ? raw.dropped : []) {
    if (typeof id === 'string' && MUTE_ID_RE.test(id) && !dropped.includes(id) && dropped.length < DROP_LIMIT) dropped.push(id);
  }
  return {
    v: 1,
    by: user,
    seq: raw.seq,
    name: cleanName(raw.name),
    avatar: cleanPic(raw.avatar),
    pics,
    sent,
    lines,
    sentLines,
    muted,
    gone,
    fav,
    dropped,
    builtins: raw.builtins !== false,
  };
}

/** Кому котик может подарить картинку: только напарнику. */
const USERS_OF = (user) => (user === 'murk' ? ['rere'] : ['murk']);

export function sealProfile(dataKey, signKey, profile) {
  return sealSigned(dataKey, signKey, 'profile', profile.by, profile);
}

export async function openProfile(dataKey, verifyKey, user, blob) {
  return validateProfile(await openSigned(dataKey, verifyKey, 'profile', user, blob), user);
}
