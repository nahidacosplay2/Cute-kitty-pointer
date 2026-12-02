// «Люди»: профили обоих котиков (имя, аватарка, картинки для диалога) и работа с ними.
//
// Профили приходят из хранилища вместе с очками (см. GitHubStore.snapshot), картинки
// подгружаются отдельно и по мере надобности. Менять можно только свой профиль:
// он подписывается личным ключом, и чужую подпись подделать нельзя.

import { PROFILES } from './config.js';
import { USERS } from './core/ledger.js';
import { PART_BYTES, joinBytes, newPicId, openPart, sealPart, sha256, splitBytes } from './core/media.js';
import {
  DROP_LIMIT, FAV_LIMIT, GONE_LIMIT, LINE_LIMIT, MIN_PICS_TO_DROP, MUTE_LIMIT, PIC_LIMIT, PIC_PARTS_LIMIT, SENT_LINE_LIMIT, SENT_LIMIT,
  cleanLine, cleanName, cleanPic, cleanSent, cleanSentLine, emptyProfile, openProfile, sealProfile,
} from './core/profile.js';
import { parsePicKey, picKey } from './core/vault-format.js';

export const MAX_PIC_BYTES = PART_BYTES * PIC_PARTS_LIMIT;

export class PicTooBigError extends Error {
  constructor() {
    super('picture is too big');
    this.name = 'PicTooBigError';
  }
}

export class TooManyFavsError extends Error {
  constructor() {
    super('too many favourites');
    this.name = 'TooManyFavsError';
  }
}

export class TooFewPicsError extends Error {
  constructor() {
    super('not enough pictures left');
    this.name = 'TooFewPicsError';
  }
}

export class TooManyDroppedError extends Error {
  constructor() {
    super('too many built-in pictures removed');
    this.name = 'TooManyDroppedError';
  }
}

export class TooManyPicsError extends Error {
  constructor() {
    super('too many pictures');
    this.name = 'TooManyPicsError';
  }
}

export class TooManyLinesError extends Error {
  constructor() {
    super('too many lines');
    this.name = 'TooManyLinesError';
  }
}

export class BadLineError extends Error {
  constructor() {
    super('bad line text');
    this.name = 'BadLineError';
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class People {
  /** user → { profile, ref, blob } */
  #state = {};

  /** отпечаток картинки → Promise<адрес для <img>> */
  #urls = new Map();

  #alive = true;

  /** очередь изменений моего профиля: каждое следующее ждёт, пока сохранится предыдущее */
  #saving = Promise.resolve();

  /** подарки, которые напарник стёр и чьё описание мы уже убрали из своего профиля */
  #purged = new Set();

  /**
   * @param me, signKey, verifyKeys, dataKey — кто вошёл и его ключи
   * @param store     хранилище записей (GitHubStore или LocalStore)
   * @param album     где лежат кусочки картинок (GitHubAlbum или LocalAlbum)
   * @param pics      PicCache — расшифрованные картинки на этом устройстве
   * @param memory    необязательная память устройства для профилей: { get(user) → blob | null, set(user, blob) }
   * @param pauseMs   пауза между записями кусочков (GitHub просит не частить)
   * @param onChange  вызывается, когда чей-то профиль изменился
   */
  constructor({ me, signKey, verifyKeys, dataKey, store, album, pics, memory = null, pauseMs = 0, onChange = () => {} }) {
    Object.assign(this, { me, signKey, verifyKeys, dataKey, store, album, pics, memory, pauseMs, onChange });
    for (const user of USERS) this.#state[user] = { profile: emptyProfile(user), ref: null, blob: null };
  }

  profile(user) {
    return this.#state[user].profile;
  }

  /** Имя для показа: своё из профиля, а если его нет — обычный ник. */
  name(user) {
    return this.profile(user).name || PROFILES[user].nick;
  }

  names() {
    return Object.fromEntries(USERS.map((user) => [user, this.name(user)]));
  }

  async #tryOpen(user, blob) {
    try {
      return await openProfile(this.dataKey, this.verifyKeys[user], user, blob);
    } catch {
      return null; // мусор, чужой ключ или подделка
    }
  }

  #adopt(user, next) {
    const changed = this.#state[user].blob !== next.blob;
    this.#state[user] = next;
    if (changed && next.blob) {
      try { this.memory?.set(user, next.blob); } catch { /* память переполнена — не страшно */ }
    }
    return changed;
  }

  /** Показывает то, что помнит это устройство, не дожидаясь сети. */
  async restoreFromMemory() {
    if (!this.memory) return;
    let any = false;
    for (const user of USERS) {
      const blob = this.memory.get(user);
      const profile = blob ? await this.#tryOpen(user, blob) : null;
      if (profile && profile.seq > this.profile(user).seq) {
        this.#state[user] = { profile, ref: this.#state[user].ref, blob };
        any = true;
      }
    }
    if (any && this.#alive) this.onChange();
  }

  /** Принимает свежий «снимок» хранилища. Из записей каждого автора берём подлинную с наибольшим номером. */
  async ingest(snapshot) {
    let changed = false;
    for (const user of USERS) {
      const known = this.#state[user];
      let best = null;
      for (const item of snapshot.profile.filter((it) => it.user === user)) {
        // знакомую запись заново не расшифровываем
        const profile = item.blob === known.blob ? known.profile : await this.#tryOpen(user, item.blob);
        if (profile && (!best || profile.seq > best.profile.seq)) best = { profile, ref: item.ref, blob: item.blob };
      }
      if (best && best.profile.seq >= known.profile.seq) {
        if (this.#adopt(user, best)) changed = true;
      } else if (user === this.me && known.blob) {
        // В хранилище мой профиль старее того, что я сохранял (или его удалили) — возвращаем на место.
        try {
          known.ref = await this.store.writeRecord('profile', user, best?.ref ?? null, known.blob);
        } catch { /* нет связи — вернём в следующий раз */ }
      }
    }
    // напарник стёр подарок: убираем его описание и из своего профиля, чтобы не висело в галерее
    try {
      await this.#purgeDeletedGifts();
    } catch { /* нет связи — попробуем при следующем снимке */ }
    if (changed && this.#alive) this.onChange();
  }

  /**
   * Подарок, который получатель удалил, больше не показываем ни ему, ни отправителю:
   * описание уходит из подписанного профиля отправителя, а кусочки — из альбома.
   */
  #purgeDeletedGifts() {
    const gone = this.goneOf(this.#partnerOf(this.me));
    if (!gone.length || !this.#alive) return Promise.resolve();
    const mine = this.profile(this.me);
    const stale = (pic) => gone.includes(pic.id) && !this.#purged.has(pic.id);
    const stalePics = (mine.sent ?? []).filter(stale);
    const staleLines = (mine.sentLines ?? []).filter(stale);
    if (!stalePics.length && !staleLines.length) return Promise.resolve();
    for (const it of [...stalePics, ...staleLines]) this.#purged.add(it.id);
    return this.#save((p) => {
      p.sent = (p.sent ?? []).filter((it) => !this.#purged.has(it.id));
      p.sentLines = (p.sentLines ?? []).filter((it) => !this.#purged.has(it.id));
    })
      .then(() => { for (const pic of stalePics) this.#discard(pic); })
      .catch((err) => {
        for (const it of [...stalePics, ...staleLines]) this.#purged.delete(it.id); // не вышло — повторим
        throw err;
      });
  }

  // ---------- картинки ----------

  /** Адрес картинки для <img>. Скачивает и расшифровывает её только в первый раз. */
  url(pic) {
    if (!this.#urls.has(pic.sha)) {
      const loading = this.#load(pic).then((blob) => URL.createObjectURL(blob));
      this.#urls.set(pic.sha, loading);
      loading.catch(() => this.#urls.delete(pic.sha)); // не получилось — в следующий раз попробуем снова
    }
    return this.#urls.get(pic.sha);
  }

  async #load(pic) {
    const cached = await this.pics.get(pic.sha);
    if (cached) return cached;
    const total = pic.refs.length;
    const parts = [];
    for (const [index, ref] of pic.refs.entries()) {
      const { key, blob } = await this.album.get(ref);
      const where = parsePicKey(key);
      if (!where || where.id !== pic.id || where.index !== index || where.total !== total) throw new Error('picture part is out of place');
      parts.push(await openPart(this.dataKey, pic.id, index, total, blob));
    }
    const bytes = joinBytes(parts);
    // отпечаток записан в подписанном профиле хозяина — так мы знаем, что картинку не подменили
    if (await sha256(bytes) !== pic.sha) throw new Error('picture does not match its fingerprint');
    const image = new Blob([bytes], { type: pic.type });
    this.pics.set(pic.sha, image).catch(() => {});
    return image;
  }

  /** Шифрует картинку и раскладывает её по кусочкам. → описание для профиля */
  async #upload(image, { w, h }) {
    const bytes = new Uint8Array(await image.arrayBuffer());
    if (bytes.length > MAX_PIC_BYTES) throw new PicTooBigError();
    const id = newPicId();
    const parts = splitBytes(bytes);
    const refs = [];
    try {
      for (const [index, part] of parts.entries()) {
        if (index && this.pauseMs) await sleep(this.pauseMs);
        refs.push(await this.album.put(picKey(id, index, parts.length), await sealPart(this.dataKey, id, index, parts.length, part)));
      }
    } catch (err) {
      this.#discard({ refs });
      throw err;
    }
    const pic = cleanPic({ id, refs, sha: await sha256(bytes), type: image.type, w, h });
    if (!pic) throw new Error('bad picture description');
    // себе скачивать её обратно незачем
    this.#urls.set(pic.sha, Promise.resolve(URL.createObjectURL(image)));
    this.pics.set(pic.sha, image).catch(() => {});
    return pic;
  }

  /** Убирает кусочки ненужной картинки (не страшно, если не получится). */
  #discard(pic) {
    for (const ref of pic?.refs ?? []) Promise.resolve(this.album.remove(ref)).catch(() => {});
  }

  // ---------- изменение своего профиля ----------

  /**
   * change(черновик) правит копию моего профиля; затем она подписывается и сохраняется.
   * Изменения выполняются строго по очереди: иначе два одновременных («добавить картинку» и тут же
   * «показывать ночью») начали бы с одной и той же копии, и второе затёрло бы первое.
   */
  #save(change) {
    const run = this.#saving.then(() => this.#saveNow(change));
    this.#saving = run.catch(() => {});
    return run;
  }

  async #saveNow(change) {
    const mine = this.#state[this.me];
    const draft = structuredClone(mine.profile);
    change(draft);
    this.#tidy(draft);
    draft.seq = mine.profile.seq + 1;
    const blob = await sealProfile(this.dataKey, this.signKey, draft);
    const profile = await this.#tryOpen(this.me, blob);
    if (!profile) throw new Error('profile did not survive the round trip');
    const ref = await this.store.writeRecord('profile', this.me, mine.ref, blob);
    this.#adopt(this.me, { profile, ref, blob });
    if (this.#alive) this.onChange();
    return profile;
  }

  /**
   * Причесывает черновик перед подписью: отметки об удалённых подарках держим, только пока
   * напарник показывает сам подарок (забрал обратно — отметка больше не нужна).
   * Если профиль напарника ещё не загрузился, ничего не выбрасываем.
   */
  #tidy(draft) {
    if (!Array.isArray(draft.gone) || !draft.gone.length) return;
    const theirs = this.profile(this.#partnerOf(this.me));
    const listed = [...(theirs.sent ?? []), ...(theirs.sentLines ?? [])].map((it) => it.id);
    if (!listed.length) return;
    draft.gone = draft.gone.filter((id) => listed.includes(id));
  }

  setName(name) {
    return this.#save((p) => { p.name = cleanName(name); });
  }

  /** image — уже обрезанная и сжатая картинка (Blob), size — её стороны в пикселях. */
  async setAvatar(image, size) {
    const before = this.profile(this.me).avatar;
    const pic = await this.#upload(image, size);
    try {
      await this.#save((p) => { p.avatar = pic; });
    } catch (err) {
      this.#discard(pic);
      throw err;
    }
    this.#discard(before);
  }

  async clearAvatar() {
    const before = this.profile(this.me).avatar;
    if (!before) return;
    await this.#save((p) => { p.avatar = null; });
    this.#discard(before);
  }

  canAddPic() {
    return this.profile(this.me).pics.length < PIC_LIMIT;
  }

  // ---------- подарки: картинки, присланные друг другу ----------

  /** Напарник `user`. */
  #partnerOf(user) {
    return USERS.find((it) => it !== user);
  }

  /** Подарки, которые получатель уже стёр у себя: их не показываем и место под них свободно. */
  goneOf(user) {
    return this.profile(user).gone ?? [];
  }

  /** Картинки, которые `user` отправил напарнику (лежат в его профиле, подписаны им). */
  sentBy(user) {
    const gone = new Set(this.goneOf(this.#partnerOf(user)));
    return (this.profile(user).sent ?? []).filter((pic) => !gone.has(pic.id));
  }

  /** Подарки мне: чужие отправленные картинки с моим именем в поле `to`. */
  giftsForMe() {
    return this.sentBy(this.#partnerOf(this.me)).filter((pic) => pic.to === this.me);
  }

  canSendPic() {
    return this.sentBy(this.me).length < SENT_LIMIT;
  }

  /**
   * Удалить подарок, присланный напарником: сначала отметка «стёрто» в моём подписанном профиле
   * (напарник увидит её и уберёт подарок из своей галереи), затем сами кусочки из альбома.
   * Порядок важен: если кусочки удалить первыми, а профиль не сохранится, подарок «воскреснет» битым.
   */
  async deleteGift(id) {
    const pic = this.giftsForMe().find((p) => p.id === id);
    await this.#save((p) => {
      const gone = (p.gone ?? []).filter((it) => it !== id);
      if (gone.length < GONE_LIMIT) gone.push(id);
      p.gone = gone;
    });
    this.#discard(pic);
  }

  /** Отправляет картинку напарнику: кусочки в альбом, описание — в мой подписанный профиль. */
  async sendPic(image, meta, to) {
    if (!this.canSendPic()) throw new TooManyPicsError();
    const uploaded = await this.#upload(image, meta);
    const pic = cleanSent({ ...uploaded, when: meta.when, focus: meta.focus, to, by: this.me }, [to]);
    if (!pic) throw new Error('bad picture description');
    try {
      await this.#save((p) => {
        if ((p.sent ?? []).length >= SENT_LIMIT) throw new TooManyPicsError();
        p.sent = [...(p.sent ?? []), pic];
      });
    } catch (err) {
      this.#discard(pic);
      throw err;
    }
    return pic;
  }

  /** Забрать подарок обратно: описание из профиля, кусочки из альбома. */
  async removeSent(id) {
    const pic = this.sentBy(this.me).find((p) => p.id === id);
    if (!pic) return;
    await this.#save((p) => { p.sent = (p.sent ?? []).filter((it) => it.id !== id); });
    this.#discard(pic);
  }

  // ---------- реплики героя: свои и подаренные ----------

  /** Мои реплики (текст живёт прямо в зашифрованном профиле — альбом не нужен). */
  myLines() {
    return this.profile(this.me).lines ?? [];
  }

  /** Реплики, которые `user` отправил напарнику, без стёртых получателем. */
  sentLinesBy(user) {
    const gone = new Set(this.goneOf(this.#partnerOf(user)));
    return (this.profile(user).sentLines ?? []).filter((line) => !gone.has(line.id));
  }

  /** Фразы, присланные мне. */
  giftLinesForMe() {
    return this.sentLinesBy(this.#partnerOf(this.me)).filter((line) => line.to === this.me);
  }

  canAddLine() {
    return this.myLines().length < LINE_LIMIT;
  }

  canSendLine() {
    return this.sentLinesBy(this.me).length < SENT_LINE_LIMIT;
  }

  /** Добавить свою реплику. ev — когда её говорить (см. LINE_EVENTS). → описание */
  async addLine(text, ev) {
    if (!this.canAddLine()) throw new TooManyLinesError();
    const line = cleanLine({ id: newPicId(), text, ev });
    if (!line) throw new BadLineError();
    await this.#save((p) => {
      if ((p.lines ?? []).length >= LINE_LIMIT) throw new TooManyLinesError();
      p.lines = [...(p.lines ?? []), line];
    });
    return line;
  }

  removeLine(id) {
    return this.#save((p) => { p.lines = (p.lines ?? []).filter((it) => it.id !== id); });
  }

  /** Отправить фразу напарнику: её герой будет иногда так говорить. */
  async sendLine(text, ev, to) {
    if (!this.canSendLine()) throw new TooManyLinesError();
    const line = cleanSentLine({ id: newPicId(), text, ev, to, by: this.me }, [to]);
    if (!line) throw new BadLineError();
    await this.#save((p) => {
      if ((p.sentLines ?? []).length >= SENT_LINE_LIMIT) throw new TooManyLinesError();
      p.sentLines = [...(p.sentLines ?? []), line];
    });
    return line;
  }

  /** Забрать отправленную фразу обратно. */
  removeSentLine(id) {
    return this.#save((p) => { p.sentLines = (p.sentLines ?? []).filter((it) => it.id !== id); });
  }

  /** Стереть присланную фразу: отметка «стёрто» в моём профиле, напарник уберёт её сам. */
  deleteGiftLine(id) {
    return this.#save((p) => {
      const gone = (p.gone ?? []).filter((it) => it !== id);
      if (gone.length < GONE_LIMIT) gone.push(id);
      p.gone = gone;
    });
  }

  // ---------- «убрать из разговора» ----------

  isMuted(id) {
    return (this.profile(this.me).muted ?? []).includes(id);
  }

  /** muted=true — картинка не участвует в окошке реплик (но остаётся в галерее). */
  setMuted(id, muted) {
    return this.#save((p) => {
      const list = p.muted ?? [];
      if (muted && !list.includes(id) && list.length < MUTE_LIMIT) p.muted = [...list, id];
      if (!muted && list.includes(id)) p.muted = list.filter((it) => it !== id);
    });
  }

  isFav(id) {
    return (this.profile(this.me).fav ?? []).includes(id);
  }

  /** Избранное крутится в окошке чаще. Места в избранном немного — лишнее просто не влезает. */
  setFav(id, on) {
    return this.#save((p) => {
      const list = p.fav ?? [];
      if (on && !list.includes(id)) {
        if (list.length >= FAV_LIMIT) throw new TooManyFavsError();
        p.fav = [...list, id];
      }
      if (!on && list.includes(id)) p.fav = list.filter((it) => it !== id);
    });
  }

  /**
   * Сколько картинок осталось бы в окошке с репликами. Считаем ровно так же, как их собирает
   * страничка: свои и подаренные (кроме спрятанных), а встроенные — только если галочка
   * «показывать и встроенные» включена или своих вообще нет, и тоже без спрятанных и удалённых.
   */
  #availableCount(draft) {
    const muted = new Set(draft?.muted ?? []);
    const dropped = new Set(draft?.dropped ?? []);
    const own = [...(draft?.pics ?? []), ...this.giftsForMe()].filter((pic) => !muted.has(pic.id)).length;
    const wantBuiltins = draft?.builtins !== false;
    const builtins = (wantBuiltins || !own ? (PROFILES[this.me]?.heroes ?? []) : [])
      .filter((b) => !muted.has(b.id) && !dropped.has(b.id)).length;
    return own + builtins;
  }

  /** Можно ли сейчас удалить встроенную картинку (в окошке должно остаться минимум пять). */
  canDropBuiltin() {
    return this.#availableCount(this.profile(this.me)) - 1 >= MIN_PICS_TO_DROP;
  }

  /**
   * Удаляет встроенную картинку из галереи совсем (не «убрать из разговора»). Разрешено, только
   * если после удаления в окошке останется не меньше MIN_PICS_TO_DROP картинок.
   */
  dropBuiltin(id) {
    return this.#save((p) => {
      const dropped = p.dropped ?? [];
      if (dropped.includes(id)) return;
      if (this.#availableCount(p) - 1 < MIN_PICS_TO_DROP) throw new TooFewPicsError();
      if (dropped.length >= DROP_LIMIT) throw new TooManyDroppedError();
      p.dropped = [...dropped, id];
      // удалённая картинка не может быть спрятана или в избранном
      p.muted = (p.muted ?? []).filter((it) => it !== id);
      p.fav = (p.fav ?? []).filter((it) => it !== id);
    });
  }

  /** Возвращает все удалённые встроенные картинки обратно в галерею. */
  restoreDropped() {
    return this.#save((p) => { p.dropped = []; });
  }

  droppedCount() {
    return (this.profile(this.me).dropped ?? []).length;
  }

  /** Добавляет картинку для диалога. meta: { w, h, when, focus } */
  async addPic(image, meta) {
    if (!this.canAddPic()) throw new TooManyPicsError();
    const uploaded = await this.#upload(image, meta);
    const pic = cleanPic({ ...uploaded, when: meta.when, focus: meta.focus });
    try {
      await this.#save((p) => {
        // пока картинка загружалась, место могла занять другая (добавленная в соседней вкладке)
        if (p.pics.length >= PIC_LIMIT) throw new TooManyPicsError();
        p.pics.push(pic);
      });
    } catch (err) {
      this.#discard(pic);
      throw err;
    }
    return pic;
  }

  async removePic(id) {
    const pic = this.profile(this.me).pics.find((p) => p.id === id);
    if (!pic) return;
    await this.#save((p) => { p.pics = p.pics.filter((it) => it.id !== id); });
    this.#discard(pic);
  }

  setPicWhen(id, when) {
    return this.#save((p) => {
      const pic = p.pics.find((it) => it.id === id);
      if (!pic) return;
      if (when && when !== 'any') pic.when = when;
      else delete pic.when;
    });
  }

  setBuiltins(flag) {
    return this.#save((p) => { p.builtins = Boolean(flag); });
  }

  /** Страничку закрывают или хранилище сменилось — этим объектом больше не пользуются. */
  dispose() {
    this.#alive = false;
    for (const loading of this.#urls.values()) loading.then((url) => URL.revokeObjectURL(url), () => {});
    this.#urls.clear();
  }
}
