# Гарантия

Self-hosted сервис-деск для гарантийных заявок небольших монтажных подрядчиков: окон, дверей, кухонь и отделки. Клиент открывает публичную ссылку, описывает проблему и прикладывает до пяти фото. Компания видит заявки, ведёт статусы, комментарии и историю, выгружает данные.

Без AI, платежей, SMS и внешних API. Только Node.js 26 и встроенные модули: `node:http`, `node:sqlite`, `node:crypto`, `node:fs`. Без сборки и npm-зависимостей.

## Зачем это нужно

Гарантийные обращения обычно теряются в переписках и звонках. «Гарантия» даёт один вход для клиента и один рабочий список для компании:

- клиент не регистрируется и не ставит приложение;
- фото и описание сохраняются вместе с заявкой;
- видно, кто и когда менял статус;
- открытые и просроченные заявки не теряются;
- данные и файлы лежат на вашем сервере;
- экспорт CSV/JSON и резервная копия без vendor lock-in.

## Демо-запуск

Нужен Node.js 26.

> **Важно:** демо-учётки и демо-токен опубликованы в этом README. Демо
> включается только явно через `SEED_DEMO=1`, не используй его на публичном
> хосте. Для production обязательно `SEED_DEMO=0`.

```bash
SEED_DEMO=1 npm start
```

При первом запуске с `SEED_DEMO=1` создаются демо-компания, администратор и синтетические заявки. База и фото появятся в `data/`. Без `SEED_DEMO=1` сервер работает как production и требует `ADMIN_*` и `COMPANY_NAME`.

Открой `http://127.0.0.1:4180`.

Демо-доступ:

- email: `admin@garantiya.demo`
- пароль: `Garantiya-Demo-2026!`

Публичная ссылка показывается в кабинете администратора. По умолчанию в лог она не печатается; для явной печати при старте задай `SHOW_PUBLIC_TOKEN=1`. В демо-базе используется токен `demo-public-token-garantiya-2026`, то есть ссылка такая:

```text
http://127.0.0.1:4180/new/demo-public-token-garantiya-2026
```

![Кабинет «Гарантии» с демо-данными](docs/screenshots/admin-desktop.png)

Демо-данные — только синтетика. Чтобы начать с чистой production-базы, удали `data/` и задай переменные из следующего раздела. Не запускай демо с `HOST`, доступным из сети.

## Production

```bash
cp .env.example .env
# отредактируй .env: SEED_DEMO=0, ADMIN_*, COMPANY_NAME, PUBLIC_ORIGIN, ALLOWED_HOSTS
npm start
```

`npm start` читает `.env` через встроенный `--env-file-if-exists`. На пустой базе при `SEED_DEMO=0` обязательны:

- `ADMIN_EMAIL`
- `ADMIN_PASSWORD` (не короче 10 символов)
- `COMPANY_NAME`

Если их нет, сервер завершится с понятной ошибкой и кодом 1. Пароль не пишется в лог.

`PUBLIC_TOKEN` необязателен: без него генерируется случайный токен и сохраняется в настройках компании в SQLite. Готовая публичная ссылка доступна администратору в кабинете и по умолчанию не пишется в лог. Явная печать в лог при старте — только через `SHOW_PUBLIC_TOKEN=1`. `PUBLIC_TOKEN` применяется при первой инициализации пустой базы; дальше используется токен, сохранённый в SQLite.

### Переменные

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `SEED_DEMO` | `0` | `1` — создать демо-данные на пустой базе; `0` или не задано — production-режим |
| `HOST` | `127.0.0.1` | Адрес прослушивания |
| `PORT` | `4180` | Порт |
| `ADMIN_EMAIL` | — | Email администратора при первой инициализации |
| `ADMIN_PASSWORD` | — | Пароль администратора, минимум 10 символов |
| `COMPANY_NAME` | — | Название компании |
| `PUBLIC_TOKEN` | генерируется | Публичный токен ссылки, 20–128 символов `A-Z a-z 0-9 _ -` |
| `SHOW_PUBLIC_TOKEN` | `0` | `1` — печатать публичную ссылку с токеном в лог при старте; по умолчанию токен не логируется |
| `PUBLIC_ORIGIN` | — | Внешний origin, например `https://garantiya.example.ru`; обязателен за HTTPS-прокси |
| `ALLOWED_HOSTS` | — | Дополнительные Host через запятую; `127.0.0.1`, `localhost`, `[::1]` разрешены всегда |
| `COOKIE_SECURE` | `1` при HTTPS `PUBLIC_ORIGIN` | `1` — cookie только по HTTPS |
| `TRUST_PROXY` | `0` | `1` — доверять первому IP из `X-Forwarded-For`; только за доверенным прокси. При `0` заголовок игнорируется, и поддельный XFF не обходит rate limit |
| `DB_PATH` | `./data/garantiya.sqlite` | Файл SQLite |
| `UPLOAD_DIR` | `./data/uploads` | Папка фото |
| `OVERDUE_DAYS` | `7` | Через сколько дней без изменений открытая заявка считается просроченной |

За HTTPS reverse proxy прокси должен передавать исходный `Host`. `X-Forwarded-Proto` приложению не нужен: `Origin` проверяется по `PUBLIC_ORIGIN`, `Host` — по allowlist. Если нужно различать клиентов по IP для rate limit, включи `TRUST_PROXY=1` и убедись, что прокси перезаписывает `X-Forwarded-For`, а приложение недоступно напрямую. **Риск:** при `TRUST_PROXY=1` без доверенного прокси или при прямом доступе клиент может подделать `X-Forwarded-For` и обойти лимит. При `TRUST_PROXY=0` по умолчанию используется IP сокета. Пример nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:4180;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

## Docker

```bash
cp .env.example .env
# заполни ADMIN_*, COMPANY_NAME, PUBLIC_ORIGIN, ALLOWED_HOSTS
docker compose up -d --build
docker compose logs -f
```

`docker-compose.yml` публикует порт только на `127.0.0.1` и монтирует `./data` в `/app/data`. Внутри контейнера работает non-root пользователь, есть healthcheck на `/healthz`.

Перед первым запуском создай папку данных с владельцем пользователя `node` из образа (обычно uid 1000) и ограничь доступ, иначе контейнер не сможет писать в bind-mount, а другие локальные пользователи смогут читать базу:

```bash
mkdir -p data
sudo chown -R 1000:1000 data
sudo chmod -R go-rwx data
```

Приложение само выставляет каталогам `data/`, `uploads/` и backup режим `0700`, а SQLite/WAL/SHM и backup-файлам — `0600`, и исправляет права у уже существующих объектов при старте.

Без compose:

```bash
docker build -t garantiya:0.1.0 .
docker run -d --name garantiya \
  --env-file .env \
  -e SEED_DEMO=0 \
  -e HOST=0.0.0.0 \
  -e DB_PATH=/app/data/garantiya.sqlite \
  -e UPLOAD_DIR=/app/data/uploads \
  -p 127.0.0.1:4180:4180 \
  -v "$PWD/data:/app/data" \
  garantiya:0.1.0
```

## Тесты

```bash
npm test
```

Тесты используют `node:test`, реальный HTTP, временные SQLite-базы и временные папки uploads. Внешние сервисы и npm-пакеты не нужны. Проверяются:

- production bootstrap и генерация публичного токена;
- публичная заявка, honeypot, rate limit, неверный токен, лимит тела;
- JPEG/PNG/WebP по magic bytes; exe, SVG, поддельный content-type, размер и количество файлов;
- вход, scrypt-пароль, cookie-флаги, CSRF, Origin, Host, logout, истечение сессии, throttling;
- cross-site top-level GET-навигация не блокируется, а cross-site API/мутации — блокируются;
- поддельный `X-Forwarded-For` не обходит rate limit при `TRUST_PROXY=0`;
- ip_hash с per-install солью и совместимость со старой базой без соли;
- права `0700`/`0600` у данных, uploads и backup;
- backup/restore падают при пустом `UPLOAD_DIR`, нехватке фото или расхождении manifest;
- статусы, комментарии, история, поиск, фильтр, сортировка, CSV/JSON, изоляция компаний;
- перезапуск, online backup SQLite и копия uploads, restore.

## Как устроено

```text
.
├── server.js          HTTP, маршруты, валидация, multipart, безопасность
├── db.js              схема SQLite, bootstrap, scrypt, демо-данные
├── maintenance.js     backup/restore: SQLite online backup + uploads
├── public/            vanilla HTML/CSS/JS без сборки
│   ├── index.html     вход и кабинет
│   ├── new.html       публичная форма
│   ├── app.js
│   ├── new.js
│   └── style.css
├── test/              node:test + реальный HTTP
├── docs/index.html    статический лендинг для GitHub Pages
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── .github/workflows/ci.yml
```

Порт по умолчанию — `4180`, адрес — `127.0.0.1`. Публичный маршрут: `/new/<public_token>`. Кабинет: `/`.

## Статусы

```text
new → in_progress → waiting_client → resolved
  ↘        ↘               ↘
   rejected  resolved       rejected
```

`resolved` и `rejected` — конечные. Каждое изменение статуса и комментарий попадают в историю заявки.

## Экспорт

- `GET /api/export.csv` — по строке на заявку, UTF-8 BOM, защита от формул Excel/Sheets.
- `GET /api/export.json` — заявки с событиями и метаданными фото.

Экспорт скачивается только после входа и ограничен компанией пользователя.

## Резервная копия и восстановление

Backup использует SQLite online backup API, поэтому сервер можно не останавливать. Для строгой согласованности фото лучше делать копию в момент, когда новые файлы не загружаются.

```bash
npm run backup -- ./backups/2026-11-29
```

В папке появятся:

```text
backups/2026-11-29/
├── database.sqlite
├── uploads/
└── manifest.json
```

Backup проверяет `integrity_check`, `foreign_key_check`, число записей и соответствие файлов `uploads` строкам `photos`. Если `UPLOAD_DIR` пуст, неверен или в нём не хватает фото, backup завершится ошибкой и не вернёт `integrity: ok`. Число файлов должно совпадать с числом фото в базе. Перезапись непустой папки запрещена.

Восстановление — в новую папку, без перезаписи рабочей:

```bash
npm run restore -- ./backups/2026-11-29 ./data-restored
```

Восстановленная база проходит проверку, сессии очищаются, чтобы старые cookie не ожили. Restore сверяет `manifest.json`, число фото и наличие файлов в `uploads`; при расхождении восстановление останавливается с понятной ошибкой. Файл в копии называется `database.sqlite`, поэтому сначала запусти приложение на восстановленных путях и проверь данные:

```bash
DB_PATH=./data-restored/database.sqlite UPLOAD_DIR=./data-restored/uploads npm start
```

Если всё в порядке, останови приложение и переключи рабочую папку:

```bash
mv data data-old
mkdir data
mv data-restored/database.sqlite data/garantiya.sqlite
mv data-restored/uploads data/uploads
rmdir data-restored
npm start
# после проверки data-old можно удалить
```

Если в `.env` задан другой `DB_PATH`, переименуй файл соответственно. Переменные окружения, заданные в командной строке, имеют приоритет над `.env`.

Для Docker:

```bash
docker compose exec garantiya node maintenance.js backup /app/data/backups/2026-11-29
docker compose cp garantiya:/app/data/backups ./backups
```

Если `DB_PATH`/`UPLOAD_DIR` указывают на `data-restored` напрямую, можно запустить с ними, не перемещая папки.

## Безопасность

Кратко; подробнее — [SECURITY.md](SECURITY.md).

- пароли хранятся как scrypt с индивидуальной солью;
- сессия — случайный токен в `HttpOnly`, `SameSite=Strict` cookie, срок 8 часов;
- все мутации кабинета требуют CSRF-токен;
- `Origin` проверяется точно, `Host` — по allowlist;
- `Sec-Fetch-Site: cross-site` блокирует API и мутации, но не ломает обычный top-level GET-переход на публичную страницу;
- логин и публичная форма ограничены по IP: HMAC-SHA-256 с per-install солью из `settings`, соль создаётся автоматически и не ломает существующие базы;
- `X-Forwarded-For` учитывается только при `TRUST_PROXY=1`; при `0` поддельный заголовок не обходит лимит;
- фото проверяются по magic bytes, а не только по `Content-Type`;
- имена файлов случайные, uploads не отдаются статикой; фото отдаются с `Cache-Control: no-store`;
- каталоги `data/`, `uploads/` и backup — `0700`, SQLite/WAL/SHM и backup-файлы — `0600`;
- лимиты: 5 фото, 5 МБ на файл, 32 МБ на тело запроса;
- CSP, `nosniff`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`;
- CSV защищён от формул и управляющих символов;
- в логах нет паролей, токенов сессий и исходных IP; публичный токен не печатается без `SHOW_PUBLIC_TOKEN=1`;
- demo-учётки создаются только при явном `SEED_DEMO=1`.

## Ограничения

- Один процесс Node.js. Rate limit хранится в памяти и сбрасывается при перезапуске; для нескольких реплик нужен внешний лимитер.
- Нет email/SMS-уведомлений, интеграций, AI и платежей — сознательно.
- Нет UI для сброса пароля, 2FA, нескольких ролей и удаления заявок. Смена пароля пока выполняется через пересоздание администратора/базы.
- Фото не перекодируются: EXIF и служебные метаданные могут сохраняться. Антивирусной проверки нет; доступ к файлам только у администратора.
- Резервная копия uploads не транзакционна вместе с SQLite. Делай её при низкой активности.
- SQLite и локальный диск подходят для небольшой компании. Для сотен одновременных пользователей нужна другая архитектура.
- В кабинете список ограничен 500 последними заявками; экспорт выгружает все подходящие под фильтр записи.
- Экспорт не пишется в историю событий.

## Лицензия и коммерческие условия

Код — [MIT](LICENSE). Черновик коммерческих условий — [COMMERCIAL.md](COMMERCIAL.md); это гипотеза, не публичная оферта. Контакт — GitHub Issues.

## Документы

- [SECURITY.md](SECURITY.md)
- [CHANGELOG.md](CHANGELOG.md)
- [demo-script.md](demo-script.md)
- [COMMERCIAL.md](COMMERCIAL.md)
- [docs/index.html](docs/index.html) — лендинг для GitHub Pages
