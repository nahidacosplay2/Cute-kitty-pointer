// Демо-хранилище: записи котиков лежат в localStorage этого браузера.
// Используется, пока владелец не подключил общее хранилище на странице /setup/.
// Интерфейс тот же, что у GitHubStore: list() / write() / writeRecord(), snapshot и onSnapshot.

import { USERS } from './ledger.js';

const EXTRA_KINDS = ['profile', 'pulse'];

export class LocalStore {
  #signature = null;

  snapshot = { ledger: [], profile: [], pulse: [] };

  onSnapshot = null;

  /** prefix — начало имён в localStorage: ведомости лежат в «gkp.demo.ledger.<котик>» */
  constructor(storage = globalThis.localStorage, prefix = 'gkp.demo.') {
    this.storage = storage;
    this.prefix = prefix;
  }

  #key(kind, user) {
    return `${this.prefix}${kind}.${user}`;
  }

  async list({ force = false } = {}) {
    const snapshot = { ledger: [], profile: [], pulse: [] };
    for (const user of USERS) {
      const blob = this.storage.getItem(this.#key('ledger', user));
      if (blob) snapshot.ledger.push({ user, ref: user, blob, at: 0 });
      for (const kind of EXTRA_KINDS) {
        try {
          const saved = JSON.parse(this.storage.getItem(this.#key(kind, user)) ?? 'null');
          if (typeof saved?.b === 'string') snapshot[kind].push({ user, ref: user, blob: saved.b, at: Number(saved.t) || 0 });
        } catch { /* испорченная запись — как будто её нет */ }
      }
    }
    const signature = JSON.stringify(snapshot);
    if (!force && signature === this.#signature) return null;
    this.#signature = signature;
    this.snapshot = snapshot;
    try { this.onSnapshot?.(snapshot); } catch { /* обработчик сам разберётся со своими ошибками */ }
    return snapshot.ledger.map(({ user, ref, blob }) => ({ user, ref, blob }));
  }

  async write(user, _ref, blob) {
    this.storage.setItem(this.#key('ledger', user), blob);
    return user;
  }

  async writeRecord(kind, user, ref, blob) {
    if (kind === 'ledger') return this.write(user, ref, blob);
    this.storage.setItem(this.#key(kind, user), JSON.stringify({ b: blob, t: Date.now() }));
    return user;
  }
}
