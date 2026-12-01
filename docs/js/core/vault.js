// Поиск хранилища: где лежат очки и зашифрованный ключ доступа к ним.
//
//   1. vault.json рядом с сайтом — его «запекает» GitHub Actions при публикации (быстро и надёжно);
//   2. память этого браузера (то, что нашли в прошлый раз);
//   3. публичный GitHub API — запасной путь, пока файл ещё не запёкся.

import { ApiError, DEFAULT_API, GitHubApi, findVaultIssue } from './github.js';
import { parseVaultBody, parseVaultFile } from './vault-format.js';

const CACHE_KEY = 'gkp.vault';
const NONE_KEY = 'gkp.vault.none';
const NONE_TTL_MS = 2 * 60 * 1000; // «хранилища пока нет» помним пару минут, чтобы не дёргать GitHub на каждый клик

function readCache(storage, repo) {
  try {
    const data = JSON.parse(storage.getItem(CACHE_KEY) ?? 'null');
    if (data?.repo !== repo) return null;
    return parseVaultFile({ v: 1, configured: true, issue: data.issue, token: data.token });
  } catch {
    return null;
  }
}

export function rememberVault(storage, repo, vault, shortMemory = globalThis.sessionStorage) {
  try {
    storage.setItem(CACHE_KEY, JSON.stringify({ repo, issue: vault.issue, token: vault.token }));
    shortMemory?.removeItem(NONE_KEY);
  } catch { /* приватный режим — не страшно */ }
}

function recentlyEmpty(shortMemory, repo) {
  try {
    const data = JSON.parse(shortMemory?.getItem(NONE_KEY) ?? 'null');
    return data?.repo === repo && Date.now() - data.at < NONE_TTL_MS && Date.now() >= data.at;
  } catch {
    return false;
  }
}

function markEmpty(shortMemory, repo) {
  try {
    shortMemory?.setItem(NONE_KEY, JSON.stringify({ repo, at: Date.now() }));
  } catch { /* ok */ }
}

export function forgetVault(storage) {
  try {
    storage.removeItem(CACHE_KEY);
  } catch { /* ok */ }
}

/**
 * @returns одно из:
 *   { status: 'ready', vault: { issue, token }, source: 'file' | 'cache' | 'api' }
 *   { status: 'unconfigured' }            — хранилище ещё не подключали (работаем в демо-режиме)
 *   { status: 'unknown', error }          — не удалось выяснить (нет сети / лимит GitHub)
 *
 * fresh: true — не верить кэшу (нужно, когда сохранённый токен перестал работать).
 */
export async function discoverVault({
  siteBase,
  repo,
  apiBase = DEFAULT_API,
  fetchImpl = (...args) => globalThis.fetch(...args),
  storage = globalThis.localStorage,
  shortMemory = globalThis.sessionStorage,
  fresh = false,
}) {
  let fileSaysEmpty = false;

  try {
    const url = new URL('vault.json', siteBase);
    if (fresh) url.searchParams.set('t', Date.now().toString(36));
    const res = await fetchImpl(url.href, { cache: 'no-cache' });
    if (res.ok) {
      const json = await res.json();
      const vault = parseVaultFile(json);
      if (vault) {
        rememberVault(storage, repo, vault, shortMemory);
        return { status: 'ready', vault, source: 'file' };
      }
      fileSaysEmpty = json?.configured === false;
    }
  } catch { /* файла нет (локальный запуск, классический Pages) — идём дальше */ }

  const cached = readCache(storage, repo);
  if (cached && !fresh) return { status: 'ready', vault: cached, source: 'cache' };

  if (!cached && !fresh && recentlyEmpty(shortMemory, repo)) return { status: 'unconfigured' };

  try {
    const issue = await findVaultIssue(new GitHubApi({ base: apiBase, fetchImpl }), repo);
    if (issue) {
      const vault = { issue: issue.number, token: parseVaultBody(issue.body).token };
      rememberVault(storage, repo, vault, shortMemory);
      return { status: 'ready', vault, source: 'api' };
    }
    forgetVault(storage);
    markEmpty(shortMemory, repo);
    return { status: 'unconfigured' };
  } catch (error) {
    if (cached) return { status: 'ready', vault: cached, source: 'cache' };
    // Репозитория нет или он закрыт, либо сборка сайта уже сказала «не настроено» — значит, подключать нечего.
    if (fileSaysEmpty || (error instanceof ApiError && error.kind === 'notfound')) return { status: 'unconfigured' };
    return { status: 'unknown', error };
  }
}
