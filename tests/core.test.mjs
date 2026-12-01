// node --test tests/
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  derivePasswordKey, fromB64u, generateSigningPair, hkdf, importAesKey, importSignKey, importVerifyKey,
  normalizePassword, open, openJson, randomBytes, seal, sealJson, signBytes, toB64u, utf8, verifyBytes,
} from '../docs/js/core/crypto.js';
import {
  WrongPasswordError, buildAuthConfig, deriveAppKeys, loadVerifyKeys, openToken, sealToken, unlockRaw, unlockUser,
  userKeyFromPassword,
} from '../docs/js/core/keys.js';
import {
  CooldownError, LOG_LIMIT, NOTE_LIMIT, applyAction, cleanNote, cooldownLeft, emptyLedger, mergeHistory, openLedger,
  partnerOf, pointsGiven, sealLedger, validateLedger,
} from '../docs/js/core/ledger.js';
import {
  VAULT_TITLE, formatLedgerComment, formatVaultBody, parseLedgerComment, parseVaultBody, parseVaultFile,
  pickVaultIssue, vaultFileFromIssue,
} from '../docs/js/core/vault-format.js';
import { AUTH } from '../docs/js/auth-config.js';

const HALF_HOUR = 30 * 60 * 1000;
// Быстрый конфиг для тестов (настоящий использует 600 000 итераций).
const testAuth = await buildAuthConfig({ passwords: { murk: 'Blue-Star', rere: 'yellow star' }, iterations: 1000 });
const login = async (user, password, auth = testAuth) => unlockUser(user, await userKeyFromPassword(user, password, auth), auth);

// ---------------------------------------------------------------- crypto

test('base64url: туда и обратно, без «+/=»', () => {
  for (const n of [0, 1, 2, 3, 31, 32, 33, 1000, 70_000]) {
    const bytes = randomBytes(Math.min(n, 65_536));
    const s = toB64u(bytes);
    assert.match(s + 'A', /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(fromB64u(s), bytes);
  }
});

test('пароль не зависит от регистра и пробелов по краям', () => {
  assert.equal(normalizePassword('  ILoveKitty \n'), 'ilovekitty');
  assert.equal(normalizePassword('ｆｕｌｌ'), 'full'); // NFKC
  assert.equal(normalizePassword(null), '');
});

test('seal/open: шифрует, а подмена или чужое назначение не проходят', async () => {
  const key = await importAesKey(randomBytes(32));
  const blob = await seal(key, utf8.encode('мяу'), 'aad-1');
  assert.equal(utf8.decode(await open(key, blob, 'aad-1')), 'мяу');
  assert.notEqual(blob, await seal(key, utf8.encode('мяу'), 'aad-1'), 'каждый раз новый IV');

  await assert.rejects(open(key, blob, 'aad-2'), 'другое назначение');
  await assert.rejects(open(await importAesKey(randomBytes(32)), blob, 'aad-1'), 'другой ключ');
  const bytes = fromB64u(blob);
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(open(key, toB64u(bytes), 'aad-1'), 'испорченные данные');
  await assert.rejects(open(key, 'AAAA', 'aad-1'), 'слишком коротко');

  assert.deepEqual(await openJson(key, await sealJson(key, { a: [1, 'ё'] }, 'j'), 'j'), { a: [1, 'ё'] });
});

test('PBKDF2 и HKDF детерминированы и зависят от входа', async () => {
  const salt = randomBytes(16);
  const a = await derivePasswordKey('secret', salt, 1000);
  assert.equal(a.length, 32);
  assert.deepEqual(a, await derivePasswordKey(' SECRET ', salt, 1000));
  assert.notDeepEqual(a, await derivePasswordKey('secret!', salt, 1000));
  assert.notDeepEqual(a, await derivePasswordKey('secret', randomBytes(16), 1000));
  assert.notDeepEqual(await hkdf(a, 'one'), await hkdf(a, 'two'));
  assert.deepEqual(await hkdf(a, 'one'), await hkdf(a, 'one'));
});

// ---------------------------------------------------------------- keys

test('подписи: проверяются открытым ключом, подделка не проходит', async () => {
  const a = await generateSigningPair();
  const b = await generateSigningPair();
  assert.equal(a.publicRaw.length, 65);
  const msg = utf8.encode('мяу');
  const sig = await signBytes(await importSignKey(a.privatePkcs8), msg);
  assert.equal(sig.length, 64);
  assert.equal(await verifyBytes(await importVerifyKey(a.publicRaw), sig, msg), true);
  assert.equal(await verifyBytes(await importVerifyKey(b.publicRaw), sig, msg), false, 'чужой ключ');
  assert.equal(await verifyBytes(await importVerifyKey(a.publicRaw), sig, utf8.encode('мяу!')), false, 'другой текст');
});

test('вход: правильный пароль открывает ключи, неправильный — нет', async () => {
  const murk = await login('murk', 'blue-star');
  const rere = await login('rere', 'Yellow Star ');
  assert.equal(murk.vk.length, 32);
  assert.deepEqual(murk.vk, rere.vk, 'у обоих один и тот же ключ хранилища');

  // у каждого свой ключ подписи, и он соответствует открытому ключу из конфига
  const verify = await loadVerifyKeys(testAuth);
  const msg = utf8.encode('test');
  const sig = await signBytes(murk.signKey, msg);
  assert.equal(await verifyBytes(verify.murk, sig, msg), true);
  assert.equal(await verifyBytes(verify.rere, sig, msg), false);

  // пароль rere не подходит к профилю murk и наоборот
  await assert.rejects(login('murk', 'yellow star'), WrongPasswordError);
  await assert.rejects(login('rere', 'blue-star'), WrongPasswordError);
  // личный ключ одного не открывает сейфы другого
  const murkKey = await userKeyFromPassword('murk', 'blue-star', testAuth);
  await assert.rejects(unlockUser('rere', murkKey, testAuth), WrongPasswordError);
  await assert.rejects(unlockUser('murk', randomBytes(32), testAuth), WrongPasswordError);
  await assert.rejects(unlockUser('murk', randomBytes(16), testAuth), WrongPasswordError);
  await assert.rejects(unlockUser('murk', 'not-bytes', testAuth), WrongPasswordError);
  await assert.rejects(unlockUser('nobody', murkKey, testAuth), WrongPasswordError);
  await assert.rejects(userKeyFromPassword('nobody', 'x', testAuth), WrongPasswordError);
});

test('смена паролей с сохранением ключей (очки остаются читаемыми)', async () => {
  const keep = { sign: {}, pub: {} };
  for (const [user, pw] of [['murk', 'blue-star'], ['rere', 'yellow star']]) {
    const raw = await unlockRaw(user, await userKeyFromPassword(user, pw, testAuth), testAuth);
    keep.vk = raw.vk;
    keep.sign[user] = raw.signPkcs8;
    keep.pub[user] = testAuth.users[user].pub;
  }
  const next = await buildAuthConfig({ passwords: { murk: 'new-one', rere: 'new-two' }, iterations: 1000, keep });
  assert.equal(next.users.murk.pub, testAuth.users.murk.pub);
  assert.notEqual(next.users.murk.salt, testAuth.users.murk.salt);

  const before = await login('rere', 'yellow star');
  const after = await login('rere', 'new-two', next);
  assert.deepEqual(after.vk, before.vk);
  // подпись новым входом проверяется прежним открытым ключом
  const msg = utf8.encode('still me');
  const verify = await loadVerifyKeys(testAuth);
  assert.equal(await verifyBytes(verify.rere, await signBytes(after.signKey, msg), msg), true);
  await assert.rejects(login('murk', 'blue-star', next), WrongPasswordError, 'старый пароль больше не работает');
});

test('рабочие ключи: токен шифруется отдельным ключом', async () => {
  const vk = randomBytes(32);
  const { dataKey, tokenKey } = await deriveAppKeys(vk);
  const blob = await sealToken(tokenKey, 'github_pat_ABC123');
  assert.equal(await openToken(tokenKey, blob), 'github_pat_ABC123');
  await assert.rejects(openToken(dataKey, blob));
  const other = await deriveAppKeys(randomBytes(32));
  await assert.rejects(openToken(other.tokenKey, blob));
});

test('в репозитории лежит рабочий auth-config без паролей', async () => {
  assert.equal(AUTH.v, 1);
  assert.ok(AUTH.kdf.iterations >= 300_000, 'перебор должен быть дорогим');
  for (const user of ['murk', 'rere']) {
    assert.deepEqual(Object.keys(AUTH.users[user]).sort(), ['pub', 'salt', 'sign', 'wrap']);
    assert.equal(fromB64u(AUTH.users[user].salt).length, 16);
    assert.equal(fromB64u(AUTH.users[user].wrap).length, 12 + 32 + 16);
    assert.equal(fromB64u(AUTH.users[user].pub).length, 65);
  }
  assert.notEqual(AUTH.users.murk.salt, AUTH.users.rere.salt);
  assert.notEqual(AUTH.users.murk.pub, AUTH.users.rere.pub);
  await loadVerifyKeys();
});

test('встроенные пароли подходят (задай KITTY_PW_MURK и KITTY_PW_RERE)', {
  skip: !(process.env.KITTY_PW_MURK && process.env.KITTY_PW_RERE) && 'пароли не переданы',
}, async () => {
  const a = await login('murk', process.env.KITTY_PW_MURK, AUTH);
  const b = await login('rere', process.env.KITTY_PW_RERE, AUTH);
  assert.deepEqual(a.vk, b.vk);
  await assert.rejects(login('murk', process.env.KITTY_PW_RERE, AUTH), WrongPasswordError, 'пароль rere не открывает профиль murk');
  await assert.rejects(login('rere', process.env.KITTY_PW_MURK, AUTH), WrongPasswordError, 'пароль murk не открывает профиль rere');
});

// ---------------------------------------------------------------- ledger

test('действие: +1/−1, счётчики, история', () => {
  let l = emptyLedger('murk');
  assert.equal(pointsGiven(l), 0);
  l = applyAction(l, { delta: 1, note: '  за   обнимашки \n', at: 1_000_000 }, HALF_HOUR);
  assert.deepEqual(l, {
    v: 1, by: 'murk', seq: 1, plus: 1, minus: 0, lastAt: 1_000_000,
    log: [{ s: 1, t: 1_000_000, d: 1, n: 'за обнимашки' }],
  });
  l = applyAction(l, { delta: -1, at: 1_000_000 + HALF_HOUR }, HALF_HOUR);
  assert.equal(pointsGiven(l), 0);
  assert.equal(l.minus, 1);
  assert.deepEqual(l.log[1], { s: 2, t: 1_000_000 + HALF_HOUR, d: -1 });
  assert.throws(() => applyAction(l, { delta: 2, at: 9e12 }, HALF_HOUR), TypeError);
  assert.throws(() => applyAction(l, { delta: 0, at: 9e12 }, HALF_HOUR), TypeError);
  assert.throws(() => applyAction(l, { delta: 1, at: NaN }, HALF_HOUR), TypeError);
});

test('пауза 30 минут: раньше нельзя, ровно через 30 — можно', () => {
  const t0 = 5_000_000;
  const l = applyAction(emptyLedger('rere'), { delta: 1, at: t0 }, HALF_HOUR);
  assert.equal(cooldownLeft(l, t0, HALF_HOUR), HALF_HOUR);
  assert.equal(cooldownLeft(l, t0 + 60_000, HALF_HOUR), HALF_HOUR - 60_000);
  assert.equal(cooldownLeft(l, t0 + HALF_HOUR, HALF_HOUR), 0);
  assert.equal(cooldownLeft(emptyLedger('rere'), t0, HALF_HOUR), 0);

  for (const delta of [1, -1]) {
    assert.throws(
      () => applyAction(l, { delta, at: t0 + HALF_HOUR - 1 }, HALF_HOUR),
      (err) => err instanceof CooldownError && err.remainingMs === 1,
    );
  }
  assert.equal(applyAction(l, { delta: -1, at: t0 + HALF_HOUR }, HALF_HOUR).seq, 2);
  // если прошлое действие записано «из будущего» (кривые часы), ждать всё равно не дольше одного круга
  assert.equal(cooldownLeft({ ...l, lastAt: t0 + 10 * HALF_HOUR }, t0, HALF_HOUR), HALF_HOUR);
});

test('подпись «за что» чистится и обрезается', () => {
  assert.equal(cleanNote('  привет\tмир\u0000\u2028! '), 'привет мир !');
  assert.equal(cleanNote(undefined), '');
  assert.equal(Array.from(cleanNote('я'.repeat(500))).length, NOTE_LIMIT);
  assert.equal(Array.from(cleanNote('🐱'.repeat(200))).length, NOTE_LIMIT, 'эмодзи считаются целиком');
});

test('история не растёт бесконечно', () => {
  let l = emptyLedger('murk');
  for (let i = 0; i < LOG_LIMIT + 25; i++) l = applyAction(l, { delta: 1, at: (i + 1) * HALF_HOUR }, HALF_HOUR);
  assert.equal(l.log.length, LOG_LIMIT);
  assert.equal(l.plus, LOG_LIMIT + 25);
  assert.equal(l.log.at(-1).s, LOG_LIMIT + 25);
  assert.equal(l.log[0].s, 26);
});

test('ведомость зашифрована, подписана автором и привязана к нему', async () => {
  const { dataKey } = await deriveAppKeys(randomBytes(32));
  const murk = await login('murk', 'blue-star');
  const rere = await login('rere', 'yellow star');
  const verify = await loadVerifyKeys(testAuth);

  const l = applyAction(emptyLedger('murk'), { delta: 1, note: 'мур', at: 123_456 }, HALF_HOUR);
  const blob = await sealLedger(dataKey, murk.signKey, l);
  assert.deepEqual(await openLedger(dataKey, verify.murk, 'murk', blob), l);

  await assert.rejects(openLedger(dataKey, verify.rere, 'rere', blob), 'ведомость murk нельзя выдать за ведомость rere');
  const stranger = await deriveAppKeys(randomBytes(32));
  await assert.rejects(openLedger(stranger.dataKey, verify.murk, 'murk', blob), 'чужой ключ шифрования');

  // Главное правило: murk знает общий ключ шифрования, но НЕ может подделать ведомость rere
  // (а именно в ней записаны очки самого murk) — у него нет ключа подписи rere.
  const forged = { ...emptyLedger('rere'), seq: 5, plus: 999 };
  const fake = await sealLedger(dataKey, murk.signKey, forged);
  await assert.rejects(openLedger(dataKey, verify.rere, 'rere', fake), /signature/);
  // настоящая подпись rere проходит
  assert.equal((await openLedger(dataKey, verify.rere, 'rere', await sealLedger(dataKey, rere.signKey, forged))).plus, 999);

  // коробка без подписи или с мусором не принимается
  await assert.rejects(openLedger(dataKey, verify.murk, 'murk', await sealJson(dataKey, l, 'kitty/ledger/v1/murk')), /box/);
  await assert.rejects(
    openLedger(dataKey, verify.murk, 'murk', await sealJson(dataKey, { l: JSON.stringify(l), s: 'AAAA' }, 'kitty/ledger/v1/murk')),
    /signature/,
  );
});

test('validateLedger отбрасывает мусор', () => {
  assert.throws(() => validateLedger(null, 'murk'));
  assert.throws(() => validateLedger({ v: 2, by: 'murk', seq: 0, plus: 0, minus: 0 }, 'murk'));
  assert.throws(() => validateLedger({ v: 1, by: 'rere', seq: 0, plus: 0, minus: 0 }, 'murk'));
  assert.throws(() => validateLedger({ v: 1, by: 'murk', seq: -1, plus: 0, minus: 0 }, 'murk'));
  assert.throws(() => validateLedger({ v: 1, by: 'murk', seq: 1, plus: 1.5, minus: 0 }, 'murk'));
  const ok = validateLedger({
    v: 1, by: 'murk', seq: 3, plus: 2, minus: 1, lastAt: 'nope',
    log: [{ s: 3, t: 30, d: 1 }, { s: 1, t: 10, d: -1, n: ' x ' }, { s: 2, t: 20, d: 5 }, 'junk', { s: 2, t: 20, d: 1, n: 7 }],
    extra: 'ignored',
  }, 'murk');
  assert.deepEqual(ok, {
    v: 1, by: 'murk', seq: 3, plus: 2, minus: 1, lastAt: 0,
    log: [{ s: 1, t: 10, d: -1, n: 'x' }, { s: 2, t: 20, d: 1, n: '7' }, { s: 3, t: 30, d: 1 }],
  });
});

test('общая лента: новые сверху, с подписью кто → кому', () => {
  const murk = applyAction(emptyLedger('murk'), { delta: 1, at: 100 }, 0);
  let rere = applyAction(emptyLedger('rere'), { delta: -1, at: 50 }, 0);
  rere = applyAction(rere, { delta: 1, at: 150 }, 0);
  assert.deepEqual(mergeHistory({ murk, rere }).map((e) => [e.by, e.to, e.d, e.t]), [
    ['rere', 'murk', 1, 150],
    ['murk', 'rere', 1, 100],
    ['rere', 'murk', -1, 50],
  ]);
  assert.equal(partnerOf('murk'), 'rere');
  assert.equal(partnerOf('rere'), 'murk');
});

// ---------------------------------------------------------------- формат записей

const token = 'A'.repeat(64);

test('текст записи-хранилища: формат и разбор', () => {
  const body = formatVaultBody({ token });
  assert.deepEqual(parseVaultBody(body), { v: 1, token });
  assert.deepEqual(parseVaultBody(body.replace(/\n/g, '\r\n')), { v: 1, token }, 'GitHub может вернуть \\r\\n');
  assert.equal(parseVaultBody('просто текст'), null);
  assert.equal(parseVaultBody('```json\n{"v":1,"token":"short"}\n```'), null);
  assert.equal(parseVaultBody('```json\n{"v":1,"token":"has spaces and <script>"}\n```'), null);
  assert.equal(parseVaultBody('```json\nне json\n```'), null);
  assert.equal(parseVaultBody(undefined), null);
});

test('настоящим хранилищем считается только запись владельца', () => {
  const body = formatVaultBody({ token });
  const issues = [
    { number: 2, title: VAULT_TITLE, body, user: { login: 'stranger' } },            // чужая подделка
    { number: 3, title: 'other', body, user: { login: 'Owner' } },                  // не то название
    { number: 4, title: VAULT_TITLE, body, user: { login: 'Owner' }, pull_request: {} },
    { number: 5, title: VAULT_TITLE, body: 'пусто', user: { login: 'Owner' } },      // без данных
    { number: 9, title: VAULT_TITLE, body, user: { login: 'OWNER' } },
    { number: 7, title: VAULT_TITLE, body, user: { login: 'owner' } },
  ];
  assert.equal(pickVaultIssue(issues, 'owner').number, 7, 'самая ранняя подходящая');
  assert.equal(pickVaultIssue(issues.slice(0, 4), 'owner'), null);
  assert.equal(pickVaultIssue(null, 'owner'), null);
  assert.deepEqual(vaultFileFromIssue(issues[5]), { v: 1, configured: true, issue: 7, token });
  assert.equal(vaultFileFromIssue(issues[3]), null);
});

test('vault.json: принимаем только корректный', () => {
  assert.deepEqual(parseVaultFile({ v: 1, configured: true, issue: 7, token }), { issue: 7, token });
  assert.equal(parseVaultFile({ v: 1, configured: false }), null);
  assert.equal(parseVaultFile({ v: 1, configured: true, issue: 0, token }), null);
  assert.equal(parseVaultFile({ v: 1, configured: true, issue: '7', token }), null);
  assert.equal(parseVaultFile({ v: 1, configured: true, issue: 7, token: 'x' }), null);
  assert.equal(parseVaultFile(null), null);
});

test('комментарий с ведомостью: формат и разбор', () => {
  const blob = toB64u(randomBytes(300));
  const body = formatLedgerComment('rere', blob);
  assert.deepEqual(parseLedgerComment(body), { user: 'rere', blob });
  assert.deepEqual(parseLedgerComment(body.replace(/\n/g, '\r\n')), { user: 'rere', blob });
  assert.equal(parseLedgerComment(formatLedgerComment('hacker', blob)), null);
  assert.equal(parseLedgerComment('kitty-ledger:murk без данных'), null);
  assert.equal(parseLedgerComment(42), null);
});
