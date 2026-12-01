#!/usr/bin/env node
// Смена паролей murk / rere.
//
//   node tools/make-auth.mjs        (или: npm run passwords)
//
// Скрипт спросит новые пароли и перезапишет docs/js/auth-config.js. В этот файл попадают
// только соль, зашифрованные «сейфы» и открытые ключи — сами пароли нигде не сохраняются.
//
// Чтобы накопленные очки остались на месте, скрипт попросит оба ТЕКУЩИХ пароля: ими он откроет
// старые сейфы и переложит те же ключи под новые пароли. Если текущие пароли не указать,
// будут созданы новые ключи — счёт начнётся с нуля, а хранилище нужно будет подключить заново (/setup/).
//
// Без вопросов (для автоматизации):
//   KITTY_PW_MURK=… KITTY_PW_RERE=… [KITTY_OLD_MURK=… KITTY_OLD_RERE=…] node tools/make-auth.mjs

import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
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
  const { buildAuthConfig, unlockRaw, userKeyFromPassword } = await import('../docs/js/core/keys.js');

  const passwords = {};
  for (const user of USERS) {
    const value = process.env[`KITTY_PW_${user.toUpperCase()}`] ?? (await ask(`Новый пароль для ${user}: `));
    if (normalizePassword(value).length < 4) throw new Error(`Пароль для ${user} слишком короткий (нужно хотя бы 4 символа).`);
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
        ?? (interactive ? await ask(`ТЕКУЩИЙ пароль ${user} (Enter — начать счёт с нуля): `) : '');
    }
    if (USERS.every((u) => old[u])) {
      keep = { sign: {}, pub: {} };
      for (const user of USERS) {
        let raw;
        try {
          raw = await unlockRaw(user, await userKeyFromPassword(user, old[user], AUTH), AUTH);
        } catch {
          throw new Error(`Текущий пароль ${user} не подошёл. Ничего не изменено.`);
        }
        keep.vk = raw.vk;
        keep.sign[user] = raw.signPkcs8;
        keep.pub[user] = AUTH.users[user].pub;
      }
    } else if (USERS.some((u) => old[u])) {
      throw new Error('Чтобы сохранить очки, нужны оба текущих пароля. Ничего не изменено.');
    }
  }

  const auth = await buildAuthConfig({ passwords, keep });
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
