// Реплики героя: что он говорит в окошке. Здесь можно написать свои фразы, спрятать любые
// (и встроенные тоже), удалить свои и подарить фразу напарнику — его герой будет её говорить.
// Встроенных реплик у героя несколько сотен, поэтому они разложены по случаям жизни и
// показываются группами с фильтром. Всё это текст в зашифрованном профиле (см. core/profile.js):
// без секретного слова не прочитать.

import { LINE_CHARS, LINE_EVENTS, LINE_LIMIT, SENT_LINE_LIMIT } from '../core/profile.js';
import { T } from '../text.js';
import { clear, h, svg } from './dom.js';
import { ICONS } from './icons.js';

const spinner = () => h('span', { class: 'spinner', 'aria-hidden': 'true' });

/** Разделы сверху вниз: сначала самое личное. */
const SECTIONS = ['gift', 'mine', 'sent'];
/** Сколько строк показываем в разделе, пока не нажали «ещё». */
const PAGE = { gift: 6, mine: 8, sent: 6 };
/** Встроенные: сколько строк в группе случая жизни и сколько в отфильтрованном списке. */
const GROUP_PAGE = 4;
const FILTER_PAGE = 40;
const ARM_MS = 4000;

/**
 * @param on  обработчики (возвращают Promise<boolean>, о результате рассказывают сами):
 *            add(text, ev), send(text, ev), removeMine(id), removeSent(id), removeGift(id),
 *            toggle(id, muted), say(item), problem(text)
 */
export function linesSheet({ on }) {
  let model = { items: [], partner: '', canAdd: true, canSend: true, mine: 0, sent: 0 };
  const limit = { ...PAGE };   // раскрытые «показать ещё» разделы и группы
  let builtinFilter = null;    // какой случай жизни показывать из встроенных (null — все)
  let rendered = null;

  const body = h('div', { class: 'settings__body' });
  const title = h('h2', { class: 'settings__title', id: 'lines-title' }, T.linesTitle);
  const closeBtn = h('button', { class: 'icon-btn settings__close', type: 'button', 'aria-label': T.close, title: T.close }, svg(ICONS.cross));
  const card = h('div', { class: 'sheet__card settings__card' }, h('header', { class: 'settings__head' }, title, closeBtn), body);
  // ВАЖНО: класс-метку листа нельзя называть `lines` — так зовут список внутри (`.lines { display: grid }`),
  // а авторский `display` перебивает браузерное `dialog:not([open]) { display: none }`: панель не закрывалась бы.
  const dialog = h('dialog', { class: 'sheet settings sheet--lines', 'aria-labelledby': 'lines-title' }, card);

  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  closeBtn.addEventListener('click', () => dialog.close());

  // -------------------------------------------------- сочиняем фразу
  let ev = 'idle';
  const field = h('textarea', { class: 'lines__field', rows: '2', maxlength: String(LINE_CHARS), placeholder: T.linesPlaceholder, 'aria-label': T.linesPlaceholder });
  const chips = h('div', { class: 'chips lines__chips', role: 'group', 'aria-label': T.linesEvent },
    ...LINE_EVENTS.map((kind) => {
      const chip = h('button', {
        class: `chip${kind === ev ? ' is-on' : ''}`, type: 'button',
        'aria-pressed': String(kind === ev), title: T.lineEvents[kind],
      }, T.lineEvents[kind]);
      chip.addEventListener('click', () => {
        ev = kind;
        for (const other of chips.children) {
          other.classList.toggle('is-on', other === chip);
          other.setAttribute('aria-pressed', String(other === chip));
        }
      });
      return chip;
    }));
  const count = h('span', { class: 'lines__count' });
  const addBtn = h('button', { class: 'btn btn--sm', type: 'button' }, svg(ICONS.plus), T.linesAdd);
  const sendBtn = h('button', { class: 'btn btn--sm', type: 'button' }, svg(ICONS.heart), T.linesSend);

  /** Кнопка на время дела показывает колёсико. */
  async function run(button, label, fn) {
    if (button.disabled) return false;
    const before = [...button.childNodes];
    button.disabled = true;
    clear(button).append(spinner(), label);
    try {
      return await fn();
    } finally {
      button.disabled = false;
      clear(button).append(...before);
    }
  }

  async function submit(button, sending) {
    const phrase = field.value.trim();
    if (!phrase) {
      on.problem(T.linesEmptyText);
      field.focus();
      return;
    }
    if (sending && !model.canSend) {
      on.problem(T.linesSendLimit);
      return;
    }
    if (!sending && !model.canAdd) {
      on.problem(T.linesLimit(LINE_LIMIT));
      return;
    }
    const ok = await run(button, T.save, () => (sending ? on.send(phrase, ev) : on.add(phrase, ev)));
    if (ok) {
      field.value = '';
      updateCount();
    }
  }

  addBtn.addEventListener('click', () => submit(addBtn, false));
  sendBtn.addEventListener('click', () => submit(sendBtn, true));
  field.addEventListener('keydown', (e) => {
    // Enter — добавить себе, Shift+Enter — перенос строки
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit(addBtn, false);
    }
  });

  const list = h('div', { class: 'lines' });
  const composer = h('div', { class: 'lines__composer' },
    field,
    h('p', { class: 'eyebrow lines__chips-title' }, T.linesEvent),
    chips,
    h('div', { class: 'lines__foot' }, count, h('div', { class: 'lines__btns' }, addBtn, sendBtn)),
    h('p', { class: 'lines__hint' }, T.linesHint));
  const main = h('div', { class: 'settings__main' },
    h('p', { class: 'settings__lead' }, T.linesLead),
    composer,
    list,
    h('p', { class: 'settings__note' }, T.linesNote));

  function updateCount() {
    count.textContent = `${T.linesCount(model.mine, LINE_LIMIT)} · ${T.galBadgeSent(model.partner)}: ${model.sent}/${SENT_LINE_LIMIT}`;
  }

  // -------------------------------------------------- строки и разделы
  function sectionTitle(kind) {
    if (kind === 'gift') return T.linesGifts(model.partner);
    if (kind === 'mine') return T.linesMine;
    return T.linesSent(model.partner);
  }

  const evOf = (item) => item.ev ?? 'idle';

  function row(item) {
    const label = T.lineEvents[evOf(item)] ?? T.lineEvents.idle;
    // отправленные фразы живут в окошке напарника — у себя их можно только забрать
    const sayable = item.kind !== 'sent';
    const say = sayable
      ? h('button', { class: 'line__say', type: 'button', title: T.linesSay },
        h('span', { class: 'line__text' }, item.text), h('span', { class: 'line__ev' }, label))
      : h('div', { class: 'line__say is-static' },
        h('span', { class: 'line__text' }, item.text), h('span', { class: 'line__ev' }, label));
    if (sayable) say.addEventListener('click', () => on.say(item));

    const tools = h('div', { class: 'line__tools' });
    if (item.kind !== 'sent') {
      const mute = h('button', {
        class: 'icon-btn line__mute', type: 'button', 'aria-pressed': String(Boolean(item.muted)),
        title: item.muted ? T.galUnmute : T.galMute, 'aria-label': item.muted ? T.galUnmute : T.galMute,
      }, svg(item.muted ? ICONS.eyeOff : ICONS.eye));
      mute.addEventListener('click', () => on.toggle(item.id, !item.muted));
      tools.append(mute);
    }
    if (item.kind !== 'builtin') {
      const label2 = item.kind === 'sent' ? T.linesUnsend : item.kind === 'gift' ? T.linesGiftDelete : T.linesRemove;
      const del = h('button', { class: 'icon-btn line__del', type: 'button', title: label2, 'aria-label': label2 }, svg(ICONS.trash));
      let armed = 0;
      del.addEventListener('click', () => {
        // первый клик «взводит» корзинку, второй — удаляет (чтобы не стереть случайно)
        if (Date.now() > armed) {
          armed = Date.now() + ARM_MS;
          del.classList.add('is-armed');
          setTimeout(() => del.classList.remove('is-armed'), ARM_MS);
          return;
        }
        if (item.kind === 'sent') on.removeSent(item.id);
        else if (item.kind === 'gift') on.removeGift(item.id);
        else on.removeMine(item.id);
      });
      tools.append(del);
    }

    return h('div', { class: `line${item.muted ? ' is-muted' : ''}`, 'data-kind': item.kind }, say, tools);
  }

  /** Кнопка «показать ещё»: раскрывает список дальше нынешнего порога `cap`. */
  function moreButton(key, cap, hidden, wrap) {
    const more = h('button', { class: 'btn btn--ghost btn--sm lines__more', type: 'button' }, `${T.linesMore} (${hidden})`);
    more.addEventListener('click', () => {
      limit[key] = cap + (key.startsWith('builtin') ? GROUP_PAGE * 4 : PAGE[key] * 2);
      render();
    });
    wrap.append(more);
  }

  function section(kind, items) {
    const cap = limit[kind] ?? PAGE[kind];
    const wrap = h('section', { class: 'lines__section' },
      h('h3', { class: 'eyebrow lines__section-title' }, sectionTitle(kind),
        h('span', { class: 'lines__section-count' }, String(items.length))));
    const visible = items.slice(0, cap);
    for (const item of visible) wrap.append(row(item));
    if (!items.length) {
      wrap.append(h('p', { class: 'lines__empty' }, kind === 'mine' ? T.linesEmptyMine : T.linesEmptyGifts(model.partner)));
    }
    if (items.length > visible.length) moreButton(kind, cap, items.length - visible.length, wrap);
    return wrap;
  }

  /** Встроенные реплики: фильтр по случаю жизни и группы, чтобы сотни фраз не слипались в одну кучу. */
  function builtinSection(items) {
    const wrap = h('section', { class: 'lines__section' },
      h('h3', { class: 'eyebrow lines__section-title' }, T.linesBuiltins,
        h('span', { class: 'lines__section-count' }, String(items.length))));

    const filter = h('div', { class: 'chips lines__filter', role: 'group', 'aria-label': T.linesFilter },
      ...[null, ...LINE_EVENTS].map((kind) => {
        const chip = h('button', {
          class: `chip${kind === builtinFilter ? ' is-on' : ''}`, type: 'button',
          'aria-pressed': String(kind === builtinFilter),
        }, kind ? T.lineEvents[kind] : T.linesFilterAll);
        chip.addEventListener('click', () => {
          builtinFilter = kind;
          for (const other of filter.children) {
            other.classList.toggle('is-on', other === chip);
            other.setAttribute('aria-pressed', String(other === chip));
          }
          render();
        });
        return chip;
      }));
    wrap.append(filter);

    const groups = builtinFilter ? [builtinFilter] : LINE_EVENTS;
    for (const kind of groups) {
      const group = items.filter((item) => evOf(item) === kind);
      if (!group.length) continue;
      if (!builtinFilter) {
        wrap.append(h('h4', { class: 'lines__group-title' }, T.lineEvents[kind],
          h('span', { class: 'lines__section-count' }, String(group.length))));
      }
      const key = builtinFilter ? 'builtin' : `builtin:${kind}`;
      const usual = builtinFilter ? FILTER_PAGE : GROUP_PAGE;
      const cap = limit[key] ?? usual;
      const visible = group.slice(0, cap);
      for (const item of visible) wrap.append(row(item));
      if (group.length > visible.length) moreButton(key, cap, group.length - visible.length, wrap);
      else if ((limit[key] ?? 0) > usual) {
        const less = h('button', { class: 'btn btn--ghost btn--sm lines__more', type: 'button' }, T.linesLess);
        less.addEventListener('click', () => { delete limit[key]; render(); });
        wrap.append(less);
      }
    }
    return wrap;
  }

  function render() {
    // подпись дешёвая: встроенных реплик сотни, перечисляем только личное и спрятанное
    const signature = JSON.stringify([
      model.items.length,
      model.items.filter((it) => it.kind !== 'builtin').map((it) => [it.id, it.kind]),
      model.items.filter((it) => it.muted).map((it) => it.id),
      limit, builtinFilter, model.partner, model.canAdd, model.canSend,
    ]);
    if (signature === rendered) return;
    rendered = signature;
    clear(list);
    for (const kind of SECTIONS) {
      const items = model.items.filter((it) => it.kind === kind);
      if (!items.length && kind === 'sent') continue;
      list.append(section(kind, items));
    }
    const builtins = model.items.filter((it) => it.kind === 'builtin');
    if (builtins.length) list.append(builtinSection(builtins));
    updateCount();
  }

  clear(body).append(main);

  return {
    dialog,

    /** Открыт ли лист сейчас (пока закрыт — модель можно не пересобирать). */
    isOpen: () => dialog.open,

    /** next: { items: [{ id, kind: 'gift'|'mine'|'sent'|'builtin', ev, text, muted }], partner, canAdd, canSend, mine, sent } */
    update(next) {
      model = { ...model, ...next };
      if (dialog.open) render();
    },

    open() {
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
