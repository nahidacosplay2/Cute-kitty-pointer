// Крошечные помощники для сборки интерфейса без библиотек.

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * h('div', { class: 'card', onClick: fn }, 'текст', h('b', {}, 'жирный'))
 * Строки всегда вставляются как текст (никакого HTML), поэтому подписи пользователей безопасны.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') for (const [p, v] of Object.entries(value)) el.style.setProperty(p, v);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, value);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Превращает ДОВЕРЕННУЮ разметку SVG (только из icons.js) в элемент. */
export function svg(markup, className) {
  const doc = new DOMParser().parseFromString(`<svg xmlns="${SVG_NS}" ${markup.slice(4)}`, 'image/svg+xml');
  const el = document.importNode(doc.documentElement, true);
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('focusable', 'false');
  if (className) el.setAttribute('class', className);
  return el;
}

export const $ = (selector, root = document) => root.querySelector(selector);

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** Перезапускает CSS-анимацию, завязанную на класс. */
export function replay(el, className) {
  el.classList.remove(className);
  void el.offsetWidth; // заставляем браузер «заметить» снятие класса
  el.classList.add(className);
}

export const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
