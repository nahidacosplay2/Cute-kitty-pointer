// Галерея картинок окошка реплик: свои, встроенные, подарки от напарника и отправленные ему.
// Здесь картинку можно показать прямо сейчас, убрать из разговора (не удаляя), удалить
// или отправить новую напарнику. Сами картинки зашифрованы в альбоме (см. core/media.js):
// без секретного слова не посмотреть даже кусочки.

import { PIC_LIMIT } from '../core/profile.js';
import { T } from '../text.js';
import { createFocusTool } from './focustool.js';
import { clear, h, svg } from './dom.js';
import { ICONS } from './icons.js';
import { ImageError, compress, drawFitted, readImage } from './imaging.js';

const PIC_MAX = [1000, 1200];   // подарок уменьшается до таких размеров
const ARM_MS = 4000;            // сколько корзинка ждёт второго клика («точно удалить?»)

const spinner = () => h('span', { class: 'spinner', 'aria-hidden': 'true' });

/**
 * @param on        обработчики (каждый возвращает Promise<boolean>; о результате рассказывает сам):
 *                  pin(id), toggle(id, muted), removeMine(id), removeSent(id),
 *                  send(image, meta) → bool, problem(text)
 * @param picBytes  предел размера одной картинки в байтах
 */
export function gallerySheet({ on, picBytes }) {
  let model = { items: [], pinned: null, canSend: true, canAdd: true, partner: '', mode: 'demo' };
  let subview = null;

  const body = h('div', { class: 'settings__body' });
  const title = h('h2', { class: 'settings__title', id: 'gallery-title' }, T.galTitle);
  const closeBtn = h('button', { class: 'icon-btn settings__close', type: 'button', 'aria-label': T.close, title: T.close }, svg(ICONS.cross));
  const addBtn = h('button', { class: 'btn btn--sm', type: 'button' }, svg(ICONS.plus), T.galAddMine);
  const sendBtn = h('button', { class: 'btn btn--sm', type: 'button' }, svg(ICONS.image), T.galSend);
  const actions = h('div', { class: 'gal__head-actions' }, addBtn, sendBtn, closeBtn);
  const head = h('header', { class: 'settings__head' }, title, actions);
  const card = h('div', { class: 'sheet__card settings__card' }, head, body);
  const dialog = h('dialog', { class: 'sheet settings gallery', 'aria-labelledby': 'gallery-title' }, card);

  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  closeBtn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { leaveSubview(); disarm(); });

  const grid = h('div', { class: 'gal' });
  const note = h('p', { class: 'settings__note' });
  const lead = h('p', { class: 'settings__lead' });
  // появляется, только если котик удалял встроенные картинки: всё можно вернуть разом
  const restore = h('button', { class: 'btn btn--ghost btn--sm gal__restore', type: 'button', hidden: true }, T.galRestore);
  restore.addEventListener('click', () => on.restoreBuiltins());
  const main = h('div', { class: 'settings__main' }, lead, restore, grid, note);

  // -------------------------------------------------- выбор картинки: себе или напарнику
  /** Кнопка + скрытый input[type=file]: читает картинку и передаёт её дальше. */
  function picker(button, { blocked, onPicked }) {
    const input = h('input', { class: 'sr-only', type: 'file', accept: 'image/*', tabindex: '-1', 'aria-hidden': 'true' });
    button.addEventListener('click', () => {
      const why = blocked();
      if (why) {
        on.problem(why);
        return;
      }
      input.click();
    });
    input.addEventListener('change', async () => {
      const chosen = input.files?.[0];
      input.value = '';
      if (!chosen) return;
      const before = [...button.childNodes];
      button.disabled = true;
      clear(button).append(spinner(), T.imgLoading);
      let picture = null;
      try {
        picture = await readImage(chosen);
      } catch (err) {
        on.problem(err instanceof ImageError && err.code === 'huge' ? T.imgHuge : T.imgBad);
      } finally {
        button.disabled = false;
        clear(button).append(...before);
      }
      if (picture) onPicked(picture);
    });
    return input;
  }

  const fileMine = picker(addBtn, {
    blocked: () => (model.canAdd ? null : T.galPicsLimit(PIC_LIMIT)),
    onPicked: (picture) => showFocus(picture, 'add'),
  });
  const fileSend = picker(sendBtn, {
    blocked: () => (model.canSend ? null : T.galLimit),
    onPicked: (picture) => showFocus(picture, 'send'),
  });
  // оба input живут внутри главного вида — тогда возврат из «где главное» ничего не теряет
  main.append(fileMine, fileSend);

  /** Инструмент «где главное» + время суток; mode: 'add' (себе) или 'send' (подарок напарнику). */
  function showFocus(picture, mode) {
    const tool = createFocusTool({
      picture,
      size: Math.max(180, Math.min(300, (card.clientWidth || 340) - 48)),
      onBack: leaveSubview,
      onDone: async (when, focus) => {
        try {
          const { blob, width, height } = await compress(drawFitted(picture, PIC_MAX[0], PIC_MAX[1]), picBytes);
          const meta = { w: width, h: height, when, focus };
          return mode === 'add' ? await on.addMine(blob, meta) : await on.send(blob, meta);
        } catch (err) {
          on.problem(err instanceof ImageError && err.code === 'huge' ? T.imgHuge : T.imgBad);
          return false;
        }
      },
    });
    enterSubview(mode === 'add' ? T.galAddMineTitle : T.galSendTitle(model.partner), tool.el, tool.destroy);
  }

  function enterSubview(heading, content, destroy) {
    subview?.destroy();
    subview = { destroy };
    title.textContent = heading;
    actions.hidden = true;
    clear(body).append(content);
    body.scrollTop = 0;
  }

  function leaveSubview() {
    subview?.destroy();
    subview = null;
    title.textContent = T.galTitle;
    actions.hidden = false;
    if (body.firstElementChild !== main) {
      clear(body).append(main);
    }
  }

  // ------------------------------------------------------------ сетка картинок
  /**
   * Карточки обновляются поштучно, а не пересоздаются целиком. Иначе на каждый клик
   * сетка мигает (картинки появляются заново), прокрутка прыгает, а «взведённая»
   * корзинка сбрасывается любой фоновой синхронизацией.
   */
  const cards = new Map();      // id → { el, item, img, pin, star, badge, tools, fav, mute, del }
  const busy = new Set();       // id: действие сохраняется — кнопки этой карточки пока заняты
  const optimistic = new Map(); // id → { fav?, muted? }: уже показали, но ещё не сохранили
  const pending = new Set();    // id: картинку убрали с экрана и ждут ответа хранилища
  let armed = null;             // { id, until } — корзинка «взведена», ждёт второго клика
  let armTimer = 0;
  let shown = null;

  function render() {
    const signature = JSON.stringify([
      model.items.map((it) => [it.id, it.kind, it.muted, Boolean(it.fav)]),
      model.pinned, model.canSend, model.canAdd, model.canDrop, model.dropped,
      [...busy].sort(), [...optimistic.keys()].sort(), armed?.id ?? null,
    ]);
    if (signature === shown) return;
    shown = signature;
    restore.hidden = !model.dropped;

    const alive = new Set(model.items.map((it) => it.id));
    for (const id of [...pending]) if (!alive.has(id)) pending.delete(id); // хранилище подтвердило
    for (const [id, entry] of [...cards]) {
      if (!alive.has(id) || pending.has(id)) { entry.el.remove(); cards.delete(id); }
    }
    if (armed && !cards.has(armed.id)) disarm();

    const want = [];
    for (const item of model.items) {
      if (pending.has(item.id)) continue;
      let entry = cards.get(item.id);
      if (!entry) {
        entry = makeCard(item);
        cards.set(item.id, entry);
      }
      syncCard(entry, item);
      want.push(entry.el);
    }
    for (const el of [...grid.children]) if (!want.includes(el)) el.remove();
    want.forEach((el, i) => { if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] ?? null); });
    grid.hidden = want.length === 0;
    note.textContent = model.items.length ? (model.partner ? T.galNote(model.partner) : '') : T.galEmpty;
    lead.textContent = model.partner ? T.galLead(model.partner) : '';
  }

  function disarm() {
    if (armTimer) clearTimeout(armTimer);
    armTimer = 0;
    armed = null;
  }

  /**
   * Первый клик по корзинке — «точно удалить?». Состояние живёт здесь, а не в кнопке,
   * поэтому обновление из-за напарника или поллинга его не сбрасывает.
   */
  function arm(id) {
    disarm();
    armed = { id, until: Date.now() + ARM_MS };
    armTimer = setTimeout(() => { disarm(); shown = null; render(); }, ARM_MS);
  }

  /** Показываем изменение сразу, потом сохраняем; если хранилище отказало — возвращаем как было. */
  async function flip(id, key, next, action) {
    if (busy.has(id)) return;
    const item = model.items.find((it) => it.id === id);
    if (!item) return;
    const prev = item[key];
    item[key] = next;
    optimistic.set(id, { ...(optimistic.get(id) ?? {}), [key]: next });
    busy.add(id);
    shown = null;
    render();
    let ok = true;
    try {
      ok = await action(id, next);
    } catch {
      ok = false; // обработчик сам расскажет, что случилось; на экране возвращаем как было
    } finally {
      busy.delete(id);
      optimistic.delete(id);
    }
    if (ok === false) {
      const live = model.items.find((it) => it.id === id);
      if (live) live[key] = prev;
    }
    shown = null;
    render();
  }

  /** Убирает картинку с экрана сразу, не дожидаясь ответа; при отказе она возвращается. */
  async function remove(item) {
    if (busy.has(item.id)) return;
    const act = item.kind === 'sent' ? on.removeSent
      : item.kind === 'gift' ? on.removeGift
        : item.kind === 'builtin' ? on.dropBuiltin
          : on.removeMine;
    busy.add(item.id);
    pending.add(item.id);
    disarm();
    shown = null;
    render();
    let ok = true;
    try {
      ok = await act(item.id);
    } catch {
      ok = false; // не вышло — картинка вернётся на место
    } finally {
      busy.delete(item.id);
    }
    if (ok === false) pending.delete(item.id);
    shown = null;
    render();
  }

  /** Картинка грузится один раз на карточку и больше не пересоздаётся. */
  function loadInto(entry) {
    entry.loading = true;
    Promise.resolve()
      .then(() => entry.item.load())
      .then((url) => {
        entry.loading = false;
        entry.img.src = url;
        entry.img.classList.remove('is-broken');
      }, () => {
        entry.loading = false;
        entry.img.classList.add('is-broken');
      });
  }

  function makeCard(item) {
    const img = h('img', { alt: '', draggable: 'false', decoding: 'async' });
    // отправленные картинки в моём окошке не живут — их только разглядывать и забирать
    const pinnable = item.kind !== 'sent';
    const entry = { item, img, star: null, muteIcon: null, loading: false };

    entry.pin = pinnable
      ? h('button', { class: 'gal__thumb', type: 'button', title: T.galPin, 'aria-label': T.galPin }, img)
      : h('span', { class: 'gal__thumb' }, img);
    if (pinnable) {
      entry.pin.addEventListener('click', () => {
        if (busy.has(entry.item.id)) return;
        on.pin(entry.item.id);
      });
    }

    entry.badge = h('span', { class: `gal__badge gal__badge--${item.kind}` });
    entry.tools = h('div', { class: 'gal__tools' });

    if (item.kind !== 'sent') {
      // сердечко: избранная картинка выпадает в окошке чаще
      entry.fav = h('button', { class: 'icon-btn gal__fav', type: 'button' }, svg(ICONS.heart));
      entry.fav.addEventListener('click', () => flip(entry.item.id, 'fav', !entry.item.fav, on.fav));
      // глазик: убрать из разговора, не удаляя
      entry.mute = h('button', { class: 'icon-btn gal__mute', type: 'button' });
      entry.mute.addEventListener('click', () => flip(entry.item.id, 'muted', !entry.item.muted, on.toggle));
      entry.tools.append(entry.fav, entry.mute);
    }

    entry.del = h('button', { class: 'icon-btn gal__del', type: 'button' }, svg(ICONS.trash));
    entry.del.addEventListener('click', () => {
      const it = entry.item;
      if (busy.has(it.id)) return;
      if (armed?.id === it.id && Date.now() <= armed.until) remove(it);
      else { arm(it.id); shown = null; render(); }
    });
    entry.tools.append(entry.del);

    entry.el = h('div', {
      class: 'gal__card', 'data-kind': item.kind, 'data-id': item.id,
    }, entry.pin, entry.badge, entry.tools);
    loadInto(entry);
    return entry;
  }

  /** Обновляет уже созданную карточку на месте — без пересоздания картинки. */
  function syncCard(entry, item) {
    entry.item = item;
    const isArmed = armed?.id === item.id;
    const isBusy = busy.has(item.id);
    if (entry.img.classList.contains('is-broken') && !entry.loading) loadInto(entry);

    entry.el.classList.toggle('is-muted', Boolean(item.muted));
    entry.el.classList.toggle('is-busy', isBusy);

    if (entry.pin.tagName === 'BUTTON') {
      const pinned = model.pinned === item.id;
      entry.pin.classList.toggle('is-pinned', pinned);
      if (pinned && !entry.star) {
        entry.star = svg(ICONS.star, 'gal__star');
        entry.pin.append(entry.star);
      } else if (!pinned && entry.star) {
        entry.star.remove();
        entry.star = null;
      }
    }

    // пока корзинка взведена, подпись объясняет второй клик
    entry.badge.textContent = isArmed ? T.galConfirmRemove : badgeText(item);
    entry.badge.classList.toggle('is-armed', isArmed);

    if (entry.fav) {
      const yes = Boolean(item.fav);
      entry.fav.classList.toggle('is-on', yes);
      entry.fav.setAttribute('aria-pressed', String(yes));
      const label = yes ? T.galUnfav : T.galFav;
      entry.fav.title = label;
      entry.fav.setAttribute('aria-label', label);
    }
    if (entry.mute) {
      const off = Boolean(item.muted);
      entry.mute.setAttribute('aria-pressed', String(off));
      const label = off ? T.galUnmute : T.galMute;
      entry.mute.title = label;
      entry.mute.setAttribute('aria-label', label);
      const icon = off ? ICONS.eyeOff : ICONS.eye;
      if (entry.muteIcon !== icon) {
        entry.muteIcon = icon;
        clear(entry.mute).append(svg(icon));
      }
    }
    // встроенную картинку можно удалить, только пока в окошке останется минимум пять
    const canDel = item.kind !== 'builtin' || model.canDrop;
    if (canDel && entry.del.parentNode !== entry.tools) entry.tools.append(entry.del);
    if (!canDel && entry.del.parentNode) entry.del.remove();
    if (canDel) {
      const label = isArmed ? T.galConfirmRemove
        : item.kind === 'sent' ? T.galUnsend
          : item.kind === 'gift' ? T.galGiftDelete
            : item.kind === 'builtin' ? T.galDropBuiltin
              : T.galRemove;
      entry.del.title = label;
      entry.del.setAttribute('aria-label', label);
      entry.del.classList.toggle('is-armed', isArmed);
    }
    for (const b of [entry.fav, entry.mute, entry.del]) if (b) b.disabled = isBusy;
  }

  function badgeText(item) {
    if (item.kind === 'mine') return T.galBadgeMine;
    if (item.kind === 'builtin') return T.galBadgeBuiltin;
    if (item.kind === 'gift') return T.galBadgeGift(model.partner);
    return T.galBadgeSent(model.partner);
  }

  clear(body).append(main);

  return {
    dialog,

    /** next: { items: [{ id, kind, pic?, when?, load(), muted }], pinned, canSend, partner, mode } */
    update(next) {
      model = { ...model, ...next };
      // пока действие сохраняется, чужое обновление не откатывает показанное на экране
      if (optimistic.size && Array.isArray(model.items)) {
        for (const item of model.items) {
          const patch = optimistic.get(item.id);
          if (patch) Object.assign(item, patch);
        }
      }
      if (dialog.open) render();
    },

    open() {
      leaveSubview();
      render();
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
      body.scrollTop = 0;
    },

    close() {
      if (dialog.open) dialog.close();
    },
  };
}

