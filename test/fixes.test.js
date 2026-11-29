import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { hash } from '../db.js';
import { backupData, restoreData } from '../maintenance.js';
import { makeFixture, tempDir, JPEG, ADMIN } from './helpers.js';

const mode = path => statSync(path).mode & 0o777;

function rawRequest(base, path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path,
      method,
      headers
    }, response => {
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { raw += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, raw }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('security: cross-site top-level GET navigation opens pages, but cross-site API/mutations stay blocked', async t => {
  const f = await makeFixture(t);
  const navigation = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

  const publicPage = await rawRequest(f.base, `/new/${f.token()}`, { headers: navigation });
  assert.equal(publicPage.status, 200);
  assert.match(publicPage.headers['content-type'], /text\/html/);

  assert.equal((await rawRequest(f.base, '/', { headers: navigation })).status, 200);

  const bareCrossSite = await rawRequest(f.base, `/new/${f.token()}`, {
    headers: { 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(bareCrossSite.status, 200);

  const apiWithoutNavigation = await rawRequest(f.base, '/api/me', {
    headers: { 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(apiWithoutNavigation.status, 403);

  const payload = JSON.stringify({ email: ADMIN.email, password: ADMIN.password });
  const mutation = await rawRequest(f.base, '/api/login', {
    method: 'POST',
    headers: {
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'navigate',
      Origin: f.base,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    },
    body: payload
  });
  assert.equal(mutation.status, 403);
});

test('backup/restore: missing or mismatched uploads fail loudly instead of reporting integrity ok', async t => {
  const f = await makeFixture(t);
  assert.equal((await f.submit({}, [{ buffer: JPEG, type: 'image/jpeg', name: 'lost.jpg' }])).status, 201);
  const photo = f.db.prepare('SELECT * FROM photos').get();

  const emptyUploads = join(f.dir, 'empty-uploads');
  mkdirSync(emptyUploads, { recursive: true });
  await assert.rejects(
    backupData({ dbPath: f.dbPath, uploadDir: emptyUploads, targetDir: join(f.dir, 'backup-empty') }),
    /UPLOAD_DIR|фото/i
  );
  await assert.rejects(
    backupData({ dbPath: f.dbPath, uploadDir: join(f.dir, 'no-such-uploads'), targetDir: join(f.dir, 'backup-missing') }),
    /UPLOAD_DIR|фото/i
  );

  const backupDir = join(f.dir, 'backup-good');
  const backup = await backupData({ dbPath: f.dbPath, uploadDir: f.uploadDir, targetDir: backupDir });
  assert.equal(backup.integrity, 'ok');
  assert.equal(backup.uploads, 1);
  assert.equal(mode(backupDir), 0o700);
  assert.equal(mode(join(backupDir, 'database.sqlite')), 0o600);
  assert.equal(mode(join(backupDir, 'manifest.json')), 0o600);
  assert.equal(mode(join(backupDir, 'uploads')), 0o700);
  assert.equal(mode(join(backupDir, 'uploads', photo.filename)), 0o600);

  rmSync(join(backupDir, 'uploads', photo.filename));
  await assert.rejects(
    restoreData({ backupDir, targetDir: join(f.dir, 'restore-missing') }),
    /manifest|upload|фото/i
  );
});

test('permissions: data/uploads dirs are 0700 and SQLite/WAL/SHM files are 0600', async t => {
  const f = await makeFixture(t);
  assert.equal((await f.submit({}, [{ buffer: JPEG, type: 'image/jpeg', name: 'mode.jpg' }])).status, 201);
  const photo = f.db.prepare('SELECT filename FROM photos').get();

  assert.equal(mode(join(f.dir)), 0o700);
  assert.equal(mode(f.uploadDir), 0o700);
  assert.equal(mode(f.dbPath), 0o600);
  for (const suffix of ['-wal', '-shm']) {
    const file = `${f.dbPath}${suffix}`;
    if (existsSync(file)) assert.equal(mode(file), 0o600, `${suffix} должен быть 0600`);
  }
  assert.equal(mode(join(f.uploadDir, photo.filename)), 0o600);
});

test('rate limit: a forged X-Forwarded-For does not bypass the limit when TRUST_PROXY=0', async t => {
  const f = await makeFixture(t, { trustProxy: false, publicRateLimit: { max: 1, windowMs: 60_000 } });
  const path = `/api/public/${f.token()}/tickets`;
  const first = await f.request(path, { method: 'POST', form: f.photoForm(), headers: { 'X-Forwarded-For': '198.51.100.7' } });
  assert.equal(first.status, 201);
  const forged = await f.request(path, { method: 'POST', form: f.photoForm(), headers: { 'X-Forwarded-For': '198.51.100.8' } });
  assert.equal(forged.status, 429);
});

test('ip_hash: uses a per-install salt from settings and survives an old database without one', async t => {
  const f = await makeFixture(t);
  assert.equal((await f.submit({ client_name: 'Соль 1' })).status, 201);
  const first = f.db.prepare('SELECT ip_hash FROM tickets ORDER BY id LIMIT 1').get().ip_hash;
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.notEqual(first, hash('127.0.0.1'));

  const salt = f.db.prepare("SELECT value FROM settings WHERE key='ip_hash_salt'").get().value;
  assert.match(salt, /^[0-9a-f]{64}$/);

  await f.restart();
  assert.equal((await f.submit({ client_name: 'Соль 2' })).status, 201);
  const rows = f.db.prepare('SELECT ip_hash FROM tickets ORDER BY id').all();
  assert.equal(new Set(rows.map(row => row.ip_hash)).size, 1);

  f.db.prepare("DELETE FROM settings WHERE key='ip_hash_salt'").run();
  await f.restart();
  assert.equal((await f.submit({ client_name: 'Старая база' })).status, 201);
  const restoredSalt = f.db.prepare("SELECT value FROM settings WHERE key='ip_hash_salt'").get().value;
  assert.match(restoredSalt, /^[0-9a-f]{64}$/);
});

test('bootstrap: rejects passwords that login cannot enter', t => {
  const dir = tempDir('garantiya-pass-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = {
    uploadDir: join(dir, 'uploads'),
    seedDemo: false,
    adminEmail: 'boss@example.test',
    companyName: 'ООО Тест'
  };

  assert.throws(() => createApp({ ...base, dbPath: join(dir, 'space.sqlite'), adminPassword: '  Space-Password-2026!  ' }), /пробел/);
  assert.throws(() => createApp({ ...base, dbPath: join(dir, 'long.sqlite'), adminPassword: `A${'x'.repeat(200)}` }), /200/);
  assert.throws(() => createApp({ ...base, dbPath: join(dir, 'tab.sqlite'), adminPassword: 'Tab-Password-\t2026!' }), /управляющие/);
});

test('cookies: uppercase HTTPS PUBLIC_ORIGIN still enables the Secure flag', async t => {
  const f = await makeFixture(t, { publicOrigin: 'HTTPS://Example.Test' });
  const login = await f.request('/api/login', {
    method: 'POST',
    body: { email: ADMIN.email, password: ADMIN.password }
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /; Secure/);
});

test('csv: control characters before a formula also get an apostrophe', async t => {
  const { csvCell } = await import('../server.js');
  assert(csvCell('\u0001=1').startsWith(`"'\u0001=1`));
  assert(csvCell('\u0001plain').startsWith(`"'\u0001plain`));
});
