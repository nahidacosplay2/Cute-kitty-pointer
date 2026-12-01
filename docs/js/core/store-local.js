// Демо-хранилище: ведомости лежат в localStorage этого браузера.
// Используется, пока владелец не подключил общее хранилище на странице /setup/.

import { USERS } from './ledger.js';

export class LocalStore {
  #signature = null;

  constructor(storage = globalThis.localStorage, prefix = 'gkp.demo.ledger.') {
    this.storage = storage;
    this.prefix = prefix;
  }

  async list({ force = false } = {}) {
    const items = [];
    for (const user of USERS) {
      const blob = this.storage.getItem(this.prefix + user);
      if (blob) items.push({ user, ref: user, blob });
    }
    const signature = JSON.stringify(items);
    if (!force && signature === this.#signature) return null;
    this.#signature = signature;
    return items;
  }

  async write(user, _ref, blob) {
    this.storage.setItem(this.prefix + user, blob);
    return user;
  }
}
