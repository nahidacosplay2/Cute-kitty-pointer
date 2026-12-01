// Всплывающие сообщения вверху экрана.

import { h } from './dom.js';

/**
 * toast(container, { kind: 'plus' | 'minus' | 'ok' | 'bad' | 'info', icon: '⭐' | { img: url }, title, text, ms })
 */
export function toast(container, { kind = 'info', icon = '🐾', title, text = '', ms = 4600 }) {
  const iconEl = typeof icon === 'object' && icon?.img
    ? h('span', { class: 'toast__icon' }, h('img', { src: icon.img, alt: '' }))
    : h('span', { class: 'toast__icon', 'aria-hidden': 'true' }, icon);
  const el = h('div', { class: `toast toast--${kind}` },
    iconEl,
    h('div', { class: 'toast__body' }, title, text ? h('small', null, text) : null));

  // не копим больше трёх сообщений сразу
  while (container.children.length >= 3) container.firstElementChild.remove();
  container.append(el);

  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 320);
  };
  const timer = setTimeout(close, ms);
  el.addEventListener('click', () => { clearTimeout(timer); close(); });
  return close;
}
