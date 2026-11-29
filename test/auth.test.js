import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { makeFixture, ADMIN } from './helpers.js';

test('auth: wrong password, successful login, exact cookie flags', async t => {
  const f = await makeFixture(t);
  const bad = await f.request('/api/login', {
    method: 'POST',
    body: { email: ADMIN.email, password: 'definitely-wrong' }
  });
  assert.equal(bad.status, 401);
  assert.match(bad.body.error, /Неверный email или пароль/);

  const good = await f.request('/api/login', {
    method: 'POST',
    body: { email: ADMIN.email.toUpperCase(), password: ADMIN.password }
  });
  assert.equal(good.status, 200);
  const cookie = good.headers.get('set-cookie');
  assert.match(cookie, /garantiya_session=[A-Za-z0-9_-]{43}/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\//);
  assert.equal(good.body.email, ADMIN.email);
  assert.equal(good.body.companyName, ADMIN.company);
  assert.match(good.body.csrf, /^[A-Za-z0-9_-]{43}$/);

  const me = await f.request('/api/me', { auth: { cookie: cookie.split(';')[0], csrf: good.body.csrf } });
  assert.equal(me.status, 200);
  assert.equal(me.body.email, ADMIN.email);
  assert.equal(me.body.csrf, good.body.csrf);
});

test('auth: CSRF is required on mutations and Origin/Host checks are exact', async t => {
  const f = await makeFixture(t);
  const submitted = await f.submit();
  assert.equal(submitted.status, 201);
  const ticket = f.db.prepare('SELECT * FROM tickets').get();
  const auth = await f.login();

  const withoutCsrf = await f.request(`/api/tickets/${ticket.id}/comments`, {
    method: 'POST',
    auth,
    body: { body: 'Комментарий' },
    headers: { 'X-CSRF-Token': '' }
  });
  assert.equal(withoutCsrf.status, 403);
  assert.match(withoutCsrf.body.error, /CSRF/);

  const badCsrf = await f.request(`/api/tickets/${ticket.id}/comments`, {
    method: 'POST',
    auth,
    body: { body: 'Комментарий' },
    headers: { 'X-CSRF-Token': 'wrong-token' }
  });
  assert.equal(badCsrf.status, 403);

  const badOrigin = await f.request(`/api/tickets/${ticket.id}/comments`, {
    method: 'POST',
    auth,
    body: { body: 'Комментарий' },
    headers: { Origin: 'https://evil.example' }
  });
  assert.equal(badOrigin.status, 403);

  const noOrigin = await f.request(`/api/tickets/${ticket.id}/comments`, {
    method: 'POST',
    auth,
    body: { body: 'Комментарий' },
    headers: { Origin: '' }
  });
  assert.equal(noOrigin.status, 403);

  const badOriginLogin = await f.request('/api/login', {
    method: 'POST',
    body: { email: ADMIN.email, password: ADMIN.password },
    headers: { Origin: 'https://evil.example' }
  });
  assert.equal(badOriginLogin.status, 403);

  const hostileHost = await new Promise((resolve, reject) => {
    http.get(`${f.base}/api/me`, { headers: { Host: 'evil.example', Cookie: auth.cookie } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(hostileHost, 403);

  const crossSite = await f.request('/api/me', { auth, headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
});

test('auth: logout invalidates the session and expiry is enforced', async t => {
  const f = await makeFixture(t);
  const auth = await f.login();
  assert.equal((await f.request('/api/me', { auth })).status, 200);

  const logout = await f.request('/api/logout', { method: 'POST', auth, body: {} });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await f.request('/api/me', { auth })).status, 401);

  const second = await f.login();
  f.advance(8 * 3600 * 1000 + 1000);
  assert.equal((await f.request('/api/me', { auth: second })).status, 401);
});

test('auth: repeated failed logins are throttled per IP', async t => {
  const f = await makeFixture(t, { loginRateLimit: { max: 3, windowMs: 60_000 } });
  for (let index = 0; index < 3; index += 1) {
    const response = await f.request('/api/login', {
      method: 'POST',
      body: { email: ADMIN.email, password: 'wrong-password' }
    });
    assert.equal(response.status, 401);
  }
  const blocked = await f.request('/api/login', {
    method: 'POST',
    body: { email: ADMIN.email, password: ADMIN.password }
  });
  assert.equal(blocked.status, 429);
  f.advance(60_001);
  await f.login();
});
