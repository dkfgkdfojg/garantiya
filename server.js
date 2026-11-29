import http from 'node:http';
import { isIP } from 'node:net';
import { readFileSync, writeFileSync, unlinkSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, join, basename } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  openDatabase, transaction, randomToken, hash, saltedIpHash, ensureInstallSalt, passwordMatches,
  STATUSES, STATUS_LABELS, OPEN_STATUSES, TRANSITIONS
} from './db.js';

const root = dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 32 * 1024 * 1024;
const MAX_FILE = 5 * 1024 * 1024;
const MAX_FILES = 5;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new HttpError(status, message); };

function text(value, name, max, { min = 0, required = true, multiline = false } = {}) {
  if (typeof value !== 'string' || value.length > max) fail(400, `${name}: проверь текст (до ${max} символов).`);
  const cleaned = value.trim();
  if (required && !cleaned) fail(400, `${name}: заполни поле.`);
  if (cleaned.length < min) fail(400, `${name}: минимум ${min} символов.`);
  const forbidden = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/ : /[\u0000-\u001f\u007f]/;
  if (forbidden.test(value)) fail(400, `${name}: недопустимые символы.`);
  return cleaned;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

export function csvCell(value) {
  let s = String(value ?? '');
  if (/^[\s\u0000-\u001f\u007f]*[=+\-@]/.test(s) || /^[\u0000-\u001f\u007f]/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}

function cookieValue(req, name) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function normalizeCookieToken(token) {
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : '';
}

function validatePublicInput(fields) {
  if (String(fields.website ?? '').trim()) fail(400, 'Форма не отправлена: проверка не пройдена.');
  const clientName = text(fields.client_name, 'Имя', 120, { min: 2 });
  const phone = text(fields.phone, 'Телефон', 40, { min: 5 });
  if (!/^[+0-9()\-\s.]+$/.test(phone)) fail(400, 'Телефон: используй цифры, пробелы, +, скобки, дефис или точку.');
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 5 || digits.length > 15) fail(400, 'Телефон: нужно от 5 до 15 цифр.');
  const address = text(fields.address, 'Адрес', 300, { min: 3 });
  const description = text(fields.description, 'Описание проблемы', 4000, { min: 10, multiline: true });
  let installDate = text(fields.install_date ?? '', 'Дата монтажа', 10, { required: false });
  if (installDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(installDate)) fail(400, 'Дата монтажа: формат ГГГГ-ММ-ДД.');
    const parsed = new Date(`${installDate}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== installDate) fail(400, 'Дата монтажа: такой даты не существует.');
    if (parsed.getUTCFullYear() < 2000 || parsed.getUTCFullYear() > 2100) fail(400, 'Дата монтажа: год должен быть между 2000 и 2100.');
  }
  return { clientName, phone, address, description, installDate: installDate || null };
}

function detectImage(buffer) {
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(png)) return { mime: 'image/png', ext: 'png' };
  if (buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

export function validatePhotos(files) {
  if (files.length > MAX_FILES) fail(400, `Можно приложить не больше ${MAX_FILES} фото.`);
  const accepted = [];
  for (const file of files) {
    if (!file.data?.length) continue;
    if (file.data.length > MAX_FILE) fail(413, 'Каждое фото должно быть не больше 5 МБ.');
    if (file.data.length < 12) fail(400, 'Файл повреждён или слишком мал.');
    const detected = detectImage(file.data);
    if (!detected) fail(400, 'Фото должно быть JPEG, PNG или WebP. Проверь формат файла.');
    const declared = String(file.contentType ?? '').split(';')[0].trim().toLowerCase();
    if (declared && declared !== 'application/octet-stream' && declared !== detected.mime) {
      fail(400, 'Тип файла не совпадает с содержимым. Загрузи настоящее JPEG, PNG или WebP фото.');
    }
    accepted.push({ ...file, mime: detected.mime, ext: detected.ext });
  }
  return accepted;
}

function parseMultipart(buffer, contentType) {
  const match = /^multipart\/form-data;(?:[\s\S]*?)boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType ?? ''));
  if (!match) fail(415, 'Отправь форму как multipart/form-data.');
  const boundary = (match[1] ?? match[2] ?? '').trim();
  if (!/^[A-Za-z0-9'()+_,./:=?-]{1,200}$/.test(boundary)) fail(400, 'Некорректная граница формы.');
  const delimiter = Buffer.from(`--${boundary}`);
  let cursor = buffer.indexOf(delimiter);
  if (cursor !== 0) fail(400, 'Некорректная multipart-форма.');
  cursor += delimiter.length;
  const fields = {};
  const files = [];
  let parts = 0;

  while (cursor < buffer.length) {
    if (buffer[cursor] === 0x2d && buffer[cursor + 1] === 0x2d) break;
    if (buffer[cursor] === 0x0d && buffer[cursor + 1] === 0x0a) cursor += 2;
    else fail(400, 'Повреждённая multipart-форма.');

    if (++parts > 20) fail(400, 'Слишком много частей формы.');
    const headerEnd = buffer.indexOf('\r\n\r\n', cursor);
    if (headerEnd === -1) fail(400, 'Повреждённые заголовки файла.');
    const rawHeaders = buffer.subarray(cursor, headerEnd).toString('utf8');
    cursor = headerEnd + 4;
    const next = buffer.indexOf(Buffer.from(`\r\n--${boundary}`), cursor);
    if (next === -1) fail(400, 'Форма оборвана.');
    const data = buffer.subarray(cursor, next);
    cursor = next + 2 + delimiter.length;

    const disposition = rawHeaders.split(/\r?\n/).find(line => /^content-disposition:/i.test(line)) ?? '';
    const name = /(?:^|;)\s*name="([^"]*)"/i.exec(disposition)?.[1];
    if (!name) fail(400, 'У части формы нет имени.');
    const filenameMatch = /(?:^|;)\s*filename="([^"]*)"/i.exec(disposition);
    const contentTypeLine = rawHeaders.split(/\r?\n/).find(line => /^content-type:/i.test(line)) ?? '';
    const partType = contentTypeLine.slice(contentTypeLine.indexOf(':') + 1).trim();

    if (filenameMatch) {
      if (filenameMatch[1] === '' && data.length === 0) continue;
      files.push({
        field: name,
        originalName: basename(filenameMatch[1].replaceAll('\\', '/')).slice(0, 200) || 'photo',
        contentType: partType,
        data: Buffer.from(data)
      });
    } else {
      if (data.length > 20_000) fail(413, 'Текстовое поле слишком большое.');
      fields[name] = data.toString('utf8');
    }
  }
  return { fields, files };
}

async function readRaw(req, max) {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(declared) && declared > max) {
    req.resume();
    fail(413, `Запрос слишком большой (максимум ${Math.floor(max / 1024 / 1024)} МБ).`);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) {
      req.resume();
      fail(413, `Запрос слишком большой (максимум ${Math.floor(max / 1024 / 1024)} МБ).`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, max = 65536) {
  if (!/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] ?? ''))) fail(415, 'Используй application/json.');
  const raw = await readRaw(req, max);
  try {
    const body = JSON.parse(raw.toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return body;
  } catch {
    fail(400, 'Некорректный JSON.');
  }
}

function iso(value) {
  return value ? new Date(Number(value)).toISOString() : '';
}

function parseTicketFilters(params) {
  const status = String(params.get('status') ?? '').trim();
  if (status && !STATUSES.includes(status)) fail(400, 'Неизвестный статус в фильтре.');
  const sort = String(params.get('sort') ?? 'desc');
  if (!['asc', 'desc'].includes(sort)) fail(400, 'Сортировка: asc или desc.');
  const search = String(params.get('search') ?? '').trim().slice(0, 200);
  return { status, sort, search };
}

export function createApp(options = {}) {
  const dbPath = resolve(options.dbPath ?? process.env.DB_PATH ?? join(root, 'data/garantiya.sqlite'));
  const uploadDir = resolve(options.uploadDir ?? process.env.UPLOAD_DIR ?? join(root, 'data/uploads'));
  mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
  try { chmodSync(uploadDir, 0o700); } catch {}
  const db = options.db ?? openDatabase(dbPath, {
    seedDemo: options.seedDemo,
    adminEmail: options.adminEmail,
    adminPassword: options.adminPassword,
    companyName: options.companyName,
    publicToken: options.publicToken,
    uploadDir,
    clock: options.clock
  });
  const clock = options.clock ?? Date.now;
  const publicOrigin = String(options.publicOrigin ?? process.env.PUBLIC_ORIGIN ?? '').replace(/\/$/, '');
  let publicOriginUrl = null;
  if (publicOrigin) {
    try { publicOriginUrl = new URL(publicOrigin); } catch { throw Error('PUBLIC_ORIGIN должен быть абсолютным URL.'); }
  }
  const cookieSecure = options.cookieSecure ?? (process.env.COOKIE_SECURE === '1' || publicOriginUrl?.protocol === 'https:');
  const ipSalt = ensureInstallSalt(db);
  const ipKey = ip => saltedIpHash(ip, ipSalt);
  const maxBody = options.maxBody ?? MAX_BODY;
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === '1';
  const overdueDays = Number(options.overdueDays ?? process.env.OVERDUE_DAYS ?? 7);
  if (!Number.isFinite(overdueDays) || overdueDays <= 0) throw Error('OVERDUE_DAYS должен быть положительным числом.');
  const publicLimit = { max: 5, windowMs: 10 * 60 * 1000, ...(options.publicRateLimit ?? {}) };
  const loginLimit = { max: 12, windowMs: 10 * 60 * 1000, ...(options.loginRateLimit ?? {}) };

  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  for (const host of String(options.allowedHosts ?? process.env.ALLOWED_HOSTS ?? '').split(',')) {
    const value = host.trim().toLowerCase();
    if (value) allowedHosts.add(value);
  }
  if (publicOrigin) {
    try { allowedHosts.add(new URL(publicOrigin).hostname.toLowerCase()); } catch { throw Error('PUBLIC_ORIGIN должен быть абсолютным URL.'); }
  }
  let expectedOrigin = '';
  if (publicOrigin) {
    try { expectedOrigin = new URL(publicOrigin).origin; } catch { throw Error('PUBLIC_ORIGIN должен быть абсолютным URL.'); }
  }

  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  const publicAttempts = new Map();
  const loginAttempts = new Map();

  function rateLimit(map, key, limit, now, message) {
    const fresh = (map.get(key) ?? []).filter(time => time > now - limit.windowMs);
    if (fresh.length >= limit.max) {
      map.set(key, fresh);
      fail(429, message);
    }
    fresh.push(now);
    map.set(key, fresh);
    if (map.size > 5000) {
      for (const [entry, times] of map) {
        if (!times.some(time => time > now - limit.windowMs)) map.delete(entry);
      }
    }
  }

  function hostnameOf(hostHeader) {
    try { return new URL(`http://${hostHeader}`).hostname.toLowerCase(); } catch { return ''; }
  }

  function clientIp(req) {
    if (trustProxy) {
      const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
      if (isIP(forwarded)) return forwarded;
    }
    return req.socket.remoteAddress ?? 'unknown';
  }

  function companyByToken(token) {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) return null;
    return one(
      `SELECT c.id, c.name FROM companies c JOIN settings s ON s.company_id=c.id AND s.key='public_token' WHERE s.value=?`,
      token
    );
  }

  function currentUser(req) {
    const token = normalizeCookieToken(cookieValue(req, 'garantiya_session'));
    if (!token) return null;
    return one(
      `SELECT u.id, u.company_id, u.email, s.csrf, c.name AS company_name
       FROM sessions s JOIN users u ON u.id=s.user_id JOIN companies c ON c.id=u.company_id
       WHERE s.hash=? AND s.expires>?`,
      hash(token), clock()
    );
  }

  function event(ticketId, userId, type, { from = null, to = null, comment = null, created = clock() } = {}) {
    run(
      'INSERT INTO events(ticket_id,user_id,type,from_status,to_status,comment,created) VALUES(?,?,?,?,?,?,?)',
      ticketId, userId, type, from, to, comment, created
    );
  }

  function ownedTicket(id, user) {
    const ticket = one('SELECT * FROM tickets WHERE id=? AND company_id=?', id, user.company_id);
    if (!ticket) fail(404, 'Заявка не найдена.');
    return ticket;
  }

  function ticketSummary(row) {
    const { company_id, ip_hash, ...ticket } = row;
    return {
      ...ticket,
      statusLabel: STATUS_LABELS[ticket.status],
      photoCount: one('SELECT count(*) AS n FROM photos WHERE ticket_id=?', ticket.id).n
    };
  }

  function ticketView(row) {
    const ticket = ticketSummary(row);
    ticket.photos = all(
      'SELECT id, mime, size, original_name AS originalName, created FROM photos WHERE ticket_id=? ORDER BY id',
      row.id
    );
    ticket.events = all(
      `SELECT e.id, e.type, e.from_status AS fromStatus, e.to_status AS toStatus, e.comment, e.created, u.email AS author
       FROM events e LEFT JOIN users u ON u.id=e.user_id WHERE e.ticket_id=? ORDER BY e.id`,
      row.id
    );
    return ticket;
  }

  function stats(companyId) {
    const open = one(
      `SELECT count(*) AS n FROM tickets WHERE company_id=? AND status IN (${OPEN_STATUSES.map(() => '?').join(',')})`,
      companyId, ...OPEN_STATUSES
    ).n;
    const overdue = one(
      `SELECT count(*) AS n FROM tickets WHERE company_id=? AND status IN (${OPEN_STATUSES.map(() => '?').join(',')}) AND updated<?`,
      companyId, ...OPEN_STATUSES, clock() - overdueDays * 86400000
    ).n;
    const total = one('SELECT count(*) AS n FROM tickets WHERE company_id=?', companyId).n;
    return { open, overdue, total, overdueDays };
  }

  function listTickets(user, params, limit = 500) {
    const { status, sort, search } = parseTicketFilters(params);
    let where = 'company_id=?';
    const args = [user.company_id];
    if (status) {
      where += ' AND status=?';
      args.push(status);
    }
    if (search) {
      const escaped = search.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
      const like = `%${escaped}%`;
      where += ' AND (number LIKE ? ESCAPE \'\\\' OR client_name LIKE ? ESCAPE \'\\\' OR phone LIKE ? ESCAPE \'\\\' OR address LIKE ? ESCAPE \'\\\' OR description LIKE ? ESCAPE \'\\\')';
      args.push(like, like, like, like, like);
    }
    const tail = limit > 0 ? ` LIMIT ${Number(limit)}` : '';
    return all(`SELECT * FROM tickets WHERE ${where} ORDER BY created ${sort.toUpperCase()}, id ${sort.toUpperCase()}${tail}`, ...args);
  }

  function publicPath(user, req) {
    const token = one("SELECT value FROM settings WHERE company_id=? AND key='public_token'", user.company_id)?.value;
    const origin = expectedOrigin || `http://${req.headers.host}`;
    return { publicPath: token ? `/new/${token}` : '', publicUrl: token ? `${origin}/new/${token}` : '' };
  }

  function createTicket(companyId, fields, files, ip) {
    const input = validatePublicInput(fields);
    const photos = validatePhotos(files);
    const now = clock();
    const written = [];
    try {
      const result = transaction(db, () => {
        const id = Number(run(
          `INSERT INTO tickets(company_id,number,client_name,phone,address,install_date,description,status,ip_hash,created,updated)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          companyId, 'PENDING', input.clientName, input.phone, input.address, input.installDate,
          input.description, 'new', ipKey(ip), now, now
        ).lastInsertRowid);
        const year = new Date(now).getUTCFullYear();
        const number = `G-${year}-${String(id).padStart(4, '0')}`;
        run('UPDATE tickets SET number=? WHERE id=?', number, id);
        event(id, null, 'created', { to: 'new', comment: 'Заявка получена с публичной формы.', created: now });
        for (const photo of photos) {
          const filename = `${randomBytes(16).toString('hex')}.${photo.ext}`;
          const target = join(uploadDir, filename);
          if (!existsSync(uploadDir)) mkdirSync(uploadDir, { recursive: true });
          writeFileSync(target, photo.data, { mode: 0o600 });
          written.push(target);
          run(
            'INSERT INTO photos(ticket_id,filename,mime,size,original_name,created) VALUES(?,?,?,?,?,?)',
            id, filename, photo.mime, photo.data.length, photo.originalName, now
          );
          event(id, null, 'photo', { comment: photo.originalName, created: now });
        }
        return { id, number };
      });
      return result;
    } catch (error) {
      for (const file of written) {
        try { unlinkSync(file); } catch {}
      }
      throw error;
    }
  }

  function exportRows(user, params) {
    return listTickets(user, params, 0).map(row => {
      const view = ticketView(row);
      return {
        ...view,
        comments: view.events.filter(item => item.type === 'comment')
      };
    });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

    const send = (status, data, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(data) });
      res.end(data);
    };
    const sendJson = (status, data) => send(status, JSON.stringify(data));
    const sendFile = (file, type) => send(200, readFileSync(resolve(root, 'public', file)), `${type}; charset=utf-8`);

    try {
      const hostHeader = String(req.headers.host ?? '');
      if (!allowedHosts.has(hostnameOf(hostHeader))) fail(403, 'Хост не разрешён. Открой приложение по настроенному адресу.');

      const path = new URL(req.url, 'http://localhost').pathname;
      const mutation = !['GET', 'HEAD'].includes(req.method);
      const fetchSite = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
      const fetchMode = String(req.headers['sec-fetch-mode'] ?? '').toLowerCase();
      const isApiPath = path.startsWith('/api/') || path === '/healthz';
      const allowedCrossSiteGet = !mutation && (fetchMode === 'navigate' || !isApiPath);
      if (fetchSite === 'cross-site' && !allowedCrossSiteGet) fail(403, 'Межсайтовый запрос запрещён.');
      if (mutation) {
        const origin = (() => { try { return new URL(String(req.headers.origin ?? '')).origin; } catch { return ''; } })();
        const hostOrigin = (() => { try { return new URL(`http://${hostHeader}`).origin; } catch { return ''; } })();
        if (!origin || (origin !== hostOrigin && !(expectedOrigin && origin === expectedOrigin))) {
          fail(403, 'Origin не совпадает. Обнови страницу и повтори действие.');
        }
      }

      if (path === '/healthz' && req.method === 'GET') {
        const alive = one('SELECT 1 AS ok')?.ok === 1;
        if (!alive) fail(503, 'Проверка базы данных не пройдена.');
        return sendJson(200, { status: 'ok', database: 'ok' });
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        if (path === '/' || path === '/admin' || path === '/index.html') return sendFile('index.html', 'text/html');
        if (/^\/new\/[A-Za-z0-9_-]{20,128}$/.test(path)) return sendFile('new.html', 'text/html');
        if (path === '/style.css') return sendFile('style.css', 'text/css');
        if (path === '/app.js') return sendFile('app.js', 'text/javascript');
        if (path === '/new.js') return sendFile('new.js', 'text/javascript');
        if (path === '/favicon.svg') return sendFile('favicon.svg', 'image/svg+xml');
      }

      const publicMatch = /^\/api\/public\/([A-Za-z0-9_-]{20,128})(\/tickets)?$/.exec(path);
      if (publicMatch) {
        const company = companyByToken(publicMatch[1]);
        if (!company) fail(404, 'Публичная ссылка не найдена. Проверь адрес у подрядчика.');
        if (!publicMatch[2] && req.method === 'GET') return sendJson(200, { companyName: company.name });
        if (publicMatch[2] && req.method === 'POST') {
          rateLimit(publicAttempts, ipKey(clientIp(req)), publicLimit, clock(), 'Слишком много заявок. Попробуй позже.');
          if (!/^multipart\/form-data(?:;|$)/i.test(String(req.headers['content-type'] ?? ''))) fail(415, 'Отправь форму как multipart/form-data.');
          const raw = await readRaw(req, maxBody);
          const { fields, files } = parseMultipart(raw, req.headers['content-type']);
          const ticket = createTicket(company.id, fields, files, clientIp(req));
          return sendJson(201, { number: ticket.number, status: 'new', statusLabel: STATUS_LABELS.new });
        }
        fail(405, 'Метод не поддерживается.');
      }

      if (path === '/api/login' && req.method === 'POST') {
        rateLimit(loginAttempts, ipKey(clientIp(req)), loginLimit, clock(), 'Слишком много попыток входа. Подожди и попробуй снова.');
        const body = await readJson(req, 16 * 1024);
        const email = text(body.email, 'Email', 200).toLowerCase();
        const password = text(body.password, 'Пароль', 200);
        const user = one('SELECT * FROM users WHERE email=?', email);
        const dummy = one('SELECT password FROM users LIMIT 1')?.password ?? 'scrypt$00$00';
        const matches = passwordMatches(password, user?.password ?? dummy);
        if (!user || !matches) fail(401, 'Неверный email или пароль.');
        const token = randomToken();
        const csrf = randomToken();
        const now = clock();
        run('DELETE FROM sessions WHERE expires<=?', now);
        const old = normalizeCookieToken(cookieValue(req, 'garantiya_session'));
        if (old) run('DELETE FROM sessions WHERE hash=?', hash(old));
        run('INSERT INTO sessions(hash,user_id,csrf,expires) VALUES(?,?,?,?)', hash(token), user.id, csrf, now + 8 * 3600000);
        res.setHeader('Set-Cookie', `garantiya_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${cookieSecure ? '; Secure' : ''}`);
        const company = one('SELECT name FROM companies WHERE id=?', user.company_id);
        return sendJson(200, { csrf, email: user.email, companyName: company.name, ...publicPath({ company_id: user.company_id }, req) });
      }

      if (!path.startsWith('/api/')) fail(404, 'Страница не найдена.');

      const user = currentUser(req);
      if (!user) fail(401, 'Войди в кабинет.');
      if (mutation && !safeEqual(req.headers['x-csrf-token'] ?? '', user.csrf)) fail(403, 'Не пройдена проверка CSRF. Обнови страницу.');

      if (path === '/api/me' && req.method === 'GET') {
        return sendJson(200, {
          email: user.email,
          companyName: user.company_name,
          csrf: user.csrf,
          ...publicPath(user, req)
        });
      }

      if (path === '/api/logout' && req.method === 'POST') {
        const token = normalizeCookieToken(cookieValue(req, 'garantiya_session'));
        if (token) run('DELETE FROM sessions WHERE hash=?', hash(token));
        res.setHeader('Set-Cookie', `garantiya_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${cookieSecure ? '; Secure' : ''}`);
        return sendJson(200, { ok: true });
      }

      if (path === '/api/settings' && req.method === 'GET') {
        return sendJson(200, { companyName: user.company_name, ...publicPath(user, req) });
      }

      if (path === '/api/tickets' && req.method === 'GET') {
        const rows = listTickets(user, new URL(req.url, 'http://localhost').searchParams);
        return sendJson(200, { tickets: rows.map(ticketSummary), stats: stats(user.company_id) });
      }

      if (path === '/api/export.csv' && req.method === 'GET') {
        const rows = exportRows(user, new URL(req.url, 'http://localhost').searchParams);
        const header = ['number', 'status', 'client_name', 'phone', 'address', 'install_date', 'description', 'photos', 'comments', 'created', 'updated'];
        const body = rows.map(row => [
          row.number, row.status, row.client_name, row.phone, row.address, row.install_date ?? '',
          row.description, row.photoCount, row.comments.length, iso(row.created), iso(row.updated)
        ].map(csvCell).join(','));
        const csv = '\uFEFF' + [header.map(csvCell).join(','), ...body].join('\r\n') + '\r\n';
        res.setHeader('Content-Disposition', `attachment; filename="garantiya-tickets-${new Date(clock()).toISOString().slice(0, 10)}.csv"`);
        return send(200, csv, 'text/csv; charset=utf-8');
      }

      if (path === '/api/export.json' && req.method === 'GET') {
        const rows = exportRows(user, new URL(req.url, 'http://localhost').searchParams);
        res.setHeader('Content-Disposition', `attachment; filename="garantiya-tickets-${new Date(clock()).toISOString().slice(0, 10)}.json"`);
        return sendJson(200, {
          format: 1,
          company: user.company_name,
          exportedAt: new Date(clock()).toISOString(),
          tickets: rows
        });
      }

      const match = /^\/api\/tickets\/([1-9]\d*)(?:\/(status|comments|photos\/([1-9]\d*)))?$/.exec(path);
      if (!match) fail(404, 'Маршрут не найден.');
      const id = Number(match[1]);
      if (!Number.isSafeInteger(id)) fail(404, 'Заявка не найдена.');
      const ticket = ownedTicket(id, user);
      const action = match[2];

      if (!action && req.method === 'GET') return sendJson(200, ticketView(ticket));

      if (action?.startsWith('photos/') && req.method === 'GET') {
        const photoId = Number(match[3]);
        const photo = one('SELECT * FROM photos WHERE id=? AND ticket_id=?', photoId, ticket.id);
        if (!photo) fail(404, 'Фото не найдено.');
        const filename = basename(photo.filename);
        const target = join(uploadDir, filename);
        if (!existsSync(target)) fail(404, 'Файл фото не найден на диске.');
        const data = readFileSync(target);
        res.setHeader('Content-Type', photo.mime);
        res.setHeader('Content-Length', data.length);
        res.setHeader('Content-Disposition', `inline; filename="${photo.id}.${filename.split('.').pop()}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.writeHead(200);
        return res.end(data);
      }

      if (req.method !== 'POST') fail(405, 'Метод не поддерживается.');

      if (action === 'status') {
        const body = await readJson(req, 16 * 1024);
        if (!STATUSES.includes(body.status)) fail(400, 'Выбери допустимый статус.');
        const comment = text(body.comment ?? '', 'Комментарий к смене статуса', 1000, { required: false, multiline: true });
        transaction(db, () => {
          const current = one('SELECT status FROM tickets WHERE id=? AND company_id=?', ticket.id, user.company_id);
          if (!current) fail(404, 'Заявка не найдена.');
          if (!(TRANSITIONS[current.status] ?? []).includes(body.status)) {
            fail(409, `Нельзя перейти из статуса «${STATUS_LABELS[current.status]}» в «${STATUS_LABELS[body.status]}».`);
          }
          const now = clock();
          run('UPDATE tickets SET status=?,updated=? WHERE id=? AND company_id=?', body.status, now, ticket.id, user.company_id);
          event(ticket.id, user.id, 'status', { from: current.status, to: body.status, comment: comment || null, created: now });
        });
        return sendJson(200, ticketView(ownedTicket(ticket.id, user)));
      }

      if (action === 'comments') {
        const body = await readJson(req, 16 * 1024);
        const comment = text(body.body, 'Комментарий', 2000, { min: 1, multiline: true });
        transaction(db, () => {
          const current = one('SELECT id FROM tickets WHERE id=? AND company_id=?', ticket.id, user.company_id);
          if (!current) fail(404, 'Заявка не найдена.');
          const now = clock();
          run('UPDATE tickets SET updated=? WHERE id=? AND company_id=?', now, ticket.id, user.company_id);
          event(ticket.id, user.id, 'comment', { comment, created: now });
        });
        return sendJson(201, ticketView(ownedTicket(ticket.id, user)));
      }

      fail(404, 'Действие не найдено.');
    } catch (error) {
      if (!error.status) console.error('Request failed:', error.code ?? error.name);
      if (!req.complete) req.resume();
      if (!res.headersSent) {
        const status = error.status ?? 500;
        const message = error.status ? error.message : 'Внутренняя ошибка. Повтори запрос позже.';
        try { sendJson(status, { error: message }); } catch {}
      } else {
        res.end();
      }
    }
  });

  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  return {
    server,
    db,
    dbPath,
    uploadDir,
    listen: (port = 4180, host = process.env.HOST || '127.0.0.1') => new Promise((resolvePromise, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        const address = server.address();
        const shownHost = address.address === '0.0.0.0' || address.address === '::' ? '127.0.0.1' : address.address;
        resolvePromise(`http://${shownHost}:${address.port}`);
      });
    }),
    close: () => new Promise((resolvePromise, reject) => {
      if (!server.listening) {
        try { db.close(); } catch {}
        resolvePromise();
        return;
      }
      server.close(error => {
        try { db.close(); } catch {}
        error ? reject(error) : resolvePromise();
      });
      server.closeIdleConnections();
    })
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = createApp();
    const port = Number(process.env.PORT ?? 4180);
    const host = process.env.HOST || '127.0.0.1';
    const url = await app.listen(port, host);
    const token = app.db.prepare("SELECT value FROM settings WHERE key='public_token' ORDER BY company_id LIMIT 1").get()?.value;
    const origin = (process.env.PUBLIC_ORIGIN || url).replace(/\/$/, '');
    const mode = process.env.SEED_DEMO === '1' ? 'демо' : 'production';
    console.log(`Гарантия · режим ${mode}: ${url}`);
    if (token) {
      if (process.env.SHOW_PUBLIC_TOKEN === '1') console.log(`Публичная ссылка: ${origin}/new/${token}`);
      else console.log('Публичная ссылка: открой кабинет администратора (в лог не печатается).');
    }
    for (const signal of ['SIGTERM', 'SIGINT']) {
      process.once(signal, async () => {
        await app.close();
        process.exit(0);
      });
    }
  } catch (error) {
    console.error(`Не удалось запустить «Гарантия»: ${error.message}`);
    process.exitCode = 1;
  }
}
