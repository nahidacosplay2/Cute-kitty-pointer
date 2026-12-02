// Окно настроек: имя, аватарка, картинки для диалога, секретное слово, приложение.
// Здесь только разметка и ввод; что делать с выбором котика, решает app.js (обработчики `on`).

import { apkUrl, insideApp } from '../config.js';
import { normalizePassword } from '../core/crypto.js';
import { NAME_LIMIT, PIC_LIMIT, SLOTS } from '../core/profile.js';
import { T } from '../text.js';
import { aimPosition } from './aim.js';
import { createCropper } from './cropper.js';
import { clear, h, svg } from './dom.js';
import { ICONS } from './icons.js';
import { ImageError, compress, drawFitted, readImage } from './imaging.js';
import { avatar, refreshFaces } from './views.js';

const AVATAR_PX = 256;          // аватарка сохраняется квадратом такого размера
const AVATAR_BYTES = 44_000;    // …и помещается в один кусочек хранилища
const PIC_MAX = [1000, 1200];   // картинка для диалога уменьшается до таких размеров
const ARM_MS = 4000;            // сколько корзинка ждёт второго клика («точно удалить?»)

const spinner = () => h('span', { class: 'spinner', 'aria-hidden': 'true' });

/**
 * @param me   чьи это настройки
 * @param on   обработчики. Каждый возвращает Promise<boolean> (получилось или нет) и сам рассказывает
 *             котику, что произошло (всплывашкой):
 *               name(text), avatar(blob, { w, h }), avatarReset(),
 *               picAdd(blob, { w, h, when, focus }), picRemove(id), picWhen(id, when), builtins(flag),
 *               password({ current, next }) → 'ok' | 'wrong' | 'fail',
 *               problem(text) — показать сообщение об ошибке
 * @param picBytes     сколько байт может занимать одна картинка для диалога
 * @param minPassword  наименьшая длина нового секретного слова
 */
export function settingsSheet({ me, on, picBytes, minPassword = 6 }) {
  let model = { name: '', nick: me, hasAvatar: false, pics: [], builtins: true, canAddPic: true, mode: 'demo' };
  let subview = null; // { destroy() } — открытый инструмент (обрезка аватарки или выбор главного места)

  const body = h('div', { class: 'settings__body' });
  const title = h('h2', { class: 'settings__title', id: 'settings-title' }, T.settings);
  const closeBtn = h('button', { class: 'icon-btn settings__close', type: 'button', 'aria-label': T.close, title: T.close }, svg(ICONS.cross));
  const card = h('div', { class: 'sheet__card settings__card' }, h('header', { class: 'settings__head' }, title, closeBtn), body);
  const dialog = h('dialog', { class: 'sheet settings', 'aria-labelledby': 'settings-title' }, card);

  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  closeBtn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => leaveSubview());

  /** Блокирует кнопку и крутит колёсико, пока идёт действие. */
  async function busy(button, label, action) {
    const before = [...button.childNodes];
    button.disabled = true;
    clear(button).append(spinner(), label);
    try {
      return await action();
    } finally {
      button.disabled = false;
      clear(button).append(...before);
    }
  }

  const section = (icon, heading, lead, ...content) => h('section', { class: 'settings__section' },
    h('h3', null, svg(icon), heading),
    lead ? h('p', { class: 'settings__lead' }, lead) : null,
    ...content);

  // ------------------------------------------------------------ имя
  const nameInput = h('input', {
    class: 'input', type: 'text', id: 'set-name', maxlength: String(NAME_LIMIT * 2), autocomplete: 'off', enterkeyhint: 'done',
  });
  const nameSave = h('button', { class: 'btn btn--sm', type: 'submit' }, T.save);
  const nameLead = h('span');
  const nameForm = h('form', { class: 'settings__row', novalidate: true }, h('label', { class: 'sr-only', for: 'set-name' }, T.setNameTitle), nameInput, nameSave);
  nameForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (nameSave.disabled) return;
    await busy(nameSave, T.save, () => on.name(nameInput.value));
  });

  // ------------------------------------------------------------ аватарка
  const avatarFile = h('input', { class: 'sr-only', type: 'file', accept: 'image/*', tabindex: '-1', 'aria-hidden': 'true' });
  const avatarPick = h('button', { class: 'btn btn--sm', type: 'button' }, svg(ICONS.image), T.setAvatarPick);
  const avatarReset = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, T.setAvatarReset);
  avatarPick.addEventListener('click', () => avatarFile.click());
  avatarFile.addEventListener('change', () => pickFile(avatarFile, avatarPick, showCrop));
  avatarReset.addEventListener('click', () => busy(avatarReset, T.setAvatarReset, () => on.avatarReset()));

  // ------------------------------------------------------------ картинки для диалога
  const picFile = h('input', { class: 'sr-only', type: 'file', accept: 'image/*', tabindex: '-1', 'aria-hidden': 'true' });
  const picAdd = h('button', { class: 'btn btn--sm', type: 'button' }, svg(ICONS.plus), T.setPicsAdd);
  const picGrid = h('div', { class: 'pics' });
  const picNote = h('p', { class: 'settings__note' });
  const builtins = h('input', { type: 'checkbox' });
  picAdd.addEventListener('click', () => {
    if (!model.canAddPic) on.problem(T.setPicsLimit(PIC_LIMIT));
    else picFile.click();
  });
  picFile.addEventListener('change', () => pickFile(picFile, picAdd, showFocus));
  builtins.addEventListener('change', async () => {
    builtins.disabled = true;
    const ok = await on.builtins(builtins.checked);
    builtins.disabled = false;
    if (!ok) builtins.checked = model.builtins;
  });

  /** Читает выбранный файл и открывает нужный инструмент. */
  async function pickFile(input, button, open) {
    const file = input.files?.[0];
    input.value = ''; // чтобы тот же файл можно было выбрать ещё раз
    if (!file) return;
    try {
      const picture = await busy(button, T.imgLoading, () => readImage(file));
      open(picture);
    } catch (err) {
      on.problem(err instanceof ImageError && err.code === 'huge' ? T.imgHuge : T.imgBad);
    }
  }

  let picsShown = null;
  function renderPics() {
    // перерисовываем только когда список и правда изменился: иначе картинки мигали бы при каждой
    // сверке с хранилищем, а «взведённая» корзинка забывала бы про первый клик
    const signature = JSON.stringify(model.pics.map((pic) => [pic.id, pic.when ?? 'any']));
    if (signature === picsShown) return;
    picsShown = signature;
    clear(picGrid);
    for (const pic of model.pics) {
      const img = h('img', { alt: '', draggable: 'false', decoding: 'async' });
      pic.load().then((url) => { img.src = url; }, () => img.classList.add('is-broken'));
      const when = h('select', { class: 'pic__when', 'aria-label': T.focusWhen },
        ...SLOTS.map((slot) => h('option', { value: slot, selected: (pic.when ?? 'any') === slot }, T.slots[slot])));
      when.addEventListener('change', async () => {
        when.disabled = true;
        const ok = await on.picWhen(pic.id, when.value);
        when.disabled = false;
        if (!ok) when.value = pic.when ?? 'any';
      });
      const del = h('button', { class: 'pic__del', type: 'button', 'aria-label': T.setPicsRemove, title: T.setPicsRemove }, svg(ICONS.trash));
      let armed = 0;
      del.addEventListener('click', async () => {
        // первый клик — «точно?», второй (пока корзинка «взведена») — удаляем
        if (Date.now() > armed) {
          armed = Date.now() + ARM_MS;
          del.classList.add('is-armed');
          setTimeout(() => del.classList.remove('is-armed'), ARM_MS);
          return;
        }
        del.disabled = true;
        await on.picRemove(pic.id);
        del.disabled = false;
      });
      picGrid.append(h('div', { class: 'pic' }, img, del, when));
    }
    picNote.textContent = model.pics.length ? T.setPicsCount(model.pics.length, PIC_LIMIT) : T.setPicsEmpty;
  }

  // ------------------------------------------------------------ секретное слово
  const passInput = (id, placeholder, autocomplete) => h('input', {
    class: 'input', type: 'password', id, placeholder, autocomplete, autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false',
  });
  const passCurrent = passInput('set-pass-current', T.setPassCurrent, 'current-password');
  const passNext = passInput('set-pass-next', T.setPassNew, 'new-password');
  const passRepeat = passInput('set-pass-repeat', T.setPassRepeat, 'new-password');
  const passError = h('p', { class: 'settings__error', role: 'alert' });
  const passButton = h('button', { class: 'btn btn--sm', type: 'submit' }, svg(ICONS.key), T.setPassButton);
  const passForm = h('form', { class: 'settings__stack', novalidate: true, autocomplete: 'on' },
    h('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: me, readonly: true, tabindex: '-1', 'aria-hidden': 'true' }),
    passCurrent, passNext, passRepeat,
    h('p', { class: 'settings__note' }, T.setPassHint(minPassword)),
    passError, passButton);
  const passDemo = h('p', { class: 'settings__note' }, T.setPassDemo);
  passForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (passButton.disabled) return;
    const fail = (text, field) => {
      passError.textContent = text;
      field?.focus();
    };
    const next = normalizePassword(passNext.value);
    if (!passCurrent.value.trim()) return fail(T.setPassWrong, passCurrent);
    if (Array.from(next).length < minPassword) return fail(T.setPassShort(minPassword), passNext);
    if (next !== normalizePassword(passRepeat.value)) return fail(T.setPassMismatch, passRepeat);
    if (next === normalizePassword(passCurrent.value)) return fail(T.setPassSame, passNext);
    passError.textContent = '';
    const result = await busy(passButton, T.setPassBusy, () => on.password({ current: passCurrent.value, next: passNext.value }));
    if (result === 'wrong') return fail(T.setPassWrong, passCurrent);
    if (result === 'ok') passForm.reset();
    return undefined;
  });

  // ------------------------------------------------------------ главный вид
  const demoNote = h('p', { class: 'settings__banner' }, T.setDemoNote);
  const main = h('div', { class: 'settings__main' },
    demoNote,
    section(ICONS.paw, T.setNameTitle, nameLead, nameForm),
    section(ICONS.heart, T.setAvatarTitle, T.setAvatarLead,
      h('div', { class: 'settings__avatar' }, avatar(me, { size: 'avatar--lg' }), h('div', { class: 'settings__stack' }, avatarPick, avatarReset)),
      avatarFile),
    section(ICONS.image, T.setPicsTitle, T.setPicsLead,
      picGrid, picNote,
      h('div', { class: 'settings__row' }, picAdd),
      h('label', { class: 'check' }, builtins, h('span', { class: 'check__box' }, svg(ICONS.check)), T.setPicsBuiltins),
      picFile),
    section(ICONS.key, T.setPassTitle, T.setPassLead, passForm, passDemo),
    insideApp() ? null : section(ICONS.download, T.setAppTitle, T.setAppLead,
      h('div', { class: 'settings__row' },
        h('a', { class: 'btn btn--sm', href: apkUrl(), target: '_blank', rel: 'noopener noreferrer' }, svg(ICONS.download), T.setAppButton)),
      h('p', { class: 'settings__note' }, T.setAppHint)));

  function paint() {
    demoNote.hidden = model.mode !== 'demo';
    nameLead.textContent = T.setNameLead(model.nick);
    nameInput.placeholder = T.setNamePlaceholder(model.nick);
    if (document.activeElement !== nameInput) nameInput.value = model.name;
    avatarReset.hidden = !model.hasAvatar;
    builtins.checked = model.builtins;
    passForm.hidden = model.mode !== 'shared';
    passDemo.hidden = model.mode === 'shared';
    renderPics();
  }

  // ------------------------------------------------------------ инструменты (вместо главного вида)
  function leaveSubview() {
    subview?.destroy();
    subview = null;
    title.textContent = T.settings;
    if (!main.isConnected) {
      refreshFaces(main); // пока главный вид был убран со странички, аватарка могла смениться
      clear(body).append(main);
    }
  }

  function enterSubview(heading, content, destroy) {
    subview?.destroy();
    subview = { destroy };
    title.textContent = heading;
    clear(body).append(content);
    body.scrollTop = 0;
  }

  const toolSize = () => Math.max(180, Math.min(300, (card.clientWidth || 340) - 48));

  /** Обрезка аватарки. */
  function showCrop(picture) {
    const cropper = createCropper({ picture, view: toolSize() });
    const back = h('button', { class: 'btn btn--ghost', type: 'button' }, T.back);
    const done = h('button', { class: 'btn', type: 'button' }, svg(ICONS.check), T.cropDone);
    back.addEventListener('click', leaveSubview);
    done.addEventListener('click', async () => {
      const ok = await busy(done, T.imgBusy, async () => {
        try {
          const { blob, width, height } = await compress(cropper.result(AVATAR_PX), AVATAR_BYTES);
          return await on.avatar(blob, { w: width, h: height });
        } catch {
          on.problem(T.imgBad);
          return false;
        }
      });
      if (ok) leaveSubview();
    });
    enterSubview(T.cropTitle,
      h('div', { class: 'settings__tool' }, h('p', { class: 'settings__lead' }, T.cropLead), cropper.el, h('div', { class: 'sheet__actions' }, back, done)),
      () => {
        cropper.destroy();
        picture.close();
      });
  }

  /** Новая картинка для диалога: отмечаем главное место и выбираем время суток. */
  function showFocus(picture) {
    let focus = [50, 35];
    let when = 'any';
    const size = toolSize();
    const k = Math.min(size / picture.width, size / picture.height);
    const shown = { w: Math.round(picture.width * k), h: Math.round(picture.height * k) };
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);

    const stageCanvas = h('canvas', { width: String(Math.round(shown.w * dpr)), height: String(Math.round(shown.h * dpr)) });
    stageCanvas.getContext('2d').drawImage(picture.source, 0, 0, stageCanvas.width, stageCanvas.height);
    const marker = h('span', { class: 'focus__marker', 'aria-hidden': 'true' });
    const stage = h('div', { class: 'focus__stage', style: { width: `${shown.w}px`, height: `${shown.h}px` } }, stageCanvas, marker);

    const frame = { w: 168, h: 126 };
    const preview = h('canvas', { class: 'focus__preview', width: String(Math.round(frame.w * dpr)), height: String(Math.round(frame.h * dpr)) });
    const repaint = () => {
      marker.style.left = `${focus[0]}%`;
      marker.style.top = `${focus[1]}%`;
      const image = { w: picture.width, h: picture.height };
      const scale = Math.max(frame.w / image.w, frame.h / image.h);
      const at = aimPosition(frame, image, focus, 0.42);
      const ctx = preview.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, frame.w, frame.h);
      ctx.drawImage(picture.source, at.x, at.y, image.w * scale, image.h * scale);
    };
    const aim = (e) => {
      const box = stage.getBoundingClientRect();
      focus = [
        Math.round(Math.min(100, Math.max(0, ((e.clientX - box.left) / box.width) * 100))),
        Math.round(Math.min(100, Math.max(0, ((e.clientY - box.top) / box.height) * 100))),
      ];
      repaint();
    };
    let dragging = false;
    stage.addEventListener('pointerdown', (e) => {
      dragging = true;
      stage.setPointerCapture?.(e.pointerId);
      aim(e);
    });
    stage.addEventListener('pointermove', (e) => { if (dragging) aim(e); });
    stage.addEventListener('pointerup', () => { dragging = false; });
    stage.addEventListener('pointercancel', () => { dragging = false; });

    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': T.focusWhen },
      ...SLOTS.map((slot) => {
        const chip = h('button', { class: `chip${slot === when ? ' is-on' : ''}`, type: 'button', 'aria-pressed': String(slot === when) }, T.slots[slot]);
        chip.addEventListener('click', () => {
          when = slot;
          for (const other of chips.children) {
            other.classList.toggle('is-on', other === chip);
            other.setAttribute('aria-pressed', String(other === chip));
          }
        });
        return chip;
      }));

    const back = h('button', { class: 'btn btn--ghost', type: 'button' }, T.back);
    const done = h('button', { class: 'btn', type: 'button' }, svg(ICONS.plus), T.focusDone);
    back.addEventListener('click', leaveSubview);
    done.addEventListener('click', async () => {
      const ok = await busy(done, T.imgBusy, async () => {
        try {
          const { blob, width, height } = await compress(drawFitted(picture, PIC_MAX[0], PIC_MAX[1]), picBytes);
          return await on.picAdd(blob, { w: width, h: height, when, focus });
        } catch (err) {
          on.problem(err instanceof ImageError && err.code === 'huge' ? T.imgHuge : T.imgBad);
          return false;
        }
      });
      if (ok) leaveSubview();
    });

    repaint();
    enterSubview(T.focusTitle,
      h('div', { class: 'settings__tool' },
        h('p', { class: 'settings__lead' }, T.focusLead),
        stage,
        h('div', { class: 'focus__row' },
          h('div', null, h('p', { class: 'eyebrow' }, T.focusPreview), preview),
          h('div', null, h('p', { class: 'eyebrow' }, T.focusWhen), chips)),
        h('div', { class: 'sheet__actions' }, back, done)),
      () => picture.close());
  }

  clear(body).append(main);

  return {
    dialog,

    /**
     * next: { name, nick, hasAvatar, pics: [{ id, when, load() → Promise<адрес картинки> }], builtins, canAddPic, mode }
     * Пока окно закрыто, ничего не перерисовываем (и картинки зря не скачиваем).
     */
    update(next) {
      model = { ...model, ...next };
      if (dialog.open) paint();
    },

    open() {
      leaveSubview();
      passError.textContent = '';
      paint();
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
