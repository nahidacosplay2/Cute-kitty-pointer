// Игрушечный GitHub для тестов: ровно те эндпоинты Issues API, которыми пользуется сайт.
// createMockGitHub() возвращает { fetch, state, ... } — `fetch` можно подставить вместо настоящего.

import { createHash } from 'node:crypto';

const json = (status, data, headers = {}) => new Response(status === 204 ? null : JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
});

export function createMockGitHub({ owner = 'kitty-owner', repo = 'kitty-repo', tokens = {} } = {}) {
  const state = {
    owner,
    repo,
    hasIssues: true,
    offline: false,
    rateLimited: false,
    // token → { login, issues: 'write' | 'read' }
    tokens: { ...tokens },
    issues: [],
    comments: [],
    nextIssue: 1,
    nextComment: 1001,
    calls: [],
    clock: null, // () => мс: тесты могут подставить свои часы
  };

  const base = `/repos/${owner}/${repo}`;
  const now = () => new Date(state.clock?.() ?? Date.now()).toISOString();
  const etagOf = (data) => `W/"${createHash('sha1').update(JSON.stringify(data)).digest('hex')}"`;

  function auth(headers) {
    const h = headers.get('authorization');
    if (!h) return { anonymous: true };
    const token = h.replace(/^Bearer\s+/i, '');
    const who = state.tokens[token];
    return who ? { ...who } : { invalid: true };
  }

  const canWrite = (who) => !who.anonymous && who.issues === 'write' && who.login.toLowerCase() === owner.toLowerCase();

  async function handle(method, url, headers, bodyText) {
    const u = new URL(url);
    const path = u.pathname;
    state.calls.push({ method, path: path + u.search, auth: headers.get('authorization') ? 'token' : 'anon' });

    if (state.rateLimited) {
      return json(403, { message: 'API rate limit exceeded for 203.0.113.7.' }, {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600),
      });
    }

    const who = auth(headers);
    if (who.invalid) return json(401, { message: 'Bad credentials' });
    const body = bodyText ? JSON.parse(bodyText) : {};
    let m;

    if (method === 'GET' && path === '/user') {
      if (who.anonymous) return json(401, { message: 'Requires authentication' });
      return json(200, { login: who.login });
    }

    if (method === 'GET' && path === base) {
      return json(200, { full_name: `${owner}/${repo}`, has_issues: state.hasIssues, owner: { login: owner }, private: false });
    }

    if (path === `${base}/issues`) {
      if (method === 'GET') {
        const creator = u.searchParams.get('creator');
        const perPage = Number(u.searchParams.get('per_page') ?? 30);
        const page = Number(u.searchParams.get('page') ?? 1);
        let list = state.issues.filter((i) => !creator || i.user.login.toLowerCase() === creator.toLowerCase());
        list = list.sort((a, b) => a.number - b.number).slice((page - 1) * perPage, page * perPage);
        return json(200, list, { etag: etagOf(list) });
      }
      if (method === 'POST') {
        if (!state.hasIssues) return json(410, { message: 'Issues are disabled for this repo' });
        if (who.anonymous) return json(401, { message: 'Requires authentication' });
        // Любой залогиненный пользователь может завести issue в публичном репозитории;
        // токену владельца для этого нужно право Issues: write.
        const outsider = who.login.toLowerCase() !== owner.toLowerCase();
        if (!outsider && who.issues !== 'write') return json(403, { message: 'Resource not accessible by personal access token' });
        const issue = {
          number: state.nextIssue++, title: String(body.title ?? ''), body: String(body.body ?? ''),
          user: { login: who.login }, state: 'open', locked: false, created_at: now(), updated_at: now(),
        };
        state.issues.push(issue);
        return json(201, issue);
      }
    }

    if ((m = path.match(new RegExp(`^${base}/issues/(\\d+)$`)))) {
      const issue = state.issues.find((i) => i.number === Number(m[1]));
      if (!issue) return json(404, { message: 'Not Found' });
      if (method === 'GET') return json(200, issue);
      if (method === 'PATCH') {
        if (!canWrite(who)) return json(403, { message: 'Resource not accessible by personal access token' });
        if (typeof body.body === 'string') issue.body = body.body;
        if (typeof body.state === 'string') issue.state = body.state;
        issue.updated_at = now();
        return json(200, issue);
      }
    }

    if ((m = path.match(new RegExp(`^${base}/issues/(\\d+)/lock$`))) && method === 'PUT') {
      const issue = state.issues.find((i) => i.number === Number(m[1]));
      if (!issue) return json(404, { message: 'Not Found' });
      if (!canWrite(who)) return json(403, { message: 'Resource not accessible by personal access token' });
      issue.locked = true;
      return json(204, null);
    }

    if ((m = path.match(new RegExp(`^${base}/issues/(\\d+)/comments$`)))) {
      const issue = state.issues.find((i) => i.number === Number(m[1]));
      if (!issue) return json(404, { message: 'Not Found' });
      if (method === 'GET') {
        const list = state.comments.filter((c) => c.issue === issue.number).map(({ issue: _i, ...c }) => c);
        const etag = etagOf(list);
        if (headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
        return json(200, list, { etag });
      }
      if (method === 'POST') {
        if (who.anonymous) return json(401, { message: 'Requires authentication' });
        const outsider = who.login.toLowerCase() !== owner.toLowerCase();
        if (outsider && issue.locked) return json(403, { message: 'Unable to create comment because issue is locked.' });
        if (!outsider && who.issues !== 'write') return json(403, { message: 'Resource not accessible by personal access token' });
        if (String(body.body ?? '').length > 65536) return json(422, { message: 'Validation Failed: body is too long (maximum is 65536 characters)' });
        const comment = {
          id: state.nextComment++, issue: issue.number, body: String(body.body ?? ''),
          user: { login: who.login }, created_at: now(), updated_at: now(),
        };
        state.comments.push(comment);
        const { issue: _i, ...pub } = comment;
        return json(201, pub);
      }
    }

    if ((m = path.match(new RegExp(`^${base}/issues/comments/(\\d+)$`)))) {
      const comment = state.comments.find((c) => c.id === Number(m[1]));
      if (!comment) return json(404, { message: 'Not Found' });
      const { issue: _i, ...pub } = comment;
      if (method === 'GET') return json(200, pub);
      if (method === 'PATCH') {
        if (!canWrite(who)) return json(403, { message: 'Resource not accessible by personal access token' });
        if (String(body.body ?? '').length > 65536) return json(422, { message: 'Validation Failed: body is too long (maximum is 65536 characters)' });
        comment.body = String(body.body ?? '');
        comment.updated_at = now();
        return json(200, { ...pub, body: comment.body, updated_at: comment.updated_at });
      }
      if (method === 'DELETE') {
        if (!canWrite(who)) return json(403, { message: 'Resource not accessible by personal access token' });
        state.comments.splice(state.comments.indexOf(comment), 1);
        return json(204, null);
      }
    }

    return json(404, { message: 'Not Found' });
  }

  /** Замена глобального fetch. */
  async function fetchImpl(url, init = {}) {
    if (state.offline) throw new TypeError('fetch failed');
    const headers = new Headers(init.headers ?? {});
    return handle((init.method ?? 'GET').toUpperCase(), String(url), headers, init.body ?? '');
  }

  return {
    state,
    fetch: fetchImpl,
    handle,
    apiBase: 'https://api.github.test',
    repoSlug: `${owner}/${repo}`,
    countCalls: (pred) => state.calls.filter(pred).length,
  };
}
