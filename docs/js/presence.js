// «В сети»: отмечаем в хранилище, что страничка открыта, и следим за отметкой напарника.

import { openPulse, presenceOf, sealPulse } from './core/pulse.js';

export class Presence {
  #ref = null;      // адрес моей отметки в хранилище
  #mine = null;     // текст моей отметки, каким его в последний раз видело или писало это устройство
  #partner = null;  // { on, at, blob } — последняя отметка напарника
  #busy = false;

  /**
   * @param me, partner, dataKey
   * @param store     хранилище записей (GitHubStore или LocalStore)
   * @param now       () → текущее время по серверу
   * @param ttlMs     сколько отметка считается свежей
   * @param onChange  вызывается, когда отметка напарника обновилась
   * @param onGone    вызывается, когда другое моё устройство отметило «я ушёл»: если эта страничка
   *                  ещё открыта, ей стоит сразу отметиться заново
   */
  constructor({ me, partner, dataKey, store, now, ttlMs, onChange = () => {}, onGone = () => {} }) {
    Object.assign(this, { me, partner, dataKey, store, now, ttlMs, onChange, onGone });
  }

  /** Принимает свежий «снимок» хранилища. */
  async ingest(snapshot) {
    const mine = snapshot.pulse.filter((it) => it.user === this.me).pop();
    if (mine) {
      this.#ref = mine.ref;
      if (mine.blob !== this.#mine) {
        // отметку обновило другое моё устройство (у котика может быть открыт и телефон, и компьютер)
        this.#mine = mine.blob;
        try {
          if (!(await openPulse(this.dataKey, this.me, mine.blob)).on) this.onGone();
        } catch { /* мусор — перезапишем при следующей отметке */ }
      }
    }

    // если отметок напарника почему-то несколько — берём самую свежую
    const latest = snapshot.pulse.filter((it) => it.user === this.partner).sort((a, b) => b.at - a.at)[0];
    if (!latest || latest.blob === this.#partner?.blob) return;
    try {
      const { on } = await openPulse(this.dataKey, this.partner, latest.blob);
      this.#partner = { on, at: latest.at, blob: latest.blob };
      this.onChange();
    } catch { /* мусор или подделка — не верим */ }
  }

  /** → { state: 'online' | 'offline' | 'unknown', at } */
  status() {
    return { state: presenceOf(this.#partner, this.now(), this.ttlMs), at: this.#partner?.at ?? 0 };
  }

  /**
   * Обновляет мою отметку. on: true — «я тут», false — «я ушёл».
   * keepalive нужен для прощальной отметки, когда страничку закрывают.
   */
  async beat(on, { keepalive = false } = {}) {
    if (this.#busy && !keepalive) return;
    this.#busy = true;
    try {
      const blob = await sealPulse(this.dataKey, this.me, on);
      this.#mine = blob;
      this.#ref = await this.store.writeRecord('pulse', this.me, this.#ref, blob, { keepalive });
    } catch { /* не получилось — отметимся в следующий раз */ } finally {
      this.#busy = false;
    }
  }
}
