import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixture, JPEG, PNG, WEBP, EXE, SVG, TEXT } from './helpers.js';

test('photos: JPEG, PNG and WebP pass magic-byte checks, are stored randomly and only admins can read them', async t => {
  const f = await makeFixture(t);
  const response = await f.submit({}, [
    { buffer: JPEG, type: 'image/jpeg', name: 'окно.jpg' },
    { buffer: PNG, type: 'image/png', name: 'щель.png' },
    { buffer: WEBP, type: 'image/webp', name: 'петля.webp' }
  ]);
  assert.equal(response.status, 201, JSON.stringify(response.body));

  const ticket = f.db.prepare('SELECT * FROM tickets').get();
  const photos = f.db.prepare('SELECT * FROM photos WHERE ticket_id=? ORDER BY id').all(ticket.id);
  assert.equal(photos.length, 3);
  assert.deepEqual(photos.map(photo => photo.mime), ['image/jpeg', 'image/png', 'image/webp']);
  for (const photo of photos) {
    assert.match(photo.filename, /^[0-9a-f]{32}\.(jpg|png|webp)$/);
    assert(existsSync(join(f.uploadDir, photo.filename)));
    assert.equal(readFileSync(join(f.uploadDir, photo.filename)).length, photo.size);
  }
  assert.equal(new Set(photos.map(photo => photo.filename)).size, 3);

  const auth = await f.login();
  for (const [index, photo] of photos.entries()) {
    const photoResponse = await fetch(`${f.base}/api/tickets/${ticket.id}/photos/${photo.id}`, {
      headers: { Cookie: auth.cookie }
    });
    assert.equal(photoResponse.status, 200);
    assert.equal(photoResponse.headers.get('content-type'), photo.mime);
    const data = Buffer.from(await photoResponse.arrayBuffer());
    assert.deepEqual(data, [JPEG, PNG, WEBP][index]);
  }
  const anonymous = await fetch(`${f.base}/api/tickets/${ticket.id}/photos/${photos[0].id}`);
  assert.equal(anonymous.status, 401);

  const list = await f.request('/api/tickets', { auth });
  assert.equal(list.body.tickets[0].photoCount, 3);
});

test('photos: executables, SVG, fake content types and mismatched types are rejected', async t => {
  const f = await makeFixture(t);
  const cases = [
    { buffer: EXE, type: 'image/jpeg', name: 'virus.jpg' },
    { buffer: SVG, type: 'image/svg+xml', name: 'icon.svg' },
    { buffer: TEXT, type: 'image/jpeg', name: 'fake.jpg' },
    { buffer: PNG, type: 'image/jpeg', name: 'wrong-type.jpg' }
  ];
  for (const photo of cases) {
    const response = await f.submit({}, [photo]);
    assert.equal(response.status, 400, `${photo.name} → ${response.status}`);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tickets').get().n, 0);
});

test('photos: file size and count limits are enforced', async t => {
  const f = await makeFixture(t);
  const tooBig = Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]);
  const bigResponse = await f.submit({}, [{ buffer: tooBig, type: 'image/jpeg', name: 'too-big.jpg' }]);
  assert.equal(bigResponse.status, 413);

  const six = Array.from({ length: 6 }, (_, index) => ({ buffer: JPEG, type: 'image/jpeg', name: `${index}.jpg` }));
  const sixResponse = await f.submit({}, six);
  assert.equal(sixResponse.status, 400);
  assert.match(sixResponse.body.error, /не больше 5/);

  const five = Array.from({ length: 5 }, (_, index) => ({ buffer: JPEG, type: 'image/jpeg', name: `${index}.jpg` }));
  assert.equal((await f.submit({}, five)).status, 201);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM photos').get().n, 5);
});
