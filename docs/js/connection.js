// Связь с хранилищем: находит его и открывает «книгу очков» для вошедшего котика.

import { CONFIG, SITE_BASE, apiBase, detectRepo } from './config.js';
import { KittyBook } from './core/book.js';
import { now } from './core/clock.js';
import { ApiError, GitHubAlbum, GitHubApi, GitHubStore } from './core/github.js';
import { openToken } from './core/keys.js';
import { LocalStore } from './core/store-local.js';
import { discoverVault } from './core/vault.js';
import { LocalAlbum } from './album.js';

/** Память устройства для ведомостей (см. KittyBook): очки видны сразу, а испорченные записи чинятся. */
function deviceCache(scope) {
  const key = (user) => `gkp.ledger.${scope}.${user}`;
  return {
    get: (user) => {
      try { return localStorage.getItem(key(user)); } catch { return null; }
    },
    set: (user, blob) => localStorage.setItem(key(user), blob),
  };
}

/** Память устройства для профилей (см. People): имена и аватарки видны сразу, до ответа сети. */
export function profileMemory(scope) {
  const key = (user) => `gkp.profile.${scope}.${user}`;
  return {
    get: (user) => {
      try { return localStorage.getItem(key(user)); } catch { return null; }
    },
    set: (user, blob) => localStorage.setItem(key(user), blob),
  };
}

/**
 * @param session  { me, keys, signKey, verifyKeys } — то, что открыл пароль
 * @param options  { fresh, viaApi } — см. discoverVault
 * @returns одно из:
 *   { mode: 'shared', book, store, album, link, scope, tokenBlob, source } — общее хранилище на GitHub
 *   { mode: 'locked', scope, tokenBlob, source }        — хранилище зашифровано другими паролями (нужна настройка заново)
 *   { mode: 'demo', book, store, album, scope }         — хранилище ещё не подключено: всё только в этом браузере
 *   { mode: 'unknown', error }                          — не получилось выяснить (нет сети)
 * source — откуда узнали про хранилище: 'file' | 'cache' | 'api' (см. discoverVault).
 * store — записи котиков, album — их картинки, link = { api, repo, issue } — для правки самой записи-хранилища.
 */
export async function openBook({ me, keys, signKey, verifyKeys }, options = {}) {
  const repo = detectRepo();
  const base = apiBase();
  const found = await discoverVault({ siteBase: SITE_BASE, repo, apiBase: base, ...options });
  const common = { me, signKey, verifyKeys, dataKey: keys.dataKey, cooldownMs: CONFIG.cooldownMs, now };

  if (found.status === 'unconfigured') {
    const store = new LocalStore();
    return { mode: 'demo', scope: 'demo', store, album: new LocalAlbum(), book: new KittyBook({ ...common, store }) };
  }
  if (found.status !== 'ready') return { mode: 'unknown', error: found.error };

  const scope = `${repo}#${found.vault.issue}`;
  const about = { scope, tokenBlob: found.vault.token, source: found.source };
  let token;
  try {
    token = await openToken(keys.tokenKey, found.vault.token);
  } catch {
    return { mode: 'locked', ...about };
  }
  const api = new GitHubApi({ token, base });
  const store = new GitHubStore({ api, repo, issue: found.vault.issue });
  return {
    mode: 'shared',
    ...about,
    store,
    album: new GitHubAlbum({ api, repo }),
    link: { api, repo, issue: found.vault.issue },
    book: new KittyBook({ ...common, store, cache: deviceCache(scope) }),
  };
}

/** Что случилось со связью: 'offline' | 'rate' | 'broken' (ключ доступа больше не работает). */
export function linkProblem(err) {
  if (err instanceof ApiError) {
    if (err.kind === 'rate') return 'rate';
    if (['auth', 'forbidden', 'notfound', 'gone'].includes(err.kind)) return 'broken';
  }
  return 'offline';
}
