// Общение с GitHub API: сайт хранит очки в комментариях одной служебной записи (issue).
// Ничего, кроме api.github.com, сайт во внешнем мире не трогает.

import {
  ALBUM_TITLE, VAULT_TITLE, formatRecordComment, formatVaultBody, parseRecordComment, parseVaultBody, pickVaultIssue,
  sameLogin,
} from './vault-format.js';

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

  /**
   * → { status, data, etag }. При status 304 (ничего не изменилось) data === null.
   * keepalive: true — запрос доживёт до конца, даже если страничку в этот момент закрывают.
   */
  async request(method, path, { body, etag, keepalive = false } = {}) {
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
        ...(keepalive ? { keepalive: true } : null),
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

/** Пустой «снимок» хранилища: записи каждого вида. */
export const emptySnapshot = () => ({ ledger: [], profile: [], pulse: [] });

/**
 * Хранилище записей котиков в комментариях записи №issue.
 * Интерфейс общий с LocalStore: list() / write() / writeRecord(), а ещё snapshot и onSnapshot.
 *
 * Один запрос list() приносит сразу всё: ведомости с очками, профили и отметки «я в сети».
 * Ведомости он возвращает (их ждёт KittyBook), а остальное складывает в snapshot и сообщает в onSnapshot.
 */
export class GitHubStore {
  #etag = null;

  /** { ledger, profile, pulse }: массивы { user, ref, blob, at } — at = когда запись меняли (мс, время сервера) */
  snapshot = emptySnapshot();

  /** Необязательный обработчик: вызывается после каждого list(), который принёс свежие данные. */
  onSnapshot = null;

  constructor({ api, repo, issue }) {
    this.api = api;
    this.repo = repo;
    this.issue = issue;
    this.owner = repo.split('/')[0];
  }

  /** → null, если с прошлого раза ничего не менялось; иначе ведомости [{ user, ref, blob }] в порядке создания. */
  async list({ force = false } = {}) {
    const res = await this.api.request('GET', `/repos/${this.repo}/issues/${this.issue}/comments?per_page=100`, {
      etag: force ? null : this.#etag,
    });
    if (res.status === 304) return null;
    this.#etag = res.etag ?? null;
    const snapshot = emptySnapshot();
    for (const c of Array.isArray(res.data) ? res.data : []) {
      // Чужие комментарии игнорируем: настоящие записи пишет только владелец репозитория.
      if (!sameLogin(c?.user?.login, this.owner)) continue;
      const rec = parseRecordComment(c.body);
      if (!rec || !snapshot[rec.kind]) continue;
      snapshot[rec.kind].push({ user: rec.key, ref: c.id, blob: rec.blob, at: Date.parse(c.updated_at) || 0 });
    }
    for (const items of Object.values(snapshot)) items.sort((a, b) => a.ref - b.ref);
    this.snapshot = snapshot;
    try { this.onSnapshot?.(snapshot); } catch { /* обработчик сам разберётся со своими ошибками */ }
    return snapshot.ledger;
  }

  /** Записывает ведомость котика. */
  write(user, ref, blob) {
    return this.writeRecord('ledger', user, ref, blob);
  }

  /** Создаёт или обновляет запись вида kind. → адрес записи (ref) */
  async writeRecord(kind, user, ref, blob, { keepalive = false } = {}) {
    const body = { body: formatRecordComment(kind, user, blob) };
    if (ref) {
      try {
        await this.api.request('PATCH', `/repos/${this.repo}/issues/comments/${ref}`, { body, keepalive });
        return ref;
      } catch (err) {
        if (!(err instanceof ApiError && err.kind === 'notfound')) throw err;
        // комментарий кто-то удалил — создадим заново
      }
    }
    const { data } = await this.api.request('POST', `/repos/${this.repo}/issues/${this.issue}/comments`, { body, keepalive });
    this.#etag = null;
    return data.id;
  }
}

// ---------- запись-хранилище: чтение и правка её текста ----------

/**
 * Читает запись-хранилище №issue. → { issue, token, keys? }
 * Бросает ApiError('notfound'), если запись удалена, подменена или её текст испорчен.
 */
export async function readVault(api, repo, issue) {
  const { data } = await api.request('GET', `/repos/${repo}/issues/${issue}`);
  const parsed = data && !data.pull_request && data.title === VAULT_TITLE && sameLogin(data.user?.login, repo.split('/')[0])
    ? parseVaultBody(data.body)
    : null;
  if (!parsed) throw new ApiError('notfound', 404, 'vault issue is missing or damaged');
  const vault = { issue, token: parsed.token };
  if (parsed.keys) vault.keys = parsed.keys;
  return vault;
}

/**
 * Кладёт в запись-хранилище новый «сейф» котика (после смены пароля). → свежий { issue, token, keys }
 * Запись общая на двоих, поэтому перед правкой перечитываем её, а после — проверяем, что сейф на месте.
 */
export async function publishEnvelope(api, repo, issue, user, envelope) {
  let lastError = new ApiError('http', 0, 'could not save the envelope');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const before = await readVault(api, repo, issue);
      const current = before.keys?.[user];
      const mine = { ...envelope, n: Math.max(envelope.n, (current?.n ?? 0) + 1) };
      const body = formatVaultBody({ token: before.token, keys: { ...before.keys, [user]: mine } });
      await api.request('PATCH', `/repos/${repo}/issues/${issue}`, { body: { body } });
      const after = await readVault(api, repo, issue);
      const saved = after.keys?.[user];
      if (saved && saved.n === mine.n && saved.salt === mine.salt && saved.wrap === mine.wrap && saved.sign === mine.sign) return after;
    } catch (err) {
      if (!(err instanceof ApiError) || ['auth', 'forbidden', 'notfound', 'gone'].includes(err.kind)) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

// ---------- альбом: картинки котиков ----------

/**
 * Картинки лежат кусочками в комментариях отдельной записи «kitty-album» — чтобы не утяжелять
 * запись с очками, которую сайт перечитывает каждые несколько секунд.
 * Интерфейс общий с LocalAlbum (js/album.js): put(key, blob) → ref, get(ref) → { key, blob }, remove(ref).
 */
export class GitHubAlbum {
  #issue = null;

  constructor({ api, repo }) {
    this.api = api;
    this.repo = repo;
    this.owner = repo.split('/')[0];
  }

  /** Находит запись-альбом, а если её ещё нет — создаёт (и закрывает, чтобы не мозолила глаза). */
  async #ensureIssue() {
    if (this.#issue) return this.#issue;
    const query = new URLSearchParams({ creator: this.owner, state: 'all', sort: 'created', direction: 'asc', per_page: '100' });
    const { data } = await this.api.request('GET', `/repos/${this.repo}/issues?${query}`);
    const found = (Array.isArray(data) ? data : [])
      .filter((it) => it && !it.pull_request && it.title === ALBUM_TITLE && sameLogin(it.user?.login, this.owner))
      .sort((a, b) => a.number - b.number)[0];
    if (found) {
      this.#issue = found.number;
      return this.#issue;
    }
    const body = [
      '🐱🖼 **Good Kitty Points — альбом.**',
      '',
      'Здесь сайт хранит картинки котиков (аватарки и картинки для диалога) — зашифрованными кусочками в комментариях.',
      'Пожалуйста, не редактируй и не удаляй эту запись.',
      '',
    ].join('\n');
    const created = (await this.api.request('POST', `/repos/${this.repo}/issues`, { body: { title: ALBUM_TITLE, body } })).data;
    this.#issue = created.number;
    try {
      await this.api.request('PATCH', `/repos/${this.repo}/issues/${created.number}`, { body: { state: 'closed' } });
      await this.api.request('PUT', `/repos/${this.repo}/issues/${created.number}/lock`, { body: { lock_reason: 'resolved' } });
    } catch { /* не критично */ }
    return this.#issue;
  }

  /** Сохраняет один кусочек картинки. key — «номер.кусочек.всего». → адрес комментария */
  async put(key, blob) {
    const issue = await this.#ensureIssue();
    const body = { body: formatRecordComment('pic', key, blob) };
    return (await this.api.request('POST', `/repos/${this.repo}/issues/${issue}/comments`, { body })).data.id;
  }

  /** → { key, blob }. Бросает ApiError('notfound'), если кусочка нет или он не от владельца. */
  async get(ref) {
    const { data } = await this.api.request('GET', `/repos/${this.repo}/issues/comments/${ref}`);
    const rec = sameLogin(data?.user?.login, this.owner) ? parseRecordComment(data.body) : null;
    if (rec?.kind !== 'pic') throw new ApiError('notfound', 404, 'picture part is missing');
    return { key: rec.key, blob: rec.blob };
  }

  async remove(ref) {
    try {
      await this.api.request('DELETE', `/repos/${this.repo}/issues/comments/${ref}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.kind === 'notfound')) throw err;
    }
  }
}
