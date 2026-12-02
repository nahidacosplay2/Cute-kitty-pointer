// Мост в приложение для Android: сайт рассказывает ему о событиях (милые уведомления)
// и присылает снимок состояния для виджета на домашнем экране (очки, статус, таймер).
// Вне приложения моста нет (window.KittyBridge не существует) — все вызовы просто молчат.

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

/** Снимок для виджета: приложение сохранит его и перерисует виджет. */
export function appState(snapshot) {
  const state = bridge()?.state;
  if (typeof state !== 'function') return;
  try {
    state(JSON.stringify(snapshot));
  } catch { /* приложение закрылось — молча пропускаем */ }
}
