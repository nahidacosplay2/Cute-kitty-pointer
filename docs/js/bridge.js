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
 * Какой экран сейчас открыт в приложении: 'choose' (выбор котика), 'login' (вход по паролю)
 * или 'app' (своя страничка). Сам по себе снимком не считается — очков в нём нет, — но по нему
 * виджет понимает, почему он ещё пустой: «войди в приложение» вместо «открой приложение».
 * @param name  'choose' | 'login' | 'app'
 * @param kitty 'murk' | 'rere' — чья страничка открыта (виджет оденется под профиль)
 */
export function appScreen(name, kitty) {
  const state = bridge()?.state;
  if (typeof state !== 'function' || !name) return;
  try {
    state(JSON.stringify({ v: 2, screen: String(name), kitty: kitty ? String(kitty) : undefined, at: Date.now() }));
  } catch { /* приложение закрылось — молча пропускаем */ }
}

/** Снимок для виджета: приложение сохранит его и перерисует виджет. */
export function appState(snapshot) {
  const state = bridge()?.state;
  if (typeof state !== 'function') return;
  try {
    state(JSON.stringify(snapshot));
  } catch { /* приложение закрылось — молча пропускаем */ }
}
