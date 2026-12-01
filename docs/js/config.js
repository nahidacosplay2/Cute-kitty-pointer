// Общие настройки сайта.

const isLocalhost = () => ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname);

/** Подмена настроек для тестов. Работает ТОЛЬКО при локальном запуске — на настоящем сайте игнорируется. */
const devSetting = (name) => {
  if (!isLocalhost()) return null;
  try { return localStorage.getItem(`gkp.dev.${name}`); } catch { return null; }
};
const devNumber = (name, fallback) => {
  const n = Number(devSetting(name));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const CONFIG = {
  // Репозиторий, в Issues которого лежат очки. На *.github.io определяется сам (см. detectRepo),
  // это значение — запасное: для своего домена и локального запуска.
  repo: 'nahidacosplay2/Cute-kitty-pointer',

  // Пауза между действиями одного котика.
  cooldownMs: devNumber('cooldown', 30 * 60 * 1000),

  // Как часто проверять, не пришли ли новые очки (пока вкладка открыта).
  pollMs: devNumber('poll', 12_000),

  // Как часто искать хранилище заново, пока его нет (демо-режим) или пока ключ доступа не подходит.
  // Такой поиск — анонимный запрос к GitHub, а их даётся всего 60 в час на один IP-адрес
  // (то есть на весь домашний Wi-Fi), поэтому не частим. Когда котик сам вернулся
  // на вкладку, проверяем охотнее — но не чаще, чем раз в пятую часть этого срока.
  probeMs: devNumber('probe', 5 * 60 * 1000),
};

/** Корень сайта (папка, где лежит index.html), со слэшем на конце. */
export const SITE_BASE = new URL('../', import.meta.url).href;

/** Адрес GitHub API. */
export const apiBase = () => devSetting('api') ?? 'https://api.github.com';

const PAGE_DIRS = new Set(['murk', 'rere', 'setup', 'js', 'css', 'assets']);

/** "owner/repo" для сайта на GitHub Pages; иначе — CONFIG.repo. */
export function detectRepo(loc = globalThis.location) {
  const m = /^([a-z0-9-]+)\.github\.io$/i.exec(loc?.hostname ?? '');
  if (!m) return devSetting('repo') ?? CONFIG.repo;
  const first = (loc.pathname ?? '').split('/').filter(Boolean)[0];
  if (!first || PAGE_DIRS.has(first) || first.includes('.')) return `${m[1]}/${m[1]}.github.io`;
  return `${m[1]}/${first}`;
}

/** Кто есть кто. `to` — напарник, которому этот котик выдаёт очки. */
export const PROFILES = {
  murk: {
    nick: 'murk',
    to: 'rere',
    character: 'Арис',
    face: 'assets/img/arisu-face.webp',
    faceSad: 'assets/img/arisu-serious.webp',
    hero: { src: 'assets/img/arisu-hero.webp', width: 736, height: 1308 },
    // цвета салюта и фоновых искорок
    sparkle: ['#ffffff', '#9df4ff', '#63e6ff', '#7aa8ff', '#c9e5fb'],
    wave: 'square',       // звуки как в 8-битной игре
    rankStyle: 'level',   // звание с уровнем: «LV.3»
    minus: '-',           // в пиксельном шрифте нет знака «−», только дефис
  },
  rere: {
    nick: 'rere',
    to: 'murk',
    character: 'Ибуки',
    face: 'assets/img/ibuki-face.webp',
    faceSad: 'assets/img/ibuki-shy.webp',
    hero: { src: 'assets/img/ibuki-hero.webp', width: 900, height: 1044 },
    sparkle: ['#ffffff', '#ffd23a', '#ffb216', '#ff8a5c', '#ff6b6b'],
    wave: 'triangle',
    rankStyle: 'emoji',
    minus: '−',
  },
};

export const STICKERS = {
  plus: 'assets/img/sticker-plus.webp',
  minus: 'assets/img/sticker-minus.webp',
};

export const asset = (path) => new URL(path, SITE_BASE).href;
