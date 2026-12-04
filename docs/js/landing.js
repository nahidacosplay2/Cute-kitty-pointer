// Главная страница: выбор «кто ты, котик?».

import { apkUrl, insideApp } from './config.js';
import { appScreen } from './bridge.js';
import { hasSession } from './session.js';
import { svg } from './ui/dom.js';
import { ambient, clickSparkles } from './ui/fx.js';
import { ICONS } from './ui/icons.js';

// метка для приложения: скрипты странички действительно запустились (приложение спрашивает
// про неё вместе с проверкой моста — по этой строке видно, где порвалась цепочка)
globalThis.KITTY_PAGE = 'landing';
// приложение открылось на выборе котика: виджет скажет «выбери себя в приложении»,
// а не «открой приложение» — котик его уже открыл
appScreen('choose');

const USERS = ['murk', 'rere'];
const remembered = USERS.filter((user) => hasSession(user));
const choosing = new URLSearchParams(location.search).has('choose');

// Если на этом устройстве запомнен ровно один котик — сразу ведём его домой.
// Ссылка «я другой котик» (?choose) показывает выбор всегда.
if (remembered.length === 1 && !choosing) {
  location.replace(`${remembered[0]}/`);
} else {
  document.documentElement.classList.remove('is-loading');
  // котиков, которых это устройство помнит, отмечаем галочкой: пароль у них не спросят
  for (const user of remembered) {
    const door = document.querySelector(`.door[data-user="${user}"]`);
    door?.classList.add('is-remembered');
    door?.querySelector('.door__go')?.append(svg(ICONS.check));
  }

  ambient(document.querySelector('#ambient-night'), {
    count: 40, colors: ['#ffffff', '#9df4ff', '#63e6ff', '#7aa8ff'], shapes: ['star4', 'dot', 'dot'], size: [3, 13],
  });
  // на солнечной стороне (Ибуки) плывут не только звёздочки, но и сердечки с лапками — как в самой игре
  ambient(document.querySelector('#ambient-day'), {
    count: 30, colors: ['#ffffff', '#ffc21a', '#ff9d0a', '#ff7b6b', '#ff8fb1'], shapes: ['heart', 'star5', 'paw', 'star4'], size: [8, 20], anim: 'drift',
  });
  clickSparkles(document.querySelector('#fx'), ['#ffffff', '#9df4ff', '#ffd23a', '#ff8a5c']);

  // ссылка на приложение — всем, кроме тех, кто уже смотрит сайт из него
  const apk = document.querySelector('#apk-link');
  if (apk && !insideApp()) {
    apk.href = apkUrl();
    apk.hidden = false;
  }
}
