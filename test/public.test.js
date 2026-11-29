import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture } from './helpers.js';

test('public ticket: valid submission creates one scoped ticket and reveals only number/status', async t => {
  const f = await makeFixture(t);
  const token = f.token();
  const info = await f.request(`/api/public/${token}`);
  assert.equal(info.status, 200);
  assert.deepEqual(info.body, { companyName: 'Тестовый монтаж' });

  const response = await f.submit({
    client_name: 'Мария Тестова',
    phone: '+7 (900) 111-22-33',
    address: 'Санкт-Петербург, ул. Пробы, 4',
    install_date: '2026-10-12',
    description: 'Дверца шкафа провисает и задевает соседний фасад после монтажа.'
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.deepEqual(Object.keys(response.body).sort(), ['number', 'status', 'statusLabel']);
  assert.match(response.body.number, /^G-\d{4}-\d{4}$/);
  assert.equal(response.body.status, 'new');
  assert.equal(response.body.statusLabel, 'Новая');
  assert.equal(response.body.id, undefined);
  assert.equal(response.body.company_id, undefined);

  const ticket = f.db.prepare('SELECT * FROM tickets').get();
  assert.equal(ticket.client_name, 'Мария Тестова');
  assert.equal(ticket.status, 'new');
  assert.match(ticket.ip_hash, /^[0-9a-f]{64}$/);
  assert(!ticket.ip_hash.includes('127.0.0.1'));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM events WHERE type='created'").get().n, 1);
});

test('public ticket: honeypot, bad token and invalid fields are rejected', async t => {
  const f = await makeFixture(t);
  const before = f.db.prepare('SELECT count(*) AS n FROM tickets').get().n;

  const trap = await f.submit({ website: 'https://spam.example' });
  assert.equal(trap.status, 400);
  assert.match(trap.body.error, /проверка не пройдена/i);

  const badToken = await f.request(`/api/public/${'a'.repeat(32)}/tickets`, {
    method: 'POST',
    form: f.photoForm()
  });
  assert.equal(badToken.status, 404);
  assert.equal((await f.request(`/api/public/${'a'.repeat(32)}`)).status, 404);

  const invalid = [
    { client_name: '' },
    { phone: 'позвоните мне' },
    { phone: '123' },
    { description: 'коротко' },
    { install_date: '2026-02-30' },
    { install_date: '12.10.2026' },
    { address: '' }
  ];
  for (const fields of invalid) {
    const response = await f.submit(fields);
    assert.equal(response.status, 400, `${JSON.stringify(fields)} → ${response.status}`);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tickets').get().n, before);
});

test('public ticket: per-IP rate limit blocks bursts and resets after the window', async t => {
  const f = await makeFixture(t, { publicRateLimit: { max: 3, windowMs: 60_000 } });
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await f.submit({ client_name: `Клиент ${index}` })).status, 201);
  }
  const blocked = await f.submit();
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /Слишком много заявок/);
  f.advance(60_001);
  assert.equal((await f.submit({ client_name: 'После паузы' })).status, 201);
});

test('public ticket: body limit rejects oversized multipart requests', async t => {
  const f = await makeFixture(t);
  const big = Buffer.alloc(33 * 1024 * 1024, 1);
  const form = f.photoForm();
  form.append('photos', new Blob([big], { type: 'image/jpeg' }), 'huge.jpg');
  const response = await f.request(`/api/public/${f.token()}/tickets`, { method: 'POST', form });
  assert.equal(response.status, 413);
  assert.match(response.body.error, /слишком большой/i);
});


test('public ticket: TRUST_PROXY uses the forwarded client IP for rate limiting', async t => {
  const f = await makeFixture(t, { trustProxy: true, publicRateLimit: { max: 1, windowMs: 60_000 } });
  const path = `/api/public/${f.token()}/tickets`;
  const first = await f.request(path, { method: 'POST', form: f.photoForm(), headers: { 'X-Forwarded-For': '203.0.113.10, 10.0.0.1' } });
  assert.equal(first.status, 201);
  const same = await f.request(path, { method: 'POST', form: f.photoForm(), headers: { 'X-Forwarded-For': '203.0.113.10' } });
  assert.equal(same.status, 429);
  const other = await f.request(path, { method: 'POST', form: f.photoForm(), headers: { 'X-Forwarded-For': '203.0.113.11' } });
  assert.equal(other.status, 201);
  const stored = f.db.prepare('SELECT ip_hash FROM tickets ORDER BY id').all();
  assert.equal(new Set(stored.map(row => row.ip_hash)).size, 2);
});
