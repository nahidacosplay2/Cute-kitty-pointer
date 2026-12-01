// Общение с GitHub API: сайт хранит очки в комментариях одной служебной записи (issue).
// Ничего, кроме api.github.com, сайт во внешнем мире не трогает.

import { formatLedgerComment, parseLedgerComment, pickVaultIssue, sameLogin } from './vault-format.js';

export const DEFAULT_API = 'https://api.github.com';

/**
 * kind:
 *   network   — нет связи / таймаут            auth      — токен недействителен (401)
 *   rate      — GitHub просит подождать         forbidden — токену не хватает прав (403)
 *   notfound  — 404                             gone      — Issues выключены (410)
 *   validation— 422                             server    — 5xx
 */
export class ApiError extends Error {
  constructor(kind, status, message, extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    Object.assign(this, extra);
  }
}

function toApiError(res, data) {
  const message = (data && typeof data.message === 'string' && data.message) || `HTTP ${res.status}`;
  const { status } = res;
  if (status === 401) return new ApiError('auth', status, message);
  if (status === 403 || status === 429) {
    const retryAfter = Number(res.headers.get('retry-after'));
    const exhausted = res.headers.get('x-ratelimit-remaining') === '0';
    if (exhausted || retryAfter > 0 || status === 429 || /rate limit/i.test(message)) {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      const retryAt = retryAfter > 0 ? Date.now() + retryAfter * 1000 : reset > 0 ? reset * 1000 : Date.now() + 60_000;
      return new ApiError('rate', status, message, { retryAt });
    }
    return new ApiError('forbidden', status, message);
  }
  if (status === 404) return new ApiError('notfound', status, message);
  if (status === 410) return new ApiError('gone', status, message);
  if (status === 422) return new ApiError('validation', status, message);
  if (status >= 500) return new ApiError('server', status, message);
  return new ApiError('http', status, message);
}

export class GitHubApi {
  constructor({ token = null, base = DEFAULT_API, fetchImpl, timeoutMs = 15_000 } = {}) {
    this.token = token;
    this.base = base;
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  /** → { status, data, etag }. При status 304 (ничего не изменилось) data === null. */
  async request(method, path, { body, etag } = {}) {
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (etag) headers['If-None-Match'] = etag;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res;
    let text = '';
    try {
      res = await this.fetch(this.base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store', // у GitHub max-age=60: без этого браузер минуту отдавал бы старый ответ
        signal: ctrl.signal,
      });
      if (res.status !== 304 && res.status !== 204) text = await res.text();
    } catch {
      throw new ApiError('network', 0, 'network error');
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 304) return { status: 304, data: null, etag };
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { /* не JSON — оставим null */ }
    }
    if (!res.ok) throw toApiError(res, data);
    return { status: res.status, data, etag: res.headers.get('etag') };
  }
}

/** Ищет запись-хранилище среди issues, созданных владельцем репозитория. → issue | null */
export async function findVaultIssue(api, repo) {
  const owner = repo.split('/')[0];
  for (let page = 1; page <= 5; page++) {
    const query = new URLSearchParams({
      creator: owner, state: 'all', sort: 'created', direction: 'asc', per_page: '100', page: String(page),
    });
    const { data } = await api.request('GET', `/repos/${repo}/issues?${query}`);
    const found = pickVaultIssue(data, owner);
    if (found) return found;
    if (!Array.isArray(data) || data.length < 100) break;
  }
  return null;
}

/**
 * Хранилище ведомостей в комментариях записи №issue.
 * Интерфейс общий с LocalStore: list() / write(user, ref, blob).
 */
export class GitHubStore {
  #etag = null;

  constructor({ api, repo, issue }) {
    this.api = api;
    this.repo = repo;
    this.issue = issue;
    this.owner = repo.split('/')[0];
  }

  /** → null, если с прошлого раза ничего не менялось; иначе [{ user, ref, blob }] в порядке создания. */
  async list({ force = false } = {}) {
    const res = await this.api.request('GET', `/repos/${this.repo}/issues/${this.issue}/comments?per_page=100`, {
      etag: force ? null : this.#etag,
    });
    if (res.status === 304) return null;
    this.#etag = res.etag ?? null;
    const items = [];
    for (const c of Array.isArray(res.data) ? res.data : []) {
      // Чужие комментарии игнорируем: настоящие ведомости пишет только владелец репозитория.
      if (!sameLogin(c?.user?.login, this.owner)) continue;
      const parsed = parseLedgerComment(c.body);
      if (parsed) items.push({ user: parsed.user, ref: c.id, blob: parsed.blob });
    }
    return items.sort((a, b) => a.ref - b.ref);
  }

  async write(user, ref, blob) {
    const body = { body: formatLedgerComment(user, blob) };
    if (ref) {
      try {
        await this.api.request('PATCH', `/repos/${this.repo}/issues/comments/${ref}`, { body });
        return ref;
      } catch (err) {
        if (!(err instanceof ApiError && err.kind === 'notfound')) throw err;
        // комментарий кто-то удалил — создадим заново
      }
    }
    const { data } = await this.api.request('POST', `/repos/${this.repo}/issues/${this.issue}/comments`, { body });
    this.#etag = null;
    return data.id;
  }
}
