import { DatabaseSync, backup } from 'node:sqlite';
import { randomBytes, scryptSync, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';

process.umask(0o077);

function chmodSafe(path, mode) {
  try { chmodSync(path, mode); } catch {}
}

function secureDatabaseFiles(file) {
  for (const suffix of ['', '-wal', '-shm']) chmodSafe(`${file}${suffix}`, 0o600);
}

export const STATUSES = ['new', 'in_progress', 'waiting_client', 'resolved', 'rejected'];
export const OPEN_STATUSES = ['new', 'in_progress', 'waiting_client'];
export const STATUS_LABELS = {
  new: 'Новая',
  in_progress: 'В работе',
  waiting_client: 'Ждём клиента',
  resolved: 'Решена',
  rejected: 'Отклонена'
};
export const TRANSITIONS = {
  new: ['in_progress', 'rejected'],
  in_progress: ['waiting_client', 'resolved', 'rejected'],
  waiting_client: ['in_progress', 'resolved', 'rejected'],
  resolved: [],
  rejected: []
};

export const randomToken = () => randomBytes(32).toString('base64url');
export const hash = value => createHash('sha256').update(String(value)).digest('hex');
export const saltedIpHash = (value, salt) => createHmac('sha256', salt).update(String(value)).digest('hex');

export function ensureInstallSalt(db) {
  const existing = db.prepare("SELECT value FROM settings WHERE key='ip_hash_salt' ORDER BY company_id LIMIT 1").get();
  if (existing?.value) return existing.value;
  const company = db.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get();
  if (!company) throw Error('Не удалось создать соль ip_hash: в базе нет компании.');
  const salt = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO settings(company_id,key,value) VALUES(?,?,?)').run(company.id, 'ip_hash_salt', salt);
  return salt;
}

export function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return `scrypt$${salt}$${scryptSync(String(password), salt, 64).toString('hex')}`;
}

export function passwordMatches(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, salt, digest] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !digest) return false;
  const actual = scryptSync(String(password), salt, 64);
  const expected = Buffer.from(digest, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

export function counts(db) {
  const tables = ['companies', 'users', 'sessions', 'tickets', 'photos', 'events', 'settings'];
  return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n]));
}

const DEMO_PASSWORD = 'Garantiya-Demo-2026!';
const DEMO_EMAIL = 'admin@garantiya.demo';
const DEMO_COMPANY = 'Демо-монтаж «Гарантия»';
const DEMO_TOKEN = 'demo-public-token-garantiya-2026';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=',
  'base64'
);

function demoPhoto(db, uploadDir, ticketId, created) {
  if (!uploadDir) return;
  const filename = `${randomBytes(16).toString('hex')}.png`;
  writeFileSync(join(uploadDir, filename), TINY_PNG, { mode: 0o600 });
  db.prepare('INSERT INTO photos(ticket_id,filename,mime,size,original_name,created) VALUES(?,?,?,?,?,?)')
    .run(ticketId, filename, 'image/png', TINY_PNG.length, 'демо-фото.png', created);
}

function seedDemoData(db, { uploadDir, clock = Date.now }) {
  const now = clock();
  const day = 86400000;
  transaction(db, () => {
    const companyId = Number(db.prepare('INSERT INTO companies(name,created) VALUES(?,?)').run(DEMO_COMPANY, now - 40 * day).lastInsertRowid);
    db.prepare('INSERT INTO settings(company_id,key,value) VALUES(?,?,?)').run(companyId, 'public_token', DEMO_TOKEN);
    db.prepare('INSERT INTO users(company_id,email,password,created) VALUES(?,?,?,?)')
      .run(companyId, DEMO_EMAIL, passwordHash(DEMO_PASSWORD), now - 40 * day);

    const tickets = [
      {
        name: 'Анна Смирнова', phone: '+7 900 000-00-01', address: 'Москва, ул. Тверская, 12, кв. 4',
        install: '2026-11-18', status: 'new', age: 1,
        description: 'После установки пластикового окна створка закрывается с усилием, в нижнем углу появилась щель. Прошу осмотреть.',
        photo: true
      },
      {
        name: 'Сергей Ковалёв', phone: '+7 900 000-00-02', address: 'Москва, ул. Лесная, 8, кв. 17',
        install: '2026-11-10', status: 'in_progress', age: 3,
        description: 'Кухонный гарнитур установлен, но дверца верхнего шкафа задевает фасад соседней секции. Нужна регулировка.',
        comment: 'Созвонились, мастер выедет в четверг после 15:00.'
      },
      {
        name: 'Елена Волкова', phone: '+7 900 000-00-03', address: 'Московская обл., г. Химки, ул. Мира, 3, кв. 56',
        install: '2026-10-28', status: 'waiting_client', age: 6,
        description: 'Входная дверь начала скрипеть и неплотно прилегает к уплотнителю. Прикладываю фото петли.',
        comment: 'Попросили клиента прислать фото с другой стороны двери.'
      },
      {
        name: 'Илья Морозов', phone: '+7 900 000-00-04', address: 'Москва, Кутузовский пр-т, 30, кв. 9',
        install: '2026-09-14', status: 'resolved', age: 12,
        description: 'Шов между плинтусом и стеной в одном месте разошёлся. Прошу устранить по гарантии.',
        comment: 'Шов восстановлен, клиент подтвердил результат по телефону.'
      },
      {
        name: 'Мария Лебедева', phone: '+7 900 000-00-05', address: 'Москва, ул. Новая, 2, кв. 1',
        install: '', status: 'rejected', age: 20,
        description: 'Прошу приехать и посмотреть царапину на подоконнике, хотя монтаж был не у нас и гарантийный талон не сохранился.',
        comment: 'Отклонено: монтаж выполняла другая организация, документов нет.'
      }
    ];

    let eventOffset = 0;
    for (const item of tickets) {
      const created = now - item.age * day;
      const updated = now - Math.max(0, item.age - 2) * day;
      const id = Number(db.prepare(
        'INSERT INTO tickets(company_id,number,client_name,phone,address,install_date,description,status,ip_hash,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
      ).run(companyId, 'PENDING', item.name, item.phone, item.address, item.install || null, item.description, item.status, hash(`demo-ip-${item.name}`), created, updated).lastInsertRowid);
      const year = new Date(created).getUTCFullYear();
      const number = `G-${year}-${String(id).padStart(4, '0')}`;
      db.prepare('UPDATE tickets SET number=? WHERE id=?').run(number, id);
      db.prepare('INSERT INTO events(ticket_id,user_id,type,to_status,comment,created) VALUES(?,?,?,?,?,?)')
        .run(id, null, 'created', 'new', 'Заявка получена с публичной формы.', created);
      if (item.photo) {
        demoPhoto(db, uploadDir, id, created + 1000);
        db.prepare('INSERT INTO events(ticket_id,user_id,type,comment,created) VALUES(?,?,?,?,?)')
          .run(id, null, 'photo', 'Клиент приложил фото.', created + 1000);
      }
      if (item.comment) {
        db.prepare('INSERT INTO events(ticket_id,user_id,type,comment,created) VALUES(?,?,?,?,?)')
          .run(id, 1, 'comment', item.comment, updated + (++eventOffset));
      }
      if (item.status !== 'new') {
        db.prepare('INSERT INTO events(ticket_id,user_id,type,from_status,to_status,created) VALUES(?,?,?,?,?,?)')
          .run(id, 1, 'status', 'new', item.status, updated);
      }
    }
  });
}

function seedProductionData(db, {
  adminEmail,
  adminPassword,
  companyName,
  publicToken,
  clock = Date.now
}) {
  const missing = [];
  const email = typeof adminEmail === 'string' ? adminEmail.trim().toLowerCase() : '';
  const password = typeof adminPassword === 'string' ? adminPassword : '';
  const name = typeof companyName === 'string' ? companyName.trim() : '';
  if (!email) missing.push('ADMIN_EMAIL');
  if (!password.trim()) missing.push('ADMIN_PASSWORD');
  if (!name) missing.push('COMPANY_NAME');
  if (missing.length) {
    throw Error(`Пустая база в production-режиме (SEED_DEMO=0) требует переменные: ${missing.join(', ')}. Задай их в .env или окружении и перезапусти сервер.`);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('ADMIN_EMAIL должен быть корректным email.');
  if (password.length < 10) throw Error('ADMIN_PASSWORD должен быть не короче 10 символов.');
  if (password.length > 200) throw Error('ADMIN_PASSWORD должен быть не длиннее 200 символов.');
  if (password.trim() !== password) throw Error('ADMIN_PASSWORD не должен начинаться или заканчиваться пробелом.');
  if (/[\u0000-\u001f\u007f]/.test(password)) throw Error('ADMIN_PASSWORD не должен содержать управляющие символы.');
  const suppliedToken = typeof publicToken === 'string' ? publicToken.trim() : '';
  if (suppliedToken && !/^[A-Za-z0-9_-]{20,128}$/.test(suppliedToken)) {
    throw Error('PUBLIC_TOKEN должен содержать 20–128 символов: латиница, цифры, дефис или подчёркивание.');
  }
  const token = suppliedToken || randomToken();
  const now = clock();
  transaction(db, () => {
    const companyId = Number(db.prepare('INSERT INTO companies(name,created) VALUES(?,?)').run(name, now).lastInsertRowid);
    db.prepare('INSERT INTO settings(company_id,key,value) VALUES(?,?,?)').run(companyId, 'public_token', token);
    db.prepare('INSERT INTO users(company_id,email,password,created) VALUES(?,?,?,?)')
      .run(companyId, email, passwordHash(password), now);
  });
  return token;
}

export function openDatabase(file, {
  seedDemo = process.env.SEED_DEMO === '1',
  adminEmail = process.env.ADMIN_EMAIL,
  adminPassword = process.env.ADMIN_PASSWORD,
  companyName = process.env.COMPANY_NAME,
  publicToken = process.env.PUBLIC_TOKEN,
  uploadDir,
  clock = Date.now
} = {}) {
  const dataDir = dirname(file);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSafe(dataDir, 0o700);
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS companies(
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings(
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY(company_id,key)
    );
    CREATE TABLE IF NOT EXISTS users(
      id INTEGER PRIMARY KEY,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions(
      hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tickets(
      id INTEGER PRIMARY KEY,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      number TEXT UNIQUE NOT NULL,
      client_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      install_date TEXT,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','in_progress','waiting_client','resolved','rejected')),
      ip_hash TEXT NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tickets_company_created ON tickets(company_id,created DESC);
    CREATE INDEX IF NOT EXISTS tickets_company_status ON tickets(company_id,status);
    CREATE TABLE IF NOT EXISTS photos(
      id INTEGER PRIMARY KEY,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      filename TEXT UNIQUE NOT NULL,
      mime TEXT NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
      size INTEGER NOT NULL CHECK(size>0),
      original_name TEXT,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS photos_ticket ON photos(ticket_id);
    CREATE TABLE IF NOT EXISTS events(
      id INTEGER PRIMARY KEY,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      type TEXT NOT NULL CHECK(type IN ('created','status','comment','photo')),
      from_status TEXT,
      to_status TEXT,
      comment TEXT,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_ticket ON events(ticket_id,id);
    CREATE INDEX IF NOT EXISTS settings_token ON settings(key,value);
    PRAGMA user_version=1;
  `);
  secureDatabaseFiles(file);
  if (!db.prepare('SELECT id FROM companies LIMIT 1').get()) {
    try {
      if (seedDemo) seedDemoData(db, { uploadDir, clock });
      else seedProductionData(db, { adminEmail, adminPassword, companyName, publicToken, clock });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  ensureInstallSalt(db);
  secureDatabaseFiles(file);
  return db;
}

export const demoCredentials = Object.freeze({ email: DEMO_EMAIL, password: DEMO_PASSWORD, company: DEMO_COMPANY, token: DEMO_TOKEN });
export { backup, TINY_PNG };
