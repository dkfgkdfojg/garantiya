import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { backupData, restoreData } from '../maintenance.js';
import { makeFixture, JPEG } from './helpers.js';

test('persistence: restart keeps tickets, events, sessions and photo files; backup/restore round-trips', async t => {
  const f = await makeFixture(t);
  assert.equal((await f.submit({ client_name: 'Постоянный клиент' }, [
    { buffer: JPEG, type: 'image/jpeg', name: 'сохранить.jpg' }
  ])).status, 201);
  const ticket = f.db.prepare('SELECT * FROM tickets').get();
  const photo = f.db.prepare('SELECT * FROM photos').get();
  const auth = await f.login();
  assert.equal((await f.request(`/api/tickets/${ticket.id}/status`, {
    method: 'POST', auth, body: { status: 'in_progress', comment: 'После перезапуска должно сохраниться.' }
  })).status, 200);
  assert.equal((await f.request(`/api/tickets/${ticket.id}/comments`, {
    method: 'POST', auth, body: { body: 'Комментарий до резервной копии.' }
  })).status, 201);

  await f.restart();
  const authAfter = await f.login();
  const detail = await f.request(`/api/tickets/${ticket.id}`, { auth: authAfter });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.status, 'in_progress');
  assert.equal(detail.body.client_name, 'Постоянный клиент');
  assert.equal(detail.body.events.length, 4);
  assert.equal(detail.body.photos.length, 1);
  const photoAfter = await fetch(`${f.base}/api/tickets/${ticket.id}/photos/${photo.id}`, {
    headers: { Cookie: authAfter.cookie }
  });
  assert.equal(photoAfter.status, 200);

  const backupDir = join(f.dir, 'backup');
  const backup = await backupData({ dbPath: f.dbPath, uploadDir: f.uploadDir, targetDir: backupDir });
  assert.equal(backup.integrity, 'ok');
  assert.equal(backup.counts.tickets, 1);
  assert.equal(backup.counts.events, 4);
  assert.equal(backup.uploads, 1);
  assert(existsSync(join(backupDir, 'database.sqlite')));
  assert(existsSync(join(backupDir, 'uploads', photo.filename)));
  const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.product, 'garantiya');
  assert.equal(manifest.counts.tickets, 1);

  const restoreDir = join(f.dir, 'restore');
  const restored = await restoreData({ backupDir, targetDir: restoreDir });
  assert.equal(restored.integrity, 'ok');
  assert.equal(restored.counts.tickets, 1);
  assert.equal(restored.counts.sessions, 0);
  assert(restored.sessionsCleared > 0);
  assert.equal(restored.uploads, 1);

  const restoredApp = createApp({
    dbPath: join(restoreDir, 'database.sqlite'),
    uploadDir: join(restoreDir, 'uploads'),
    seedDemo: false,
    adminEmail: '',
    adminPassword: '',
    companyName: ''
  });
  const restoredBase = await restoredApp.listen(0);
  try {
    const login = await fetch(`${restoredBase}/api/login`, {
      method: 'POST',
      headers: { Origin: restoredBase, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'Correct-Horse-2026!' })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const oldSession = await fetch(`${restoredBase}/api/me`, { headers: { Cookie: authAfter.cookie } });
    assert.equal(oldSession.status, 401);

    const ticketResponse = await fetch(`${restoredBase}/api/tickets/${ticket.id}`, { headers: { Cookie: cookie } });
    assert.equal(ticketResponse.status, 200);
    const body = await ticketResponse.json();
    assert.equal(body.status, 'in_progress');
    assert.equal(body.events.length, 4);

    const photoResponse = await fetch(`${restoredBase}/api/tickets/${ticket.id}/photos/${photo.id}`, {
      headers: { Cookie: cookie }
    });
    assert.equal(photoResponse.status, 200);
    assert.equal(Buffer.from(await photoResponse.arrayBuffer()).length, photo.size);
  } finally {
    await restoredApp.close();
  }

  await assert.rejects(
    backupData({ dbPath: f.dbPath, uploadDir: f.uploadDir, targetDir: backupDir }),
    /не пуста/
  );
});
