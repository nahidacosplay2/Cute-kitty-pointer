#!/usr/bin/env node
// Локальный запуск сайта для разработки и тестов.
//
//   npm start                        → сайт на http://localhost:8080
//   node tools/dev-server.mjs --mock → плюс «игрушечный GitHub» на /__gh, чтобы проверить общее хранилище
//
// Осторожно: без подмен (см. ниже) локальный сайт ищет хранилище там же, где настоящий, — в Issues
// репозитория из docs/js/config.js. Если оно уже подключено, звёздочки отсюда будут самыми настоящими.
// Пока хранилища нет, сайт работает в демо-режиме (очки только в этом браузере).
//
// С флагом --mock открой консоль браузера на http://localhost:8080 и выполни один раз:
//   localStorage.setItem('gkp.dev.api', location.origin + '/__gh');
//   localStorage.setItem('gkp.dev.repo', 'kitty-owner/kitty-repo');
// а на странице /setup/ вставь «токен» github_pat_DEV.
// Эти подмены действуют только на localhost — настоящий сайт их игнорирует.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? process.env.PORT ?? 8080);
const useMock = args.includes('--mock');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

let mock = null;
let createMock = null;
if (useMock) {
  const { createMockGitHub } = await import('../tests/mock-github.mjs');
  createMock = () => createMockGitHub({
    tokens: {
      github_pat_DEV: { login: 'kitty-owner', issues: 'write' },
      github_pat_DEV2: { login: 'kitty-owner', issues: 'write' },
      github_pat_READONLY: { login: 'kitty-owner', issues: 'read' },
      github_pat_STRANGER: { login: 'someone-else', issues: 'write' },
    },
  });
  mock = createMock();
}

async function serveMock(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const path = req.url.slice('/__gh'.length);
  // служебные адреса для тестов: посмотреть, сбросить или «сломать» игрушечный GitHub
  if (path === '/__state') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(mock.state));
    return;
  }
  if (path === '/__reset') {
    mock = createMock();
    res.writeHead(204).end();
    return;
  }
  if (path === '/__patch') {
    Object.assign(mock.state, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
    res.writeHead(204).end();
    return;
  }
  if (mock.state.offline) {
    req.socket.destroy(); // «нет сети»
    return;
  }
  const url = `https://api.github.com${path}`;
  const response = await mock.fetch(url, {
    method: req.method,
    headers: req.headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks).toString('utf8'),
  });
  const headers = Object.fromEntries(response.headers);
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function serveFile(req, res) {
  const { pathname } = new URL(req.url, 'http://x');
  let file = normalize(join(root, decodeURIComponent(pathname)));
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    if (!pathname.endsWith('/')) {
      res.writeHead(301, { location: `${pathname}/` }).end();
      return;
    }
    file = join(file, 'index.html');
    info = await stat(file).catch(() => null);
  }
  let status = 200;
  if (!info?.isFile()) {
    // как на GitHub Pages: по несуществующему адресу отдаём 404.html
    status = 404;
    file = join(root, '404.html');
    info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 — тут котиков нет');
      return;
    }
  }
  res.writeHead(status, {
    'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': info.size,
    'cache-control': 'no-store',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
}

createServer((req, res) => {
  const handler = mock && req.url.startsWith('/__gh/') ? serveMock : serveFile;
  handler(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end('error');
  });
}).listen(port, '0.0.0.0', () => {
  console.log(`🐾 Good Kitty Points: http://localhost:${port}/${useMock ? '   (игрушечный GitHub: /__gh)' : ''}`);
});
