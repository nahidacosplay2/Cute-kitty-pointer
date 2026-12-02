// Где лежат картинки котиков на этом устройстве:
//   • LocalAlbum — «альбом» демо-режима (вместо записи kitty-album на GitHub);
//   • PicCache   — уже расшифрованные картинки, чтобы не скачивать их при каждом заходе.
// И то и другое — в IndexedDB этого браузера. Если она недоступна (приватный режим),
// всё работает и без неё: картинки просто живут в памяти, пока открыта страничка.

const DB_NAME = 'gkp';
const STORES = ['demo-album', 'pics'];
let dbPromise = null;

function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('no indexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      for (const name of STORES) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('indexedDB is blocked'));
  });
  return dbPromise;
}

async function idb(store, mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('indexedDB transaction aborted'));
  });
}

/** Простое хранилище «ключ → значение» с запасным вариантом в памяти. */
class Shelf {
  #memory = new Map();

  constructor(store) {
    this.store = store;
  }

  async get(key) {
    if (this.#memory.has(key)) return this.#memory.get(key);
    try {
      return (await idb(this.store, 'readonly', (s) => s.get(key))) ?? null;
    } catch {
      return null;
    }
  }

  async set(key, value) {
    try {
      await idb(this.store, 'readwrite', (s) => s.put(value, key));
      this.#memory.delete(key);
    } catch {
      this.#memory.set(key, value);
    }
  }

  async delete(key) {
    this.#memory.delete(key);
    try {
      await idb(this.store, 'readwrite', (s) => s.delete(key));
    } catch { /* нечего удалять */ }
  }
}

/** Альбом демо-режима. Интерфейс как у GitHubAlbum: put(key, blob) → ref, get(ref) → { key, blob }, remove(ref). */
export class LocalAlbum {
  #shelf = new Shelf('demo-album');

  async put(key, blob) {
    const ref = `demo:${key}`;
    await this.#shelf.set(ref, { key, blob });
    return ref;
  }

  async get(ref) {
    const found = await this.#shelf.get(ref);
    if (!found) throw new Error('picture part is missing');
    return found;
  }

  remove(ref) {
    return this.#shelf.delete(ref);
  }
}

/** Расшифрованные картинки по их отпечатку (sha-256): однажды скачали — больше не качаем. */
export class PicCache {
  #shelf = new Shelf('pics');

  /** → Blob | null */
  async get(sha) {
    const blob = await this.#shelf.get(sha);
    return blob instanceof Blob ? blob : null;
  }

  set(sha, blob) {
    return this.#shelf.set(sha, blob);
  }

  delete(sha) {
    return this.#shelf.delete(sha);
  }
}
