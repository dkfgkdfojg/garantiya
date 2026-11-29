# Changelog

Формат — [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии — [SemVer](https://semver.org/lang/ru/).

## [Unreleased]

### Исправлено

- `Sec-Fetch-Site: cross-site` больше не блокирует top-level GET-переход на публичную форму и страницы; API и мутации защищены как раньше.
- Backup/restore сверяют файлы `uploads` с `photos` и `manifest.json`; при пустом/неверном `UPLOAD_DIR` возвращается ошибка, а не `integrity: ok`.
- Каталоги данных/uploads/backup — `0700`, SQLite/WAL/SHM/backup — `0600`; права исправляются у существующих объектов.
- `ip_hash` переведён на HMAC-SHA-256 с per-install солью из `settings`; существующие базы получают соль автоматически.
- Публичный токен не печатается в лог без `SHOW_PUBLIC_TOKEN=1`.
- Демо-данные создаются только при явном `SEED_DEMO=1`; README предупреждает об опасности демо в сети.
- Пароль из `ADMIN_PASSWORD` проверяется по тем же ограничениям, что и при входе.
- `PUBLIC_ORIGIN` с верхним регистром схемы включает `Secure` cookie.
- CSV-защита расширена на управляющие символы; фото отдаются с `Cache-Control: no-store`; `/healthz` использует лёгкий `SELECT 1`.

## [0.1.0] — 2026-11-29

Первый MVP.

### Добавлено

- Публичная форма `/new/<public_token>`: контакты, адрес, дата монтажа, описание, до 5 фото.
- Проверка фото по magic bytes: JPEG, PNG, WebP; лимиты 5 МБ на файл и 5 файлов.
- Honeypot, rate limit по IP-хешу, лимит тела 32 МБ, серверная валидация полей.
- Приём заявки с номером `G-ГГГГ-XXXX` и ответом без внутренних id.
- Кабинет: вход по email/паролю через scrypt, сессия `HttpOnly`/`SameSite=Strict`, CSRF, точный Origin, Host allowlist, rate limit логина, выход.
- Список заявок: поиск, фильтр по статусу, сортировка, счётчики открытых/просроченных.
- Карточка заявки: данные клиента, фото, смена статуса по цепочке, комментарии, история событий.
- Экспорт CSV с защитой от формул и JSON.
- Резервная копия SQLite через online backup + копия uploads; восстановление в новую папку, очистка сессий.
- Русский адаптивный UI на vanilla HTML/CSS/JS без внешних шрифтов и CDN.
- Production bootstrap из `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `COMPANY_NAME`; публичный токен из `PUBLIC_TOKEN` или генерация с сохранением в SQLite.
- Демо-данные при `SEED_DEMO=1` (по умолчанию), синтетические имена.
- Dockerfile на `node:26-bookworm-slim` с non-root, volume `/app/data` и healthcheck.
- docker-compose с публикацией только на `127.0.0.1` и `env_file`.
- README, SECURITY, COMMERCIAL, demo-script, LICENSE (MIT), статический лендинг для GitHub Pages.
- CI на Node 26 без npm-зависимостей.
- 19 тестов `node:test` с реальным HTTP, временными SQLite и uploads.

### Известные ограничения

- Rate limit в памяти, один процесс.
- Нет email/SMS, 2FA, восстановления пароля и полноценного управления пользователями.
- Фото не перекодируются, антивирусной проверки нет.
