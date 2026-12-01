// Общие настройки сайта.

export const CONFIG = {
  // Репозиторий, в Issues которого лежат очки. На *.github.io определяется сам (см. detectRepo),
  // это значение — запасное: для своего домена и локального запуска.
  repo: 'nahidacosplay2/Cute-kitty-pointer',

  // Пауза между действиями одного котика.
  cooldownMs: 30 * 60 * 1000,

  // Как часто проверять, не пришли ли новые очки (пока вкладка открыта).
  pollMs: 12_000,
};

/** Корень сайта (папка, где лежит index.html), со слэшем на конце. */
export const SITE_BASE = new URL('../', import.meta.url).href;

const PAGE_DIRS = new Set(['murk', 'rere', 'setup', 'js', 'css', 'assets']);

/** "owner/repo" для сайта на GitHub Pages; иначе — CONFIG.repo. */
export function detectRepo(loc = globalThis.location) {
  const m = /^([a-z0-9-]+)\.github\.io$/i.exec(loc?.hostname ?? '');
  if (!m) return CONFIG.repo;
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
  },
  rere: {
    nick: 'rere',
    to: 'murk',
    character: 'Ибуки',
    face: 'assets/img/ibuki-face.webp',
    faceSad: 'assets/img/ibuki-shy.webp',
  },
};

export const asset = (path) => new URL(path, SITE_BASE).href;
