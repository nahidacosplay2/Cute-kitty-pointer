// Проверяет tools/remember-vault.sh — скрипт, которым сценарий GitHub Actions записывает
// в репозиторий, где лежит хранилище (docs/vault.json). Всё происходит во временной папке:
// «GitHub» — это локальный пустой репозиторий плюс игрушечный API из tests/mock-github.mjs.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { formatVaultBody } from '../docs/js/core/vault-format.js';
import { createMockGitHub } from './mock-github.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OWNER_TOKEN = 'github_pat_OWNER';
const has = (cmd) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0;
const toolsMissing = !(has('git') && has('bash')) && 'нужны git и bash';

/** Игрушечный GitHub API, доступный по http (скрипт запускает node отдельным процессом). */
async function serveMock(gh) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const response = await gh.fetch(`https://api.github.com${req.url}`, {
        method: req.method,
        headers: req.headers,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      req.socket.destroy();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('remember-vault.sh: коммитит docs/vault.json, только когда сведения о хранилище изменились', { skip: toolsMissing }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'kitty-remember-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const gh = createMockGitHub({ tokens: { [OWNER_TOKEN]: { login: 'kitty-owner', issues: 'write' } } });
  const api = await serveMock(gh);
  t.after(() => api.close());

  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  await writeFile(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = seed\n\temail = seed@example.com\n[init]\n\tdefaultBranch = main\n');
  const sh = (cwd, cmd, args, extra = {}) => {
    const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const git = (cwd, ...args) => {
    const r = sh(cwd, 'git', args);
    assert.equal(r.status, 0, `git ${args.join(' ')}\n${r.out}`);
    return r.out.trim();
  };

  // «репозиторий на GitHub»: скрипты, код, который им нужен, и заготовка vault.json
  const origin = join(dir, 'origin.git');
  const seed = join(dir, 'seed');
  await mkdir(join(seed, 'docs', 'js'), { recursive: true });
  await cp(join(ROOT, 'tools'), join(seed, 'tools'), { recursive: true });
  await cp(join(ROOT, 'docs', 'js', 'core'), join(seed, 'docs', 'js', 'core'), { recursive: true });
  await cp(join(ROOT, 'package.json'), join(seed, 'package.json'));
  await writeFile(join(seed, 'docs', 'vault.json'), '{"v":1,"configured":false}\n');
  git(dir, 'init', '-q', '--bare', origin);
  git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(seed, 'init', '-q');
  git(seed, 'checkout', '-q', '-B', 'main');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'seed');
  git(seed, 'push', '-q', origin, 'main');

  let n = 0;
  /** Свежий клон, как на сервере GitHub Actions (actions/checkout берёт только последний коммит). */
  const checkout = () => {
    const work = join(dir, `work-${++n}`);
    git(dir, 'clone', '-q', '--depth', '1', `file://${origin}`, work);
    return work;
  };
  // Скрипт запускаем НЕ синхронно: пока он работает, этот же процесс отвечает ему за «GitHub API».
  const remember = (work) => new Promise((resolve, reject) => {
    const child = spawn('bash', ['tools/remember-vault.sh'], {
      cwd: work,
      env: {
        ...env, GITHUB_REPOSITORY: gh.repoSlug, GITHUB_TOKEN: OWNER_TOKEN, GITHUB_API_URL: api.url, BRANCH: 'main', RETRY_PAUSE: '0',
      },
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, out }));
  });
  const commits = () => git(origin, 'log', '--format=%an: %s', 'main').split('\n');
  const published = () => JSON.parse(git(origin, 'show', 'main:docs/vault.json'));
  const owner = (method, path, body) => gh.fetch(`https://api.github.com/repos/${gh.repoSlug}${path}`, {
    method, headers: { Authorization: `Bearer ${OWNER_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  // 1. хранилища ещё нет — коммитить нечего
  let r = await remember(checkout());
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(commits(), ['seed: seed']);

  // 2. хозяин подключил хранилище — файл обновляется одним коммитом
  const blobA = 'A'.repeat(120);
  await owner('POST', '/issues', { title: 'kitty-vault', body: formatVaultBody({ token: blobA }) });
  r = await remember(checkout());
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::notice /);
  assert.equal(commits().length, 2);
  assert.match(commits()[0], /^github-actions\[bot\]: /);
  assert.deepEqual(published(), { v: 1, configured: true, issue: 1, token: blobA });

  // 3. повторный запуск ничего не меняет
  r = await remember(checkout());
  assert.equal(r.status, 0, r.out);
  assert.equal(commits().length, 2);

  // 4. ключ заменили, а пока скрипт работал, в ветку отправили ещё один коммит — оба изменения целы
  const blobB = 'B'.repeat(120);
  await owner('PATCH', '/issues/1', { body: formatVaultBody({ token: blobB }) });
  const stale = checkout();
  const human = checkout();
  await writeFile(join(human, 'note.txt'), 'мяу\n');
  git(human, 'add', 'note.txt');
  git(human, 'commit', '-q', '-m', 'human commit');
  git(human, 'push', '-q', 'origin', 'HEAD:main');
  r = await remember(stale);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(commits().slice(1, 2), ['seed: human commit']);
  assert.match(commits()[0], /^github-actions\[bot\]: /);
  assert.equal(published().token, blobB);
  assert.equal(git(origin, 'show', 'main:note.txt'), 'мяу');

  // 5. отправить не получилось (ветка защищена) — скрипт предупреждает, но не падает
  const blobC = 'C'.repeat(120);
  await owner('PATCH', '/issues/1', { body: formatVaultBody({ token: blobC }) });
  await writeFile(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  r = await remember(checkout());
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning /);
  assert.equal(published().token, blobB, 'в репозитории осталась прежняя версия');
});
