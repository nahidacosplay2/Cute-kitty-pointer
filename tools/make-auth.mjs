#!/usr/bin/env node
// Смена паролей murk / rere.
//
//   node tools/make-auth.mjs        (или: npm run passwords)
//
// Скрипт спросит новые пароли и перезапишет docs/js/auth-config.js. В этот файл попадают
// только соль, зашифрованные «сейфы» и открытые ключи — сами пароли нигде не сохраняются.
//
// Чтобы накопленные очки остались на месте, скрипт попросит оба ПРЕЖНИХ пароля: ими он откроет
// старые сейфы и переложит те же ключи под новые пароли. Если прежние пароли не указать,
// будут созданы новые ключи — счёт начнётся с нуля, а хранилище нужно будет подключить заново (/setup/).
//
// «Прежний пароль» — это либо тот, что задавали этим скриптом в прошлый раз, либо тот, на который
// котик сменил его в настройках сайта (такие смены скрипт узнаёт из docs/vault.json — поэтому
// перед запуском сделай git pull). Годится любой из двух: значит, если котик забыл слово,
// которое сам задал на сайте, хозяин всё равно может выдать ему новое, зная самое первое.
// Новые пароли отменяют все смены, сделанные на сайте до этого.
//
// Без вопросов (для автоматизации):
//   KITTY_PW_MURK=… KITTY_PW_RERE=… [KITTY_OLD_MURK=… KITTY_OLD_RERE=…] node tools/make-auth.mjs

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { normalizePassword } from '../docs/js/core/crypto.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'docs', 'js', 'auth-config.js');
const USERS = ['murk', 'rere'];
const interactive = !process.env.KITTY_PW_MURK && !process.env.KITTY_PW_RERE;

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    // прячем вводимые символы
    rl._writeToOutput = (chunk) => {
      if (chunk.includes(question) || chunk === '\r\n' || chunk === '\n') rl.output.write(chunk);
      else rl.output.write('•');
    };
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  // auth-config.js может ещё не существовать — тогда keys.js не загрузится; подставим заглушку.
  if (!existsSync(target)) await writeFile(target, 'export const AUTH = { v: 1, kdf: {}, users: {} };\n');
  const { AUTH } = await import(`${pathToFileURL(target).href}?t=${Date.now()}`);
  const { buildAuthConfig, effectiveAuth, unlockRaw, userKeyFromPassword } = await import('../docs/js/core/keys.js');
  const { parseVaultFile } = await import('../docs/js/core/vault-format.js');

  const passwords = {};
  for (const user of USERS) {
    const value = process.env[`KITTY_PW_${user.toUpperCase()}`] ?? (await ask(`Новый пароль для ${user}: `));
    if (Array.from(normalizePassword(value)).length < 6) throw new Error(`Пароль для ${user} слишком короткий (нужно хотя бы 6 символов).`);
    passwords[user] = value;
  }
  if (normalizePassword(passwords.murk) === normalizePassword(passwords.rere)) {
    throw new Error('Пароли murk и rere должны отличаться.');
  }

  // Пробуем сохранить прежние ключи (а с ними и очки).
  let keep = null;
  const hasOld = USERS.every((u) => AUTH.users?.[u]?.wrap && AUTH.users[u].sign && AUTH.users[u].pub);
  if (hasOld) {
    const old = {};
    for (const user of USERS) {
      old[user] = process.env[`KITTY_OLD_${user.toUpperCase()}`]
        ?? (interactive ? await ask(`ПРЕЖНИЙ пароль ${user} (Enter — начать счёт с нуля): `) : '');
    }
    if (USERS.every((u) => old[u])) {
      // Пароль могли сменить и на сайте: тогда новый сейф лежит в хранилище (и в docs/vault.json).
      let onSite = AUTH;
      try {
        const vault = parseVaultFile(JSON.parse(await readFile(join(root, 'docs', 'vault.json'), 'utf8')));
        onSite = await effectiveAuth(vault?.keys ?? null, AUTH);
      } catch { /* файла нет или он испорчен — обойдёмся встроенными сейфами */ }
      keep = { sign: {}, pub: {} };
      for (const user of USERS) {
        let raw = null;
        for (const safes of [onSite, AUTH]) {
          try {
            raw = await unlockRaw(user, await userKeyFromPassword(user, old[user], safes), safes);
            break;
          } catch { /* не этот сейф — пробуем следующий */ }
        }
        if (!raw) throw new Error(`Прежний пароль ${user} не подошёл. Ничего не изменено.`);
        keep.vk = raw.vk;
        keep.sign[user] = raw.signPkcs8;
        keep.pub[user] = AUTH.users[user].pub;
      }
    } else if (USERS.some((u) => old[u])) {
      throw new Error('Чтобы сохранить очки, нужны оба прежних пароля. Ничего не изменено.');
    }
  }

  // Номер сейфов — нынешнее время: так они заведомо новее всех смен пароля, сделанных на сайте раньше.
  const auth = await buildAuthConfig({ passwords, keep, n: Math.floor(Date.now() / 1000) });
  const file = `// Сгенерировано tools/make-auth.mjs — не редактируй руками.
// Здесь НЕТ паролей: только соль, зашифрованные паролем «сейфы» (wrap, sign)
// и открытые ключи (pub) для проверки подписей.
export const AUTH = ${JSON.stringify(auth, null, 2)};
`;
  await writeFile(target, file);

  console.log(`\n✓ ${target} обновлён.`);
  console.log(keep
    ? '  Прежние ключи сохранены — очки на месте. Обоим нужно будет войти заново с новым паролем.'
    : '  Созданы новые ключи: счёт начнётся с нуля. Открой /setup/ на сайте и подключи хранилище заново.');
}

main().catch((err) => {
  console.error(`\n✗ ${err.message}`);
  process.exit(1);
});
