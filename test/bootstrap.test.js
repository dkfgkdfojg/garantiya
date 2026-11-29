import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { demoCredentials } from '../db.js';
import { tempDir } from './helpers.js';

test('production bootstrap refuses to start without ADMIN_* and COMPANY_NAME', t => {
  const dir = tempDir('garantiya-boot-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.throws(() => createApp({
    dbPath: join(dir, 'empty.sqlite'),
    uploadDir: join(dir, 'uploads'),
    seedDemo: false,
    adminEmail: '',
    adminPassword: '',
    companyName: ''
  }), /ADMIN_EMAIL, ADMIN_PASSWORD, COMPANY_NAME/);

  assert.throws(() => createApp({
    dbPath: join(dir, 'no-password.sqlite'),
    uploadDir: join(dir, 'uploads'),
    seedDemo: false,
    adminEmail: 'boss@example.test',
    adminPassword: '',
    companyName: 'ООО Тест'
  }), /ADMIN_PASSWORD/);

  assert.throws(() => createApp({
    dbPath: join(dir, 'no-company.sqlite'),
    uploadDir: join(dir, 'uploads'),
    seedDemo: false,
    adminEmail: 'boss@example.test',
    adminPassword: 'Long-Password-2026!',
    companyName: ''
  }), /COMPANY_NAME/);

  assert.throws(() => createApp({
    dbPath: join(dir, 'bad-token.sqlite'),
    uploadDir: join(dir, 'uploads'),
    seedDemo: false,
    adminEmail: 'boss@example.test',
    adminPassword: 'Long-Password-2026!',
    companyName: 'ООО Тест',
    publicToken: 'short'
  }), /PUBLIC_TOKEN/);
});

test('production bootstrap creates admin, company and a working public token', async t => {
  const dir = tempDir('garantiya-boot-');
  const dbPath = join(dir, 'prod.sqlite');
  const uploadDir = join(dir, 'uploads');
  const publicToken = 'fixed-public-token-1234567890';
  let app = createApp({
    dbPath,
    uploadDir,
    seedDemo: false,
    adminEmail: 'Boss@Example.Test',
    adminPassword: 'Long-Password-2026!',
    companyName: 'ООО Тест-Монтаж',
    publicToken
  });
  let base = await app.listen(0);
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  const admin = app.db.prepare('SELECT * FROM users').get();
  assert.equal(admin.email, 'boss@example.test');
  assert.notEqual(admin.password, 'Long-Password-2026!');
  assert.match(admin.password, /^scrypt\$/);
  assert.equal(app.db.prepare('SELECT name FROM companies').get().name, 'ООО Тест-Монтаж');
  assert.equal(app.db.prepare("SELECT value FROM settings WHERE key='public_token'").get().value, publicToken);

  const publicInfo = await fetch(`${base}/api/public/${publicToken}`);
  assert.equal(publicInfo.status, 200);
  assert.deepEqual(await publicInfo.json(), { companyName: 'ООО Тест-Монтаж' });

  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'boss@example.test', password: 'Long-Password-2026!' })
  });
  assert.equal(login.status, 200);
  const session = login.headers.get('set-cookie');
  assert.match(session, /HttpOnly/);
  assert.match(session, /SameSite=Strict/);

  await app.close();
  app = createApp({
    dbPath,
    uploadDir,
    seedDemo: false,
    adminEmail: '',
    adminPassword: '',
    companyName: ''
  });
  base = await app.listen(0);
  assert.equal(app.db.prepare("SELECT value FROM settings WHERE key='public_token'").get().value, publicToken);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
});

test('a generated public token is random, persistent and not derived from the admin password', async t => {
  const dir = tempDir('garantiya-boot-');
  const dbPath = join(dir, 'generated.sqlite');
  const uploadDir = join(dir, 'uploads');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let app = createApp({
    dbPath,
    uploadDir,
    seedDemo: false,
    adminEmail: 'owner@example.test',
    adminPassword: 'Another-Long-Password-2026!',
    companyName: 'ИП Мастер',
    publicToken: ''
  });
  const token = app.db.prepare("SELECT value FROM settings WHERE key='public_token'").get().value;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert(!token.includes('Another'));
  await app.close();
  app = createApp({
    dbPath,
    uploadDir,
    seedDemo: false,
    adminEmail: '',
    adminPassword: '',
    companyName: ''
  });
  assert.equal(app.db.prepare("SELECT value FROM settings WHERE key='public_token'").get().value, token);
  await app.close();
});


test('SEED_DEMO=1 creates synthetic demo company, admin and tickets without exposing a real person', async t => {
  const dir = tempDir('garantiya-demo-');
  const uploadDir = join(dir, 'uploads');
  const app = createApp({ dbPath: join(dir, 'demo.sqlite'), uploadDir, seedDemo: true });
  const base = await app.listen(0);
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(app.db.prepare('SELECT name FROM companies').get().name, demoCredentials.company);
  assert.equal(app.db.prepare('SELECT email FROM users').get().email, demoCredentials.email);
  assert(app.db.prepare('SELECT count(*) AS n FROM tickets').get().n >= 5);
  assert(app.db.prepare('SELECT count(*) AS n FROM photos').get().n >= 1);
  const photo = app.db.prepare('SELECT filename FROM photos').get();
  assert(existsSync(join(uploadDir, photo.filename)));

  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: demoCredentials.email, password: demoCredentials.password })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const list = await fetch(`${base}/api/tickets`, { headers: { Cookie: cookie } });
  assert.equal(list.status, 200);
  const body = await list.json();
  assert(body.tickets.length >= 5);
  assert(body.tickets.every(ticket => ticket.client_name !== 'Реальный клиент'));
});
