// Одноразовое подключение общего хранилища (делает владелец репозитория на странице /setup/).
// Создаёт или обновляет запись «kitty-vault» с зашифрованным ключом доступа.
// Ведомости с очками появятся под ней сами — при первом действии каждого котика.

import { ApiError, findVaultIssue } from './github.js';
import { sealToken } from './keys.js';
import { VAULT_TITLE, formatVaultBody, parseVaultBody, sameLogin } from './vault-format.js';

/** Ошибка с понятной человеку причиной: code — ключ для текста в интерфейсе. */
export class SetupError extends Error {
  constructor(code, detail = '') {
    super(`${code}${detail ? `: ${detail}` : ''}`);
    this.name = 'SetupError';
    this.code = code;
    this.detail = detail;
  }
}

const wrap = (err, forbiddenCode) => {
  if (err instanceof SetupError) return err;
  if (err instanceof ApiError) {
    if (err.kind === 'auth') return new SetupError('bad-token');
    if (err.kind === 'network') return new SetupError('network');
    if (err.kind === 'rate') return new SetupError('rate');
    if (err.kind === 'gone') return new SetupError('issues-disabled');
    if (err.kind === 'forbidden' || err.kind === 'notfound') return new SetupError(forbiddenCode, err.message);
    return new SetupError('github', err.message);
  }
  return new SetupError('unknown', err?.message ?? String(err));
};

/**
 * @param api      GitHubApi с новым токеном
 * @param repo     "owner/name"
 * @param token    сам токен (будет зашифрован ключом tokenKey)
 * @param keys     { tokenKey } из deriveAppKeys()
 * @param onStep   необязательный колбэк прогресса: ('token' | 'repo' | 'vault' | 'tidy')
 * @param keepEnvelopes  что делать с «сейфами» паролей, сменённых на сайте, при повторной настройке:
 *                 функция (сейфы) → сейфы, которые нужно оставить. По умолчанию остаются все.
 * @returns        { issue, token: зашифрованныйТокен, login, created, keys: оставшиесяСейфы | null }
 */
export async function connectStorage({ api, repo, token, keys, onStep = () => {}, keepEnvelopes = (envelopes) => envelopes }) {
  const [owner] = repo.split('/');

  onStep('token');
  let login;
  try {
    login = (await api.request('GET', '/user')).data?.login;
  } catch (err) {
    throw wrap(err, 'bad-token');
  }

  onStep('repo');
  let info;
  try {
    info = (await api.request('GET', `/repos/${repo}`)).data;
  } catch (err) {
    throw wrap(err, 'no-repo-access');
  }
  // Сайт доверяет только записям владельца репозитория, поэтому токен должен быть именно его.
  if (!sameLogin(login, owner)) throw new SetupError('not-owner', login ?? '');
  if (info?.has_issues === false) throw new SetupError('issues-disabled');

  onStep('vault');
  const encrypted = await sealToken(keys.tokenKey, token);
  let issue;
  let created = false;
  let envelopes = null;
  try {
    const existing = await findVaultIssue(api, repo);
    if (existing) {
      // Меняем только ключ доступа. Пароли, которые котики сменили на сайте, остаются в силе.
      envelopes = (await keepEnvelopes(parseVaultBody(existing.body)?.keys ?? null)) ?? null;
      const body = formatVaultBody({ token: encrypted, keys: envelopes });
      issue = (await api.request('PATCH', `/repos/${repo}/issues/${existing.number}`, { body: { body } })).data;
    } else {
      const body = formatVaultBody({ token: encrypted });
      issue = (await api.request('POST', `/repos/${repo}/issues`, { body: { title: VAULT_TITLE, body } })).data;
      created = true;
    }
  } catch (err) {
    throw wrap(err, 'no-issues-permission');
  }
  const number = issue.number;

  // Наводим порядок: закрываем запись (чтобы не мозолила глаза) и запрещаем посторонним её комментировать.
  onStep('tidy');
  try {
    await api.request('PATCH', `/repos/${repo}/issues/${number}`, { body: { state: 'closed' } });
  } catch { /* не критично */ }
  try {
    await api.request('PUT', `/repos/${repo}/issues/${number}/lock`, { body: { lock_reason: 'resolved' } });
  } catch { /* не критично */ }

  return { issue: number, token: encrypted, login, created, keys: envelopes };
}
