#!/usr/bin/env node
// Узнаёт, где лежит хранилище очков, и записывает это в файл vault.json для сайта.
//
//   node tools/bake-vault.mjs docs/vault.json
//
// Скрипт ищет в Issues репозитория служебную запись «kitty-vault», созданную владельцем
// (её делает страница /setup/), и кладёт её содержимое — номер записи и зашифрованный ключ
// доступа — рядом с сайтом. Так новому устройству не нужно ходить за этим в публичный
// GitHub API, у которого строгие лимиты для анонимов.
//
// Запускает его сценарий .github/workflows/pages.yml:
//   • сайт публикуется из ветки → файл коммитится в репозиторий (tools/remember-vault.sh);
//   • сайт публикуется через GitHub Actions → файл «запекается» прямо в сборку.
//
// Если записи ещё нет, в файле будет {"configured": false} (как в заготовке docs/vault.json) —
// тогда сайт сам проверит через API, не подключили ли хранилище позже, а пока покажет демо-режим.
//
// Переменные окружения (GitHub Actions задаёт их сам): GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_API_URL.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEFAULT_API, GitHubApi, findVaultIssue } from '../docs/js/core/github.js';
import { UNCONFIGURED, vaultFileFromIssue } from '../docs/js/core/vault-format.js';

export async function bake({ repo, token = null, apiBase = DEFAULT_API, fetchImpl, attempts = 3, delayMs = 3000 }) {
  const api = new GitHubApi({ token, base: apiBase, fetchImpl });
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const issue = await findVaultIssue(api, repo);
      return (issue && vaultFileFromIssue(issue)) || { ...UNCONFIGURED };
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  // Лучше уронить публикацию (останется прошлая версия сайта), чем выложить сайт без ключа.
  throw lastError;
}

async function main() {
  const out = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  if (!out || !repo) {
    console.error('usage: GITHUB_REPOSITORY=owner/name [GITHUB_TOKEN=…] node tools/bake-vault.mjs <output.json>');
    process.exit(2);
  }
  const vault = await bake({
    repo,
    token: process.env.GITHUB_TOKEN || null,
    apiBase: process.env.GITHUB_API_URL || DEFAULT_API,
  });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(vault)}\n`);
  console.log(vault.configured
    ? `vault.json: хранилище найдено (issue #${vault.issue})`
    : 'vault.json: хранилище ещё не подключено — сайт будет в демо-режиме');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`bake-vault: ${err?.message ?? err}`);
    process.exit(1);
  });
}
