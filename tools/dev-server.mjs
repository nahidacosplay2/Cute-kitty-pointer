#!/usr/bin/env node
// Локальный запуск сайта для разработки и тестов.
//
//   npm start            → сайт на http://localhost:8080 — НАСТОЯЩИЙ: с настоящим хранилищем очков
//   npm run sandbox      → «песочница»: тот же сайт, но с игрушечным GitHub. Настоящее хранилище
//                          не трогается вовсе — можно пробовать что угодно
//   …можно добавить номер порта и --local (слушать только этот компьютер):
//   node tools/dev-server.mjs 3000 --sandbox --local
//
// Осторожно с «npm start»: такой сайт ищет хранилище там же, где настоящий, — в Issues репозитория
// из docs/js/config.js. Если оно уже подключено, звёздочки отсюда будут самыми настоящими.
//
// Песочница (--sandbox). Всё как на настоящем сайте, и секретные слова те же, но:
//   • вместо GitHub — игрушечный, он живёт в памяти этого сервера (адрес /__gh) и забывает всё
//     при перезапуске;
//   • сначала сайт в демо-режиме. Чтобы «подключить хранилище», на странице /setup/ вставь
//     понарошечный ключ github_pat_DEV;
//   • сайту запрещено обращаться к настоящему GitHub: в отдаваемых страничках из правил
//     безопасности (CSP) убирается api.github.com, так что браузер сам не пустит туда ни один запрос;
//   • на страничках висит значок «песочница».
//
// Для тестов есть ещё --mock: игрушечный GitHub на /__gh без остальных подмен. Сайт начинает
// пользоваться им, только если в консоли браузера (на localhost) выполнить:
//   localStorage.setItem('gkp.dev.api', location.origin + '/__gh');
//   localStorage.setItem('gkp.dev.repo', 'kitty-owner/kitty-repo');
// Без этого он пойдёт в настоящий GitHub — поэтому для экспериментов бери песочницу.

import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? process.env.PORT ?? 8080);
const sandbox = args.includes('--sandbox');
const useMock = sandbox || args.includes('--mock');
// --local: слушать только этот компьютер (по умолчанию сайт виден и другим устройствам в сети)
const host = args.includes('--local') ? '127.0.0.1' : '0.0.0.0';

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

// ---------- песочница: подмены в отдаваемых файлах ----------

const REAL_API = 'https://api.github.com';
const MOCK_REPO = 'kitty-owner/kitty-repo';

// В js/config.js есть «подмены для тестов» (devSetting): адрес GitHub API и репозиторий можно
// переопределить, но только на localhost. В песочнице вместо этой проверки вставляем готовые ответы:
// для любого адреса (сайт могут открыть и с телефона) GitHub — игрушечный. В браузере при этом
// ничего не запоминается, так что обычный «npm start» потом снова будет настоящим.
const LOCALHOST_ONLY = '  if (!isLocalhost()) return null;\n';
const SANDBOX_CONFIG = `  // --- вставлено tools/dev-server.mjs --sandbox: сайт работает только с игрушечным GitHub ---
  if (name === 'api') return \`\${location.origin}/__gh\`;
  if (name === 'repo') return '${MOCK_REPO}';
  // --- конец вставки ---
`;

const SANDBOX_BADGE = '<div style="position:fixed;left:8px;bottom:8px;z-index:2147483647;padding:3px 10px;border-radius:999px;'
  + 'background:#ff5f7a;color:#fff;font:700 12px/1.5 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3);'
  + 'pointer-events:none;opacity:.92">🧪 песочница — всё понарошку</div>';

/**
 * Файл для песочницы. → текст с подменами либо null, если этот файл отдаётся как есть.
 * Если подменить не получилось (сайт переделали, а сервер — нет), бросает ошибку: лучше не показать
 * страничку вовсе, чем нечаянно пустить её к настоящему хранилищу.
 */
async function sandboxed(file, pathname) {
  if (pathname === '/js/config.js') {
    const text = await readFile(file, 'utf8');
    if (text.split(LOCALHOST_ONLY).length !== 2 || !text.includes(`devSetting('api') ?? '${REAL_API}'`)) {
      throw new Error('sandbox: js/config.js изменился — обнови подмену в tools/dev-server.mjs');
    }
    return text.replace(LOCALHOST_ONLY, SANDBOX_CONFIG);
  }
  if (extname(file).toLowerCase() === '.html') {
    const text = (await readFile(file, 'utf8')).replaceAll(` ${REAL_API}`, '');
    if (text.includes('api.github.com')) throw new Error(`sandbox: в ${pathname} остался адрес настоящего GitHub`);
    return text.replace('</body>', `${SANDBOX_BADGE}\n</body>`);
  }
  return null;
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
  // С игрушечным GitHub настоящее хранилище не трогаем: делаем вид, что оно ещё не подключено
  // (в репозитории может лежать vault.json с настоящим адресом хранилища).
  if (mock && pathname === '/vault.json') {
    const body = '{"v":1,"configured":false}\n';
    res.writeHead(200, { 'content-type': TYPES['.json'], 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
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
  const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
  if (sandbox) {
    const text = await sandboxed(file, file === join(root, 'js', 'config.js') ? '/js/config.js' : pathname);
    if (text !== null) {
      const body = Buffer.from(text, 'utf8');
      res.writeHead(status, { 'content-type': type, 'content-length': body.length, 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
  }
  res.writeHead(status, { 'content-type': type, 'content-length': info.size, 'cache-control': 'no-store' });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
}

// Песочница должна быть надёжной: проверяем подмены ещё до запуска.
if (sandbox) {
  try {
    await sandboxed(join(root, 'js', 'config.js'), '/js/config.js');
    for (const page of ['index.html', 'murk/index.html', 'rere/index.html', 'setup/index.html', '404.html']) {
      await sandboxed(join(root, page), `/${page}`);
    }
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  }
}

createServer((req, res) => {
  // --local: отвечаем только на запросы, адресованные этому компьютеру (а не через чей-нибудь прокси)
  if (host === '127.0.0.1' && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('этот сервер — только для локальных проверок');
    return;
  }
  const handler = mock && req.url.startsWith('/__gh/') ? serveMock : serveFile;
  handler(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('error');
  });
}).listen(port, host, () => {
  const mode = sandbox
    ? '   🧪 песочница: настоящее хранилище не трогается; ключ для /setup/ — github_pat_DEV'
    : useMock ? '   (игрушечный GitHub: /__gh)' : '   ⚠ настоящий сайт: звёздочки отсюда — настоящие';
  console.log(`🐾 Good Kitty Points: http://localhost:${port}/${mode}`);
});
