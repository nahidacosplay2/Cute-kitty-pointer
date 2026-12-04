// Мост в приложение для Android: сайт рассказывает ему о событиях (милые уведомления)
// и присылает снимок состояния для виджета на домашнем экране (очки, статус, таймер).
// Вне приложения моста нет (window.KittyBridge не существует) — все вызовы просто молчат.

// Номер «договора» с приложением: 2 — сайт умеет подсказывать, какой экран открыт (appScreen).
// По нему сборка приложения понимает, отданная страничка уже новая или ещё с прошлого релиза.
globalThis.KITTY_WIDGET = 2;

const bridge = () => globalThis.KittyBridge ?? null;

/** Страничка открыта в приложении для Android и мост на месте? */
export const hasAppBridge = () => bridge()?.notify !== undefined;

/**
 * Милое уведомление от приложения.
 * @param kind  'plus' | 'minus' | 'online' | 'ready' | 'hello' — по нему приложение красит огонёк
 */
export function appNotify(kind, title, text = '') {
  const notify = bridge()?.notify;
  if (typeof notify !== 'function') return;
  try {
    notify(kind, String(title ?? ''), String(text ?? ''));
  } catch { /* приложение закрылось — ну и ладно */ }
}

/**
 * Короткий вибро-отклик: тап по облачку с репликой, смена картинки, радость от подарка.
 * В WebView нет navigator.vibrate, поэтому внутри приложения вибрацию просим через мост.
 * @param pattern миллисекунды: число (10) или узор «пауза-вибрация-…» ([12, 34, 12])
 * @returns true, если вибрацию взяло на себя приложение
 */
export function appBuzz(pattern) {
  const buzz = bridge()?.buzz;
  if (typeof buzz !== 'function') return false;
  try {
    // JSON.stringify годится и для числа, и для массива — приложение разбирает оба случая
    buzz(JSON.stringify(pattern));
    return true;
  } catch {
    return false; // приложение закрылось — ну и ладно
  }
}

/**
 * Картинка героя для окошка в виджете: base64-JPEG (сайт сам обрежет до квадрата).
 * Приложение положит её в ImageView виджета — и она сменится вместе с персонажем.
 */
export function appHeroPic(base64) {
  const heroPic = bridge()?.heroPic;
  if (typeof heroPic !== 'function') return;
  try {
    heroPic(String(base64));
  } catch { /* приложение закрылось — ну и ладно */ }
}

/**
 * Отправляет подсказку об экране. → true, если приложение её приняло.
 * В браузере моста нет — молчим, это нормально. А если мост есть, но не отвечает,
 * говорим об этом в консоль: приложение пишет такие ошибки в свой журнал (logcat),
 * и тогда видно, где именно порвалась цепочка «сайт → виджет».
 */
function sendScreen(screen, kitty) {
  const kittyBridge = bridge();
  if (!kittyBridge) return false; // обычный браузер
  const state = kittyBridge.state;
  if (typeof state !== 'function') {
    console.warn('kitty bridge: у моста нет state — виджет не узнает про экран', screen);
    return false;
  }
  try {
    state(JSON.stringify({ v: 2, screen, kitty: kitty || undefined, at: Date.now() }));
    return true;
  } catch (err) {
    console.warn('kitty bridge: state упал —', err && err.message ? err.message : err);
    return false;
  }
}

/** Какой экран показан сейчас — чтобы повторить подсказку по «толчку» из приложения. */
let currentScreen = null;

/**
 * Какой экран сейчас открыт в приложении: 'choose' (выбор котика), 'login' (вход по паролю)
 * или 'app' (своя страничка). Сам по себе снимком не считается — очков в нём нет, — но по нему
 * виджет понимает, почему он ещё пустой: «войди в приложение» вместо «открой приложение».
 * @param name  'choose' | 'login' | 'boot' | 'app'
 * @param kitty 'murk' | 'rere' — чья страничка открыта (виджет оденется под профиль)
 */
export function appScreen(name, kitty) {
  if (!name) return;
  currentScreen = { screen: String(name), kitty: kitty ? String(kitty) : null };
  sendScreen(currentScreen.screen, currentScreen.kitty);
}

// Приложение тормошит страничку событием focus при каждом открытии и после загрузки
// (см. MainActivity.nudgeSite). Первая подсказка может не дойти — в этот момент страничка
// ещё грузится, — поэтому повторяем её на толчок: тогда виджет точно узнает про вход.
globalThis.addEventListener?.('focus', () => {
  if (currentScreen) sendScreen(currentScreen.screen, currentScreen.kitty);
});

/** Снимок для виджета: приложение сохранит его и перерисует виджет. */
export function appState(snapshot) {
  const state = bridge()?.state;
  if (typeof state !== 'function') return;
  try {
    state(JSON.stringify(snapshot));
  } catch { /* приложение закрылось — молча пропускаем */ }
}
