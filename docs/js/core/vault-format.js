// Формат служебных записей в GitHub Issues. Чистые функции без сети — ими пользуются
// и сайт, и скрипт сборки (tools/bake-vault.mjs), и тесты.
//
// Хранилище — это одна запись (issue) с названием «kitty-vault», созданная владельцем репозитория:
//   • в её тексте лежит зашифрованный ключ доступа (токен) и «сейфы» для паролей, сменённых на сайте;
//   • в комментариях под ней — зашифрованные записи котиков: ведомости с очками (ledger),
//     профили с именем и картинками (profile) и отметки «я в сети» (pulse).
// Сами картинки лежат кусочками в комментариях второй записи — «kitty-album» (pic).

import { B64U_RE } from './crypto.js';

export const VAULT_TITLE = 'kitty-vault';
export const ALBUM_TITLE = 'kitty-album';
export const UNCONFIGURED = Object.freeze({ v: 1, configured: false });

const USERS = ['murk', 'rere'];
const MAX_TOKEN_BLOB = 4096;
const MAX_LEDGER_BLOB = 60_000;
// GitHub принимает комментарии до 65 536 символов; оставляем место для подписи и рамки.
export const MAX_RECORD_BLOB = 65_000;

const sameLogin = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export { sameLogin };

const validTokenBlob = (s) => typeof s === 'string' && s.length >= 40 && s.length <= MAX_TOKEN_BLOB && B64U_RE.test(s);
const b64uBetween = (s, min, max) => typeof s === 'string' && s.length >= min && s.length <= max && B64U_RE.test(s);

// ---------- «сейфы» для паролей, сменённых на сайте ----------
// Котик может сменить пароль прямо на сайте. Тогда его ключи заново запираются новым паролем,
// и такой «сейф» кладётся в запись-хранилище: { n, for, salt, wrap, sign }.
//   n    — номер смены (больше — новее);
//   for  — отпечаток открытого ключа котика: сейф годится только для этого поколения ключей;
//   salt, wrap, sign — то же, что в js/auth-config.js. Паролей и здесь нет.

export function validEnvelope(env) {
  return Boolean(env)
    && Number.isSafeInteger(env.n) && env.n > 0
    && b64uBetween(env.for, 16, 64)
    && b64uBetween(env.salt, 16, 64)
    && b64uBetween(env.wrap, 60, 200)
    && b64uBetween(env.sign, 100, 800);
}

/** Оставляет только правильные сейфы известных котиков. → { murk?, rere? } | null (если ни одного) */
export function cleanEnvelopes(keys) {
  const out = {};
  for (const user of USERS) {
    const env = keys?.[user];
    if (validEnvelope(env)) out[user] = { n: env.n, for: env.for, salt: env.salt, wrap: env.wrap, sign: env.sign };
  }
  return Object.keys(out).length ? out : null;
}

/** Из двух наборов сейфов берёт для каждого котика более новый. */
export function mergeEnvelopes(a, b) {
  const out = {};
  for (const user of USERS) {
    const x = validEnvelope(a?.[user]) ? a[user] : null;
    const y = validEnvelope(b?.[user]) ? b[user] : null;
    const best = x && y ? (y.n > x.n ? y : x) : (x ?? y);
    if (best) out[user] = best;
  }
  return Object.keys(out).length ? out : null;
}

// ---------- текст записи-хранилища ----------

export function formatVaultBody({ token, keys = null }) {
  const data = { v: 1, token };
  const envelopes = cleanEnvelopes(keys);
  if (envelopes) data.keys = envelopes;
  return [
    '🐱🔐 **Good Kitty Points — служебная запись.**',
    '',
    'Здесь сайт хранит зашифрованный ключ и очки котиков (в комментариях ниже).',
    'Пожалуйста, не редактируй и не удаляй эту запись — иначе очки потеряются.',
    '',
    '```json',
    JSON.stringify(data),
    '```',
    '',
  ].join('\n');
}

/** → { v, token, keys? } | null. Поле keys есть, только если кто-то менял пароль на сайте. */
export function parseVaultBody(body) {
  if (typeof body !== 'string') return null;
  const m = body.match(/```json\s*([\s\S]*?)```/);
  if (!m) return null;
  try {
    const data = JSON.parse(m[1]);
    if (data?.v !== 1 || !validTokenBlob(data.token)) return null;
    const out = { v: 1, token: data.token };
    const keys = cleanEnvelopes(data.keys);
    if (keys) out.keys = keys;
    return out;
  } catch {
    return null;
  }
}

/** Из списка issues выбирает настоящее хранилище: самое первое с нужным названием, созданное владельцем. */
export function pickVaultIssue(issues, owner) {
  if (!Array.isArray(issues)) return null;
  const mine = issues.filter((it) => it
    && !it.pull_request
    && it.title === VAULT_TITLE
    && sameLogin(it.user?.login, owner)
    && Number.isSafeInteger(it.number)
    && parseVaultBody(it.body));
  mine.sort((a, b) => a.number - b.number);
  return mine[0] ?? null;
}

// ---------- файл vault.json, который «запекается» в сайт при публикации ----------

export function vaultFileFromIssue(issue) {
  const parsed = issue && parseVaultBody(issue.body);
  if (!parsed) return null;
  const file = { v: 1, configured: true, issue: issue.number, token: parsed.token };
  if (parsed.keys) file.keys = parsed.keys;
  return file;
}

/** → { issue, token, keys? } либо null, если файл не описывает готовое хранилище. */
export function parseVaultFile(data) {
  if (!data || data.v !== 1 || data.configured !== true) return null;
  if (!Number.isSafeInteger(data.issue) || data.issue <= 0 || !validTokenBlob(data.token)) return null;
  const out = { issue: data.issue, token: data.token };
  const keys = cleanEnvelopes(data.keys);
  if (keys) out.keys = keys;
  return out;
}

// ---------- записи в комментариях ----------
// Каждая запись — комментарий вида «<значок> kitty-<вид>:<чья>» и зашифрованный текст в рамке.

const RECORD_MARKS = { ledger: '🐾', profile: '🎀', pulse: '💓', pic: '🖼' };
const PIC_KEY_RE = /^[a-z0-9]{8,32}\.\d{1,2}\.\d{1,2}$/;

export function formatRecordComment(kind, key, blob) {
  if (!RECORD_MARKS[kind]) throw new Error(`unknown record kind: ${kind}`);
  return `${RECORD_MARKS[kind]} kitty-${kind}:${key}\n\n\`\`\`\n${blob}\n\`\`\`\n`;
}

/** → { kind, key, blob } | null. key — имя котика, а у картинок — «номер.кусочек.всего». */
export function parseRecordComment(body) {
  if (typeof body !== 'string') return null;
  const m = body.match(/kitty-(ledger|profile|pulse|pic):([a-z0-9.]{1,40})\s*```\s*([A-Za-z0-9_-]+)\s*```/);
  if (!m) return null;
  const [, kind, key, blob] = m;
  if (blob.length > (kind === 'ledger' ? MAX_LEDGER_BLOB : MAX_RECORD_BLOB)) return null;
  if (kind === 'pic' ? !PIC_KEY_RE.test(key) : !USERS.includes(key)) return null;
  return { kind, key, blob };
}

export const formatLedgerComment = (user, blob) => formatRecordComment('ledger', user, blob);

export function parseLedgerComment(body) {
  const rec = parseRecordComment(body);
  return rec?.kind === 'ledger' ? { user: rec.key, blob: rec.blob } : null;
}

export const picKey = (id, index, total) => `${id}.${index}.${total}`;

/** «номер.кусочек.всего» → { id, index, total } | null */
export function parsePicKey(key) {
  if (typeof key !== 'string' || !PIC_KEY_RE.test(key)) return null;
  const [id, index, total] = key.split('.');
  const out = { id, index: Number(index), total: Number(total) };
  return out.total >= 1 && out.index < out.total ? out : null;
}
