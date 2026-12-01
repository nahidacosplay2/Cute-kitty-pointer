// Формат служебных записей в GitHub Issues. Чистые функции без сети — ими пользуются
// и сайт, и скрипт сборки (tools/bake-vault.mjs), и тесты.
//
// Хранилище — это одна запись (issue) с названием «kitty-vault», созданная владельцем репозитория:
//   • в её тексте лежит зашифрованный ключ доступа (токен);
//   • в двух комментариях под ней — зашифрованные ведомости murk и rere.

import { B64U_RE } from './crypto.js';

export const VAULT_TITLE = 'kitty-vault';
export const UNCONFIGURED = Object.freeze({ v: 1, configured: false });

const USERS = ['murk', 'rere'];
const MAX_TOKEN_BLOB = 4096;
const MAX_LEDGER_BLOB = 60_000;

const sameLogin = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export { sameLogin };

const validTokenBlob = (s) => typeof s === 'string' && s.length >= 40 && s.length <= MAX_TOKEN_BLOB && B64U_RE.test(s);

// ---------- текст записи-хранилища ----------

export function formatVaultBody({ token }) {
  return [
    '🐱🔐 **Good Kitty Points — служебная запись.**',
    '',
    'Здесь сайт хранит зашифрованный ключ и очки котиков (в комментариях ниже).',
    'Пожалуйста, не редактируй и не удаляй эту запись — иначе очки потеряются.',
    '',
    '```json',
    JSON.stringify({ v: 1, token }),
    '```',
    '',
  ].join('\n');
}

export function parseVaultBody(body) {
  if (typeof body !== 'string') return null;
  const m = body.match(/```json\s*([\s\S]*?)```/);
  if (!m) return null;
  try {
    const data = JSON.parse(m[1]);
    if (data?.v !== 1 || !validTokenBlob(data.token)) return null;
    return { v: 1, token: data.token };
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
  return { v: 1, configured: true, issue: issue.number, token: parsed.token };
}

/** → { issue, token } либо null, если файл не описывает готовое хранилище. */
export function parseVaultFile(data) {
  if (!data || data.v !== 1 || data.configured !== true) return null;
  if (!Number.isSafeInteger(data.issue) || data.issue <= 0 || !validTokenBlob(data.token)) return null;
  return { issue: data.issue, token: data.token };
}

// ---------- комментарии с ведомостями ----------

export function formatLedgerComment(user, blob) {
  return `🐾 kitty-ledger:${user}\n\n\`\`\`\n${blob}\n\`\`\`\n`;
}

export function parseLedgerComment(body) {
  if (typeof body !== 'string') return null;
  const m = body.match(/kitty-ledger:([a-z]+)\s*```\s*([A-Za-z0-9_-]+)\s*```/);
  if (!m || !USERS.includes(m[1]) || m[2].length > MAX_LEDGER_BLOB) return null;
  return { user: m[1], blob: m[2] };
}
