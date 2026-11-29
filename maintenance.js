import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import {
  existsSync, mkdirSync, readdirSync, writeFileSync, cpSync, chmodSync, readFileSync
} from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { counts } from './db.js';

const root = dirname(fileURLToPath(import.meta.url));

function countFiles(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) total += countFiles(join(dir, entry.name));
    else if (entry.isFile()) total += 1;
  }
  return total;
}

function chmodSafe(path, mode) {
  try { chmodSync(path, mode); } catch {}
}

function secureTree(dir) {
  if (!existsSync(dir)) return;
  chmodSafe(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) secureTree(path);
    else if (entry.isFile()) chmodSafe(path, 0o600);
  }
}

function photoFilenames(db) {
  return db.prepare('SELECT filename FROM photos ORDER BY filename').all().map(row => basename(row.filename));
}

function ensurePhotosPresent(dir, filenames, label) {
  if (!filenames.length) return;
  if (!existsSync(dir)) {
    throw Error(`Папка ${label} не найдена, но в базе ${filenames.length} фото. Проверь UPLOAD_DIR/каталог копии и повтори операцию.`);
  }
  const missing = filenames.filter(name => !existsSync(join(dir, name)));
  if (missing.length) {
    throw Error(`В ${label} не хватает ${missing.length} из ${filenames.length} файлов фото. Проверь UPLOAD_DIR/каталог копии и повтори операцию.`);
  }
}

function ensureUploadsMatch(dir, filenames, label) {
  ensurePhotosPresent(dir, filenames, label);
  const actual = countFiles(dir);
  const expected = filenames.length;
  if (actual !== expected) {
    throw Error(`Число файлов в ${label} (${actual}) не совпадает с числом фото в базе (${expected}). Проверь UPLOAD_DIR.`);
  }
}

function prepareTarget(targetDir) {
  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) {
    throw Error('Целевая папка уже существует и не пуста. Выбери новое имя; перезапись запрещена.');
  }
  mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  chmodSafe(targetDir, 0o700);
}

export async function backupData({ dbPath, uploadDir, targetDir, clock = Date.now } = {}) {
  const source = resolve(dbPath ?? process.env.DB_PATH ?? join(root, 'data/garantiya.sqlite'));
  const uploads = resolve(uploadDir ?? process.env.UPLOAD_DIR ?? join(root, 'data/uploads'));
  const target = resolve(targetDir ?? join(root, `data/backups/${new Date(clock()).toISOString().replaceAll(':', '-').replace(/\..+$/, '')}`));
  if (!existsSync(source)) throw Error('Исходная база не существует.');

  const sourceDb = new DatabaseSync(source, { readOnly: true });
  try {
    if (sourceDb.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Нарушена целостность исходной базы.');
    const expected = counts(sourceDb);
    const photos = photoFilenames(sourceDb);
    ensureUploadsMatch(uploads, photos, 'UPLOAD_DIR');

    prepareTarget(target);
    await sqliteBackup(sourceDb, join(target, 'database.sqlite'));
    chmodSafe(join(target, 'database.sqlite'), 0o600);

    if (existsSync(uploads)) {
      cpSync(uploads, join(target, 'uploads'), { recursive: true });
    } else {
      mkdirSync(join(target, 'uploads'), { recursive: true, mode: 0o700 });
    }
    secureTree(join(target, 'uploads'));

    const check = new DatabaseSync(join(target, 'database.sqlite'), { readOnly: true });
    try {
      if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Проверка копии базы не пройдена.');
      if (check.prepare('PRAGMA foreign_key_check').all().length) throw Error('Проверка внешних ключей копии не пройдена.');
      const actual = counts(check);
      if (JSON.stringify(expected) !== JSON.stringify(actual)) throw Error('Число записей изменилось во время копирования. Останови сервер и повтори.');
      const copied = photoFilenames(check);
      ensureUploadsMatch(join(target, 'uploads'), copied, 'копии uploads');
    } finally {
      check.close();
    }

    const uploadsCount = countFiles(join(target, 'uploads'));
    const manifest = {
      format: 1,
      product: 'garantiya',
      createdAt: new Date(clock()).toISOString(),
      counts: expected,
      uploads: uploadsCount
    };
    writeFileSync(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
    chmodSafe(join(target, 'manifest.json'), 0o600);
    return { target, integrity: 'ok', counts: expected, uploads: uploadsCount };
  } finally {
    sourceDb.close();
  }
}

export async function restoreData({ backupDir, targetDir, clock = Date.now } = {}) {
  if (!backupDir) throw Error('Укажи папку резервной копии.');
  if (!targetDir) throw Error('Укажи целевую папку данных для восстановления.');
  const source = resolve(backupDir);
  if (!existsSync(join(source, 'database.sqlite'))) throw Error('В папке резервной копии нет database.sqlite.');
  const target = resolve(targetDir);
  const sourceUploads = join(source, 'uploads');

  const sourceDb = new DatabaseSync(join(source, 'database.sqlite'), { readOnly: true });
  try {
    if (sourceDb.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Нарушена целостность резервной копии.');
    const expected = counts(sourceDb);
    const photos = photoFilenames(sourceDb);
    ensureUploadsMatch(sourceUploads, photos, 'папке резервной копии');

    const manifestPath = join(source, 'manifest.json');
    if (existsSync(manifestPath)) {
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      } catch {
        throw Error('manifest.json повреждён или не является JSON.');
      }
      const files = countFiles(sourceUploads);
      if (Number(manifest.uploads) !== files) {
        throw Error(`manifest.json: указано файлов uploads ${manifest.uploads}, найдено ${files}. Восстановление остановлено.`);
      }
      if (manifest.counts && Number(manifest.counts.photos) !== expected.photos) {
        throw Error('manifest.json: число фото не совпадает с базой резервной копии. Восстановление остановлено.');
      }
    }

    prepareTarget(target);
    await sqliteBackup(sourceDb, join(target, 'database.sqlite'));
    chmodSafe(join(target, 'database.sqlite'), 0o600);
    if (existsSync(sourceUploads)) cpSync(sourceUploads, join(target, 'uploads'), { recursive: true });
    else mkdirSync(join(target, 'uploads'), { recursive: true, mode: 0o700 });
    secureTree(join(target, 'uploads'));

    const restored = new DatabaseSync(join(target, 'database.sqlite'));
    try {
      if (restored.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Проверка восстановленной базы не пройдена.');
      if (restored.prepare('PRAGMA foreign_key_check').all().length) throw Error('Проверка внешних ключей восстановленной базы не пройдена.');
      const restoredPhotos = photoFilenames(restored);
      ensureUploadsMatch(join(target, 'uploads'), restoredPhotos, 'восстановленных uploads');
      restored.exec('DELETE FROM sessions');
      const actual = counts(restored);
      return {
        target,
        integrity: 'ok',
        counts: actual,
        sessionsCleared: expected.sessions,
        uploads: countFiles(join(target, 'uploads'))
      };
    } finally {
      restored.close();
    }
  } finally {
    sourceDb.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, first, second] = process.argv.slice(2);
  try {
    if (command === 'backup') {
      const result = await backupData({ targetDir: first });
      console.log(JSON.stringify(result, null, 2));
    } else if (command === 'restore') {
      if (!first || !second) throw Error('Использование: node maintenance.js restore <папка-копии> <папка-данных>');
      const result = await restoreData({ backupDir: first, targetDir: second });
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.error('Использование:\n  node maintenance.js backup [папка-копии]\n  node maintenance.js restore <папка-копии> <папка-данных>');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Ошибка: ${error.message}`);
    process.exitCode = 1;
  }
}
