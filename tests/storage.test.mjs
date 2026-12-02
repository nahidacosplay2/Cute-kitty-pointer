// Сквозные тесты хранилища на игрушечном GitHub (tests/mock-github.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { KittyBook } from '../docs/js/core/book.js';
import { _setOffsetForTests, now as clockNow, syncClock } from '../docs/js/core/clock.js';
import { randomBytes } from '../docs/js/core/crypto.js';
import { ApiError, GitHubApi, GitHubStore, findVaultIssue } from '../docs/js/core/github.js';
import {
  buildAuthConfig, deriveAppKeys, loadVerifyKeys, openToken, unlockUser, userKeyFromPassword,
} from '../docs/js/core/keys.js';
import { CooldownError, emptyLedger, sealLedger } from '../docs/js/core/ledger.js';
import { SetupError, connectStorage } from '../docs/js/core/storage-setup.js';
import { LocalStore } from '../docs/js/core/store-local.js';
import { discoverVault } from '../docs/js/core/vault.js';
import {
  UNCONFIGURED, VAULT_TITLE, formatLedgerComment, formatVaultBody, parseVaultBody, parseVaultFile,
} from '../docs/js/core/vault-format.js';
import { bake } from '../tools/bake-vault.mjs';
import { createMockGitHub } from './mock-github.mjs';

const HALF_HOUR = 30 * 60 * 1000;
const OWNER_TOKEN = 'github_pat_OWNER_TOKEN_1';

// Два котика с быстрым (тестовым) конфигом паролей.
const auth = await buildAuthConfig({ passwords: { murk: 'pw-murk', rere: 'pw-rere' }, iterations: 1000 });
const verifyKeys = await loadVerifyKeys(auth);
const signKeys = {};
let sharedVk;
for (const user of ['murk', 'rere']) {
  const u = await unlockUser(user, await userKeyFromPassword(user, `pw-${user}`, auth), auth);
  signKeys[user] = u.signKey;
  sharedVk = u.vk;
}

/** Память одного устройства (в браузере это localStorage). */
const deviceMemory = () => {
  const m = new Map();
  return { get: (u) => m.get(u) ?? null, set: (u, b) => m.set(u, b), size: () => m.size };
};

class MemoryStorage {
  #m = new Map();
  getItem(k) { return this.#m.has(k) ? this.#m.get(k) : null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
}

async function world() {
  const gh = createMockGitHub({
    owner: 'Kitty-Owner',
    repo: 'kitty-repo',
    tokens: {
      [OWNER_TOKEN]: { login: 'kitty-owner', issues: 'write' },
      github_pat_OWNER_TOKEN_2: { login: 'kitty-owner', issues: 'write' },
      github_pat_READONLY: { login: 'kitty-owner', issues: 'read' },
      ghp_STRANGER: { login: 'stranger', issues: 'write' },
    },
  });
  const keys = await deriveAppKeys(sharedVk);
  const api = (token) => new GitHubApi({ token, base: gh.apiBase, fetchImpl: gh.fetch });
  const repo = gh.repoSlug;
  const time = { t: Date.UTC(2026, 11, 1, 12, 0, 0) };
  /** Открытая страничка котика `me` (на отдельном «устройстве»). */
  const book = (me, issue, { token = OWNER_TOKEN, dataKey = keys.dataKey, signKey = signKeys[me], cache = null } = {}) => new KittyBook({
    store: new GitHubStore({ api: api(token), repo, issue }),
    me,
    signKey,
    verifyKeys,
    dataKey,
    cooldownMs: HALF_HOUR,
    now: () => time.t,
    cache,
  });
  return { gh, keys, api, repo, time, book };
}

async function connected() {
  const w = await world();
  const res = await connectStorage({ api: w.api(OWNER_TOKEN), repo: w.repo, token: OWNER_TOKEN, keys: w.keys });
  return { ...w, issue: res.issue, setup: res };
}

// ---------------------------------------------------------------- подключение хранилища

test('setup: создаёт запись-хранилище, закрывает и блокирует её', async () => {
  const steps = [];
  const w = await world();
  const res = await connectStorage({
    api: w.api(OWNER_TOKEN), repo: w.repo, token: OWNER_TOKEN, keys: w.keys, onStep: (s) => steps.push(s),
  });
  assert.deepEqual(steps, ['token', 'repo', 'vault', 'tidy']);
  assert.equal(res.created, true);
  assert.equal(res.login, 'kitty-owner');

  const [issue] = w.gh.state.issues;
  assert.equal(issue.number, res.issue);
  assert.equal(issue.title, VAULT_TITLE);
  assert.equal(issue.state, 'closed');
  assert.equal(issue.locked, true);
  assert.equal(parseVaultBody(issue.body).token, res.token);
  assert.equal(await openToken(w.keys.tokenKey, res.token), OWNER_TOKEN, 'токен лежит зашифрованным');
  assert.ok(!issue.body.includes(OWNER_TOKEN), 'открытого токена в записи нет');
  assert.equal(w.gh.state.comments.length, 0, 'ведомости появятся при первом действии');
});

test('setup: повторный запуск меняет токен, но не трогает очки', async () => {
  const w = await connected();
  const murk = w.book('murk', w.issue);
  await murk.refresh();
  await murk.give(1, 'за чай');

  const again = await connectStorage({
    api: w.api('github_pat_OWNER_TOKEN_2'), repo: w.repo, token: 'github_pat_OWNER_TOKEN_2', keys: w.keys,
  });
  assert.equal(again.created, false);
  assert.equal(again.issue, w.issue);
  assert.notEqual(again.token, w.setup.token);
  assert.equal(await openToken(w.keys.tokenKey, again.token), 'github_pat_OWNER_TOKEN_2');
  assert.equal(w.gh.state.issues.length, 1);

  const rere = w.book('rere', w.issue, { token: 'github_pat_OWNER_TOKEN_2' });
  await rere.refresh();
  assert.equal(rere.points('rere'), 1);
});

test('setup: понятные ошибки', async () => {
  const w = await world();
  const run = (token) => connectStorage({ api: w.api(token), repo: w.repo, token, keys: w.keys });
  const code = (c) => (err) => err instanceof SetupError && err.code === c;

  await assert.rejects(run('github_pat_WRONG'), code('bad-token'));
  await assert.rejects(run('ghp_STRANGER'), code('not-owner'));
  await assert.rejects(run('github_pat_READONLY'), code('no-issues-permission'));
  assert.equal(w.gh.state.issues.length, 0, 'ничего не создано');

  w.gh.state.hasIssues = false;
  await assert.rejects(run(OWNER_TOKEN), code('issues-disabled'));
  w.gh.state.hasIssues = true;

  w.gh.state.rateLimited = true;
  await assert.rejects(run(OWNER_TOKEN), code('rate'));
  w.gh.state.rateLimited = false;

  w.gh.state.offline = true;
  await assert.rejects(run(OWNER_TOKEN), code('network'));
});

// ---------------------------------------------------------------- очки

test('murk дарит rere очко — rere видит его у себя', async () => {
  const w = await connected();
  const murk = w.book('murk', w.issue);
  const rere = w.book('rere', w.issue);
  await murk.refresh();
  await rere.refresh();
  assert.equal(murk.points('rere'), 0);

  const entry = await murk.give(1, 'за обнимашки');
  assert.deepEqual(entry, { s: 1, t: w.time.t, d: 1, n: 'за обнимашки' });
  assert.equal(murk.points('rere'), 1);
  assert.equal(murk.points('murk'), 0, 'свои очки не изменились');

  assert.deepEqual(await rere.refresh(), { changed: true });
  assert.equal(rere.points('rere'), 1);
  assert.equal(rere.points('murk'), 0);
  assert.deepEqual(rere.history().map((e) => [e.by, e.to, e.d, e.n]), [['murk', 'rere', 1, 'за обнимашки']]);

  w.time.t += 1000;
  await rere.give(-1, 'вредность');
  await murk.refresh();
  assert.equal(murk.points('murk'), -1, 'очки могут уйти в минус');
  assert.equal(murk.points('rere'), 1);
  assert.ok(w.gh.state.comments.every((c) => !/обнимашки|вредность|"plus"/.test(c.body)), 'в хранилище всё зашифровано');
});

test('свои очки изменить нельзя — даже зная общий ключ и имея доступ к хранилищу', async () => {
  const w = await connected();
  const rerePhone = deviceMemory();
  const rere = w.book('rere', w.issue, { cache: rerePhone });
  await rere.refresh();
  await rere.give(-1, 'за вредность');          // у murk теперь −1
  const murk = w.book('murk', w.issue);
  await murk.refresh();
  assert.equal(murk.points('murk'), -1);

  // 1) В книге просто нет операции «начислить себе»: give всегда пишет в ведомость вошедшего.
  await murk.give(1);
  assert.equal(murk.points('murk'), -1);
  assert.equal(murk.points('rere'), 1);

  const freshDevice = async () => {
    const b = w.book('murk', w.issue);
    await b.refresh();
    return b.points('murk');
  };
  const rereComment = () => w.gh.state.comments.find((c) => c.body.includes('kitty-ledger:rere'));
  const overwrite = (blob) => w.api(OWNER_TOKEN).request('PATCH', `/repos/${w.repo}/issues/comments/${rereComment().id}`, {
    body: { body: formatLedgerComment('rere', blob) },
  });
  const honestBlob = rereComment().body;

  // 2) Хитрый murk открывает консоль и притворяется rere, подписывая своим ключом.
  const impostor = w.book('rere', w.issue, { signKey: signKeys.murk });
  await impostor.refresh();
  w.time.t += HALF_HOUR;
  await impostor.give(1, 'я молодец');
  assert.ok(await freshDevice() <= 0, 'подделку никто не принимает: подпись не rere');

  // 3) Он перезаписывает ведомость rere «миллионом очков» напрямую через API.
  await overwrite(await sealLedger(w.keys.dataKey, signKeys.murk, { ...emptyLedger('rere'), seq: 99, plus: 1_000_000 }));
  assert.ok(await freshDevice() <= 0);

  // 4) Тогда он просто стирает её, чтобы −1 исчез… и это видно на новом устройстве, НО:
  w.gh.state.comments.splice(w.gh.state.comments.indexOf(rereComment()), 1);
  assert.equal(await freshDevice(), 0);
  //    …телефон rere всё помнит и при первом же обновлении возвращает запись на место.
  await rere.refresh();
  assert.equal(rere.points('murk'), -1, 'для самой rere ничего не изменилось');
  assert.equal(await freshDevice(), -1, 'справедливость восстановлена для всех');
  assert.equal(rereComment().body, honestBlob, 'возвращена ровно та же подписанная запись');

  // 5) Откат к старой (подлинной!) версии тоже не проходит.
  const old = rereComment().body.match(/```\n(.+)\n```/)[1];
  w.time.t += HALF_HOUR;
  await rere.give(-1, 'ещё вредность');         // у murk −2
  await overwrite(old);                          // murk возвращает версию, где было −1
  assert.equal(await freshDevice(), -1, 'новое устройство пока видит откат');
  await rere.refresh();
  assert.equal(rere.points('murk'), -2);
  assert.equal(await freshDevice(), -2, '…но телефон rere снова всё починил');
});

test('память устройства: очки видны сразу, а испорченную запись напарника чинит любой из двоих', async () => {
  const w = await connected();
  const murkPhone = deviceMemory();
  const rere = w.book('rere', w.issue);
  await rere.give(1, 'за заботу');

  const murk = w.book('murk', w.issue, { cache: murkPhone });
  assert.equal(await murk.restoreFromCache(), false, 'пока вспоминать нечего');
  await murk.refresh();
  assert.equal(murk.points('murk'), 1);
  assert.equal(murkPhone.size(), 1, 'запомнили ведомость rere');

  // страничку открыли заново без сети — очки показываются из памяти
  w.gh.state.offline = true;
  const reopened = w.book('murk', w.issue, { cache: murkPhone });
  assert.equal(await reopened.restoreFromCache(), true);
  assert.equal(reopened.points('murk'), 1);
  await assert.rejects(reopened.refresh(), (e) => e.kind === 'network');
  await assert.rejects(reopened.give(1), (e) => e.kind === 'network', 'без связи действие не записывается');
  assert.equal(reopened.points('rere'), 0);
  w.gh.state.offline = false;

  // запись rere случайно удалили — телефон murk возвращает её (она подписана rere, менять её не нужно)
  w.gh.state.comments.length = 0;
  await reopened.refresh({ force: true });
  assert.equal(w.gh.state.comments.length, 1);
  const other = w.book('rere', w.issue);
  await other.refresh();
  assert.equal(other.points('murk'), 1);

  // чужая или испорченная память не мешает
  const junk = { get: () => 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', set: () => { throw new Error('quota'); } };
  const b = w.book('murk', w.issue, { cache: junk });
  assert.equal(await b.restoreFromCache(), false);
  await b.refresh();
  assert.equal(b.points('murk'), 1);
});

test('пауза 30 минут соблюдается, в том числе с другого устройства', async () => {
  const w = await connected();
  const phone = w.book('murk', w.issue);
  await phone.refresh();
  await phone.give(1);
  assert.equal(phone.cooldownLeft(), HALF_HOUR);

  await assert.rejects(phone.give(1), CooldownError);
  await assert.rejects(phone.give(-1), CooldownError);

  // у rere пауза своя — действие murk её не запускает
  const rere = w.book('rere', w.issue);
  await rere.refresh();
  assert.equal(rere.cooldownLeft(), 0);
  await rere.give(1);

  // второе устройство murk: только что открыли, данных в памяти нет
  const laptop = w.book('murk', w.issue);
  w.time.t += HALF_HOUR - 1000;
  await assert.rejects(laptop.give(1), (err) => err instanceof CooldownError && err.remainingMs === 1000);
  assert.equal(laptop.points('rere'), 1);

  w.time.t += 1000;
  await laptop.give(-1);
  assert.equal(laptop.points('rere'), 0);

  // телефон ещё не знает о действии с ноутбука, но перед записью сверяется с хранилищем
  await assert.rejects(phone.give(1), CooldownError);
  assert.equal(phone.points('rere'), 0, 'заодно подтянул свежие данные');
  assert.equal(phone.cooldownLeft(), HALF_HOUR);
});

test('оба нажимают одновременно — ничьё очко не теряется', async () => {
  const w = await connected();
  const murk = w.book('murk', w.issue);
  const rere = w.book('rere', w.issue);
  await Promise.all([murk.refresh(), rere.refresh()]);
  await Promise.all([murk.give(1), rere.give(1)]);
  await Promise.all([murk.refresh(), rere.refresh()]);
  for (const b of [murk, rere]) {
    assert.equal(b.points('murk'), 1);
    assert.equal(b.points('rere'), 1);
  }
  assert.equal(w.gh.state.comments.length, 2, 'по одной ведомости на котика');
});

test('опрос: без изменений — 304 и ничего не перерисовываем', async () => {
  const w = await connected();
  const book = w.book('murk', w.issue);
  assert.deepEqual(await book.refresh(), { changed: false }, 'пустое хранилище — менять нечего');
  await w.book('rere', w.issue).give(1);
  assert.deepEqual(await book.refresh(), { changed: true });
  const before = w.gh.state.calls.length;
  assert.deepEqual(await book.refresh(), { changed: false });
  assert.deepEqual(await book.refresh(), { changed: false });
  assert.equal(w.gh.state.calls.length, before + 2, 'ровно по одному лёгкому запросу на проверку');
  w.time.t += HALF_HOUR;
  await w.book('rere', w.issue).give(1);
  assert.deepEqual(await book.refresh(), { changed: true });
  assert.equal(book.points('murk'), 2);
});

test('чужие и битые комментарии игнорируются', async () => {
  const w = await connected();
  const issue = w.gh.state.issues[0];
  issue.locked = false; // представим, что блокировку сняли

  // посторонний подсовывает «ведомость» с миллионом очков, зашифрованную и подписанную своими ключами
  const evil = await buildAuthConfig({ passwords: { murk: 'evil-1', rere: 'evil-2' }, iterations: 1000 });
  const evilUser = await unlockUser('murk', await userKeyFromPassword('murk', 'evil-1', evil), evil);
  const evilKeys = await deriveAppKeys(evilUser.vk);
  const fake = await sealLedger(evilKeys.dataKey, evilUser.signKey, { ...emptyLedger('murk'), seq: 9, plus: 1_000_000 });
  await w.api('ghp_STRANGER').request('POST', `/repos/${w.repo}/issues/${issue.number}/comments`, {
    body: { body: formatLedgerComment('murk', fake) },
  });
  // и даже если такой мусор появится от имени владельца, он не расшифруется
  w.gh.state.comments.unshift({
    id: 5, issue: issue.number, body: formatLedgerComment('rere', fake), user: { login: 'kitty-owner' },
  });

  const book = w.book('rere', w.issue);
  await book.refresh();
  assert.equal(book.points('rere'), 0);
  assert.equal(book.points('murk'), 0);
  await book.give(1);
  assert.equal(book.points('murk'), 1);

  issue.locked = true;
  await assert.rejects(
    w.api('ghp_STRANGER').request('POST', `/repos/${w.repo}/issues/${issue.number}/comments`, { body: { body: 'x' } }),
    (err) => err instanceof ApiError && err.kind === 'forbidden',
  );
});

test('если ведомость удалили, она восстанавливается при следующем действии', async () => {
  const w = await connected();
  const book = w.book('murk', w.issue);
  await book.refresh();
  await book.give(1);
  w.time.t += HALF_HOUR;
  await book.give(1);

  const idx = w.gh.state.comments.findIndex((c) => c.body.includes('kitty-ledger:murk'));
  w.gh.state.comments.splice(idx, 1);

  w.time.t += HALF_HOUR;
  await book.give(1);
  const other = w.book('rere', w.issue);
  await other.refresh();
  assert.equal(other.points('rere'), 3, 'счёт не потерялся');
});

test('после смены ключей (новые пароли «с нуля») старые ведомости не мешают новым', async () => {
  const w = await connected();
  await w.book('murk', w.issue).give(1);

  const auth2 = await buildAuthConfig({ passwords: { murk: 'n1-pass', rere: 'n2-pass' }, iterations: 1000 });
  const verify2 = await loadVerifyKeys(auth2);
  const u2 = await unlockUser('murk', await userKeyFromPassword('murk', 'n1-pass', auth2), auth2);
  const keys2 = await deriveAppKeys(u2.vk);
  await connectStorage({ api: w.api(OWNER_TOKEN), repo: w.repo, token: OWNER_TOKEN, keys: keys2 });

  const mk = () => new KittyBook({
    store: new GitHubStore({ api: w.api(OWNER_TOKEN), repo: w.repo, issue: w.issue }),
    me: 'murk', signKey: u2.signKey, verifyKeys: verify2, dataKey: keys2.dataKey, cooldownMs: HALF_HOUR, now: () => w.time.t,
  });
  const fresh = mk();
  await fresh.refresh();
  assert.equal(fresh.points('rere'), 0, 'старая ведомость под прежним ключом не читается — счёт с нуля');
  await fresh.give(1);
  const again = mk();
  await again.refresh();
  assert.equal(again.points('rere'), 1);
  assert.equal(w.gh.state.comments.length, 2, 'новая ведомость лежит рядом со старой, ничего не затирая');
});

test('посторонний с чужим токеном или без токена ничего не может записать', async () => {
  const w = await connected();
  await w.book('murk', w.issue).give(1);
  const id = w.gh.state.comments[0].id;
  for (const token of ['ghp_STRANGER', 'github_pat_READONLY']) {
    await assert.rejects(
      w.api(token).request('PATCH', `/repos/${w.repo}/issues/comments/${id}`, { body: { body: 'hacked' } }),
      (err) => err instanceof ApiError && err.kind === 'forbidden',
    );
  }
  await assert.rejects(
    w.api('github_pat_WRONG').request('GET', `/repos/${w.repo}/issues/${w.issue}/comments`),
    (err) => err instanceof ApiError && err.kind === 'auth' && err.status === 401,
  );
  assert.ok(!w.gh.state.comments[0].body.includes('hacked'));
});

test('ошибки API различаются по виду', async () => {
  const w = await connected();
  const api = w.api(OWNER_TOKEN);
  await assert.rejects(api.request('GET', `/repos/${w.repo}/issues/comments/999999`), (e) => e.kind === 'notfound');
  w.gh.state.rateLimited = true;
  await assert.rejects(api.request('GET', '/user'), (e) => e.kind === 'rate' && e.retryAt > Date.now());
  w.gh.state.rateLimited = false;
  w.gh.state.offline = true;
  await assert.rejects(api.request('GET', '/user'), (e) => e.kind === 'network' && e.status === 0);
});

// ---------------------------------------------------------------- поиск хранилища и «запекание»

test('findVaultIssue и bake не верят чужим записям', async () => {
  const w = await world();
  const fakeBody = formatVaultBody({ token: 'Z'.repeat(80) });
  await w.api('ghp_STRANGER').request('POST', `/repos/${w.repo}/issues`, { body: { title: VAULT_TITLE, body: fakeBody } });

  assert.equal(await findVaultIssue(w.api(null), w.repo), null);
  assert.deepEqual(await bake({ repo: w.repo, apiBase: w.gh.apiBase, fetchImpl: w.gh.fetch }), { v: 1, configured: false });

  const res = await connectStorage({ api: w.api(OWNER_TOKEN), repo: w.repo, token: OWNER_TOKEN, keys: w.keys });
  assert.equal(res.issue, 2, 'настоящая запись — вторая по счёту');
  assert.deepEqual(
    await bake({ repo: w.repo, token: 'ci', apiBase: w.gh.apiBase, fetchImpl: (u, i) => w.gh.fetch(u, { ...i, headers: { ...i.headers, Authorization: `Bearer ${OWNER_TOKEN}` } }) }),
    { v: 1, configured: true, issue: 2, token: res.token },
  );
});

test('bake: при сбое сети падает, а не публикует сайт без ключа', async () => {
  const w = await connected();
  w.gh.state.offline = true;
  await assert.rejects(bake({ repo: w.repo, apiBase: w.gh.apiBase, fetchImpl: w.gh.fetch, attempts: 2, delayMs: 1 }));
});

test('discoverVault: файл → память браузера → публичный API', async () => {
  const w = await world();
  const storage = new MemoryStorage();
  const shortMemory = new MemoryStorage();
  let file = null; // содержимое vault.json на сайте (null → 404)
  let siteDown = false;
  const fetchImpl = async (url, init) => {
    if (String(url).startsWith('https://site.test/')) {
      if (siteDown) throw new TypeError('fetch failed');
      return file === null ? new Response('nope', { status: 404 }) : new Response(JSON.stringify(file));
    }
    return w.gh.fetch(url, init);
  };
  const discover = (extra = {}) => discoverVault({
    siteBase: 'https://site.test/kitty/', repo: w.repo, apiBase: w.gh.apiBase, fetchImpl, storage, shortMemory, ...extra,
  });
  const apiCalls = () => w.gh.countCalls((c) => c.path.includes('/issues?'));

  // 1) ничего не настроено
  assert.deepEqual(await discover(), { status: 'unconfigured' });
  assert.equal(apiCalls(), 1);
  assert.deepEqual(await discover(), { status: 'unconfigured' });
  assert.equal(apiCalls(), 1, '«пусто» запоминается на пару минут — API не дёргаем');

  // 2) владелец подключил хранилище; файл ещё не запёкся → находим через API (fresh игнорирует память)
  const res = await connectStorage({ api: w.api(OWNER_TOKEN), repo: w.repo, token: OWNER_TOKEN, keys: w.keys });
  const viaApi = await discover({ fresh: true });
  assert.deepEqual(viaApi, { status: 'ready', vault: { issue: res.issue, token: res.token }, source: 'api' });

  // 3) дальше берём из памяти браузера, без сети
  const before = apiCalls();
  assert.equal((await discover()).source, 'cache');
  assert.equal(apiCalls(), before);

  // 4) появился запечённый файл — он главнее
  file = { v: 1, configured: true, issue: res.issue, token: res.token };
  assert.equal((await discover()).source, 'file');
  assert.equal(apiCalls(), before);

  // 5) API недоступен, файла нет — выручает память
  file = null;
  w.gh.state.rateLimited = true;
  assert.equal((await discover({ fresh: true })).source, 'cache');

  // 6) новое устройство под лимитом GitHub и без файла: честно говорим «не знаю», а не «демо»
  const fresh = await discoverVault({
    siteBase: 'https://site.test/kitty/', repo: w.repo, apiBase: w.gh.apiBase, fetchImpl,
    storage: new MemoryStorage(), shortMemory: new MemoryStorage(),
  });
  assert.equal(fresh.status, 'unknown');
  assert.equal(fresh.error.kind, 'rate');

  // 7) «не настроено» в файле — не приговор (хранилище могли подключить после сборки сайта): всё равно «не знаю»
  file = { v: 1, configured: false };
  const stale = await discoverVault({
    siteBase: 'https://site.test/kitty/', repo: w.repo, apiBase: w.gh.apiBase, fetchImpl,
    storage: new MemoryStorage(), shortMemory: new MemoryStorage(),
  });
  assert.equal(stale.status, 'unknown');
  //    …а когда GitHub снова отвечает — находим хранилище, хотя файл устарел
  w.gh.state.rateLimited = false;
  const found = await discoverVault({
    siteBase: 'https://site.test/kitty/', repo: w.repo, apiBase: w.gh.apiBase, fetchImpl,
    storage: new MemoryStorage(), shortMemory: new MemoryStorage(),
  });
  assert.equal(found.source, 'api');
  assert.equal(found.vault.issue, res.issue);

  // 7б) viaApi: спрашиваем GitHub напрямую, даже если файл и память говорят другое
  file = { v: 1, configured: true, issue: 999, token: res.token };
  assert.equal((await discover()).vault.issue, 999, 'обычно файл главнее');
  const direct = await discover({ viaApi: true });
  assert.deepEqual([direct.source, direct.vault.issue], ['api', res.issue]);
  file = null;
  w.gh.state.rateLimited = true;

  // 8) сайт недоступен целиком — не падаем
  siteDown = true;
  assert.equal((await discover()).source, 'cache');
});

// ---------------------------------------------------------------- демо-режим и часы

test('демо-режим: две вкладки одного браузера видят действия друг друга', async () => {
  const storage = new MemoryStorage();
  const { dataKey } = await deriveAppKeys(sharedVk);
  const time = { t: 1_000_000_000 };
  const mk = (me) => new KittyBook({
    store: new LocalStore(storage), me, signKey: signKeys[me], verifyKeys, dataKey, cooldownMs: HALF_HOUR, now: () => time.t,
  });
  const a = mk('murk');
  const b = mk('rere');
  assert.deepEqual(await a.refresh(), { changed: false }, 'пусто — менять нечего');
  await a.give(1, 'демо');
  assert.deepEqual(await b.refresh(), { changed: true });
  assert.equal(b.points('rere'), 1);
  assert.deepEqual(await b.refresh(), { changed: false });
  await assert.rejects(mk('murk').give(1), CooldownError, 'пауза действует и в новой вкладке');
  await b.give(-1);
  await a.refresh();
  assert.equal(a.points('murk'), -1);
  assert.ok(!storage.getItem('gkp.demo.ledger.murk').includes('демо'), 'и в демо данные зашифрованы');
});

test('docs/vault.json в репозитории — заготовка «не подключено» или сведения о настоящем хранилище', async () => {
  const { readFile } = await import('node:fs/promises');
  const file = JSON.parse(await readFile(new URL('../docs/vault.json', import.meta.url), 'utf8'));
  // Заготовку после настройки сам заменяет сценарий GitHub Actions (tools/remember-vault.sh).
  // Мусора в файле быть не должно: сайт читает его первым делом.
  const vault = parseVaultFile(file);
  if (vault) {
    // «keys» появляется, когда кто-то из котиков сменил пароль в настройках (там лежат их новые сейфы)
    const expected = { v: 1, configured: true, issue: vault.issue, token: vault.token };
    if (vault.keys) expected.keys = vault.keys;
    assert.deepEqual(file, expected, 'в файле ничего лишнего');
  } else {
    assert.deepEqual(file, UNCONFIGURED);
  }
});

test('часы сверяются с сервером', async () => {
  const skew = 10 * 60 * 1000;
  const headers = () => new Headers({ date: new Date(Date.now() + skew).toUTCString() });
  assert.equal(await syncClock('https://site.test/x', async () => ({ headers: headers() })), true);
  assert.ok(Math.abs(clockNow() - Date.now() - skew) < 2000, 'телефон отстаёт на 10 минут — поправили');

  assert.equal(await syncClock('https://site.test/x', async () => ({ headers: new Headers({ date: new Date().toUTCString() }) })), true);
  assert.equal(clockNow() - Date.now() < 5, true, 'мелкое расхождение не трогаем');

  // ответ из кэша CDN: в Date может стоять и время выдачи, и время создания (тогда «сейчас» = Date + Age)
  for (const dateShift of [0, -300_000]) {
    _setOffsetForTests(777_000);
    const cached = new Headers({ date: new Date(Date.now() + dateShift).toUTCString(), age: '300' });
    assert.equal(await syncClock('https://site.test/x', async () => ({ headers: cached })), true);
    assert.ok(Math.abs(clockNow() - Date.now()) < 5, 'кэш CDN не сбивает часы');
  }

  _setOffsetForTests(1234);
  assert.equal(await syncClock('https://site.test/x', async () => { throw new TypeError('offline'); }), false);
  assert.equal(await syncClock('https://site.test/x', async () => ({ headers: new Headers() })), false);
  assert.ok(Math.abs(clockNow() - Date.now() - 1234) < 5, 'при сбое остаётся прежняя поправка');
  _setOffsetForTests(0);
});
