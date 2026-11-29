import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { passwordHash, TINY_PNG } from '../db.js';

export const ADMIN = {
  email: 'admin@example.test',
  password: 'Correct-Horse-2026!',
  company: 'Тестовый монтаж'
};

export const PNG = Buffer.concat([TINY_PNG, Buffer.alloc(64, 7)]);
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 3)]);
export const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(96, 4)]);
export const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(128, 0)]);
export const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
export const TEXT = Buffer.from('This is definitely not an image, just plain text.');

export const FIELDS = {
  client_name: 'Иван Петров',
  phone: '+7 900 123-45-67',
  address: 'Москва, ул. Тестовая, 1, кв. 2',
  install_date: '2026-11-01',
  description: 'После монтажа обнаружен зазор в углу рамы. Прошу осмотреть и устранить.',
  website: ''
};

export async function makeFixture(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'garantiya-test-'));
  const dbPath = join(dir, 'test.sqlite');
  const uploadDir = join(dir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });
  let now = Date.now();
  const options = {
    dbPath,
    uploadDir,
    seedDemo: false,
    adminEmail: ADMIN.email,
    adminPassword: ADMIN.password,
    companyName: ADMIN.company,
    clock: () => now,
    publicRateLimit: { max: 20, windowMs: 10 * 60 * 1000 },
    loginRateLimit: { max: 12, windowMs: 10 * 60 * 1000 },
    ...overrides
  };
  let app = createApp(options);
  let base = await app.listen(0);

  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  function token() {
    return app.db.prepare("SELECT value FROM settings WHERE key='public_token' ORDER BY company_id LIMIT 1").get().value;
  }

  async function request(path, { method = 'GET', body, form, auth, headers = {} } = {}) {
    const h = { Accept: 'application/json', ...headers };
    let payload;
    if (form !== undefined) {
      payload = form;
    } else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    if (!['GET', 'HEAD'].includes(method) && !Object.prototype.hasOwnProperty.call(h, 'Origin')) h.Origin = base;
    if (auth) {
      h.Cookie = auth.cookie;
      if (!['GET', 'HEAD'].includes(method) && !Object.prototype.hasOwnProperty.call(h, 'X-CSRF-Token')) {
        h['X-CSRF-Token'] = auth.csrf;
      }
    }
    const response = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const contentType = response.headers.get('content-type') ?? '';
    const raw = await response.text();
    let parsed = raw;
    if (contentType.startsWith('application/json') && raw) parsed = JSON.parse(raw);
    return { status: response.status, body: parsed, raw, headers: response.headers };
  }

  async function login(email = ADMIN.email, password = ADMIN.password) {
    const response = await request('/api/login', { method: 'POST', body: { email, password } });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return {
      cookie: response.headers.get('set-cookie').split(';')[0],
      csrf: response.body.csrf
    };
  }

  function photoForm(fields = {}, photos = []) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...FIELDS, ...fields })) form.set(key, value ?? '');
    for (const photo of photos) {
      form.append('photos', new Blob([photo.buffer], { type: photo.type ?? 'image/jpeg' }), photo.name ?? 'photo.jpg');
    }
    return form;
  }

  function submit(fields = {}, photos = []) {
    return request(`/api/public/${token()}/tickets`, { method: 'POST', form: photoForm(fields, photos) });
  }

  function addCompany(email, password = 'Second-Company-2026!') {
    const stamp = Date.now();
    const id = Number(app.db.prepare('INSERT INTO companies(name,created) VALUES(?,?)')
      .run('Вторая тестовая компания', stamp).lastInsertRowid);
    app.db.prepare('INSERT INTO settings(company_id,key,value) VALUES(?,?,?)')
      .run(id, 'public_token', `second-company-public-token-${id}-0001`);
    app.db.prepare('INSERT INTO users(company_id,email,password,created) VALUES(?,?,?,?)')
      .run(id, email, passwordHash(password), stamp);
    return id;
  }

  return {
    dir,
    dbPath,
    uploadDir,
    request,
    login,
    submit,
    photoForm,
    addCompany,
    token,
    get base() { return base; },
    get db() { return app.db; },
    get app() { return app; },
    advance(ms) { now += ms; },
    async restart() {
      await app.close();
      app = createApp(options);
      base = await app.listen(0);
    }
  };
}

export function tempDir(prefix = 'garantiya-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

