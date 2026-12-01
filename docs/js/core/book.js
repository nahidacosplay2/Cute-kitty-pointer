// KittyBook — «книга очков»: держит в памяти обе ведомости, умеет обновляться из хранилища
// и записывать новое действие с проверкой 30-минутной паузы.
//
// Книга ничего не принимает на веру: ведомость засчитывается, только если она расшифровалась
// и подписана своим автором. А ещё у книги хорошая память — если запись в хранилище испортили,
// удалили или откатили назад, она вернёт на место самую свежую подлинную версию, которую видела.

import {
  USERS, applyAction, cooldownLeft, emptyLedger, mergeHistory, openLedger, partnerOf, pointsGiven, sealLedger,
} from './ledger.js';

export class KittyBook {
  /** user → { ledger, ref, blob }: ведомость, где она лежит в хранилище и её подписанный шифртекст. */
  #state = {};

  /**
   * @param store       хранилище с методами list() и write() (GitHubStore или LocalStore)
   * @param me          кто вошёл: 'murk' или 'rere' — писать можно только в его ведомость
   * @param signKey     личный ключ подписи вошедшего
   * @param verifyKeys  открытые ключи обоих: { murk, rere }
   * @param dataKey     общий ключ шифрования ведомостей
   * @param cooldownMs  пауза между действиями
   * @param now         функция «текущее время» (по часам сервера, см. clock.js)
   * @param cache       необязательная память устройства: { get(user) → blob | null, set(user, blob) }
   */
  constructor({ store, me, signKey, verifyKeys, dataKey, cooldownMs, now = Date.now, cache = null }) {
    this.store = store;
    this.me = me;
    this.partner = partnerOf(me);
    this.signKey = signKey;
    this.verifyKeys = verifyKeys;
    this.dataKey = dataKey;
    this.cooldownMs = cooldownMs;
    this.now = now;
    this.cache = cache;
    for (const user of USERS) this.#state[user] = { ledger: emptyLedger(user), ref: null, blob: null };
  }

  ledger(user) {
    return this.#state[user].ledger;
  }

  /** Очки котика = то, что выдал ему напарник. */
  points(user) {
    return pointsGiven(this.ledger(partnerOf(user)));
  }

  /** Сколько мне ещё ждать до следующего действия, мс. */
  cooldownLeft() {
    return cooldownLeft(this.ledger(this.me), this.now(), this.cooldownMs);
  }

  history() {
    return mergeHistory({ murk: this.ledger('murk'), rere: this.ledger('rere') });
  }

  async #tryOpen(user, blob) {
    try {
      return await openLedger(this.dataKey, this.verifyKeys[user], user, blob);
    } catch {
      return null; // мусор, чужой ключ или подделка
    }
  }

  #set(user, next) {
    const cur = this.#state[user];
    const changed = cur.blob !== next.blob;
    this.#state[user] = next;
    if (changed && next.blob) {
      try { this.cache?.set(user, next.blob); } catch { /* память переполнена — не страшно */ }
    }
    return changed;
  }

  /** Показывает то, что запомнило это устройство, не дожидаясь сети. → true, если было что вспомнить. */
  async restoreFromCache() {
    if (!this.cache) return false;
    let any = false;
    for (const user of USERS) {
      const blob = this.cache.get(user);
      const ledger = blob ? await this.#tryOpen(user, blob) : null;
      if (ledger && ledger.seq > this.#state[user].ledger.seq) {
        this.#state[user] = { ledger, ref: this.#state[user].ref, blob };
        any = true;
      }
    }
    return any;
  }

  /** Подтягивает свежие данные из хранилища. → { changed } */
  async refresh({ force = false } = {}) {
    const items = await this.store.list({ force });
    if (items === null) return { changed: false };

    let changed = false;
    for (const user of USERS) {
      const theirs = items.filter((it) => it.user === user);
      // Среди записей этого автора берём подлинную с наибольшим номером действия.
      let best = null;
      for (const item of theirs) {
        const ledger = await this.#tryOpen(user, item.blob);
        if (ledger && (!best || ledger.seq > best.ledger.seq)) best = { ledger, ref: item.ref, blob: item.blob };
      }

      const known = this.#state[user].blob ? this.#state[user] : null;
      if (known && (!best || known.ledger.seq > best.ledger.seq)) {
        // В хранилище версия старее той, что мы уже видели (или её испортили / удалили) — возвращаем на место.
        // Вернуть может любой из двоих: запись подписана автором, менять её при этом не нужно.
        // Нечитаемые записи не трогаем (вдруг это данные под прежними ключами) — кладём свою рядом.
        let ref = best?.ref ?? null;
        try {
          ref = await this.store.write(user, ref, known.blob);
        } catch { /* нет связи — починим при следующем обновлении */ }
        this.#state[user] = { ...known, ref };
        continue;
      }
      if (best && this.#set(user, best)) changed = true;
      else if (best) this.#state[user] = best; // тот же текст, но мог смениться адрес записи
    }
    return { changed };
  }

  /**
   * Дарю (+1) или забираю (−1) очко у напарника. Действовать можно только от своего имени —
   * способа изменить собственные очки здесь нет вовсе.
   * Бросает CooldownError, если 30 минут ещё не прошли (в том числе после действия с другого устройства).
   */
  async give(delta, note) {
    const by = this.me;
    // Сначала сверяемся с хранилищем: вдруг я уже нажимал(а) с другого устройства.
    await this.refresh({ force: true });
    const { ledger, ref } = this.#state[by];

    const next = applyAction(ledger, { delta, note, at: this.now() }, this.cooldownMs);
    const blob = await sealLedger(this.dataKey, this.signKey, next);
    const newRef = await this.store.write(by, ref, blob);
    this.#set(by, { ledger: next, ref: newRef, blob });
    return next.log[next.log.length - 1];
  }
}
