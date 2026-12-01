// Часы по времени сервера. 30-минутная пауза считается не по часам телефона (они могут
// спешить или отставать), а по заголовку Date, который сервер сайта присылает в ответе.

let offsetMs = 0;
let synced = false;

/** Текущее время в миллисекундах — по серверу, если удалось сверить часы. */
export function now() {
  return Date.now() + offsetMs;
}

export function clockInfo() {
  return { synced, offsetMs };
}

/**
 * Сверяет часы: HEAD-запрос к своему же сайту (заголовок Date доступен только для своего origin).
 * @param url         любой существующий адрес на сайте
 * @param fetchImpl   для тестов
 */
export async function syncClock(url, fetchImpl = (...args) => globalThis.fetch(...args)) {
  try {
    const target = new URL(url, globalThis.location?.href);
    target.searchParams.set('t', Date.now().toString(36)); // мимо кэшей — нам нужно «сейчас»
    const sentAt = Date.now();
    const started = performance.now();
    const res = await fetchImpl(target.href, { method: 'HEAD', cache: 'no-store' });
    const elapsed = performance.now() - started;
    const header = res.headers.get('date');
    const serverSec = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(serverSec)) return false;
    const localMid = sentAt + elapsed / 2;
    // Date округлён до секунды вниз → в среднем сервер «на полсекунды впереди» значения заголовка.
    // Если ответ всё-таки пришёл из кэша CDN, заголовок Age говорит, сколько он там пролежал. Одни серверы
    // пишут в Date время выдачи, другие — время создания ответа (тогда «сейчас» = Date + Age).
    // Берём тот вариант, что ближе к часам устройства; без кэша (Age: 0) оба совпадают.
    const age = Math.max(0, Number(res.headers.get('age')) || 0);
    const offset = [serverSec + 500, serverSec + age * 1000 + 500]
      .map((serverNow) => serverNow - localMid)
      .reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
    // Расхождение до пары секунд — это погрешность измерения, а не кривые часы.
    offsetMs = Math.abs(offset) < 2500 ? 0 : Math.round(offset);
    synced = true;
    return true;
  } catch {
    return false;
  }
}

/** Только для тестов. */
export function _setOffsetForTests(ms) {
  offsetMs = ms;
  synced = true;
}
