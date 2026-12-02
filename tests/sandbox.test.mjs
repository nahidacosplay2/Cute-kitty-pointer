// «Песочница» локального сервера (npm run sandbox) обязана быть надёжной: сайт в ней не должен
// даже пытаться обратиться к настоящему GitHub. Проверяем, что сервер отдаёт файлы с подменами.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../tools/dev-server.mjs', import.meta.url));

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const children = [];
after(() => children.forEach((child) => child.kill('SIGKILL')));

/** Запускает сервер и ждёт, пока он скажет, что готов. → адрес сайта */
async function startServer(...flags) {
  const port = await freePort();
  const child = spawn(process.execPath, [script, String(port), '--local', ...flags], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  await new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`сервер не запустился: ${log}`)), 10_000);
    const onData = (chunk) => {
      log += chunk;
      if (log.includes('http://localhost:')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => reject(new Error(`сервер завершился с кодом ${code}: ${log}`)));
  });
  return `http://localhost:${port}`;
}

const text = async (url) => {
  const res = await fetch(url);
  return { status: res.status, body: await res.text() };
};

test('песочница: сайт направлен на игрушечный GitHub, а настоящий ему запрещён', async () => {
  const site = await startServer('--sandbox');

  // настройки: адрес API и репозиторий — игрушечные для любого адреса сайта, а не только для localhost
  const config = (await text(`${site}/js/config.js`)).body;
  assert.ok(!config.includes('if (!isLocalhost()) return null;'), 'проверка «только localhost» заменена');
  assert.match(config, /if \(name === 'api'\) return `\$\{location\.origin\}\/__gh`;/);
  assert.match(config, /if \(name === 'repo'\) return 'kitty-owner\/kitty-repo';/);
  // всё остальное в файле — как в настоящем
  const original = await readFile(new URL('../docs/js/config.js', import.meta.url), 'utf8');
  assert.equal(config.replace(/ {2}\/\/ --- вставлено[\s\S]*?\/\/ --- конец вставки ---\n/, '  if (!isLocalhost()) return null;\n'), original);

  // странички: браузеру запрещено ходить на api.github.com, и висит значок песочницы
  for (const path of ['/', '/murk/', '/rere/', '/setup/', '/no-such-page/']) {
    const page = await text(`${site}${path}`);
    assert.equal(page.status, path === '/no-such-page/' ? 404 : 200, path);
    assert.ok(!page.body.includes('api.github.com'), `${path}: адреса настоящего GitHub нет`);
    assert.ok(page.body.includes('песочница'), `${path}: значок на месте`);
  }
  // (на главной и на «котик заблудился» запросов к GitHub не было и раньше)
  for (const path of ['/murk/', '/rere/', '/setup/']) {
    assert.match((await text(`${site}${path}`)).body, /connect-src 'self';/, `${path}: в правилах безопасности остался только сам сайт`);
  }

  // настоящее хранилище не выдаём, игрушечный GitHub отвечает
  assert.deepEqual(JSON.parse((await text(`${site}/vault.json`)).body), { v: 1, configured: false });
  const issues = await text(`${site}/__gh/repos/kitty-owner/kitty-repo/issues?state=all`);
  assert.equal(issues.status, 200);
  assert.deepEqual(JSON.parse(issues.body), []);

  // остальные файлы отдаются как есть
  assert.equal((await text(`${site}/js/app.js`)).body, await readFile(new URL('../docs/js/app.js', import.meta.url), 'utf8'));
});

test('обычный запуск ничего не подменяет', async () => {
  const site = await startServer();
  assert.equal((await text(`${site}/js/config.js`)).body, await readFile(new URL('../docs/js/config.js', import.meta.url), 'utf8'));
  assert.equal((await text(`${site}/murk/`)).body, await readFile(new URL('../docs/murk/index.html', import.meta.url), 'utf8'));
  assert.equal((await text(`${site}/vault.json`)).body, await readFile(new URL('../docs/vault.json', import.meta.url), 'utf8'));
  assert.equal((await text(`${site}/__gh/repos/kitty-owner/kitty-repo/issues`)).status, 404, 'игрушечного GitHub нет');
});
