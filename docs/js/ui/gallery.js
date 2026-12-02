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
  dialog.addEventListener('close', () => leaveSubview());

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
  let shown = null;
  function render() {
    const signature = JSON.stringify([
      model.items.map((it) => [it.id, it.kind, it.muted, Boolean(it.fav)]),
      model.pinned, model.canSend, model.canAdd, model.canDrop, model.dropped,
    ]);
    if (signature === shown) return;
    shown = signature;
    restore.hidden = !model.dropped;
    clear(grid);
    for (const item of model.items) grid.append(itemCard(item));
    grid.hidden = model.items.length === 0;
    note.textContent = model.items.length
      ? (model.partner ? T.galNote(model.partner) : '')
      : T.galEmpty;
    lead.textContent = model.partner ? T.galLead(model.partner) : '';
  }

  function itemCard(item) {
    const img = h('img', { alt: '', draggable: 'false', decoding: 'async' });
    item.load().then((url) => { img.src = url; }, () => img.classList.add('is-broken'));

    // отправленные картинки в моём окошке не живут — их только разглядывать и забирать
    const pinnable = item.kind !== 'sent';
    const pin = pinnable
      ? h('button', {
        class: `gal__thumb${model.pinned === item.id ? ' is-pinned' : ''}`, type: 'button',
        title: T.galPin, 'aria-label': T.galPin,
      }, img, model.pinned === item.id ? svg(ICONS.star, 'gal__star') : null)
      : h('span', { class: 'gal__thumb' }, img);
    if (pinnable) pin.addEventListener('click', () => on.pin(item.id));

    const badge = h('span', { class: `gal__badge gal__badge--${item.kind}` }, badgeText(item));

    const tools = h('div', { class: 'gal__tools' });
    if (item.kind !== 'sent') {
      // сердечко: картинка из избранного крутится в окошке чаще (звёздочка уже значит «сейчас в окошке»)
      const fav = h('button', {
        class: `icon-btn gal__fav${item.fav ? ' is-on' : ''}`, type: 'button',
        'aria-pressed': String(Boolean(item.fav)),
        title: item.fav ? T.galUnfav : T.galFav, 'aria-label': item.fav ? T.galUnfav : T.galFav,
      }, svg(ICONS.heart));
      fav.addEventListener('click', () => on.fav(item.id, !item.fav));
      tools.append(fav);
      const mute = h('button', {
        class: 'icon-btn gal__mute', type: 'button',
        'aria-pressed': String(Boolean(item.muted)),
        title: item.muted ? T.galUnmute : T.galMute, 'aria-label': item.muted ? T.galUnmute : T.galMute,
      }, svg(item.muted ? ICONS.eyeOff : ICONS.eye));
      mute.addEventListener('click', () => on.toggle(item.id, !item.muted));
      tools.append(mute);
    }
    // удалить можно всё; встроенные — только если в окошке останется достаточно картинок
    if (item.kind !== 'builtin' || model.canDrop) {
      const label = item.kind === 'sent' ? T.galUnsend
        : item.kind === 'gift' ? T.galGiftDelete
        : item.kind === 'builtin' ? T.galDropBuiltin
        : T.galRemove;
      const del = h('button', { class: 'icon-btn gal__del', type: 'button', title: label, 'aria-label': label }, svg(ICONS.trash));
      let armed = 0;
      del.addEventListener('click', () => {
        // первый клик — «точно?», второй (пока корзинка «взведена») — удаляем
        if (Date.now() > armed) {
          armed = Date.now() + ARM_MS;
          del.classList.add('is-armed');
          setTimeout(() => del.classList.remove('is-armed'), ARM_MS);
          return;
        }
        if (item.kind === 'sent') on.removeSent(item.id);
        else if (item.kind === 'gift') on.removeGift(item.id);
        else if (item.kind === 'builtin') on.dropBuiltin(item.id);
        else on.removeMine(item.id);
      });
      tools.append(del);
    }

    return h('div', { class: `gal__card${item.muted ? ' is-muted' : ''}`, 'data-kind': item.kind }, pin, badge, tools);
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

