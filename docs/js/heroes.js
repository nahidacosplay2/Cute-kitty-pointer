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

/** @param turn — номер «смены»: растёт со временем (и когда котик сам листает картинки) */
export function pickHero(pics, slot, turn) {
  const fit = candidatesFor(pics, slot);
  if (!fit.length) return null;
  return fit[((Math.trunc(turn) % fit.length) + fit.length) % fit.length];
}
