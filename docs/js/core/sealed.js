// Подписанная и зашифрованная запись — общий механизм для всего, что котик пишет от своего имени
// (например, профиль). Устроено так же, как ведомость с очками (ledger.js):
// автор подписывает текст личным ключом, затем всё шифруется общим ключом хранилища.
// Прочитать может любой из двоих, а вот изменить чужую запись незаметно — нет.

import { fromB64u, openJson, sealJson, signBytes, toB64u, utf8, verifyBytes } from './crypto.js';

const aad = (kind, user) => `kitty/${kind}/v1/${user}`;
const signedBytes = (kind, user, payload) => utf8.encode(`${aad(kind, user)}\n${payload}`);

/** @param kind — вид записи («profile» …); вместе с именем автора он вшит и в подпись, и в шифр */
export async function sealSigned(dataKey, signKey, kind, user, value) {
  const payload = JSON.stringify(value);
  const signature = await signBytes(signKey, signedBytes(kind, user, payload));
  return sealJson(dataKey, { p: payload, s: toB64u(signature) }, aad(kind, user));
}

/** Расшифровывает запись и проверяет подпись автора. Бросает ошибку, если что-то не сходится. */
export async function openSigned(dataKey, verifyKey, kind, user, blob) {
  const box = await openJson(dataKey, blob, aad(kind, user));
  if (typeof box?.p !== 'string' || typeof box?.s !== 'string') throw new Error('bad record box');
  const genuine = await verifyBytes(verifyKey, fromB64u(box.s), signedBytes(kind, user, box.p));
  if (!genuine) throw new Error('bad record signature');
  return JSON.parse(box.p);
}
