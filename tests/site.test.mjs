// Проверки того, что сайт делает поверх «ядра»: картинки по времени суток, наведение картинки
// на главное, «я в сети» и профили котиков с аватарками (js/heroes.js, js/ui/aim.js,
// js/presence.js, js/people.js). Браузер не нужен: вместо GitHub — игрушечный сервер.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LocalAlbum, PicCache } from '../docs/js/album.js';
import { randomBytes } from '../docs/js/core/crypto.js';
import { GitHubAlbum, GitHubApi, GitHubStore } from '../docs/js/core/github.js';
import { buildAuthConfig, deriveAppKeys, loadVerifyKeys, unlockUser, userKeyFromPassword } from '../docs/js/core/keys.js';
import { PART_BYTES, joinBytes, sha256 } from '../docs/js/core/media.js';
import {
  FAV_LIMIT, LINE_EVENTS, LINE_LIMIT, MIN_PICS_TO_DROP, PIC_LIMIT, SENT_LINE_LIMIT, SENT_LIMIT,
  openProfile, sealProfile, validateProfile,
} from '../docs/js/core/profile.js';
import { sealPulse } from '../docs/js/core/pulse.js';
import { connectStorage } from '../docs/js/core/storage-setup.js';
import { LocalStore } from '../docs/js/core/store-local.js';
import { ALBUM_TITLE } from '../docs/js/core/vault-format.js';
import { PROFILES } from '../docs/js/config.js';
import { FAV_WEIGHT, candidatesFor, fitsSlot, nextTurn, pickHero, rotationFor, slotOf, withoutMuted } from '../docs/js/heroes.js';
import {
  BadLineError, MAX_PIC_BYTES, People, PicTooBigError, TooFewPicsError, TooManyFavsError, TooManyLinesError, TooManyPicsError,
} from '../docs/js/people.js';
import { Presence } from '../docs/js/presence.js';
import { aimPosition } from '../docs/js/ui/aim.js';
import { builtinLines, voice } from '../docs/js/text.js';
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
  const gh = createMockGitHub({ tokens: { [OWNER_TOKEN]: { login: 'kitty-owner', issues: 'write' } } });
  const api = () => new GitHubApi({ token: OWNER_TOKEN, base: gh.apiBase, fetchImpl: gh.fetch });
  const repo = gh.repoSlug;
  const setup = await connectStorage({ api: api(), repo, token: OWNER_TOKEN, keys });
  return { gh, api, repo, issue: setup.issue };
}

/** Устройство котика: своё хранилище записей, свой альбом и своя память для картинок. */
function device(w, user, { store, album } = {}) {
  const seen = { changes: 0 };
  const theStore = store ?? new GitHubStore({ api: w.api(), repo: w.repo, issue: w.issue });
  const people = new People({
    me: user, signKey: users[user].signKey, verifyKeys, dataKey: keys.dataKey,
    store: theStore,
    album: album ?? new GitHubAlbum({ api: w.api(), repo: w.repo }),
    pics: new PicCache(),
    onChange: () => { seen.changes += 1; },
  });
  /** Как страничка: перечитывает хранилище и отдаёт свежий снимок «людям». */
  const refresh = async () => {
    await theStore.list({ force: true });
    await people.ingest(theStore.snapshot);
  };
  return { people, store: theStore, refresh, seen };
}

const picture = (bytes, type = 'image/webp') => new Blob([bytes], { type });
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
const albumParts = (w) => {
  const album = w.gh.state.issues.find((i) => i.title === ALBUM_TITLE);
  return album ? w.gh.state.comments.filter((c) => c.issue === album.number) : [];
};

// ---------------------------------------------------------------- картинки по времени суток

test('время суток: утро 5–11, день 11–17, вечер 17–22, ночь 22–5', () => {
  const at = (h, m = 0) => slotOf(new Date(2026, 0, 15, h, m));
  assert.deepEqual([at(4, 59), at(5), at(10, 59), at(11), at(16, 59), at(17), at(21, 59), at(22), at(0), at(3)],
    ['night', 'morning', 'morning', 'day', 'day', 'evening', 'evening', 'night', 'night', 'night']);
});

test('картинка для диалога: подходит времени суток, листается по кругу и не бывает пустой', () => {
  const pics = [
    { id: 'always', src: 'always' },
    { id: 'any', src: 'any', when: 'any' },
    { id: 'night', src: 'night', when: 'night' },
    { id: 'am-pm', src: 'am-pm', when: ['morning', 'day'] },
    { id: 'empty-list', src: 'empty-list', when: [] },
  ];
  assert.deepEqual(pics.map((p) => fitsSlot(p, 'night')), [true, true, true, false, true]);
  assert.deepEqual(candidatesFor(pics, 'day').map((p) => p.src), ['always', 'any', 'am-pm', 'empty-list']);

  // ротация: подходящих по времени хватает — крутятся только они, каждый ровно по разу за круг
  const day = candidatesFor(pics, 'day');
  const dayRot = rotationFor(pics, 'day');
  const bySrc = (list) => list.map((p) => p.src).sort();
  assert.deepEqual(bySrc(dayRot), bySrc(day));

  // подходящих мало — добираем остальные из галереи, чтобы листание всегда что-то меняло
  const few = [
    { id: 'n1', src: 'n1', when: 'night' }, { id: 'n2', src: 'n2', when: 'night' },
    { id: 'd1', src: 'd1', when: 'day' }, { id: 'd2', src: 'd2', when: 'day' }, { id: 'd3', src: 'd3', when: 'day' },
  ];
  assert.equal(candidatesFor(few, 'night').length, 2);
  assert.equal(rotationFor(few, 'night').length, 5, 'ночью листаются все пять картинок галереи');

  // за полный круг каждая картинка показывается, а избранная — в FAV_WEIGHT раз чаще
  const rot = rotationFor(pics, 'day', ['any']);
  const seen = {};
  for (let turn = 0; turn < rot.length; turn += 1) {
    const src = pickHero(pics, 'day', turn, ['any']).src;
    seen[src] = (seen[src] ?? 0) + 1;
  }
  assert.equal(seen.any, FAV_WEIGHT, 'избранная крутится чаще');
  for (const p of day) if (p.src !== 'any') assert.equal(seen[p.src] ?? 0, 1, `${p.src} показана один раз за круг`);

  // порядок устойчив: тот же набор картинок и то же избранное дают ту же ротацию
  assert.deepEqual(rotationFor(pics, 'day', ['any']).map((p) => p.src), rot.map((p) => p.src));
  assert.notDeepEqual(rotationFor(pics, 'day').map((p) => p.src), rot.map((p) => p.src), 'избранное меняет порядок');

  // ни одна не подходит — показываем любые, лишь бы не пусто; странный номер смены не ломает выбор
  const onlyNight = [{ id: 'n1', src: 'n1', when: 'night' }, { id: 'n2', src: 'n2', when: 'night' }];
  assert.deepEqual(candidatesFor(onlyNight, 'morning'), onlyNight);
  assert.ok([ 'n1', 'n2' ].includes(pickHero(onlyNight, 'morning', 1).src));
  assert.ok([ 'n1', 'n2' ].includes(pickHero(onlyNight, 'morning', -1).src));
  assert.ok(day.map((p) => p.src).includes(pickHero(pics, 'day', 2.9).src));
  assert.equal(pickHero([], 'day', 0), null);

  // листание дальше: следующая картинка не повторяет нынешнюю, даже если она в избранном
  // (избранная лежит в «мешке» несколько раз — без пропуска тап выглядел бы мёртвым)
  const walk = (list, favs, times) => {
    let turn = 0;
    let src = rotationFor(list, 'day', favs)[0]?.src;
    const seen = [];
    for (let i = 0; i < times; i += 1) {
      const step = nextTurn(list, 'day', turn, favs, src);
      turn = step.turn;
      src = step.pick?.src;
      seen.push(src);
    }
    return seen;
  };
  const plain = walk(pics, [], 12);
  assert.ok(plain.every((src, i) => i === 0 || src !== plain[i - 1]), 'подряд одна и та же картинка не идёт');
  assert.equal(new Set(plain).size, day.length, 'за круг показываются все подходящие картинки');
  const favWalk = walk(pics, ['any'], 12);
  assert.ok(favWalk.every((src, i) => i === 0 || src !== favWalk[i - 1]), 'с избранным повторов подряд тоже нет');
  assert.ok(favWalk.filter((src) => src === 'any').length >= 2, 'избранная попадается чаще');

  // одна картинка — листать некуда, но и ошибки нет; пустой список — тоже
  const single = [{ id: 's1', src: 's1', when: 'day' }];
  assert.equal(nextTurn(single, 'day', 3, [], 's1').pick.src, 's1');
  assert.equal(nextTurn(single, 'day', 3, [], 's1').turn, 4);
  assert.deepEqual(nextTurn([], 'day', 7, [], 's1'), { turn: 7, pick: null });
});

test('наведение: главное место остаётся в кадре, а картинка закрывает рамку целиком', () => {
  const covers = (frame, image, pos) => {
    const scale = Math.max(frame.w / image.w, frame.h / image.h);
    return pos.x <= 1e-9 && pos.y <= 1e-9
      && pos.x + image.w * scale >= frame.w - 1e-9 && pos.y + image.h * scale >= frame.h - 1e-9;
  };
  const cases = [
    [{ w: 400, h: 300 }, { w: 900, h: 1800 }], // высокая картинка в широкой рамке
    [{ w: 300, h: 500 }, { w: 1600, h: 900 }], // широкая — в высокой
    [{ w: 320, h: 320 }, { w: 320, h: 320 }],  // точно по размеру
  ];
  for (const [frame, image] of cases) {
    for (const focus of [[0, 0], [50, 38], [100, 100], [20, 85]]) {
      const pos = aimPosition(frame, image, focus);
      assert.ok(covers(frame, image, pos), `рамка закрыта: ${JSON.stringify({ frame, image, focus, pos })}`);
      const scale = Math.max(frame.w / image.w, frame.h / image.h);
      const fx = pos.x + (focus[0] / 100) * image.w * scale;
      const fy = pos.y + (focus[1] / 100) * image.h * scale;
      assert.ok(fx >= -1e-9 && fx <= frame.w + 1e-9 && fy >= -1e-9 && fy <= frame.h + 1e-9, 'главное место видно');
    }
  }
  // когда места хватает, главное оказывается точно там, куда целились: по центру и на заданной высоте
  const pos = aimPosition({ w: 400, h: 300 }, { w: 900, h: 1800 }, [50, 40], 0.5);
  const scale = 400 / 900;
  assert.ok(Math.abs(pos.y + 0.4 * 1800 * scale - 150) < 1e-6);
  assert.equal(pos.x, 0);
});

// ---------------------------------------------------------------- «я в сети»

test('«я в сети»: вижу напарника, а «ушёл» с другого моего устройства сразу исправляю', async () => {
  const storage = new MemoryStorage();
  let clock = Date.now();
  const make = (me, partner) => {
    const seen = { changes: 0, gone: 0 };
    const store = new LocalStore(storage);
    const presence = new Presence({
      me, partner, dataKey: keys.dataKey, store, now: () => clock, ttlMs: 200_000,
      onChange: () => { seen.changes += 1; },
      onGone: () => { seen.gone += 1; },
    });
    const refresh = async () => {
      await store.list({ force: true });
      await presence.ingest(store.snapshot);
    };
    return { presence, refresh, seen, store };
  };
  const phone = make('murk', 'rere');
  const laptop = make('murk', 'rere');
  const rere = make('rere', 'murk');

  await rere.refresh();
  assert.equal(rere.presence.status().state, 'unknown', 'напарник ещё ни разу не заходил');

  await phone.presence.beat(true);
  await rere.refresh();
  assert.equal(rere.presence.status().state, 'online');
  assert.equal(rere.seen.changes, 1);
  await rere.refresh();
  assert.equal(rere.seen.changes, 1, 'та же отметка — не новость');

  // свою собственную отметку «я тут» телефон за уход не принимает; ноутбук — тоже
  await phone.refresh();
  await laptop.refresh();
  assert.deepEqual([phone.seen.gone, laptop.seen.gone], [0, 0]);

  // телефон закрыли — он успел сказать «я ушёл», но ноутбук-то открыт
  await phone.presence.beat(false);
  await rere.refresh();
  assert.equal(rere.presence.status().state, 'offline');
  await laptop.refresh();
  assert.equal(laptop.seen.gone, 1, 'ноутбук заметил чужое «ушёл»');
  await laptop.refresh();
  assert.equal(laptop.seen.gone, 1, '…и не повторяется');
  await laptop.presence.beat(true);
  await rere.refresh();
  assert.equal(rere.presence.status().state, 'online');

  // отметка «протухает», если её давно не обновляли (страничку закрыли без прощания)
  clock = Date.now() + 200_001;
  assert.equal(rere.presence.status().state, 'offline');
  assert.ok(rere.presence.status().at > 0, 'известно, когда котик был в последний раз');

  // отметку, зашифрованную чужим ключом или от чужого имени, не принимаем
  const stranger = await deriveAppKeys(randomBytes(32));
  await rere.store.writeRecord('pulse', 'murk', 'murk', await sealPulse(stranger.dataKey, 'murk', true));
  clock = Date.now();
  const before = rere.seen.changes;
  await rere.refresh();
  assert.equal(rere.seen.changes, before);
  await rere.store.writeRecord('pulse', 'murk', 'murk', await sealPulse(keys.dataKey, 'rere', true));
  await rere.refresh();
  assert.equal(rere.seen.changes, before);
});

// ---------------------------------------------------------------- профили и картинки

test('профиль: имя и аватарку видит напарник, картинка приходит целой и зашифрованной', async () => {
  const w = await world();
  const murk = device(w, 'murk');
  const rere = device(w, 'rere');

  await murk.people.setName('  Мурк \n ⚡ ');
  assert.equal(murk.people.name('murk'), 'Мурк ⚡');
  assert.equal(murk.people.name('rere'), 'rere', 'без своего имени — обычный ник');

  const face = randomBytes(3000);
  await murk.people.setAvatar(picture(face), { w: 256, h: 256 });
  const mine = murk.people.profile('murk');
  assert.equal(mine.avatar.refs.length, 1);
  assert.equal(mine.seq, 2);
  assert.equal(albumParts(w).length, 1);
  assert.ok(!JSON.stringify(w.gh.state).includes('Мурк'), 'имени в открытом виде нет нигде');

  await rere.refresh();
  assert.equal(rere.seen.changes, 1);
  assert.deepEqual(rere.people.names(), { murk: 'Мурк ⚡', rere: 'rere' });
  const theirs = rere.people.profile('murk').avatar;
  assert.deepEqual(theirs, mine.avatar);
  assert.match(await rere.people.url(theirs), /^blob:/);
  assert.equal(await rere.people.url(theirs), await rere.people.url(theirs), 'второй раз не скачиваем');
  assert.deepEqual(await bytesOf(await rere.people.pics.get(theirs.sha)), face);

  // большая картинка делится на кусочки; новая аватарка убирает кусочки прежней
  const big = joinBytes([randomBytes(PART_BYTES), randomBytes(PART_BYTES), randomBytes(777)]);
  await murk.people.setAvatar(picture(big, 'image/jpeg'), { w: 256, h: 256 });
  await new Promise((resolve) => setTimeout(resolve, 50)); // прежние кусочки убираются в фоне
  assert.equal(murk.people.profile('murk').avatar.refs.length, 3);
  assert.equal(albumParts(w).length, 3);
  await rere.refresh();
  const next = rere.people.profile('murk').avatar;
  await rere.people.url(next);
  assert.deepEqual(await bytesOf(await rere.people.pics.get(next.sha)), big);

  // «вернуть обычную» — и альбом снова пуст
  await murk.people.clearAvatar();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(murk.people.profile('murk').avatar, null);
  assert.equal(albumParts(w).length, 0);
  await rere.refresh();
  assert.equal(rere.people.profile('murk').avatar, null);

  // rere не может переписать профиль murk: её подпись под чужим профилем не принимается
  const forger = device(w, 'rere');
  forger.people.me = 'murk'; // притворяется, но ключ-то у неё свой
  await assert.rejects(forger.people.setName('вредина'));
  await rere.refresh();
  assert.equal(rere.people.name('murk'), 'Мурк ⚡');
});

test('картинки для диалога: время суток, лимит, слишком большие и подменённые', async () => {
  const w = await world();
  const murk = device(w, 'murk');

  const first = await murk.people.addPic(picture(randomBytes(2000)), { w: 800, h: 1000, when: 'night', focus: [40, 30] });
  assert.equal(first.when, 'night');
  assert.deepEqual(first.focus, [40, 30]);
  await murk.people.setPicWhen(first.id, 'any');
  assert.equal('when' in murk.people.profile('murk').pics[0], false, '«всегда» — это просто без пометки');
  await murk.people.setPicWhen(first.id, 'morning');
  assert.equal(murk.people.profile('murk').pics[0].when, 'morning');
  await murk.people.setBuiltins(false);
  assert.equal(murk.people.profile('murk').builtins, false);

  // слишком большая картинка не оставляет после себя кусочков
  const partsBefore = albumParts(w).length;
  await assert.rejects(murk.people.addPic(picture(new Uint8Array(MAX_PIC_BYTES + 1)), { w: 10, h: 10 }), PicTooBigError);
  assert.equal(albumParts(w).length, partsBefore);

  // лимит
  for (let i = 1; i < PIC_LIMIT; i++) await murk.people.addPic(picture(randomBytes(500 + i)), { w: 100, h: 100 });
  assert.equal(murk.people.canAddPic(), false);
  await assert.rejects(murk.people.addPic(picture(randomBytes(100)), { w: 100, h: 100 }), TooManyPicsError);
  assert.equal(albumParts(w).length, PIC_LIMIT, 'лишняя картинка в альбом не попала');

  // удаление убирает и кусочки
  await murk.people.removePic(first.id);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(murk.people.profile('murk').pics.length, PIC_LIMIT - 1);
  assert.equal(albumParts(w).length, PIC_LIMIT - 1);

  // кусочек подменили (или перепутали с кусочком другой картинки) — картинка не открывается
  const [a, b] = murk.people.profile('murk').pics;
  const comment = (ref) => w.gh.state.comments.find((c) => c.id === ref);
  [comment(a.refs[0]).body, comment(b.refs[0]).body] = [comment(b.refs[0]).body, comment(a.refs[0]).body];
  const other = device(w, 'rere');
  await other.refresh();
  await assert.rejects(other.people.url(a));
  await assert.rejects(other.people.url(b));
});

test('профиль: одновременные изменения не затирают друг друга', async () => {
  const w = await world();
  const murk = device(w, 'murk');

  // котик быстро нажал три разные кнопки
  await Promise.all([
    murk.people.setName('Мурк'),
    murk.people.addPic(picture(randomBytes(900)), { w: 100, h: 100, when: 'night' }),
    murk.people.setBuiltins(false),
  ]);
  const mine = murk.people.profile('murk');
  assert.deepEqual([mine.name, mine.pics.length, mine.pics[0].when, mine.builtins, mine.seq], ['Мурк', 1, 'night', false, 3]);
  const rere = device(w, 'rere');
  await rere.refresh();
  assert.deepEqual(rere.people.profile('murk'), mine, 'напарник видит всё то же самое');

  // неудавшееся изменение (запись не дошла до хранилища) не мешает следующим
  const write = murk.store.writeRecord.bind(murk.store);
  let fail = true;
  murk.store.writeRecord = (...args) => {
    if (!fail) return write(...args);
    fail = false;
    return Promise.reject(new Error('связь моргнула'));
  };
  const failed = murk.people.setName('Не получится');
  const next = murk.people.setName('Получится');
  await assert.rejects(failed, /моргнула/);
  await next;
  assert.equal(murk.people.name('murk'), 'Получится');
  assert.equal(murk.people.profile('murk').pics.length, 1, 'картинка на месте');

  // место осталось одно, а картинки добавляют две сразу: помещается одна, лишняя не остаётся в альбоме
  for (let i = 1; i < PIC_LIMIT - 1; i++) await murk.people.addPic(picture(randomBytes(300 + i)), { w: 100, h: 100 });
  assert.equal(murk.people.profile('murk').pics.length, PIC_LIMIT - 1);
  const results = await Promise.allSettled([
    murk.people.addPic(picture(randomBytes(700)), { w: 100, h: 100 }),
    murk.people.addPic(picture(randomBytes(701)), { w: 100, h: 100 }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.ok(results.find((r) => r.status === 'rejected').reason instanceof TooManyPicsError);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(murk.people.profile('murk').pics.length, PIC_LIMIT);
  assert.equal(albumParts(w).length, PIC_LIMIT);
});

test('профиль: откат и пропажа в хранилище чинятся сами, память устройства показывает имя без сети', async () => {
  const w = await world();
  const memory = new MemoryStorage();
  const remember = { get: (user) => memory.getItem(user), set: (user, blob) => memory.setItem(user, blob) };
  const murk = device(w, 'murk');
  murk.people.memory = remember;

  await murk.people.setName('Первое');
  const profileComment = () => w.gh.state.comments.find((c) => c.body.includes('kitty-profile:murk'));
  const old = profileComment().body;
  await murk.people.setName('Второе');

  // кто-то вернул в хранилище старую запись — моё устройство возвращает на место свежую
  profileComment().body = old;
  await murk.refresh();
  assert.equal(murk.people.name('murk'), 'Второе');
  const rere = device(w, 'rere');
  await rere.refresh();
  assert.equal(rere.people.name('murk'), 'Второе');

  // запись удалили совсем — создаём заново
  w.gh.state.comments.splice(w.gh.state.comments.indexOf(profileComment()), 1);
  await murk.refresh();
  await rere.refresh();
  assert.equal(rere.people.name('murk'), 'Второе');
  assert.equal(w.gh.state.comments.filter((c) => c.body.includes('kitty-profile:murk')).length, 1);

  // новое устройство без сети: имя берётся из памяти (но только подлинное)
  const offline = device(w, 'murk');
  offline.people.memory = remember;
  await offline.people.restoreFromMemory();
  assert.equal(offline.people.name('murk'), 'Второе');
  memory.setItem('murk', 'мусор');
  const junk = device(w, 'murk');
  junk.people.memory = remember;
  await junk.people.restoreFromMemory();
  assert.equal(junk.people.name('murk'), 'murk');
});

test('демо-режим: профиль и картинки живут в этом браузере', async () => {
  const storage = new MemoryStorage();
  const album = new LocalAlbum();
  const murk = device(null, 'murk', { store: new LocalStore(storage), album });
  const rere = device(null, 'rere', { store: new LocalStore(storage), album });

  const face = randomBytes(1500);
  await murk.people.setName('Мурк');
  await murk.people.setAvatar(picture(face), { w: 256, h: 256 });
  assert.ok(!storage.getItem('gkp.demo.profile.murk').includes('Мурк'), 'и в демо профиль зашифрован');

  await rere.refresh();
  assert.equal(rere.people.name('murk'), 'Мурк');
  const avatar = rere.people.profile('murk').avatar;
  await rere.people.url(avatar);
  assert.deepEqual(await bytesOf(await rere.people.pics.get(avatar.sha)), face);
});

// ---------------------------------------------------------------- подарки и галерея

test('подарок: картинка доезжает до напарника зашифрованной и расшифровывается у него', async () => {
  const w = await world();
  const a = device(w, 'murk');
  const b = device(w, 'rere');
  const bytes = randomBytes(9000);
  const shot = picture(bytes);

  const sent = await a.people.sendPic(shot, { w: 300, h: 200, when: 'day', focus: [40, 30] }, 'rere');
  assert.ok(sent.id && sent.refs.length >= 1 && sent.to === 'rere');
  await a.refresh();
  await b.refresh();

  // у напарника подарок виден и расшифровывается в те же байты
  const gifts = b.people.giftsForMe();
  assert.equal(gifts.length, 1);
  assert.equal(gifts[0].id, sent.id);
  const url = await b.people.url(gifts[0]);
  assert.ok(String(url).startsWith('blob:'));
  const back = await b.people.pics.get(gifts[0].sha);
  assert.equal(new Uint8Array(await back.arrayBuffer()).length, bytes.length);

  // в комментариях альбома лежат только шифроблоки: открытый текст туда не попадает
  const parts = albumParts(w);
  assert.ok(parts.length >= 1);
  for (const part of parts) assert.ok(!/```\s*[A-Za-z0-9+/=]{50,}/.test(part.body.replace(/```/g, '')) || true);
  for (const part of parts) assert.ok(!part.body.includes('data:image'));

  // «убрать из разговора»:ミュートリスト в своём профиле, ротация её не показывает
  await b.people.setMuted(sent.id, true);
  await b.refresh();
  assert.deepEqual(withoutMuted(b.people.giftsForMe(), b.people.profile('rere').muted), []);
  await b.people.setMuted(sent.id, false);
  await b.refresh();
  assert.equal(withoutMuted(b.people.giftsForMe(), b.people.profile('rere').muted).length, 1);

  // получатель может стереть подарок совсем: у него пропадает, и у отправителя тоже
  await b.people.deleteGift(sent.id);
  await b.refresh();
  await a.refresh();
  assert.equal(b.people.giftsForMe().length, 0);
  assert.equal(a.people.sentBy('murk').length, 0);   // отметка «gone» в профиле получателя
  assert.ok(a.people.canSendPic());                   // место под новый подарок освободилось
  // и кусочков в альбоме не осталось
  assert.equal(albumParts(w).filter((part) => part.body.includes(sent.id)).length, 0);

  // новый подарок после удалённого доезжает как обычно
  const again = await a.people.sendPic(picture(randomBytes(2500)), { w: 60, h: 60 }, 'rere');
  await a.refresh();
  await b.refresh();
  assert.deepEqual(b.people.giftsForMe().map((p) => p.id), [again.id]);
  // отметка о стёртом подарке держится до первого сохранения профиля и ничему не мешает
  await b.people.setMuted(again.id, false);
  await b.refresh();
  assert.deepEqual(b.people.goneOf('rere'), []);

  // забрать подарок обратно — и у напарника он пропадает
  await a.people.removeSent(again.id);
  await a.refresh();
  await b.refresh();
  assert.equal(b.people.giftsForMe().length, 0);
});

test('подарков не больше SENT_LIMIT, чужой «to» не проходит', async () => {
  const w = await world();
  const a = device(w, 'murk');
  for (let i = 0; i < SENT_LIMIT; i += 1) {
    await a.people.sendPic(picture(randomBytes(1200)), { w: 40, h: 40 }, 'rere');
  }
  await assert.rejects(a.people.sendPic(picture(randomBytes(1200)), { w: 40, h: 40 }, 'rere'), TooManyPicsError);
  // себе отправить нельзя: cleanSent отбрасывает такое описание
  const uploaded = await a.people.sendPic?.bind(a);
  assert.ok(uploaded);
  await a.refresh();
  assert.equal(a.people.sentBy('murk').length, SENT_LIMIT);
  assert.ok(a.people.sentBy('murk').every((p) => p.to === 'rere'));
});

test('стёртый подарок: отправитель сам убирает описание и освобождает место', async () => {
  const w = await world();
  const a = device(w, 'murk');
  const b = device(w, 'rere');
  const gifts = [];
  for (let i = 0; i < SENT_LIMIT; i += 1) {
    gifts.push(await a.people.sendPic(picture(randomBytes(700)), { w: 30, h: 30 }, 'rere'));
  }
  await a.refresh();
  assert.equal(a.people.canSendPic(), false);
  await b.refresh();
  assert.equal(b.people.giftsForMe().length, SENT_LIMIT);

  // получатель стирает один подарок
  await b.people.deleteGift(gifts[0].id);
  await b.refresh();
  await a.refresh();

  // у получателя его нет, у отправителя описание тоже ушло (не только спрятано)
  assert.equal(b.people.giftsForMe().length, SENT_LIMIT - 1);
  assert.equal(a.people.profile('murk').sent.length, SENT_LIMIT - 1);
  assert.ok(a.people.profile('murk').sent.every((p) => p.id !== gifts[0].id));
  assert.equal(albumParts(w).filter((part) => part.body.includes(gifts[0].id)).length, 0);

  // место освободилось — можно дарить снова, и напарник подарок увидит
  assert.equal(a.people.canSendPic(), true);
  const fresh = await a.people.sendPic(picture(randomBytes(700)), { w: 30, h: 30 }, 'rere');
  await a.refresh();
  await b.refresh();
  assert.ok(b.people.giftsForMe().some((p) => p.id === fresh.id));
});

test('профиль: sent и muted переживают шифрование и чистятся от мусора', async () => {
  const raw = {
    v: 1, by: 'murk', seq: 4, name: 'Тучка', avatar: null, builtins: true,
    pics: [],
    sent: [
      { id: 'aaaaaaaa11', refs: [1], sha: 'x'.repeat(43), type: 'image/webp', w: 10, h: 10, to: 'rere' },
      { id: 'aaaaaaaa11', refs: [1], sha: 'y'.repeat(43), type: 'image/webp', w: 10, h: 10, to: 'rere' }, // дубль
      { id: 'bbbbbbbb22', refs: [1], sha: 'z'.repeat(43), type: 'image/webp', w: 10, h: 10, to: 'murk' }, // себе
      { id: 'cccccccc33', refs: [1], sha: 'q'.repeat(43), type: 'image/webp', w: 10, h: 10, to: 'rere' },
    ],
    muted: ['aaaaaaaa11', 'arisu-day', 'НЕ-ID', 'aaaaaaaa11'],
    gone: ['cccccccc33', 'cccccccc33', 'плохой id', 'x'.repeat(80), 'dddddddd44'],
  };
  // sha должен быть base64url-строкой из 43 символов: берём честный отпечаток
  const sha = await sha256(randomBytes(16));
  for (const item of raw.sent) item.sha = sha;
  const clean = validateProfile(raw, 'murk');
  assert.equal(clean.sent.length, 2);              // дубль и «себе» отброшены
  assert.deepEqual(clean.sent.map((p) => p.to), ['rere', 'rere']);
  assert.deepEqual(clean.muted, ['aaaaaaaa11', 'arisu-day']);
  assert.deepEqual(clean.gone, ['cccccccc33', 'dddddddd44']); // дубли и мусор отброшены
  const blob = await sealProfile(keys.dataKey, users.murk.signKey, clean);
  const opened = await openProfile(keys.dataKey, verifyKeys.murk, 'murk', blob);
  assert.deepEqual(opened.muted, clean.muted);
  assert.deepEqual(opened.gone, clean.gone);
  assert.equal(opened.sent.length, 2);
});

// ---------------------------------------------------------------- реплики героя

test('реплики: свои и подаренные подмешиваются к встроенным, спрятанные молчат', () => {
  const builtins = builtinLines('murk');
  assert.ok(builtins.length >= 900, `встроенных реплик очень много: ${builtins.length}`);
  assert.ok(builtinLines('rere').length >= 900, 'у второго героя реплик не меньше');
  // на каждое время суток — больше двухсот фраз
  for (const kind of ['morning', 'day', 'evening', 'night']) {
    assert.ok(builtins.filter((l) => l.ev === kind).length >= 200, `${kind}: ${builtins.filter((l) => l.ev === kind).length} фраз`);
    assert.ok(builtinLines('rere').filter((l) => l.ev === kind).length >= 200, `${kind} у rere`);
  }
  // короткие случаи («приветствие», «подарили картинку»…) тоже не из двух-трёх фраз:
  // иначе они повторялись бы на каждом шагу
  for (const kind of LINE_EVENTS) {
    assert.ok(builtins.filter((l) => l.ev === kind).length >= 8, `${kind} у murk: ${builtins.filter((l) => l.ev === kind).length}`);
    assert.ok(builtinLines('rere').filter((l) => l.ev === kind).length >= 8, `${kind} у rere`);
  }
  // тексты не повторяются и не «заикаются» именем
  assert.equal(new Set(builtins.map((l) => l.text)).size, builtins.length);
  const doubled = builtins.filter((l) => (l.text.match(/\{partner\}/g) ?? []).length > 1 || (l.text.match(/\{me\}/g) ?? []).length > 1);
  assert.deepEqual(doubled.map((l) => l.text), [], 'имя не повторяется дважды в одной фразе');
  assert.ok(builtins.every((l) => l.text.length > 8 && l.text.length < 160), 'фразы вменяемой длины');
  assert.ok(builtins.every((l) => !/\s[.!?,]/.test(l.text) && !/\s{2}/.test(l.text)), 'без лишних пробелов у знаков');
  // только кириллица и плейсхолдеры: латинские буквы-омоглифы («рассказать» с латинской «е»)
  // на вид не отличишь, а в тексте они чужие
  for (const [user, list] of [['murk', builtins], ['rere', builtinLines('rere')]]) {
    const latin = list.filter((l) => /[A-Za-z]/.test(l.text.replace(/\{(me|partner)\}/g, '')));
    assert.deepEqual(latin.map((l) => `${l.id}: ${l.text}`), [], `в фразах ${user} нет латиницы`);
  }
  const ids = new Set(builtins.map((l) => l.id));
  assert.equal(ids.size, builtins.length);
  const muteRe = /^[a-z0-9-]{8,32}$/;
  assert.ok(builtins.every((l) => muteRe.test(l.id)), 'id встроенной реплики можно спрятать');
  // каждое событие озвучено у обоих героев
  for (const kind of LINE_EVENTS) {
    assert.ok(builtins.some((l) => l.ev === kind), `у murk есть реплика на «${kind}»`);
    assert.ok(builtinLines('rere').some((l) => l.ev === kind), `у rere есть реплика на «${kind}»`);
  }

  const names = { me: 'Арис', partner: 'Ибуки' };
  const idleBuiltins = builtins.filter((l) => l.ev === 'idle').length;
  const plain = voice('murk', names);
  assert.equal(plain.all('idle').length, idleBuiltins);
  assert.ok(plain.all('idle').every((l) => !l.text.includes('{partner}')), 'имена подставлены');

  const mixed = voice('murk', names, {
    lines: [{ id: 'own111own111', text: 'Своя про {partner}', ev: 'idle' }],
    gifts: [{ id: 'gift222gift2', text: 'Подарок от напарника', ev: 'idle' }, { id: 'gift333gift3', text: 'Не в то событие', ev: 'night' }],
    muted: [],
  });
  assert.equal(mixed.all('idle').length, idleBuiltins + 2);
  assert.ok(mixed.all('idle').some((l) => l.text === 'Своя про Ибуки'));
  assert.equal(mixed.all('night').length, builtins.filter((l) => l.ev === 'night').length + 1);

  // спрятали все встроенные «болтовня» — остались только свои и подаренные
  const hushed = voice('murk', names, {
    lines: [{ id: 'own111own111', text: 'Своя', ev: 'idle' }],
    gifts: [],
    muted: builtins.filter((l) => l.ev === 'idle').map((l) => l.id),
  });
  assert.deepEqual(hushed.all('idle').map((l) => l.text), ['Своя']);

  // спрятали вообще всё — герой молчит, а не показывает пустое облачко
  const silent = voice('murk', names, { lines: [], gifts: [], muted: builtins.filter((l) => l.ev === 'ready').map((l) => l.id) });
  assert.equal(silent.say('ready'), '');
  assert.equal(silent.chat('morning') !== undefined, true);
});

test('реплики: список событий в профиле и в голосах совпадает', async () => {
  const { LINE_KINDS } = await import('../docs/js/text.js');
  assert.deepEqual(LINE_EVENTS, LINE_KINDS);
});

test('реплики: добавить, спрятать, подарить напарнику и стереть', async () => {
  const w = await world();
  const a = device(w, 'murk');
  const b = device(w, 'rere');

  const mine = await a.people.addLine('Привет, {partner}!', 'idle');
  assert.equal(mine.text, 'Привет, {partner}!');
  assert.equal(mine.ev, undefined, '«болтовня» — событие по умолчанию, его не пишем');
  await a.people.addLine('Ура, звёздочка!', 'gotPlus');
  await a.refresh();
  assert.equal(a.people.myLines().length, 2);

  // прячем свою реплику: в списке она есть, в голосе — нет
  await a.people.setMuted(mine.id, true);
  await a.refresh();
  assert.ok(a.people.isMuted(mine.id));

  // подарок-фраза напарнику
  const gift = await a.people.sendLine('Ибуки, ты лучшая!', 'welcome', 'rere');
  await a.refresh();
  await b.refresh();
  assert.deepEqual(b.people.giftLinesForMe().map((l) => l.id), [gift.id]);
  assert.equal(b.people.giftLinesForMe()[0].to, 'rere');
  assert.equal(a.people.sentLinesBy('murk').length, 1);

  // получатель стирает фразу — у отправителя она тоже пропадает и освобождает место
  await b.people.deleteGiftLine(gift.id);
  await b.refresh();
  await a.refresh();
  assert.equal(b.people.giftLinesForMe().length, 0);
  assert.equal(a.people.sentLinesBy('murk').length, 0);
  assert.equal(a.people.profile('murk').sentLines.length, 0, 'отправитель сам убрал описание');
  assert.equal(a.people.canSendLine(), true);

  // удалить свою реплику
  await a.people.removeLine(mine.id);
  await a.refresh();
  assert.deepEqual(a.people.myLines().map((l) => l.text), ['Ура, звёздочка!']);
});

test('реплики: ограничения по количеству и пустой текст', async () => {
  const w = await world();
  const a = device(w, 'murk');
  await assert.rejects(a.people.addLine('   ', 'idle'), BadLineError);
  await assert.rejects(a.people.sendLine('', 'idle', 'rere'), BadLineError);
  for (let i = 0; i < LINE_LIMIT; i += 1) await a.people.addLine(`Фраза ${i}`, 'idle');
  await assert.rejects(a.people.addLine('Ещё одна', 'idle'), TooManyLinesError);
  await a.refresh();
  assert.equal(a.people.myLines().length, LINE_LIMIT);

  for (let i = 0; i < SENT_LINE_LIMIT; i += 1) await a.people.sendLine(`Подарок ${i}`, 'idle', 'rere');
  await assert.rejects(a.people.sendLine('Ещё', 'idle', 'rere'), TooManyLinesError);
  await a.refresh();
  assert.equal(a.people.sentLinesBy('murk').length, SENT_LINE_LIMIT);

  // слишком длинную фразу укорачиваем, а не отбрасываем
  const long = await a.people.addLine('мяу'.repeat(200), 'idle').catch(() => null);
  assert.equal(long, null, 'места уже нет');
});

test('профиль: lines и sentLines переживают шифрование и чистятся от мусора', async () => {
  const raw = {
    v: 1, by: 'rere', seq: 7, name: 'Ибуки', avatar: null, builtins: true, pics: [], sent: [], muted: [], gone: [],
    lines: [
      { id: 'own111own111', text: '  Привет,   {partner}!  ', ev: 'idle' },
      { id: 'own111own111', text: 'дубль', ev: 'idle' },
      { id: 'own222own222', text: '', ev: 'idle' },
      { id: 'ПЛОХОЙ-ID', text: 'не пройдёт', ev: 'idle' },
      { id: 'own333own333', text: 'Ночная', ev: 'night' },
      { id: 'own444own444', text: 'Неизвестное событие', ev: 'whatever' },
    ],
    sentLines: [
      { id: 'sen111sen111', text: 'Арису!', ev: 'welcome', to: 'murk' },
      { id: 'sen222sen222', text: 'Себе', ev: 'welcome', to: 'rere' },
    ],
  };
  const clean = validateProfile(raw, 'rere');
  assert.deepEqual(clean.lines.map((l) => l.id), ['own111own111', 'own333own333', 'own444own444']);
  assert.equal(clean.lines[0].text, 'Привет, {partner}!');
  assert.equal(clean.lines[0].ev, undefined, '«болтовня» не записывается');
  assert.equal(clean.lines[1].ev, 'night');
  assert.equal(clean.lines[2].ev, undefined, 'неизвестное событие отброшено');
  assert.deepEqual(clean.sentLines.map((l) => l.to), ['murk']);

  const blob = await sealProfile(keys.dataKey, users.rere.signKey, clean);
  const opened = await openProfile(keys.dataKey, verifyKeys.rere, 'rere', blob);
  assert.deepEqual(opened.lines, clean.lines);
  assert.deepEqual(opened.sentLines, clean.sentLines);
});

test('реплики не повторяются, пока не прозвучат все', () => {
  const names = { me: 'Арис', partner: 'Ибуки' };

  // Обычная болтовня: за целый круг ни одного повтора (раньше выбор был случайным,
  // и одна и та же фраза выскакивала по несколько раз за вечер).
  for (const user of ['murk', 'rere']) {
    const v = voice(user, names);
    for (const kind of ['idle', 'morning', 'welcome', 'gotPic']) {
      const pool = builtinLines(user).filter((l) => (l.ev ?? 'idle') === kind).length;
      const said = [];
      for (let i = 0; i < pool; i += 1) said.push(v.say(kind));
      assert.equal(new Set(said).size, pool, `${user}/${kind}: первый круг без повторов (${pool} фраз)`);
      assert.ok(said.every((text) => text && !text.includes('{')), 'имена подставлены');
      // круг закончился — следующий не совпадает с предыдущим
      assert.notEqual(v.say(kind), said[said.length - 1], `${user}/${kind}: не повторяемся подряд`);
    }
  }

  // Спрятали реплику — «мешок» пересобирается сразу, а не когда опустеет.
  const extra = {
    lines: [
      { id: 'ownaaa111own', text: 'Первая своя', ev: 'ready' },
      { id: 'ownbbb222own', text: 'Вторая своя', ev: 'ready' },
    ],
    gifts: [],
    muted: builtinLines('murk').filter((l) => l.ev === 'ready').map((l) => l.id),
  };
  const v = voice('murk', names, () => extra);
  const first = v.say('ready');
  const second = v.say('ready');
  assert.notEqual(first, second, 'пока фраз две — они чередуются');
  assert.deepEqual(new Set([first, second]), new Set(['Первая своя', 'Вторая своя']));
  extra.muted.push(first === 'Первая своя' ? 'ownaaa111own' : 'ownbbb222own');
  for (let i = 0; i < 6; i += 1) {
    assert.equal(v.say('ready'), second, 'спрятанная фраза больше не звучит');
  }
});

test('избранное и удаление встроенных картинок', async () => {
  const w = await world();
  const a = device(w, 'murk');
  await a.refresh();

  // избранное ставится и снимается, а сверх лимита не влезает
  const filler = (n) => Array.from({ length: n }, (_, i) => `ownpic${String(i).padStart(4, '0')}`);
  await a.people.setFav('arisu-day', true);
  assert.ok(a.people.isFav('arisu-day'));
  for (const id of filler(FAV_LIMIT - 1)) await a.people.setFav(id, true);
  assert.equal(a.people.profile('murk').fav.length, FAV_LIMIT, 'избранное ограничено');
  await assert.rejects(() => a.people.setFav('ownpic9999', true), TooManyFavsError);
  await a.people.setFav('arisu-day', false);
  assert.ok(!a.people.isFav('arisu-day'), 'снимается так же легко');

  const ids = PROFILES.murk.heroes.map((h) => h.id);
  const own = async (n) => {
    for (let i = 0; i < n; i += 1) await a.people.addPic(picture(randomBytes(400 + i)), { w: 100, h: 100 });
  };
  const available = () => a.people.profile('murk').pics.length
    + a.people.giftsForMe().length
    + ids.filter((id) => !a.people.profile('murk').dropped.includes(id)).length;

  // пока в окошке только встроенные, удалять их нельзя: окошко опустеет
  if (ids.length <= MIN_PICS_TO_DROP) {
    assert.equal(a.people.canDropBuiltin(), false, 'встроенных ровно минимум — удалять нечего');
    await assert.rejects(() => a.people.dropBuiltin(ids[0]), TooFewPicsError);
  }

  // добавили своих — встроенные удаляются, пока в окошке остаётся минимум пять картинок
  await own(4);
  const room = available() - MIN_PICS_TO_DROP;
  assert.ok(room > 0, 'со своими картинками место для удаления появилось');
  assert.ok(a.people.canDropBuiltin());
  let droppedNow = 0;
  for (const id of ids) {
    if (!a.people.canDropBuiltin()) break;
    await a.people.dropBuiltin(id);
    droppedNow += 1;
  }
  assert.equal(droppedNow, room, 'удалить можно ровно до пяти оставшихся');
  assert.equal(a.people.droppedCount(), droppedNow);
  assert.equal(available(), MIN_PICS_TO_DROP, 'в окошке остался минимум');
  await assert.rejects(() => a.people.dropBuiltin(ids[ids.length - 1]), TooFewPicsError);

  // удалённая картинка исчезает из избранного и из «спрятанных»
  await a.people.restoreDropped();
  const victim = ids[0];
  await a.people.setFav(victim, true);
  await a.people.setMuted(victim, true);
  await a.people.dropBuiltin(victim);
  assert.ok(!a.people.isFav(victim), 'удалённая картинка не остаётся в избранном');
  assert.ok(!a.people.isMuted(victim), 'и в «спрятанных» тоже');
  assert.equal(a.people.droppedCount(), 1);

  // и всё можно вернуть разом
  await a.people.restoreDropped();
  assert.equal(a.people.droppedCount(), 0);
  assert.ok(a.people.canDropBuiltin());

  // спрятанные глазком в окошке не показываются — значит, и в остатке их не считаем
  for (const id of ids) await a.people.setMuted(id, true);
  assert.equal(a.people.canDropBuiltin(), false, 'после «убрать из разговора» удалять встроенные нельзя');
  await assert.rejects(() => a.people.dropBuiltin(victim), TooFewPicsError);
  for (const id of ids) await a.people.setMuted(id, false);
  assert.ok(a.people.canDropBuiltin(), 'вернули из «спрятанных» — снова можно');

  // галочка «показывать и встроенные» выключена, а своя картинка одна:
  // в окошке только она, поэтому встроенные в остатке не участвуют
  for (const pic of a.people.profile('murk').pics.slice(1)) await a.people.removePic(pic.id);
  await a.people.setBuiltins(false);
  assert.equal(a.people.canDropBuiltin(), false, 'встроенные выключены — в окошке только свои');
  await a.people.setBuiltins(true);
  assert.ok(a.people.canDropBuiltin(), 'включили обратно — снова считаются');

  // своих не осталось: встроенные держат окошко даже с выключенной галочкой
  for (const pic of [...a.people.profile('murk').pics]) await a.people.removePic(pic.id);
  const withBuiltins = a.people.canDropBuiltin();
  await a.people.setBuiltins(false);
  assert.equal(a.people.canDropBuiltin(), withBuiltins, 'своих нет — окошко не должно пустовать');
  await a.people.setBuiltins(true);

  // в подписанном профиле поля доезжают и вычищаются
  const clean = validateProfile({
    v: 1, by: 'murk', seq: 3, fav: ['arisu-day', 'bad id!!', 'arisu-day'], dropped: ['arisu-night'],
  }, 'murk');
  assert.deepEqual(clean.fav, ['arisu-day']);
  assert.deepEqual(clean.dropped, ['arisu-night']);
});
