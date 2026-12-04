// Профили, картинки, «я в сети» и смена пароля на сайте — на игрушечном GitHub (tests/mock-github.mjs).
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import { importVerifyKey, randomBytes, fromB64u, signBytes, verifyBytes } from '../docs/js/core/crypto.js';
import {
  ApiError, GitHubAlbum, GitHubApi, GitHubStore, publishEnvelope, readVault,
} from '../docs/js/core/github.js';
import {
  WrongPasswordError, buildAuthConfig, buildEnvelope, deriveAppKeys, effectiveAuth, loadVerifyKeys, pubFingerprint,
  unlockRaw, unlockUser, userKeyFromPassword,
} from '../docs/js/core/keys.js';
import { PART_BYTES, joinBytes, newPicId, openPart, sealPart, sha256, splitBytes } from '../docs/js/core/media.js';
import {
  NAME_LIMIT, PIC_LIMIT, cleanName, cleanPic, emptyProfile, openProfile, sealProfile, validateProfile,
} from '../docs/js/core/profile.js';
import { openPulse, presenceOf, sealPulse } from '../docs/js/core/pulse.js';
import { connectStorage } from '../docs/js/core/storage-setup.js';
import { LocalStore } from '../docs/js/core/store-local.js';
import { discoverVault, readCache, rememberVault } from '../docs/js/core/vault.js';
import {
  ALBUM_TITLE, cleanEnvelopes, formatRecordComment, formatVaultBody, mergeEnvelopes, parsePicKey, parseVaultBody,
  parseVaultFile, picKey, validEnvelope, vaultFileFromIssue,
} from '../docs/js/core/vault-format.js';
import { bake } from '../tools/bake-vault.mjs';
import { createMockGitHub } from './mock-github.mjs';

const OWNER_TOKEN = 'github_pat_OWNER';

const auth = await buildAuthConfig({ passwords: { murk: 'pw-murk', rere: 'pw-rere' }, iterations: 1000 });
const verifyKeys = await loadVerifyKeys(auth);
const users = {};
for (const user of ['murk', 'rere']) {
  users[user] = await unlockUser(user, await userKeyFromPassword(user, `pw-${user}`, auth), auth);
}
const keys = await deriveAppKeys(users.murk.vk);

class MemoryStorage {
  #m = new Map();
  getItem(k) { return this.#m.has(k) ? this.#m.get(k) : null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
}

async function world() {
  const gh = createMockGitHub({
    tokens: { [OWNER_TOKEN]: { login: 'kitty-owner', issues: 'write' }, ghp_STRANGER: { login: 'stranger', issues: 'write' } },
  });
  const api = (token = OWNER_TOKEN) => new GitHubApi({ token, base: gh.apiBase, fetchImpl: gh.fetch });
  const repo = gh.repoSlug;
  const setup = await connectStorage({ api: api(), repo, token: OWNER_TOKEN, keys });
  const store = () => new GitHubStore({ api: api(), repo, issue: setup.issue });
  return { gh, api, repo, issue: setup.issue, setup, store };
}

// ---------------------------------------------------------------- смена пароля на сайте

test('смена пароля: новый сейф открывается новым паролем и хранит те же ключи', async () => {
  const raw = await unlockRaw('murk', await userKeyFromPassword('murk', 'pw-murk', auth), auth);
  const { envelope, userKey } = await buildEnvelope({ user: 'murk', password: 'Новый Пароль 1', n: 1, auth, ...raw });
  assert.ok(validEnvelope(envelope));
  assert.equal(envelope.for, await pubFingerprint(auth.users.murk.pub));

  const eff = await effectiveAuth({ murk: envelope }, auth);
  // новый пароль (регистр и пробелы по краям не важны) открывает те же самые ключи
  const again = await unlockRaw('murk', await userKeyFromPassword('murk', '  новый пароль 1 ', eff), eff);
  assert.deepEqual(again.vk, raw.vk);
  assert.deepEqual(again.signPkcs8, raw.signPkcs8);
  assert.deepEqual(await userKeyFromPassword('murk', 'новый пароль 1', eff), userKey, 'этот же ключ кладётся в «запомнить меня»');

  // подпись новым входом по-прежнему проверяется прежним открытым ключом — напарнику ничего менять не надо
  const { signKey } = await unlockUser('murk', userKey, eff);
  const sig = await signBytes(signKey, new Uint8Array([1, 2, 3]));
  assert.equal(await verifyBytes(verifyKeys.murk, sig, new Uint8Array([1, 2, 3])), true);

  // прежний пароль сайт больше не принимает; rere смена не коснулась
  await assert.rejects(async () => unlockRaw('murk', await userKeyFromPassword('murk', 'pw-murk', eff), eff), WrongPasswordError);
  await unlockRaw('rere', await userKeyFromPassword('rere', 'pw-rere', eff), eff);
  // и сохранённый «запомнить меня» от прежнего пароля тоже перестаёт подходить
  await assert.rejects(async () => unlockRaw('murk', await userKeyFromPassword('murk', 'pw-murk', auth), eff), WrongPasswordError);
});

test('смена пароля: сейф от прежнего поколения ключей не учитывается', async () => {
  const raw = await unlockRaw('murk', await userKeyFromPassword('murk', 'pw-murk', auth), auth);
  const { envelope } = await buildEnvelope({ user: 'murk', password: 'changed-on-site', n: 3, auth, ...raw });

  // хозяин сделал «npm run passwords» с нуля: ключи новые, пароли — из новой настройки
  const fresh = await buildAuthConfig({ passwords: { murk: 'brand-new', rere: 'brand-new-2' }, iterations: 1000 });
  const eff = await effectiveAuth({ murk: envelope }, fresh);
  assert.equal(eff.users.murk.salt, fresh.users.murk.salt, 'старый сейф проигнорирован');
  await unlockRaw('murk', await userKeyFromPassword('murk', 'brand-new', eff), eff);
  assert.equal(await effectiveAuth(null, auth), auth);
});

test('смена пароля: сейф новее встроенного побеждает, а старее — нет (хозяин может выдать пароль заново)', async () => {
  const raw = await unlockRaw('murk', await userKeyFromPassword('murk', 'pw-murk', auth), auth);
  const onSite = await buildEnvelope({ user: 'murk', password: 'changed-on-site', n: 2, auth, ...raw });

  // обычный случай: во встроенных сейфах номера нет (0) — действует сейф с сайта
  let eff = await effectiveAuth({ murk: onSite.envelope }, auth);
  assert.equal(eff.users.murk.n, 2);
  await assert.rejects(userKeyFromPassword('murk', 'pw-murk', eff).then((k) => unlockRaw('murk', k, eff)), WrongPasswordError);

  // котик забыл слово, и хозяин сделал «npm run passwords» (те же ключи, новые пароли, номер — время)
  const keep = { vk: raw.vk, sign: {}, pub: {} };
  for (const user of ['murk', 'rere']) {
    keep.sign[user] = (await unlockRaw(user, await userKeyFromPassword(user, `pw-${user}`, auth), auth)).signPkcs8;
    keep.pub[user] = auth.users[user].pub;
  }
  const reissued = await buildAuthConfig({ passwords: { murk: 'from-owner', rere: 'from-owner-2' }, iterations: 1000, keep, n: 1_800_000_000 });
  assert.equal(reissued.users.murk.n, 1_800_000_000);
  assert.equal(reissued.users.murk.pub, auth.users.murk.pub, 'ключи те же');
  eff = await effectiveAuth({ murk: onSite.envelope }, reissued);
  assert.equal(eff.users.murk.salt, reissued.users.murk.salt, 'сейф с сайта устарел');
  assert.deepEqual((await unlockRaw('murk', await userKeyFromPassword('murk', 'from-owner', eff), eff)).vk, raw.vk);

  // следующая смена на сайте получает номер больше встроенного — и снова действует
  const later = await buildEnvelope({ user: 'murk', password: 'again-on-site', n: reissued.users.murk.n + 1, auth: reissued, ...raw });
  eff = await effectiveAuth({ murk: later.envelope }, reissued);
  assert.equal(eff.users.murk.salt, later.envelope.salt);
  assert.equal(validEnvelope(later.envelope), true);
});

test('сейфы: проверка, чистка и выбор более нового', () => {
  const env = (n) => ({ n, for: 'F'.repeat(22), salt: 'S'.repeat(22), wrap: 'W'.repeat(80), sign: 'G'.repeat(222) });
  assert.ok(validEnvelope(env(1)));
  for (const bad of [null, {}, { ...env(1), n: 0 }, { ...env(1), n: 1.5 }, { ...env(1), salt: 'короткая' }, { ...env(1), wrap: '!!' }, { ...env(1), sign: 'x' }]) {
    assert.equal(validEnvelope(bad), false);
  }
  assert.equal(cleanEnvelopes({ stranger: env(1), murk: { n: 1 } }), null);
  assert.deepEqual(cleanEnvelopes({ murk: { ...env(2), extra: 'лишнее' }, stranger: env(1) }), { murk: env(2) });
  assert.deepEqual(mergeEnvelopes({ murk: env(2) }, { murk: env(5), rere: env(1) }), { murk: env(5), rere: env(1) });
  assert.deepEqual(mergeEnvelopes({ murk: env(5) }, { murk: env(2) }), { murk: env(5) });
  assert.equal(mergeEnvelopes(null, undefined), null);

  // запись-хранилище без сейфов выглядит ровно как раньше
  const token = 'T'.repeat(80);
  assert.deepEqual(parseVaultBody(formatVaultBody({ token })), { v: 1, token });
  assert.ok(!formatVaultBody({ token }).includes('keys'));
  assert.deepEqual(parseVaultBody(formatVaultBody({ token, keys: { murk: env(4), junk: 1 } })), { v: 1, token, keys: { murk: env(4) } });
  assert.deepEqual(vaultFileFromIssue({ number: 7, body: formatVaultBody({ token }) }), { v: 1, configured: true, issue: 7, token });
  const file = vaultFileFromIssue({ number: 7, body: formatVaultBody({ token, keys: { rere: env(1) } }) });
  assert.deepEqual(file, { v: 1, configured: true, issue: 7, token, keys: { rere: env(1) } });
  assert.deepEqual(parseVaultFile(file), { issue: 7, token, keys: { rere: env(1) } });
});

test('смена пароля: сейф кладётся в запись-хранилище и не затирает чужой', async () => {
  const w = await world();
  const before = await readVault(w.api(), w.repo, w.issue);
  assert.deepEqual(before, { issue: w.issue, token: w.setup.token });

  const rawMurk = await unlockRaw('murk', await userKeyFromPassword('murk', 'pw-murk', auth), auth);
  const m1 = await buildEnvelope({ user: 'murk', password: 'murk-second', n: 1, auth, ...rawMurk });
  let vault = await publishEnvelope(w.api(), w.repo, w.issue, 'murk', m1.envelope);
  assert.deepEqual(vault.keys, { murk: m1.envelope });
  assert.equal(vault.token, w.setup.token, 'ключ доступа остался на месте');

  const rawRere = await unlockRaw('rere', await userKeyFromPassword('rere', 'pw-rere', auth), auth);
  const r1 = await buildEnvelope({ user: 'rere', password: 'rere-second', n: 1, auth, ...rawRere });
  vault = await publishEnvelope(w.api(), w.repo, w.issue, 'rere', r1.envelope);
  assert.deepEqual(vault.keys, { murk: m1.envelope, rere: r1.envelope });

  // вторая смена: номер растёт, даже если устройство думало, что это «первая»
  const m2 = await buildEnvelope({ user: 'murk', password: 'murk-third', n: 1, auth, ...rawMurk });
  vault = await publishEnvelope(w.api(), w.repo, w.issue, 'murk', m2.envelope);
  assert.equal(vault.keys.murk.n, 2);
  assert.equal(vault.keys.murk.salt, m2.envelope.salt);
  assert.deepEqual(vault.keys.rere, r1.envelope);

  // запись по-прежнему закрыта, заблокирована и читается сборщиком vault.json
  const issue = w.gh.state.issues[0];
  assert.equal(issue.state, 'closed');
  assert.equal(issue.locked, true);
  const baked = await bake({ repo: w.repo, token: OWNER_TOKEN, apiBase: w.gh.apiBase, fetchImpl: w.gh.fetch });
  assert.deepEqual(baked, { v: 1, configured: true, issue: w.issue, token: w.setup.token, keys: vault.keys });

  // повторная настройка (новый ключ доступа) сейфы не теряет…
  const again = await connectStorage({ api: w.api(), repo: w.repo, token: OWNER_TOKEN, keys });
  assert.deepEqual(again.keys, vault.keys);
  assert.deepEqual((await readVault(w.api(), w.repo, w.issue)).keys, vault.keys);
  // …если только хозяин не решил иначе (например, ключи создали заново)
  const dropped = await connectStorage({ api: w.api(), repo: w.repo, token: OWNER_TOKEN, keys, keepEnvelopes: () => null });
  assert.equal(dropped.keys, null);
  assert.equal((await readVault(w.api(), w.repo, w.issue)).keys, undefined);

  // посторонний ничего положить не может; чужая или испорченная запись хранилищем не считается
  await assert.rejects(publishEnvelope(w.api('ghp_STRANGER'), w.repo, w.issue, 'murk', m1.envelope), (e) => e instanceof ApiError && e.kind === 'forbidden');
  issue.body = 'испорчено';
  await assert.rejects(readVault(w.api(), w.repo, w.issue), (e) => e instanceof ApiError && e.kind === 'notfound');
});

test('поиск хранилища: из файла и памяти браузера берётся самый новый сейф', async () => {
  const env = (n) => ({ n, for: 'F'.repeat(22), salt: `${n}`.padEnd(22, 'S'), wrap: 'W'.repeat(80), sign: 'G'.repeat(222) });
  const token = 'T'.repeat(80);
  const repo = 'kitty-owner/kitty-repo';
  const storage = new MemoryStorage();
  const shortMemory = new MemoryStorage();
  let file = { v: 1, configured: true, issue: 3, token };
  const fetchImpl = async () => new Response(JSON.stringify(file));
  const find = (extra = {}) => discoverVault({ siteBase: 'https://site.test/', repo, fetchImpl, storage, shortMemory, ...extra });

  assert.deepEqual((await find()).vault, { issue: 3, token });

  // это устройство только что сменило пароль murk, а файл на сайте ещё старый
  rememberVault(storage, repo, { issue: 3, token, keys: { murk: env(2) } }, shortMemory);
  assert.deepEqual((await find()).vault, { issue: 3, token, keys: { murk: env(2) } });
  assert.deepEqual((await find({ fresh: true })).vault.keys, { murk: env(2) }, 'даже когда памяти «не верим», сейфы не теряются');

  // файл обновился: в нём более новый сейф murk и сейф rere
  file = { ...file, keys: { murk: env(3), rere: env(1) } };
  assert.deepEqual((await find()).vault.keys, { murk: env(3), rere: env(1) });
  assert.deepEqual(readCache(storage, repo).keys, { murk: env(3), rere: env(1) });

  // хранилище пересоздали (другая запись) — старые сейфы к ней не относятся
  file = { v: 1, configured: true, issue: 9, token };
  assert.deepEqual((await find()).vault, { issue: 9, token });
});

// ---------------------------------------------------------------- профиль

test('профиль: подписан хозяином, напарник его читает, но подделать не может', async () => {
  const profile = { ...emptyProfile('murk'), seq: 1, name: 'Мурк ⚡' };
  const blob = await sealProfile(keys.dataKey, users.murk.signKey, profile);
  assert.ok(!blob.includes('Мурк'));
  assert.deepEqual(await openProfile(keys.dataKey, verifyKeys.murk, 'murk', blob), profile);

  // rere знает общий ключ, но подписать профиль murk не может; выдать свой профиль за чужой — тоже
  const forged = await sealProfile(keys.dataKey, users.rere.signKey, { ...profile, name: 'вредина' });
  await assert.rejects(openProfile(keys.dataKey, verifyKeys.murk, 'murk', forged));
  const own = await sealProfile(keys.dataKey, users.rere.signKey, { ...emptyProfile('rere'), seq: 1 });
  await assert.rejects(openProfile(keys.dataKey, verifyKeys.murk, 'murk', own));
  await assert.rejects(openProfile(keys.dataKey, verifyKeys.rere, 'rere', blob));

  // посторонний с другими ключами
  const other = await deriveAppKeys(randomBytes(32));
  await assert.rejects(openProfile(other.dataKey, verifyKeys.murk, 'murk', blob));
});

test('профиль: имя и описания картинок приводятся в порядок', () => {
  assert.equal(cleanName('  Мурк \n\t котик  '), 'Мурк котик');
  assert.equal(cleanName('a\u202eb\u0000c'), 'a b c');
  assert.equal(Array.from(cleanName('😺'.repeat(50))).length, NAME_LIMIT);
  assert.equal(cleanName(null), '');

  const sha = 'h'.repeat(43);
  const pic = { id: 'a1b2c3d4e5f6', refs: [1001, 1002], sha, type: 'image/webp', w: 640, h: 800 };
  assert.deepEqual(cleanPic({ ...pic, when: 'night', focus: [130, -5], extra: 1 }), { ...pic, when: 'night', focus: [100, 0] });
  assert.deepEqual(cleanPic({ ...pic, when: 'any' }), pic);
  for (const bad of [null, { ...pic, id: 'КОТ' }, { ...pic, refs: [] }, { ...pic, refs: [1, 2, 3, 4, 5] }, { ...pic, refs: [-1] }, { ...pic, sha: 'x' }, { ...pic, type: 'text/html' }, { ...pic, w: 0 }, { ...pic, h: 99999 }]) {
    assert.equal(cleanPic(bad), null);
  }

  const many = Array.from({ length: PIC_LIMIT + 3 }, (_, i) => ({ ...pic, id: `pic${String(i).padStart(9, '0')}` }));
  const clean = validateProfile({ v: 1, by: 'rere', seq: 4, name: ' Рере ', avatar: pic, pics: [pic, pic, { junk: true }, ...many], builtins: false, hack: 1 }, 'rere');
  assert.equal(clean.name, 'Рере');
  assert.equal(clean.pics.length, PIC_LIMIT, 'не больше положенного, без повторов и мусора');
  assert.equal(clean.builtins, false);
  assert.equal('hack' in clean, false);
  assert.throws(() => validateProfile({ v: 1, by: 'murk', seq: 1 }, 'rere'));
  assert.throws(() => validateProfile({ v: 1, by: 'rere', seq: -1 }, 'rere'));
});

// ---------------------------------------------------------------- картинки

test('картинки: шифруются кусочками, которые нельзя переставить, и помещаются в комментарии', async () => {
  const w = await world();
  const album = new GitHubAlbum({ api: w.api(), repo: w.repo });
  // (getRandomValues выдаёт не больше 65 536 байт за раз)
  const bytes = joinBytes([randomBytes(PART_BYTES), randomBytes(PART_BYTES), randomBytes(1234)]);
  const id = newPicId();
  assert.match(id, /^[a-f0-9]{12}$/);

  const parts = splitBytes(bytes);
  assert.equal(parts.length, 3);
  const refs = [];
  for (const [i, part] of parts.entries()) {
    refs.push(await album.put(picKey(id, i, parts.length), await sealPart(keys.dataKey, id, i, parts.length, part)));
  }

  // альбом — отдельная запись владельца: создаётся один раз, закрыта и заблокирована
  const albums = w.gh.state.issues.filter((i) => i.title === ALBUM_TITLE);
  assert.equal(albums.length, 1);
  assert.equal(albums[0].state, 'closed');
  assert.equal(albums[0].locked, true);
  assert.equal(w.gh.state.comments.filter((c) => c.issue === albums[0].number).length, 3);
  assert.ok(w.gh.state.comments.every((c) => c.body.length <= 65536));
  await new GitHubAlbum({ api: w.api(), repo: w.repo }).put(picKey(newPicId(), 0, 1), await sealPart(keys.dataKey, 'x', 0, 1, new Uint8Array(5)));
  assert.equal(w.gh.state.issues.filter((i) => i.title === ALBUM_TITLE).length, 1, 'второй альбом не заводится');

  // читаем обратно (как другое устройство)
  const reader = new GitHubAlbum({ api: w.api(), repo: w.repo });
  const restored = [];
  for (const [i, ref] of refs.entries()) {
    const got = await reader.get(ref);
    assert.deepEqual(parsePicKey(got.key), { id, index: i, total: 3 });
    restored.push(await openPart(keys.dataKey, id, i, 3, got.blob));
  }
  assert.equal(await sha256(joinBytes(restored)), await sha256(bytes));

  // кусочек не на своём месте, от другой картинки или под чужим ключом — не расшифруется
  const first = (await reader.get(refs[0])).blob;
  await assert.rejects(openPart(keys.dataKey, id, 1, 3, first));
  await assert.rejects(openPart(keys.dataKey, newPicId(), 0, 3, first));
  await assert.rejects(openPart(keys.dataKey, id, 0, 2, first));
  await assert.rejects(openPart((await deriveAppKeys(randomBytes(32))).dataKey, id, 0, 3, first));

  // комментарий постороннего альбом не принимает; удалённый кусочек — «не найден», повторное удаление не падает
  const strangerIssue = w.gh.state.issues[0];
  strangerIssue.locked = false;
  const fake = (await w.api('ghp_STRANGER').request('POST', `/repos/${w.repo}/issues/${strangerIssue.number}/comments`, {
    body: { body: formatRecordComment('pic', picKey(id, 0, 3), first) },
  })).data.id;
  await assert.rejects(reader.get(fake), (e) => e instanceof ApiError && e.kind === 'notfound');
  await reader.remove(refs[2]);
  await reader.remove(refs[2]);
  await assert.rejects(reader.get(refs[2]), (e) => e instanceof ApiError && e.kind === 'notfound');
});

// ---------------------------------------------------------------- «я в сети»

test('отметка «я в сети»: зашифрована и каждый раз новая', async () => {
  const a = await sealPulse(keys.dataKey, 'murk', true);
  const b = await sealPulse(keys.dataKey, 'murk', true);
  assert.notEqual(a, b, 'текст отметки меняется при каждом обновлении');
  assert.deepEqual(await openPulse(keys.dataKey, 'murk', a), { on: true });
  assert.deepEqual(await openPulse(keys.dataKey, 'murk', await sealPulse(keys.dataKey, 'murk', false)), { on: false });
  await assert.rejects(openPulse(keys.dataKey, 'rere', a), 'отметку murk нельзя выдать за отметку rere');

  const now = 1_000_000;
  assert.equal(presenceOf(null, now, 60_000), 'unknown');
  assert.equal(presenceOf({ on: true, at: 0 }, now, 60_000), 'unknown');
  assert.equal(presenceOf({ on: true, at: now - 10_000 }, now, 60_000), 'online');
  assert.equal(presenceOf({ on: true, at: now - 61_000 }, now, 60_000), 'offline', 'давно не обновлялась — уже не в сети');
  assert.equal(presenceOf({ on: false, at: now - 1000 }, now, 60_000), 'offline', 'котик сам сказал, что ушёл');
});

test('хранилище: один запрос приносит ведомости, профили и отметки', async () => {
  const w = await world();
  const clock = { t: Date.UTC(2026, 11, 2, 12, 0, 0) };
  w.gh.state.clock = () => clock.t;
  const mine = w.store();
  const seen = [];
  mine.onSnapshot = (snap) => seen.push(snap);

  assert.deepEqual(await mine.list(), []);
  const profileBlob = await sealProfile(keys.dataKey, users.murk.signKey, { ...emptyProfile('murk'), seq: 1, name: 'Мурк' });
  const profileRef = await mine.writeRecord('profile', 'murk', null, profileBlob);
  const pulseRef = await mine.writeRecord('pulse', 'murk', null, await sealPulse(keys.dataKey, 'murk', true));
  const ledgerRef = await mine.write('murk', null, 'LEDGERBLOB');

  // напарник читает всё одним запросом
  const theirs = w.store();
  const calls = w.gh.state.calls.length;
  assert.deepEqual(await theirs.list(), [{ user: 'murk', ref: ledgerRef, blob: 'LEDGERBLOB', at: clock.t }]);
  assert.equal(w.gh.state.calls.length, calls + 1);
  assert.deepEqual(theirs.snapshot.profile, [{ user: 'murk', ref: profileRef, blob: profileBlob, at: clock.t }]);
  assert.equal(theirs.snapshot.pulse.length, 1);
  assert.equal(await theirs.list(), null, 'ничего не менялось — 304');

  // отметка обновляется в той же записи; время обновления ставит сервер
  clock.t += 90_000;
  const next = await sealPulse(keys.dataKey, 'murk', true);
  assert.equal(await mine.writeRecord('pulse', 'murk', pulseRef, next), pulseRef);
  await theirs.list();
  assert.deepEqual(theirs.snapshot.pulse, [{ user: 'murk', ref: pulseRef, blob: next, at: clock.t }]);
  assert.equal(theirs.snapshot.ledger.length, 1);
  assert.equal(w.gh.state.comments.filter((c) => c.issue === w.issue).length, 3);

  // чужие и непонятные комментарии в снимок не попадают
  w.gh.state.issues[0].locked = false;
  await w.api('ghp_STRANGER').request('POST', `/repos/${w.repo}/issues/${w.issue}/comments`, {
    body: { body: formatRecordComment('pulse', 'rere', 'FAKE') },
  });
  w.gh.state.comments.push({ id: 5, issue: w.issue, body: 'просто комментарий', user: { login: 'kitty-owner' }, updated_at: new Date().toISOString() });
  await theirs.list();
  assert.equal(theirs.snapshot.pulse.length, 1);
  assert.equal(theirs.snapshot.profile.length, 1);
  assert.ok(seen.length >= 1);
});

test('демо-хранилище умеет то же самое', async () => {
  const storage = new MemoryStorage();
  const a = new LocalStore(storage);
  const b = new LocalStore(storage);
  assert.deepEqual(await a.list(), []);
  await a.write('murk', null, 'LEDGER');
  assert.equal(storage.getItem('gkp.demo.ledger.murk'), 'LEDGER', 'ведомости лежат там же, где и раньше');
  await a.writeRecord('profile', 'murk', null, 'PROFILE');
  await a.writeRecord('pulse', 'murk', null, 'PULSE');

  assert.deepEqual(await b.list(), [{ user: 'murk', ref: 'murk', blob: 'LEDGER' }]);
  assert.equal(b.snapshot.profile[0].blob, 'PROFILE');
  assert.equal(b.snapshot.pulse[0].blob, 'PULSE');
  assert.ok(Math.abs(b.snapshot.pulse[0].at - Date.now()) < 5000);
  assert.equal(await b.list(), null);
  await a.writeRecord('pulse', 'murk', 'murk', 'PULSE-2');
  assert.notEqual(await b.list(), null);
  assert.equal(b.snapshot.pulse[0].blob, 'PULSE-2');
});

// ---------------------------------------------------------------- мост в приложение для Android

test('мост: без приложения вызовы молчат, с мостом — доходят', async () => {
  const { appBuzz, appNotify, appState, hasAppBridge } = await import('../docs/js/bridge.js');
  assert.equal(hasAppBridge(), false);
  assert.equal(appBuzz(10), false, 'без приложения вибрацию брать некому');
  assert.doesNotThrow(() => {
    appNotify('plus', 'привет', 'текст');
    appState({ my: 1 });
  });

  const calls = [];
  globalThis.KittyBridge = {
    notify: (kind, title, text) => calls.push(['notify', kind, title, text]),
    state: (json) => calls.push(['state', json]),
    buzz: (pattern) => calls.push(['buzz', pattern]),
  };
  try {
    assert.equal(hasAppBridge(), true);
    appNotify('online', 'кто-то в сети', 'загляни');
    appState({ my: 3, their: 4 });
    assert.equal(appBuzz(10), true, 'приложение взяло вибрацию на себя');
    appBuzz([12, 34, 12]);
    assert.deepEqual(calls, [
      ['notify', 'online', 'кто-то в сети', 'загляни'],
      ['state', '{"my":3,"their":4}'],
      ['buzz', '10'],
      ['buzz', '[12,34,12]'],
    ]);
    // мост, который кидается исключениями, не роняет страничку
    globalThis.KittyBridge = {
      notify() { throw new Error('boom'); },
      state() { throw new Error('boom'); },
      buzz() { throw new Error('boom'); },
    };
    assert.equal(appBuzz(10), false, 'упавший мост отдаёт вибрацию обратно браузеру');
    assert.doesNotThrow(() => {
      appNotify('plus', 'x');
      appState({});
    });
  } finally {
    delete globalThis.KittyBridge;
  }
});

test('вибрация: в приложении её даёт мост, а в браузере — navigator.vibrate', async () => {
  const { buzz } = await import('../docs/js/ui/fx.js');
  const calls = [];
  globalThis.KittyBridge = { buzz: (pattern) => calls.push(pattern) };
  try {
    // WebView не умеет navigator.vibrate, поэтому внутри приложения зовём мост
    buzz(10);
    buzz([12, 34, 12]);
    assert.deepEqual(calls, ['10', '[12,34,12]']);
    globalThis.KittyBridge = { buzz() { throw new Error('boom'); } };
    assert.doesNotThrow(() => buzz(10), 'упавший мост не роняет страничку');
  } finally {
    delete globalThis.KittyBridge;
  }

  // вне приложения — обычный способ браузера (на айфоне его просто нет, и это не ошибка)
  const vib = [];
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let replaced = false;
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { vibrate: (p) => vib.push(p) }, configurable: true });
    replaced = true;
    buzz([8]);
    assert.deepEqual(vib, [[8]], 'в браузере вибрация идёт через navigator.vibrate');
  } catch {
    // окружение не даёт подменить navigator — проверим хотя бы, что вызов не падает
    assert.doesNotThrow(() => buzz([8]));
  } finally {
    if (replaced && saved) Object.defineProperty(globalThis, 'navigator', saved);
  }
});

// ---------------------------------------------------------------- словари текстов и иконок

test('все ключи текстов и иконок, которые использует код, существуют', async () => {
  const { T, LINE_KINDS } = await import('../docs/js/text.js');
  const { ICONS } = await import('../docs/js/ui/icons.js');
  const { LINE_EVENTS, SLOTS } = await import('../docs/js/core/profile.js');
  const files = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith('.js')) files.push(full);
    }
  })(new URL('../docs/js/', import.meta.url).pathname);

  const missing = [];
  for (const file of files) {
    if (file.endsWith('/text.js') || file.endsWith('/icons.js')) continue;
    const source = readFileSync(file, 'utf8');
    for (const m of source.matchAll(/\bT\.([A-Za-z0-9_]+)/g)) {
      if (!(m[1] in T)) missing.push(`${basename(file)} → T.${m[1]}`);
    }
    for (const m of source.matchAll(/\bICONS\.([A-Za-z0-9_]+)/g)) {
      if (!(m[1] in ICONS)) missing.push(`${basename(file)} → ICONS.${m[1]}`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'в интерфейсе не должно быть «undefined»');

  // словари покрывают все случаи жизни и времена суток
  assert.ok(LINE_KINDS.every((k) => typeof T.lineEvents[k] === 'string' && T.lineEvents[k]), 'lineEvents');
  assert.deepEqual(LINE_EVENTS, LINE_KINDS, 'события в профиле и в голосах совпадают');
  assert.ok(LINE_KINDS.every((k) => typeof T.voiceFallback[k] === 'string' && T.voiceFallback[k]), 'voiceFallback');
  assert.ok(SLOTS.every((s) => T.slots[s]), 'slots');
});

test('все CSS-классы, которые ставит код, объявлены в стилях', () => {
  const cssDir = new URL('../docs/css/', import.meta.url).pathname;
  const docsDir = new URL('../docs/', import.meta.url).pathname;
  let css = '';
  for (const file of readdirSync(cssDir)) if (file.endsWith('.css')) css += readFileSync(join(cssDir, file), 'utf8');
  // инлайновые <style> на страницах тоже считаются
  for (const page of ['', 'murk/', 'rere/']) {
    const html = join(docsDir, page, 'index.html');
    if (existsSync(html)) for (const m of readFileSync(html, 'utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) css += m[1];
  }

  const files = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith('.js')) files.push(full);
    }
  })(new URL('../docs/js/', import.meta.url).pathname);

  // классы-метки: их ставит код, чтобы искать свои же элементы (стили им не нужны).
  // sheet--lines — метка листа «Реплики»; называть её `lines` нельзя (см. тест про диалоги).
  const MARKERS = new Set(['gallery', 'settings__main', 'sheet--lines']);

  const missing = new Set();
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const names = [];
    for (const m of source.matchAll(/class: (['"`])([^'"`]*)\1/g)) names.push(...m[2].split(/\s+/));
    for (const m of source.matchAll(/classList\.(?:add|remove|toggle)\(\s*'([a-z0-9_-]+)'/g)) names.push(m[1]);
    for (const raw of names) {
      // «gal__badge--${вид}» → проверяем основу «gal__badge»
      const name = raw.split('$')[0].replace(/-+$/, '');
      if (!name || MARKERS.has(name)) continue;
      if (!css.includes(`.${name}`)) missing.add(`${basename(file)} → .${name}`);
    }
  }
  assert.deepEqual([...missing], [], 'класс без стилей — это «голый» элемент в интерфейсе');
});

test('классы листов-диалогов не перебивают «закрытый диалог невидим»', () => {
  const cssDir = new URL('../docs/css/', import.meta.url).pathname;
  let css = '';
  for (const file of readdirSync(cssDir)) if (file.endsWith('.css')) css += readFileSync(join(cssDir, file), 'utf8');

  // классы, у которых в авторских стилях задан display: такой класс на <dialog> сделал бы
  // панель вечной — author-правило сильнее браузерного dialog:not([open]) { display: none }
  const withDisplay = new Set();
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/display\s*:/.test(rule[2])) continue;
    for (const sel of rule[1].split(',')) {
      for (const m of sel.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) withDisplay.add(m[1]);
    }
  }
  assert.ok(withDisplay.size > 5, 'сканер стилей что-то нашёл');

  const sheetsDir = new URL('../docs/js/ui/', import.meta.url).pathname;
  const found = [];
  const collisions = [];
  for (const file of readdirSync(sheetsDir)) {
    if (!file.endsWith('.js')) continue;
    const source = readFileSync(join(sheetsDir, file), 'utf8');
    for (const m of source.matchAll(/h\('dialog',\s*\{\s*class:\s*'([^']+)'/g)) {
      const names = m[1].split(/\s+/).filter(Boolean);
      found.push(`${file}: ${names.join(' ')}`);
      for (const name of names) if (withDisplay.has(name)) collisions.push(`${file} → .${name} задаёт display`);
    }
  }
  assert.ok(found.length >= 4, `нашлись диалоги-листы: ${found.join(' | ')}`);
  assert.deepEqual(collisions, [], 'иначе панель открывается и не убирается');

  // и страховка в стилях на месте
  assert.ok(/dialog:not\(\[open\]\)\s*\{\s*display:\s*none/.test(css), 'правило «закрытый диалог невидим»');
});

test('галерея: отклик мгновенный, сетка не мигает, «взвод» корзинки не сбрасывается', () => {
  const js = readFileSync(new URL('../docs/js/ui/gallery.js', import.meta.url), 'utf8');
  const cssDir = new URL('../docs/css/', import.meta.url).pathname;
  let css = '';
  for (const file of readdirSync(cssDir)) if (file.endsWith('.css')) css += readFileSync(join(cssDir, file), 'utf8');

  // 1) карточки переиспользуются: пересоздание сетки на каждый клик — это мигание картинок и прыжок прокрутки
  assert.ok(js.includes('const cards = new Map('), 'карточки должны жить в Map и обновляться на месте');
  assert.ok(!/clear\(grid\)/.test(js), 'clear(grid) возвращает перерисовку всей сетки');
  assert.ok(js.includes('function syncCard('), 'состояние кнопок обновляется на месте');

  // 2) клик показывает изменение сразу, а отказ хранилища откатывает его обратно
  assert.ok(js.includes('optimistic'), 'показываем изменение до ответа хранилища');
  assert.ok(/async function flip\(/.test(js), 'сердечко и глазик переключаются оптимистично');
  assert.ok(js.includes('busy.add(') && js.includes('b.disabled = isBusy'), 'повторный тап во время сохранения не уходит вторым запросом');

  // 3) «точно удалить?» живёт в листе, а не в кнопке: иначе поллинг или подарок напарника сбрасывают взвод
  assert.ok(/let armed = null/.test(js), 'состояние взвода принадлежит листу');
  assert.ok(js.includes('T.galConfirmRemove'), 'второй клик объясняется подписью, а не только цветом');
  assert.ok(js.includes('pending.add('), 'картинка уезжает с экрана сразу, при отказе возвращается');

  // 4) иконка-сердечко залитая (fill), поэтому выключенное состояние рисуется обводкой —
  //    без stroke кнопка выглядит пустой и непонятно, нажата она или нет
  assert.ok(/\.gal__fav svg \{[^}]*fill: none[^}]*stroke: currentColor/.test(css), 'неактивное сердечко должно быть видно контуром');
  assert.ok(/\.gal__fav\.is-on svg \{[^}]*fill: currentColor/.test(css), 'активное сердечко — залитое');

  // 5) целики под палец: три кнопки в ряд должны влезать в самую узкую колонку сетки
  const size = Number(/\.gal__tools \.icon-btn \{[^}]*width: (\d+)px/.exec(css)?.[1]);
  const gap = Number(/\.gal__tools \{[^}]*gap: (\d+)px/.exec(css)?.[1]);
  const col = Number(/\.gal \{[^}]*minmax\((\d+)px/.exec(css)?.[1]);
  assert.ok(size >= 40, `кнопки в галерее слишком маленькие для пальца: ${size}px`);
  assert.ok(col >= size * 3 + gap * 2, `колонка ${col}px уже ряда из трёх кнопок (${size * 3 + gap * 2}px)`);

  // то же в листе «Реплики»: взвод корзинки принадлежит листу, отклик мгновенный, счётчики в подписи
  const lines = readFileSync(new URL('../docs/js/ui/lines.js', import.meta.url), 'utf8');
  assert.ok(/let armed = null/.test(lines), 'взвод корзинки в репликах тоже должен жить в листе');
  assert.ok(lines.includes('T.linesConfirmRemove'), 'второй клик в репликах объясняется подписью');
  assert.ok(/async function flip\(/.test(lines) && lines.includes('optimistic'), 'глазик в репликах срабатывает сразу');
  assert.ok(lines.includes('pending.add('), 'строка уезжает сразу, при отказе возвращается');
  assert.ok(/model\.mine, model\.sent/.test(lines), 'счётчики реплик входят в подпись перерисовки');
  assert.ok(/\.line__ev\.is-armed/.test(css), 'подтверждение «Точно?» видно и на узком экране');
  const lineBtn = Number(/\.line__tools \.icon-btn \{[^}]*width: (\d+)px/.exec(css)?.[1]);
  assert.ok(lineBtn >= 40, `кнопки в репликах слишком маленькие для пальца: ${lineBtn}px`);
});

test('окошко с репликой: смена картинки — от последней смены, а не от настенных часов', () => {
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const views = readFileSync(new URL('../docs/js/ui/views.js', import.meta.url), 'utf8');

  // авто-смена считается от прошлого изменения (в том числе ручного): иначе после своего тапа
  // картинка менялась снова на границе десятиминутки — две смены подряд
  assert.ok(/Date\.now\(\) - state\.heroAt >= CONFIG\.heroMs/.test(app), 'отсчёт авто-смены — от последней смены');
  assert.ok(!/pickHero\([^)]*Math\.floor\(Date\.now\(\) \/ CONFIG\.heroMs\)/.test(app), 'номер смены больше не берётся из настенных часов');
  assert.ok(/function advanceHero\(/.test(app), 'ручной тап листает картинку отдельной функцией');
  assert.ok(/state\.heroAt = Date\.now\(\)/.test(app), 'смена сбрасывает отсчёт');
  assert.ok(/pick\.src !== state\.heroSrc/.test(app), 'та же картинка не показывается дважды подряд');

  // реплика, сказанная нарочно, держится дольше фонового таймера (11 с)
  assert.ok(/const LINE_HOLD_MS = 9_000/.test(app), 'удержание реплики объявлено');
  assert.ok(/say\(state, voice\.chat\(slotOf\(\)\) \|\| T\.lineAllMuted, LINE_HOLD_MS\)/.test(app), 'тап по облачку держит реплику');

  // кнопка со значком «обновить» из облачка убрана (читалась как индикатор загрузки),
  // но с клавиатуры и со скринридера реплику по-прежнему можно сменить
  assert.ok(!views.includes('hero__again'), 'видимой кнопки-«загрузки» в облачке нет');
  assert.ok(/class: 'sr-only'[^)]*T\.nextLine/.test(views), 'невидимая кнопка для клавиатуры осталась');
  assert.ok(!views.includes('ICONS.refresh'), 'значок «обновить» в облачке больше не используется');
});

test('окошко с репликой отвечает на тап в обеих темах, а не только у Ибуки', () => {
  const views = readFileSync(new URL('../docs/js/ui/views.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const fx = readFileSync(new URL('../docs/js/ui/fx.js', import.meta.url), 'utf8');
  const css = (file) => readFileSync(new URL(`../docs/css/${file}`, import.meta.url), 'utf8');
  const base = css('base.css');
  const shared = css('app.css');
  const murk = css('theme-murk.css');
  const rere = css('theme-rere.css');

  // отклик есть у обоих котиков: облачко вздрагивает, герой отвечает, картинка «влетает»
  assert.ok(/const react = \(kind/.test(views), 'у окошка есть отклик');
  assert.ok(views.includes("replay(bubble, 'is-speaking')"), 'облачко вздрагивает на реплику');
  for (const cls of ['is-speaking', 'is-happy', 'is-swap']) {
    assert.ok(shared.includes(`.${cls}`) || murk.includes(`.${cls}`) || rere.includes(`.${cls}`), `.${cls} объявлен в стилях`);
  }
  assert.ok(/\.hero__bubble:active \{ transform: scale/.test(shared), 'облачко продавливается под пальцем');
  assert.ok(murk.includes('.hero__art.is-happy') && murk.includes('steps('), 'у Арис отклик пиксельный, «ступеньками»');
  assert.ok(rere.includes('jelly-speak') && rere.includes('ibuki-hop'), 'у Ибуки отклик мягкий: желе и прыжок');
  assert.ok(/\.theme-rere \.hero--photo \.hero__art\.is-happy/.test(rere), 'наклон фотокарточки сохранён и в прыжке');

  // фоновая реплика (раз в 11 с) не дёргает героя — иначе это назойливо
  assert.ok(views.includes("say(text, strong = false)"), 'реплика знает, позвали её нарочно или нет');
  assert.ok(/if \(kind === 'line'\) return;/.test(views), 'фоновая реплика трогает только облачко');
  assert.ok(/state\.view\.say\(text, holdMs > 0\)/.test(app), 'приложение говорит, нарочная ли реплика');

  // у Арис реплика печатается по букве: тап досказывает её, как в RPG, а не зовёт новую
  assert.ok(/state\.finish = finish;/.test(views), 'печать можно досказать мгновенно');
  assert.ok(views.includes('T.lineSkip'), 'подсказка облачка меняется на «досказать»');
  assert.ok(/isSpeaking: \(\) => Boolean\(typing\.finish\)/.test(views), 'видно, что герой ещё говорит');
  assert.ok(/state\.view\?\.isSpeaking\?\.\(\)/.test(app), 'фоновая реплика не перебивает недосказанную');
  assert.ok(/const TYPE_MAX_MS = 1400/.test(views), 'длинная реплика не печатается вечность');

  // звук просыпается от первого же касания, а не только от кнопок «подарить/забрать»
  assert.ok(/const wakeSound = \(\)/.test(fx), 'есть общий будильник звука');
  assert.ok(/addEventListener\('pointerdown', wakeSound/.test(fx), 'звук отпирается первым касанием');

  // картинка не загрузилась — окошко не должно остаться пустым
  assert.ok(/addEventListener\('error', \(\) => on\.heroError\?\.\(pic\)/.test(views), 'ошибка картинки замечена');
  assert.ok(/function onHeroError\(/.test(app) && /badPics\(state\)/.test(app), 'вместо неё показываем другую');
  assert.ok(/const BAD_PIC_MS = 60_000/.test(app), 'минуту спустя неудачу забываем');

  // картинку можно листать свайпом, и клик после свайпа не листает второй раз
  assert.ok(/art\.addEventListener\('pointerup'/.test(views) && views.includes('swiped = true'), 'свайп листает картинку');
  assert.ok(/if \(swiped\) \{/.test(views), 'клик после свайпа подавлен');
  assert.ok(shared.includes('touch-action: pan-y'), 'вертикальная прокрутка странички осталась');
  assert.ok(/e\.key !== 'ArrowRight'/.test(views), 'с клавиатуры листают и стрелки');

  // милые фигурки: у Ибуки сердечки и лапки, у Арис пиксельные звёздочки
  assert.ok(base.includes('.fx-piece--heart') && base.includes('.spark--heart'), 'сердечко объявлено');
  assert.ok(base.includes('.fx-piece--paw') && base.includes('--paw-mask'), 'лапка объявлена');
  assert.ok(/fxShapes: \['heart', 'paw', 'star5'\]/.test(app + readFileSync(new URL('../docs/js/config.js', import.meta.url), 'utf8')), 'у Ибуки летят сердечки и лапки');
  assert.ok(/cheer\(state/.test(app), 'подарок, приход напарника и новое звание радуют окошко');
  assert.ok((app.match(/cheer\(state/g) || []).length >= 4, 'радость на все главные события');
});

test('приложение для Android отдаёт сайту вибрацию и узнаваемый рисунок уведомлений', () => {
  const bridge = readFileSync(new URL('../android/src/app/goodkitty/points/KittyBridge.java', import.meta.url), 'utf8');
  const notify = readFileSync(new URL('../android/src/app/goodkitty/points/KittyNotify.java', import.meta.url), 'utf8');
  const manifest = readFileSync(new URL('../android/AndroidManifest.xml', import.meta.url), 'utf8');
  const fx = readFileSync(new URL('../docs/js/ui/fx.js', import.meta.url), 'utf8');
  const smoke = readFileSync(new URL('../tools/smoke-apk.sh', import.meta.url), 'utf8');

  assert.ok(/@JavascriptInterface\s+public void buzz\(String pattern\)/.test(bridge), 'у моста есть метод buzz');
  assert.ok(bridge.includes('hasVibrator()'), 'без мотора приложение молчит, а не падает');
  assert.ok(bridge.includes('VibrationEffect.createWaveform'), 'на свежем Android вибрация через VibrationEffect');
  assert.ok(bridge.includes('MAX_STEPS') && bridge.includes('MAX_STEP_MS'), 'узор вибрации ограничен — мусор не пройдёт');
  assert.ok(bridge.includes('catch (RuntimeException'), 'сбой вибрации не роняет приложение');
  assert.ok(manifest.includes('android.permission.VIBRATE'), 'разрешение на вибрацию объявлено');
  assert.ok(notify.includes('setVibrationPattern'), 'у уведомлений свой рисунок');
  assert.ok(/if \(appBuzz\(pattern\)\) return;/.test(fx), 'сайт сначала просит вибрацию у приложения');
  assert.ok(smoke.includes("grep -aq 'buzz'"), 'проверка на эмуляторе смотрит, что метод попал в сборку');
});

test('подсказки «за что»: большой список, каждый раз новый набор и кубик «ещё»', async () => {
  const { NOTE_CHIPS, T } = await import('../docs/js/text.js');
  const { NOTE_LIMIT } = await import('../docs/js/core/ledger.js');
  const views = readFileSync(new URL('../docs/js/ui/views.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../docs/css/base.css', import.meta.url), 'utf8');

  for (const [kind, min] of [['plus', 30], ['minus', 16]]) {
    const pool = NOTE_CHIPS[kind];
    assert.ok(pool.length >= min, `«за что» много: ${kind} — ${pool.length} (нужно ≥ ${min})`);
    assert.equal(new Set(pool).size, pool.length, `${kind}: без повторов`);
    for (const text of pool) {
      assert.ok(Array.from(text).length <= NOTE_LIMIT, `${kind}: «${text}» влазит в подпись истории`);
      assert.ok(!/[A-Za-z]/.test(text), `${kind}: «${text}» без латиницы`);
      assert.ok(text.trim() === text && text.length > 3, `${kind}: «${text}» — настоящая фраза`);
    }
  }

  // показывается несколько наугад, а не весь список разом
  assert.ok(/const CHIPS_SHOWN = \{ plus: 5, minus: 4 \}/.test(views), 'показываем пять (или четыре) подсказок');
  assert.ok(/shuffled\(pool\)\.slice\(0, want\)/.test(views), 'набор перемешивается наугад');
  assert.ok(/picked\.join\('\|'\) !== lastChips\.join\('\|'\)/.test(views), 'подряд один и тот же набор не выпадает');
  // кубик перемешивает заново, не закрывая окно
  assert.ok(views.includes('chip--dice') && css.includes('.chip--dice'), 'кубик «ещё» есть и нарисован');
  assert.ok(/replay\(dice, 'is-rolling'\)/.test(views) && css.includes('.chip--dice.is-rolling'), 'кубик крутится');
  assert.ok(typeof T.noteDice === 'string' && typeof T.noteDiceMore === 'string', 'подписи кубика в словаре');
});

test('виджет загорается огоньком «там новое», когда напарник что-то прислал', () => {
  const widget = readFileSync(new URL('../android/src/app/goodkitty/points/KittyWidget.java', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../android/res/layout/widget_kitty.xml', import.meta.url), 'utf8');
  const strings = readFileSync(new URL('../android/res/values/strings.xml', import.meta.url), 'utf8');
  const chip = readFileSync(new URL('../android/res/drawable/widget_chip_fresh.xml', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');

  // сайт присылает счёт новинок в снимке для виджета
  assert.ok(app.includes('fresh: (state.fresh?.pics ?? 0) + (state.fresh?.lines ?? 0)'), 'в снимке есть счёт новинок');
  const gifts = app.slice(app.indexOf('function announceGifts'), app.indexOf('function announceLines'));
  assert.ok(gifts.includes('pushAppState(state)'), 'подарок пришёл — виджет обновляется сразу');
  const synced = (app.match(/setFresh\(state\.fresh\);[\s\S]{0,40}?pushAppState\(state\);/g) || []).length;
  assert.ok(synced >= 4, `огоньки синхронизированы с виджетом (${synced} места)`);

  // виджет показывает пилюлю, только когда новинки есть
  assert.ok(widget.includes('data.optInt("fresh", 0)'), 'виджет читает счёт новинок');
  assert.ok(widget.includes('R.id.widget_fresh') && widget.includes('setViewVisibility'), 'пилюля показывается и прячется');
  assert.ok(widget.includes('fresh == 1 ? R.string.widget_fresh_one : R.string.widget_fresh_many'), 'одна новинка и несколько — разные подписи');
  assert.ok(layout.includes('@+id/widget_fresh'), 'пилюля есть в разметке');
  assert.ok(layout.includes('android:visibility="gone"'), 'по умолчанию пилюли не видно');
  assert.ok(strings.includes('widget_fresh_one') && strings.includes('widget_fresh_many'), 'подписи в словаре');
  assert.ok(chip.includes('#FF8FB1'), 'пилюля розовая — не спутать с жёлтым таймером');
});

test('раунд 12: виджет не падает, а страница центрирована и на старых WebView', () => {
  const widget = readFileSync(new URL('../android/src/app/goodkitty/points/KittyWidget.java', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../android/res/layout/widget_kitty.xml', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../android/src/app/goodkitty/points/MainActivity.java', import.meta.url), 'utf8');
  const smoke = readFileSync(new URL('../tools/smoke-apk.sh', import.meta.url), 'utf8');

  // RemoteViews надувает только классы из белого списка: голый <View> роняет виджет
  // на домашнем экране («не удаётся загрузить виджет») — в макете его быть не должно
  assert.ok(!/<View[\s>]/.test(layout), 'в макете виджета нет голого View');
  for (const tag of layout.match(/<([A-Z][A-Za-z.]*)/g) || []) {
    assert.ok(['<FrameLayout', '<LinearLayout', '<TextView', '<ImageView'].includes(tag), 'в макете только классы из белого списка: ' + tag);
  }
  const appCss = readFileSync(new URL('../docs/css/app.css', import.meta.url), 'utf8');
  const landing = readFileSync(new URL('../docs/css/landing.css', import.meta.url), 'utf8');
  const murk = readFileSync(new URL('../docs/css/theme-murk.css', import.meta.url), 'utf8');
  const rere = readFileSync(new URL('../docs/css/theme-rere.css', import.meta.url), 'utf8');

  // виджет: неожиданное исключение не убивает плашку launchera — но и не затирает её пустотой
  assert.ok(/static void update\(Context context\) \{\n        try \{/.test(widget), 'update обёрнут в try');
  const update = widget.slice(widget.indexOf('static void update(Context context)'), widget.indexOf('static RemoteViews build(Context context)'));
  assert.ok(!update.includes('new RemoteViews('),
    'при сбое виджет не подменяется пустой заготовкой (иначе «открой приложение» навсегда)');
  assert.ok(widget.includes('PREF_OPENED'), 'виджет знает, что приложение открывали');
  assert.ok(/static RemoteViews build\(Context context\)/.test(widget) && !widget.includes('private static RemoteViews build'), 'build виден self-тесту');

  // CI теперь надувает макет ровно как launcher — битая разметка не доедет до релиза
  assert.ok(main.includes('app.goodkitty.points.SELFTEST') && main.includes('WIDGET-INFLATE-OK'), 'в MainActivity есть self-тест');
  assert.ok(main.includes('KittyWidget.build(this).apply(this, host)'), 'self-тест надувает RemoteViews');
  assert.ok(main.includes('protected void onNewIntent(Intent intent)') && main.includes('maybeSelfTest(intent)'), 'singleTask: self-тест ловится и в onNewIntent');
  assert.ok(smoke.includes('WIDGET-INFLATE-OK') && smoke.includes('-a app.goodkitty.points.SELFTEST'), 'smoke гоняет self-тест на эмуляторе');

  // центровка: физический фолбэк раньше margin-inline (старые WebView его не понимали)
  for (const [css, name] of [[appCss, 'app'], [landing, 'landing']]) {
    const i = css.indexOf('margin-left: auto; margin-right: auto;');
    const j = css.indexOf('margin-inline: auto;');
    assert.ok(i > -1 && j > i, name + ': фолбэк центровки раньше margin-inline');
  }
  // «экран» героя и персонаж не схлопываются без aspect-ratio
  assert.ok(murk.includes('@supports not (aspect-ratio: 1 / 1)') && murk.includes('padding-top: 83.3333%'), 'murk: фолбэк высоты');
  assert.ok(rere.includes('@supports not (aspect-ratio: 1 / 1)') && rere.includes('padding-top: 116%'), 'rere: фолбэк высоты');
  // оверлеи: физический inset раньше inset
  const fb = appCss.indexOf('top: 0; right: 0; bottom: 0; left: 0;');
  assert.ok(fb > -1 && fb < appCss.indexOf('inset: 0;'), 'app: фолбэк inset раньше inset');
  // горизонтальный оверфлоу: hidden раньше clip
  assert.ok(appCss.indexOf('overflow-x: hidden;') < appCss.indexOf('overflow-x: clip;'), 'app: clip с фолбэком');
});

test('раунд 13: шапка не растягивает экран, виджет получает снимок даже без событий', () => {
  const appCss = readFileSync(new URL('../docs/css/app.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../android/src/app/goodkitty/points/MainActivity.java', import.meta.url), 'utf8');
  const smoke = readFileSync(new URL('../tools/smoke-apk.sh', import.meta.url), 'utf8');

  // implicit auto-колонки сеток растягивались min-content'ом несжимаемых детей (шапка,
  // звёздочки по 210px) шире экрана — страница уезжала вправо и «обрезалась»
  const shell = appCss.slice(appCss.indexOf('.shell {'), appCss.indexOf('.top {'));
  assert.ok(shell.includes('grid-template-columns: minmax(0, 1fr)'), 'колонка.shell не шире экрана');
  assert.ok(appCss.includes('.stickers {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);'), 'звёздочки сжимаются');
  const top = appCss.slice(appCss.indexOf('.top {'), appCss.indexOf('.who {'));
  assert.ok(top.includes('flex-wrap: wrap'), 'шапка переносится, а не рвёт страницу');
  assert.ok(top.includes('min-width: 0'), 'шапка может сжиматься');

  // снимок для виджета: раз в минуту и при возврате в приложение — не только по событиям
  assert.ok(app.includes('every(60_000, () => pushAppState(state))'), 'снимок раз в минуту');
  assert.ok(app.includes("listen(window, 'focus', () => pushAppState(state))"), 'снимок при фокусе');
  const vis = app.slice(app.indexOf("listen(document, 'visibilitychange'"), app.indexOf("listen(window, 'pagehide'"));
  assert.ok(vis.includes('pushAppState(state)'), 'снимок при возврате на вкладку');

  // CI проверяет всю цепочку: мост → prefs → тексты виджета
  assert.ok(main.includes('WIDGET-STATE-OK') && main.includes('new KittyBridge(this).state('), 'self-тест гоняет цепочку снимка');
  assert.ok(smoke.includes('WIDGET-STATE-OK') && smoke.includes('виджет-цепочка'), 'smoke следит за цепочкой');
});

test('раунд 14: виджет-открытка — пастель, котик с румянцем, искорка и сердечко', () => {
  const layout = readFileSync(new URL('../android/res/layout/widget_kitty.xml', import.meta.url), 'utf8');
  const bg = readFileSync(new URL('../android/res/drawable/widget_bg_cute.xml', import.meta.url), 'utf8');
  const cat = readFileSync(new URL('../android/res/drawable/widget_cat.xml', import.meta.url), 'utf8');
  const star = readFileSync(new URL('../android/res/drawable/widget_star.xml', import.meta.url), 'utf8');
  const heart = readFileSync(new URL('../android/res/drawable/widget_heart.xml', import.meta.url), 'utf8');
  const chip = readFileSync(new URL('../android/res/drawable/widget_chip.xml', import.meta.url), 'utf8');

  // карточка-открытка: пастельный градиент, скругления, розовая обводка
  assert.ok(layout.includes('android:background="@drawable/widget_bg_cute"'), 'карточка виджета пастельная');
  assert.ok(bg.includes('#FFFDF8') && bg.includes('#FFE6F0') && bg.includes('#FFC9DD'), 'градиент и обводка на месте');
  assert.ok(bg.includes('android:radius="26dp"'), 'уголки скруглены');

  // котик, искорка и сердечко — векторные, чтобы быть crisp на любом экране
  assert.ok(layout.includes('@drawable/widget_cat') && layout.includes('@drawable/widget_star') && layout.includes('@drawable/widget_heart'), 'декор в макете');
  assert.ok(cat.includes('#FFC9DD') && cat.includes('#FFF6EC'), 'мордочка кремовая с румянцем');
  assert.ok(/q3\.5,-4\.5 7,0/.test(cat), 'счастливые глазки-дуги');
  assert.ok(star.includes('#FFD84A') && heart.includes('#FF8FB1'), 'искорка и сердечко в цвет');

  // очки стали розово-медовыми, пилюля таймера — мягче
  assert.ok(layout.includes('#FF6FA5') && layout.includes('#FFB03A'), 'очки розовые и медовые');
  assert.ok(chip.includes('#FFE08A'), 'пилюля таймера медовая');

  // все id прежние — Java-код виджета не менялся
  for (const id of ['widget_root', 'widget_dot', 'widget_my', 'widget_their', 'widget_names', 'widget_status', 'widget_cool', 'widget_fresh']) {
    assert.ok(layout.includes('@+id/' + id), 'id на месте: ' + id);
  }
});

test('раунд 15: виджет одевается под профиль, уведомлений больше, снимок не теряется', () => {
  const widget = readFileSync(new URL('../android/src/app/goodkitty/points/KittyWidget.java', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../android/src/app/goodkitty/points/MainActivity.java', import.meta.url), 'utf8');
  const notify = readFileSync(new URL('../android/src/app/goodkitty/points/KittyNotify.java', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../android/res/layout/widget_kitty.xml', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const text = readFileSync(new URL('../docs/js/text.js', import.meta.url), 'utf8');

  // тема виджета следует профилю: murk — ночь, rere — пастель.
  // Раньше сюда попадало поле mode — это про хранилище (shared/demo/…), а не про котика,
  // поэтому ночная тема не включалась никогда; теперь сайт шлёт kitty.
  assert.ok(widget.includes('"murk".equals(kitty)') && widget.includes('PREF_KITTY'), 'виджет читает профиль из снимка');
  assert.ok(app.includes('kitty: me'), 'сайт шлёт, чья это страничка');
  assert.ok(widget.includes('setBackgroundResource') && widget.includes('R.drawable.widget_bg_night'), 'ночная карточка подставляется');
  assert.ok(widget.includes('widget_cat_night') && widget.includes('widget_star_night') && widget.includes('widget_chip_night'), 'ночной декор на месте');
  for (const id of ['widget_title', 'widget_colon', 'widget_cat', 'widget_star']) {
    assert.ok(layout.includes('@+id/' + id), 'id для перекраски: ' + id);
  }

  // снимок не теряется: try/catch с урезанным фолбэком + приложение тормошит сайт при входе
  const push = app.slice(app.indexOf('function pushAppState'), app.indexOf('function pushSnapshot'));
  assert.ok(push.includes('catch') && push.includes('appState({'), 'фолбэк-снимок при любой причуде');
  assert.ok(main.includes('nudgeSite()') && main.includes("dispatchEvent(new Event('focus'))"), 'приложение тормошит сайт при входе и загрузке');

  // уведомления разнообразнее: юбилей воспоминаний, «скучаем», цвета огоньков
  assert.ok(app.includes("appNotify('star', T.mileNews(") && app.includes("appNotify('miss', T.missNews("), 'новые события шлются');
  assert.ok(text.includes('mileNews:') && text.includes('missNews:') && text.includes('mileText:') && text.includes('missText:'), 'подписи в словаре');
  assert.ok(notify.includes('"gift".equals(kind)') && notify.includes('"star".equals(kind)') && notify.includes('"miss".equals(kind)'), 'огоньки под настроение');
});

test('раунд 16: в виджете окошко с картинкой героя, меняется вместе с персонажем', () => {
  const bridge = readFileSync(new URL('../android/src/app/goodkitty/points/KittyBridge.java', import.meta.url), 'utf8');
  const widget = readFileSync(new URL('../android/src/app/goodkitty/points/KittyWidget.java', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../android/src/app/goodkitty/points/MainActivity.java', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../android/res/layout/widget_kitty.xml', import.meta.url), 'utf8');
  const smoke = readFileSync(new URL('../tools/smoke-apk.sh', import.meta.url), 'utf8');
  const jsBridge = readFileSync(new URL('../docs/js/bridge.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');

  // мост: новый метод heroPic с аннотацией и ограничением размера
  assert.ok(bridge.includes('@JavascriptInterface') && bridge.includes('public void heroPic(String base64)'), 'метод моста heroPic');
  // аннотация не повторяется дважды подряд и есть у каждого метода моста
  assert.ok(!bridge.includes('@JavascriptInterface' + String.fromCharCode(10) + '    @JavascriptInterface'), 'без дубля аннотаций');
  assert.ok(!/\*\/[\s\S]{0,200}?\*\/[\s\S]{0,40}?@JavascriptInterface[\s\S]{0,40}?@JavascriptInterface/.test(bridge), 'аннотация не стоит дважды');
  for (const m of ['notify(String kind', 'buzz(String pattern', 'heroPic(String base64', 'state(String json)']) {
    const at = bridge.indexOf('public void ' + m.slice(0, m.indexOf('(')) + '(');
    const before = bridge.slice(Math.max(0, at - 60), at);
    assert.ok(before.includes('@JavascriptInterface'), 'аннотация у метода ' + m);
  }
  assert.ok(bridge.includes('MAX_PIC_B64') && bridge.includes('PREF_PIC'), 'base64 хранится в prefs с лимитом');

  // виджет: декодирует и вставляет битмап, прячет окошко пока картинки нет
  assert.ok(widget.includes('setImageViewBitmap(R.id.widget_pic') && widget.includes('BitmapFactory.decodeByteArray'), 'битмап встаёт в окошко');
  assert.ok(layout.includes('@+id/widget_pic') && layout.includes('android:visibility="gone"'), 'окошко есть и по умолчанию спрятано');
  assert.ok(layout.includes('android:scaleType="centerCrop"'), 'обрезка по окошку');
  assert.ok(widget.includes('widget_photo_frame_night'), 'рамка полароида под тему');

  // сайт: режет до квадрата и шлёт при каждой смене героя, повторно не шлёт
  assert.ok(jsBridge.includes('export function appHeroPic(base64)'), 'мост в bridge.js');
  assert.ok(app.includes('const HERO_PIC_PX = 224') && app.includes("toDataURL('image/jpeg'"), 'квадрат 224px в JPEG');
  assert.ok(app.includes('state.picSentSrc === src') && app.includes('pushHeroPic(state, pick.src)'), 'отправка при смене героя, без повторов');

  // CI: self-тест и smoke следят за окошком
  assert.ok(main.includes('WIDGET-PIC-OK') && main.includes('heroPic('), 'self-тест гоняет картинку');
  assert.ok(smoke.includes('WIDGET-PIC-OK') && smoke.includes('виджет-картинка'), 'smoke следит за окошком');
});

test('раунд 17: виджет не молчит — знает, что приложение открывали, и мост проверяется в CI', async () => {
  const bridge = readFileSync(new URL('../android/src/app/goodkitty/points/KittyBridge.java', import.meta.url), 'utf8');
  const widget = readFileSync(new URL('../android/src/app/goodkitty/points/KittyWidget.java', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../android/src/app/goodkitty/points/MainActivity.java', import.meta.url), 'utf8');
  const provider = readFileSync(new URL('../android/src/app/goodkitty/points/KittyWidgetProvider.java', import.meta.url), 'utf8');
  const manifest = readFileSync(new URL('../android/AndroidManifest.xml', import.meta.url), 'utf8');
  const strings = readFileSync(new URL('../android/res/values/strings.xml', import.meta.url), 'utf8');
  const smoke = readFileSync(new URL('../tools/smoke-apk.sh', import.meta.url), 'utf8');
  const workflow = readFileSync(new URL('../.github/workflows/apk.yml', import.meta.url), 'utf8');
  const jsBridge = readFileSync(new URL('../docs/js/bridge.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const landing = readFileSync(new URL('../docs/js/landing.js', import.meta.url), 'utf8');

  // 1. сайт рассказывает, какой экран открыт — иначе виджет не отличит «не открывали»
  //    от «открывали, но вход не выполнен», и котик видит глухое «открой приложение»
  assert.ok(jsBridge.includes('export function appScreen(name, kitty)'), 'мост умеет подсказывать экран');
  // первая подсказка может не дойти (страничка ещё грузится) — повторяем её по «толчку» из приложения
  assert.ok(jsBridge.includes("globalThis.addEventListener?.('focus'") && jsBridge.includes('sendScreen('),
    'подсказка повторяется по focus — приложение шлёт его после загрузки и при возврате');
  // и если мост есть, но не отвечает — не молчим в тряпочку, а пишем в консоль (logcat приложения)
  assert.ok(jsBridge.includes("console.warn('kitty bridge: state упал"), 'сбой вызова моста не скрывается');
  assert.ok(app.includes("appScreen('login', me)"), 'страница входа сообщает о себе');
  assert.ok(app.includes("appScreen('app', me)"), 'своя страничка сообщает о себе');
  assert.ok(app.includes("appScreen('boot', me)"), 'загрузка странички сообщает о себе');
  assert.ok(landing.includes("appScreen('choose')"), 'выбор котика сообщает о себе');

  // 2. подсказка не стирает последние очки: полный снимок и «какой экран» — разные вещи
  assert.ok(bridge.includes('data.has("my") && data.has("their")'), 'полный снимок отличается от подсказки');
  assert.ok(/else \{[\s\S]{0,400}?putString\(PREF_SCREEN, screen\)/.test(bridge), 'подсказка пишется отдельно от снимка');
  assert.ok(bridge.includes('static void markOpened(Context context)') && bridge.includes('PREF_OPENED'),
    'приложение само отмечает, что страничку открывали');

  // 3. виджет говорит, что делать: войти / выбрать котика / подождать — вместо «открой приложение»
  for (const key of ['widget_need_login', 'widget_need_choose', 'widget_counting', 'widget_opened', 'widget_names_opened']) {
    assert.ok(strings.includes(`name="${key}"`), 'подпись в словаре: ' + key);
    assert.ok(widget.includes('R.string.' + key), 'виджет её использует: ' + key);
  }
  assert.ok(widget.includes('boolean opened'), 'виджет учитывает, что приложение открывали');

  // 4. мост проверяется на настоящей страничке прямо в сборке (раньше — нигде)
  assert.ok(main.includes('BRIDGE_PROBE_JS') && main.includes("'BRIDGE-OK WIDGET='"), 'приложение спрашивает у странички про мост');
  // ошибки странички попадают в журнал: иначе «сайт молчит» не отличить от «сайт упал на первой строке»
  assert.ok(main.includes('onConsoleMessage(ConsoleMessage message)') && main.includes('js " + message.messageLevel()'),
    'ошибки JS странички пишутся в logcat');
  assert.ok(/KittyBridge\.markOpened\((MainActivity\.)?this\)/.test(main), 'открытие странички отмечается');
  assert.ok(main.includes('WIDGET-HINT-OK'), 'self-тест проверяет подсказку на пустом виджете');
  assert.ok(smoke.includes('js bridge: BRIDGE-OK') && smoke.includes('сайт не увидел мост'), 'smoke требует живой мост');
  assert.ok(smoke.includes("grep -cE 'widget screen (choose|login|boot|app)'") && smoke.includes('состояния не прислал'),
    'smoke требует, чтобы сайт сам прислал состояние');
  // метка «договора»: приложение собирается в ветке раньше, чем новый сайт попадает на Pages,
  // поэтому строгая проверка снимка включается только для странички с KITTY_WIDGET=2
  assert.ok(jsBridge.includes('globalThis.KITTY_WIDGET = 2'), 'сайт помечает свою версию протокола виджета');
  assert.ok(main.includes('WIDGET=\'+(window.KITTY_WIDGET===2?2:0)'), 'проверка моста рассказывает версию странички');
  assert.ok(smoke.includes('page_widget') && smoke.includes('на Pages ещё прошлый релиз сайта'),
    'в ветке старая страничка не валит сборку, в main — проверка строгая');
  assert.ok(smoke.includes('WIDGET-HINT-OK'), 'smoke следит за подсказкой');
  assert.ok(smoke.includes('BRIDGE-PUSH-OK') && main.includes('BRIDGE-PUSH-OK'),
    'smoke проверяет и нативную половину: вызов моста из странички');
  assert.ok(landing.includes("globalThis.KITTY_PAGE = 'landing'") && app.includes('globalThis.KITTY_PAGE = document.body.dataset.user'),
    'странички помечают, что их скрипты запустились');

  // 5. ключ подписи больше не одноразовый: иначе обновление = удалить и поставить заново,
  //    а вместе с приложением стирались данные виджета (он снова «открой приложение»)
  assert.ok(workflow.includes('uses: actions/cache@v4') && workflow.includes('kitty-signing-key-v1'), 'ключ подписи живёт в кэше');
  assert.ok(workflow.includes('refs/heads/main'), 'новый постоянный ключ создаёт только основная ветка');

  // 6. отсчёт виджета переживает перезагрузку и обновление приложения
  assert.ok(manifest.includes('RECEIVE_BOOT_COMPLETED') && manifest.includes('MY_PACKAGE_REPLACED'), 'вещания объявлены');
  assert.ok(provider.includes('ACTION_MY_PACKAGE_REPLACED') && provider.includes('ACTION_BOOT_COMPLETED'), 'приёмник их ловит');
  assert.ok(/public void onUpdate\([\s\S]{0,120}?arm\(context\)/.test(provider), 'будильник ставится и при повторном добавлении');

  // 7. поведение моста: appScreen реально зовёт state с подсказкой, без очков
  const { appScreen } = await import('../docs/js/bridge.js');
  const calls = [];
  globalThis.KittyBridge = { state: (json) => calls.push(JSON.parse(json)) };
  try {
    appScreen('login', 'murk');
    appScreen('choose');
    assert.equal(calls.length, 2, 'подсказки дошли до приложения');
    assert.equal(calls[0].screen, 'login');
    assert.equal(calls[0].kitty, 'murk');
    assert.equal(calls[0].my, undefined, 'в подсказке нет очков — значит, они не затираются');
    assert.equal(calls[1].screen, 'choose');
    globalThis.KittyBridge = { state() { throw new Error('boom'); } };
    assert.doesNotThrow(() => appScreen('login'), 'упавший мост не роняет страничку');
  } finally {
    delete globalThis.KittyBridge;
  }
});

test('мост зовётся только как член объекта: иначе Android отвечает «non-injected object»', async () => {
  // Так ведёт себя настоящий WebView: метод, «оторванный» от объекта моста,
  // падает с «Java bridge method can't be invoked on a non-injected object».
  // Из-за этого сайт молчал, а виджет и уведомления не работали вовсе.
  const { appBuzz, appHeroPic, appNotify, appScreen, appState } = await import('../docs/js/bridge.js');
  const calls = [];
  const check = (name, self) => {
    if (self !== strict) throw new Error("Java bridge method can't be invoked on a non-injected object");
    return (...args) => { calls.push([name, ...args]); };
  };
  const strict = {
    notify(...args) { check('notify', this)(...args); },
    buzz(...args) { check('buzz', this)(...args); },
    state(...args) { check('state', this)(...args); },
    heroPic(...args) { check('heroPic', this)(...args); },
  };
  globalThis.KittyBridge = strict;
  try {
    appNotify('plus', 'привет', 'текст');
    assert.equal(appBuzz(10), true, 'вибрация дошла до приложения');
    appHeroPic('QUJD');
    appState({ my: 3, their: 4 });
    appScreen('login', 'murk');
    assert.deepEqual(calls.map((c) => c[0]), ['notify', 'buzz', 'heroPic', 'state', 'state'],
      'все вызовы доходят до приложения');
    assert.equal(JSON.parse(calls[3][1]).my, 3, 'снимок ушёл как JSON');
    assert.equal(JSON.parse(calls[4][1]).screen, 'login', 'подсказка об экране ушла');
  } finally {
    delete globalThis.KittyBridge;
  }

  // и сторож в исходнике: методы моста не выдёргиваются в переменную
  const src = readFileSync(new URL('../docs/js/bridge.js', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/const\s+\w+\s*=\s*(bridge\(\)|kittyBridge)\??\.(notify|buzz|heroPic|state)\b/.test(code),
    'методы моста не «отрываются» от объекта');
  for (const method of ['notify', 'buzz', 'heroPic', 'state']) {
    assert.ok(new RegExp(`kittyBridge\\.${method}\\(`).test(code), 'метод зовётся как член объекта: ' + method);
  }
});
