// Поиск хранилища: где лежат очки и зашифрованный ключ доступа к ним.
//
//   1. vault.json рядом с сайтом — его после настройки обновляет сценарий GitHub Actions
//      (коммитит в репозиторий или «запекает» в сборку — смотря как публикуется сайт);
//   2. память этого браузера (то, что нашли в прошлый раз);
//   3. публичный GitHub API — без ключа, поэтому редко и с запоминанием ответа.

import { ApiError, DEFAULT_API, GitHubApi, findVaultIssue } from './github.js';
import { mergeEnvelopes, parseVaultBody, parseVaultFile } from './vault-format.js';

const CACHE_KEY = 'gkp.vault';
const NONE_KEY = 'gkp.vault.none';
const NONE_TTL_MS = 2 * 60 * 1000; // «хранилища пока нет» помним пару минут, чтобы не дёргать GitHub на каждый клик

/** То, что этот браузер помнит о хранилище. → { issue, token, keys? } | null */
export function readCache(storage, repo) {
  try {
    const data = JSON.parse(storage.getItem(CACHE_KEY) ?? 'null');
    if (data?.repo !== repo) return null;
    return parseVaultFile({ v: 1, configured: true, issue: data.issue, token: data.token, keys: data.keys });
  } catch {
    return null;
  }
}

export function rememberVault(storage, repo, vault, shortMemory = globalThis.sessionStorage) {
  try {
    const data = { repo, issue: vault.issue, token: vault.token };
    if (vault.keys) data.keys = vault.keys;
    storage.setItem(CACHE_KEY, JSON.stringify(data));
    shortMemory?.removeItem(NONE_KEY);
  } catch { /* приватный режим — не страшно */ }
}

/**
 * «Сейфы» сменённых паролей могут дойти до нас разными путями и с разной свежестью (файл на сайте
 * обновляется с задержкой). Поэтому для каждого котика всегда берём самый новый из известных.
 */
function withFreshestKeys(vault, cached) {
  const keys = cached && cached.issue === vault.issue ? mergeEnvelopes(vault.keys, cached.keys) : (vault.keys ?? null);
  const out = { issue: vault.issue, token: vault.token };
  if (keys) out.keys = keys;
  return out;
}

export function forgetVault(storage) {
  try {
    storage.removeItem(CACHE_KEY);
  } catch { /* ok */ }
}

function recentlyEmpty(shortMemory, repo) {
  try {
    const data = JSON.parse(shortMemory?.getItem(NONE_KEY) ?? 'null');
    return data?.repo === repo && Date.now() - data.at < NONE_TTL_MS;
  } catch {
    return false;
  }
}

function markEmpty(shortMemory, repo) {
  try {
    shortMemory?.setItem(NONE_KEY, JSON.stringify({ repo, at: Date.now() }));
  } catch { /* ok */ }
}

/** Читает vault.json рядом с сайтом. → разобранный JSON или null, если файла нет. */
async function readBakedFile(siteBase, fetchImpl, fresh) {
  try {
    const url = new URL('vault.json', siteBase);
    if (fresh) url.searchParams.set('t', Date.now().toString(36));
    const res = await fetchImpl(url.href, { cache: 'no-cache' });
    return res.ok ? await res.json() : null;
  } catch {
    return null; // файла нет или нет сети — идём дальше
  }
}

/**
 * Ищет общее хранилище.
 *
 * → { status: 'ready', vault: { issue, token }, source: 'file' | 'cache' | 'api' }
 *   { status: 'unconfigured' }       — хранилище ещё не подключали (сайт работает в демо-режиме)
 *   { status: 'unknown', error }     — выяснить не удалось: нет сети или GitHub просит подождать
 *
 * fresh: true  — не верить памяти браузера (нужно, когда сохранённый ключ доступа перестал работать);
 * viaApi: true — спросить напрямую у GitHub, минуя и файл, и память (файл на сайте мог устареть).
 */
export async function discoverVault({
  siteBase,
  repo,
  apiBase = DEFAULT_API,
  fetchImpl = (...args) => globalThis.fetch(...args),
  storage = globalThis.localStorage,
  shortMemory = globalThis.sessionStorage,
  fresh = false,
  viaApi = false,
}) {
  if (viaApi) fresh = true;

  // 1. Файл рядом с сайтом. «Не настроено» в нём — не приговор: хранилище могли подключить
  //    только что, а файл обновляется с задержкой, — поэтому тогда идём дальше.
  const cached = readCache(storage, repo);
  if (!viaApi) {
    const baked = parseVaultFile(await readBakedFile(siteBase, fetchImpl, fresh));
    if (baked) {
      const vault = withFreshestKeys(baked, cached);
      rememberVault(storage, repo, vault, shortMemory);
      return { status: 'ready', vault, source: 'file' };
    }
  }

  // 2. Память браузера.
  if (cached && !fresh) return { status: 'ready', vault: cached, source: 'cache' };

  if (!cached && !fresh && recentlyEmpty(shortMemory, repo)) return { status: 'unconfigured' };

  // 3. Публичный GitHub API.
  try {
    const issue = await findVaultIssue(new GitHubApi({ base: apiBase, fetchImpl }), repo);
    if (issue) {
      const parsed = parseVaultBody(issue.body);
      const vault = withFreshestKeys({ issue: issue.number, token: parsed.token, keys: parsed.keys }, cached);
      rememberVault(storage, repo, vault, shortMemory);
      return { status: 'ready', vault, source: 'api' };
    }
    forgetVault(storage);
    markEmpty(shortMemory, repo);
    return { status: 'unconfigured' };
  } catch (error) {
    if (cached) return { status: 'ready', vault: cached, source: 'cache' };
    // Репозитория нет (или он закрытый) — значит, и подключать нечего.
    if (error instanceof ApiError && error.kind === 'notfound') return { status: 'unconfigured' };
    return { status: 'unknown', error };
  }
}
