// Какую картинку показывать в окошке с репликами: зависит от времени суток,
// а внутри одного времени суток картинки сменяют друг друга по кругу.

/** Время суток по часам устройства: утро 5–11, день 11–17, вечер 17–22, ночь 22–5. */
export function slotOf(date = new Date()) {
  const h = date.getHours();
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'day';
  if (h >= 17 && h < 22) return 'evening';
  return 'night';
}

/** Подходит ли картинка этому времени суток. when: ничего / 'any' — всегда; строка или список — только тогда. */
export function fitsSlot(pic, slot) {
  const { when } = pic;
  if (!when || when === 'any') return true;
  if (Array.isArray(when)) return when.length === 0 || when.includes(slot);
  return when === slot;
}

/** Убирает картинки, которые котик выключил в галерее («убрать из разговора»). */
export function withoutMuted(pics, muted) {
  if (!muted?.length) return pics;
  const off = new Set(muted);
  return pics.filter((pic) => !off.has(pic.id));
}

/** Картинки для этого времени суток. Если ни одна не подходит — показываем любые, лишь бы не пусто. */
export function candidatesFor(pics, slot) {
  const fit = pics.filter((pic) => fitsSlot(pic, slot));
  return fit.length ? fit : pics;
}

/** Сколько картинок должно быть в ротации времени суток, чтобы листание имело смысл. */
export const MIN_ROTATION = 4;
/** Во сколько раз чаще в ротации оказываются картинки из избранного. */
export const FAV_WEIGHT = 3;

/** Сид-генератор: один и тот же набор картинок всегда даёт один и тот же порядок. */
function seededShuffle(list, seed) {
  const out = [...list];
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const hashOf = (text) => {
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

/**
 * Список картинок для ротации этого времени суток: сначала те, что подходят по времени,
 * а если их мало — добираем остальные из галереи, чтобы листание всегда что-то меняло.
 * Избранные попадают в список несколько раз, поэтому выпадают чаще.
 * Порядок перемешан, но устойчив: при том же наборе картинок и том же избранном он тот же.
 */
export function rotationFor(pics, slot, favs = []) {
  const fav = new Set(favs);
  const fit = pics.filter((pic) => fitsSlot(pic, slot));
  const rest = pics.filter((pic) => !fitsSlot(pic, slot));
  const pool = fit.length >= MIN_ROTATION ? fit : [...fit, ...rest];
  const bag = [];
  for (const pic of pool) {
    const times = fav.has(pic.id) ? FAV_WEIGHT : 1;
    for (let i = 0; i < times; i += 1) bag.push(pic);
  }
  const seed = hashOf(`${pool.map((pic) => pic.id).join(',')}|${[...fav].sort().join(',')}`);
  return seededShuffle(bag, seed);
}

/**
 * Следующий шаг ротации: номер картинки и она сама.
 * `currentSrc` — что сейчас на экране: если по ротации выпадает та же картинка (например, она
 * в избранном и лежит в «мешке» несколько раз подряд), листаем дальше — иначе тап по облачку
 * выглядит мёртвым, а авто-смена не видна.
 */
export function nextTurn(pics, slot, turn, favs, currentSrc) {
  const list = rotationFor(pics, slot, favs);
  if (!list.length) return { turn, pick: null };
  const at = (t) => list[((Math.trunc(t) % list.length) + list.length) % list.length];
  let next = Math.trunc(turn) + 1;
  if (list.length > 1 && currentSrc) {
    for (let step = 0; step < list.length; step += 1) {
      if (at(next + step)?.src !== currentSrc) {
        next += step;
        break;
      }
    }
  }
  return { turn: next, pick: at(next) };
}

/** @param turn — номер «смены»: растёт со временем (и когда котик сам листает картинки) */
export function pickHero(pics, slot, turn, favs) {
  const list = rotationFor(pics, slot, favs);
  if (!list.length) return null;
  return list[((Math.trunc(turn) % list.length) + list.length) % list.length];
}
