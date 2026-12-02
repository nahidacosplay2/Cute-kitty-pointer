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

  // Как часто, пока страничка открыта, обновлять отметку «я в сети». Напарник считает котика
  // ушедшим, если отметка не обновлялась дольше двух таких сроков (плюс запас на связь).
  pulseMs: devNumber('pulse', 90_000),

  // Как часто менять картинку в окошке с репликами.
  heroMs: devNumber('hero', 10 * 60 * 1000),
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
    halo: { src: 'assets/img/halo-arisu.webp', width: 310, height: 293 },
    // Картинки для окошка с репликами. when — в какое время суток показывать (пусто = всегда),
    // focus — точка в процентах, которая должна остаться в кадре (обычно лицо).
    heroes: [
      { id: 'arisu-hero', src: 'assets/img/arisu-hero.webp', width: 736, height: 1308, focus: [50, 8], when: ['evening', 'night'] },
      { id: 'arisu-day', src: 'assets/img/arisu-day.webp', width: 749, height: 768, focus: [55, 46], when: ['morning', 'day'] },
      { id: 'arisu-smile', src: 'assets/img/arisu-smile.webp', width: 794, height: 720, focus: [47, 50], when: ['day', 'evening'] },
      { id: 'arisu-night', src: 'assets/img/arisu-night.webp', width: 846, height: 744, focus: [62, 30], when: ['evening', 'night'] },
      { id: 'arisu-sleepy', src: 'assets/img/arisu-sleepy.webp', width: 900, height: 997, focus: [42, 52], when: ['night', 'morning'] },
      { id: 'arisu-morning', src: 'assets/img/arisu-morning.webp', width: 768, height: 768, focus: [50, 28], when: ['morning'] },
      { id: 'arisu-play', src: 'assets/img/arisu-play.webp', width: 768, height: 768, focus: [50, 25], when: ['day'] },
      { id: 'arisu-sunset', src: 'assets/img/arisu-sunset.webp', width: 768, height: 768, focus: [50, 25], when: ['evening'] },
      { id: 'arisu-stars', src: 'assets/img/arisu-stars.webp', width: 768, height: 768, focus: [50, 22], when: ['night'] },
      // без when — «просто»: подходит любому времени суток
      { id: 'arisu-cat', src: 'assets/img/arisu-cat.webp', width: 768, height: 768, focus: [76, 22] },
    ],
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
    halo: { src: 'assets/img/halo-ibuki.webp', width: 222, height: 302 },
    // cutout: true — персонаж вырезан по контуру (без фона), остальные картинки — «фотокарточки»
    heroes: [
      { id: 'ibuki-hero', src: 'assets/img/ibuki-hero.webp', width: 900, height: 1044, cutout: true },
      { id: 'ibuki-meadow', src: 'assets/img/ibuki-meadow.webp', width: 900, height: 840, focus: [42, 46], when: ['morning', 'day'] },
      { id: 'ibuki-beach', src: 'assets/img/ibuki-beach.webp', width: 706, height: 600, focus: [50, 50], when: ['day'] },
      { id: 'ibuki-morning', src: 'assets/img/ibuki-morning.webp', width: 768, height: 768, focus: [50, 30], when: ['morning'] },
      { id: 'ibuki-butterfly', src: 'assets/img/ibuki-butterfly.webp', width: 768, height: 768, focus: [50, 28], when: ['day'] },
      { id: 'ibuki-sunset', src: 'assets/img/ibuki-sunset.webp', width: 768, height: 768, focus: [50, 28], when: ['evening'] },
      { id: 'ibuki-night', src: 'assets/img/ibuki-night.webp', width: 768, height: 768, focus: [50, 28], when: ['night'] },
      // без when — «просто»: подходит любому времени суток
      { id: 'ibuki-cat', src: 'assets/img/ibuki-cat.webp', width: 768, height: 768, focus: [78, 28] },
    ],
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

/** Ссылка на приложение для Android: файл из последней записи в разделе Releases. */
export const apkUrl = () => `https://github.com/${detectRepo()}/releases/latest/download/good-kitty-points.apk`;

/** Сайт открыт внутри приложения для Android? (приложение дописывает это слово к названию браузера) */
export const insideApp = () => /GoodKittyApp\//.test(globalThis.navigator?.userAgent ?? '');
