import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture, JPEG } from './helpers.js';

test('tickets: statuses, comments, history, stats, search/filter/sort and exports', async t => {
  const f = await makeFixture(t, { overdueDays: 1 / 24 });
  const first = await f.submit({
    client_name: '=HYPERLINK("https://evil.example")',
    address: 'Москва, "Тестовая", 1',
    description: 'Строка 1\nСтрока 2, =SUM(1,2) — проверка формул.'
  }, [{ buffer: JPEG, type: 'image/jpeg', name: 'фото.jpg' }]);
  assert.equal(first.status, 201);
  const ticket = f.db.prepare('SELECT * FROM tickets').get();
  const photo = f.db.prepare('SELECT * FROM photos').get();
  const auth = await f.login();

  let list = await f.request('/api/tickets', { auth });
  assert.equal(list.status, 200);
  assert.equal(list.body.tickets.length, 1);
  assert.deepEqual(
    { open: list.body.stats.open, overdue: list.body.stats.overdue, total: list.body.stats.total },
    { open: 1, overdue: 0, total: 1 }
  );
  assert.equal(list.body.tickets[0].photoCount, 1);
  assert.equal(list.body.tickets[0].statusLabel, 'Новая');

  f.advance(2 * 3600 * 1000);
  list = await f.request('/api/tickets', { auth });
  assert.equal(list.body.stats.overdue, 1);

  let detail = await f.request(`/api/tickets/${ticket.id}`, { auth });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.client_name, '=HYPERLINK("https://evil.example")');
  assert.equal(detail.body.events[0].type, 'created');
  assert.equal(detail.body.photos.length, 1);

  const invalidStart = await f.request(`/api/tickets/${ticket.id}/status`, {
    method: 'POST',
    auth,
    body: { status: 'resolved' }
  });
  assert.equal(invalidStart.status, 409);

  let changed = await f.request(`/api/tickets/${ticket.id}/status`, {
    method: 'POST',
    auth,
    body: { status: 'in_progress', comment: 'Мастер выедет в четверг.' }
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.status, 'in_progress');
  assert.equal(changed.body.events.at(-1).type, 'status');
  assert.equal(changed.body.events.at(-1).fromStatus, 'new');
  assert.equal(changed.body.events.at(-1).toStatus, 'in_progress');
  assert.equal(changed.body.events.at(-1).comment, 'Мастер выедет в четверг.');

  assert.equal((await f.request(`/api/tickets/${ticket.id}/status`, { method: 'POST', auth, body: { status: 'waiting_client' } })).status, 200);
  changed = await f.request(`/api/tickets/${ticket.id}/status`, { method: 'POST', auth, body: { status: 'resolved' } });
  assert.equal(changed.status, 200);
  assert.equal((await f.request(`/api/tickets/${ticket.id}/status`, { method: 'POST', auth, body: { status: 'in_progress' } })).status, 409);

  const comment = await f.request(`/api/tickets/${ticket.id}/comments`, {
    method: 'POST',
    auth,
    body: { body: 'Клиент подтвердил, что зазор устранён.' }
  });
  assert.equal(comment.status, 201);
  assert.equal(comment.body.events.at(-1).type, 'comment');
  assert.equal(comment.body.events.at(-1).comment, 'Клиент подтвердил, что зазор устранён.');
  assert.equal(comment.body.events.at(-1).author, 'admin@example.test');
  assert.equal((await f.request(`/api/tickets/${ticket.id}/comments`, { method: 'POST', auth, body: { body: '   ' } })).status, 400);

  const resolved = await f.request('/api/tickets?status=resolved', { auth });
  assert.equal(resolved.body.tickets.length, 1);
  assert.equal((await f.request('/api/tickets?status=new', { auth })).body.tickets.length, 0);
  assert.equal((await f.request('/api/tickets?search=HYPERLINK', { auth })).body.tickets.length, 1);
  assert.equal((await f.request('/api/tickets?search=нет-такого', { auth })).body.tickets.length, 0);
  assert.equal((await f.request('/api/tickets?status=hacked', { auth })).status, 400);

  const second = await f.submit({ client_name: 'Второй клиент', description: 'Вторая синтетическая заявка для сортировки.' });
  assert.equal(second.status, 201);
  const desc = await f.request('/api/tickets?sort=desc', { auth });
  const asc = await f.request('/api/tickets?sort=asc', { auth });
  assert.equal(desc.body.tickets[0].client_name, 'Второй клиент');
  assert.equal(asc.body.tickets[0].client_name, '=HYPERLINK("https://evil.example")');

  const csv = await f.request('/api/export.csv', { auth });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const csvBytes = Buffer.from(await (await fetch(`${f.base}/api/export.csv`, { headers: { Cookie: auth.cookie } })).arrayBuffer());
  assert.deepEqual([...csvBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert(csv.raw.includes('"\'=HYPERLINK(""https://evil.example"")"'));
  assert(csv.raw.includes('"number","status","client_name"'));
  assert(csv.raw.includes('"resolved"'));

  const json = await f.request('/api/export.json', { auth });
  assert.equal(json.status, 200);
  assert.equal(json.body.format, 1);
  assert.equal(json.body.company, 'Тестовый монтаж');
  assert.equal(json.body.tickets.length, 2);
  const exported = json.body.tickets.find(item => item.id === ticket.id);
  assert.equal(exported.status, 'resolved');
  assert.equal(exported.photos.length, 1);
  assert(exported.comments.some(item => item.comment.includes('зазор устранён')));
  assert.equal(exported.ip_hash, undefined);

  const ownPhoto = await fetch(`${f.base}/api/tickets/${ticket.id}/photos/${photo.id}`, { headers: { Cookie: auth.cookie } });
  assert.equal(ownPhoto.status, 200);
});

test('tickets: a user from another company cannot read, mutate, export or see photos', async t => {
  const f = await makeFixture(t);
  assert.equal((await f.submit({}, [{ buffer: JPEG, type: 'image/jpeg', name: 'photo.jpg' }])).status, 201);
  const ticket = f.db.prepare('SELECT * FROM tickets').get();
  const photo = f.db.prepare('SELECT * FROM photos').get();
  const admin = await f.login();

  f.addCompany('second@example.test', 'Second-Company-2026!');
  const second = await f.login('second@example.test', 'Second-Company-2026!');

  assert.equal((await f.request(`/api/tickets/${ticket.id}`, { auth: second })).status, 404);
  assert.equal((await f.request(`/api/tickets/${ticket.id}/status`, { method: 'POST', auth: second, body: { status: 'in_progress' } })).status, 404);
  assert.equal((await f.request(`/api/tickets/${ticket.id}/comments`, { method: 'POST', auth: second, body: { body: 'Чужой комментарий' } })).status, 404);
  assert.equal((await fetch(`${f.base}/api/tickets/${ticket.id}/photos/${photo.id}`, { headers: { Cookie: second.cookie } })).status, 404);

  const list = await f.request('/api/tickets', { auth: second });
  assert.equal(list.body.tickets.length, 0);
  assert.equal(list.body.stats.total, 0);
  const exported = await f.request('/api/export.json', { auth: second });
  assert.equal(exported.body.tickets.length, 0);

  assert.equal((await f.request('/api/tickets', { auth: admin })).body.tickets.length, 1);
});
