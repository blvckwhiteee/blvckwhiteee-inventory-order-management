# Specification: Завдання 4 — CI/CD, staging і міграції без простою

## 1. Намір

Жоден PR не потрапляє в `main` без зеленого блокуючого CI. Кожен merge у `main` автоматично, без SSH і без простою, розгортається на публічний staging, а `GET /version` доводить, який коміт там працює. Рішення: [adr/05-ci-cd-and-deploy-platform.md](./adr/05-ci-cd-and-deploy-platform.md), [adr/06-zero-downtime-migrations.md](./adr/06-zero-downtime-migrations.md).

**Поза межами:**

- production-середовище: є лише staging, процес для prod той самий;
- інтеграційні й E2E-тести в CI: їм потрібна PostgreSQL, тому вони запускаються локально через `make test`;
- автоматичний rollback: відкат робиться вручну через «Rollback» у Render або revert-PR.

## 2. CI (`.github/workflows/ci.yml`) і політика мерджу

Тригери: `pull_request` у `main` і `push` у `main`. Обов'язкові статуси:

| Job                              | Кроки                                                                                                             | Блокує PR, якщо                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `check`                          | `npm ci` → `npm run format:check` → `npm run lint` → `npm run build` (`prisma generate` + `tsc`) → `npm run test` | будь-який крок завершився з помилкою |
| `conventional-commits` (лише PR) | заголовок PR і кожен коміт діапазону PR за Conventional Commits (`commitlint.config.mjs`)                         | невалідний заголовок або коміт       |

**Branch Protection на `main`:**

- зміни лише через PR, прямий `push` заборонено;
- обов'язкові статуси `check` і `conventional-commits`, гілка має бути актуальною з `main`;
- адміністратори правил не обходять;
- force-push і видалення гілки заборонено;
- злиття через merge commit (вимога курсу).

## 3. Межі доступу

- CI-раннер не має доступу до БД staging чи prod: жодних секретів БД у GitHub, тести працюють на In-Memory.
- Єдиний секрет у GitHub — `RENDER_DEPLOY_HOOK_URL`, і доступний він лише job'у CD у середовищі `staging`.
- `DATABASE_URL` staging живе тільки в Render (`fromDatabase` у `render.yaml`). Міграції запускає сам контейнер на старті, а не CI.

## 4. CD і staging (`.github/workflows/cd.yml`, `render.yaml`)

1. `workflow_run` після успішного CI на `push` у `main` → `curl -X POST "$RENDER_DEPLOY_HOOK_URL"`. Без SSH: Render сам збирає `Dockerfile` з гілки `main`.
2. **Blue-green.** Render піднімає новий екземпляр поруч зі старим і перемикає трафік лише після того, як `healthCheckPath: /ready` поверне `200`, тобто після міграції схеми й відповіді БД. Якщо новий екземпляр не стає ready, старий лишається в роботі.
3. **Post-deploy.** CD опитує `GET <STAGING_URL>/version`, доки `version` не дорівнює `workflow_run.head_sha` (коміт, який пройшов CI), потім перевіряє `/ready`. Інакше через 15 хв job падає.
4. **Зупинка старого екземпляра.** На `SIGTERM` сервер перестає приймати з'єднання, нові запити (зокрема `/ready`) отримують `503`, запити в обробці завершуються, потім закривається пул БД. Ліміт — `SHUTDOWN_TIMEOUT_MS` (25 с, менше за 30 с Render до `SIGKILL`), після нього `exit 1`.

## 5. Міграції БД

| Скрипт               | Що робить                                                                 | Коли                                        |
| -------------------- | ------------------------------------------------------------------------- | ------------------------------------------- |
| `db:migrate:schema`  | `prisma migrate deploy`: лише сумісні (expand) зміни схеми                | автоматично в `entrypoint.sh` перед стартом |
| `db:migrate:indexes` | `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, перебудова невалідного індексу | вручну до релізу, що додає індекс           |
| `db:migrate:data`    | backfill даних батчами, ідемпотентно                                      | вручну після релізу                         |
| `db:seed`            | демо-дані                                                                 | ніколи автоматично                          |

`db:migrate:indexes` і `db:migrate:data` на staging запускає оператор зі свого комп'ютера, а не CI і не контейнер: `npm run build`, потім скрипт із `DATABASE_URL` = External Database URL з панелі Render (лише в змінній оболонки, не в `.env` і не в GitHub).

## 6. Контракт `GET /version`

`200 { "version": "<sha>", "traceId": "<uuid>" }`. Джерела версії за пріоритетом:

1. `GIT_SHA` (build arg образу), якщо не `dev`;
2. `RENDER_GIT_COMMIT` (ставить Render);
3. `APP_VERSION`;
4. `git rev-parse --short HEAD`;
5. `"dev"`.

- `GET /health` — liveness: процес живий, БД не перевіряється. `200 { status: "ok", traceId }`, прокидає `x-trace-id`.
- `GET /ready` — readiness для Render (`healthCheckPath`) і Docker (`HEALTHCHECK`): `SELECT 1` до БД. `200 { status: "ready", traceId }`, а якщо БД недоступна — `503 DATABASE_UNAVAILABLE` з `retry-after: 1`.

## 7. Критерії прийняття

- [ ] PR з помилкою форматування, лінтера, тесту або невалідним commit message має червоний CI, і Branch Protection не дає його злити.
- [ ] `docker build --build-arg GIT_SHA=test123 .` збирається; контейнер мігрує схему, стає healthy, а `GET /version` повертає `test123`.
- [ ] Health check платформи перевіряє готовність, а не лише живий процес: `GET /ready` повертає `503`, поки БД недоступна, тож новий екземпляр без БД трафік не отримує.
- [ ] Контейнер на `SIGTERM` завершується сам, дочекавшись запитів, а не через `SIGKILL`: `docker stop` працюючого контейнера < 2 с, у логах `shutdown started` → `shutdown complete`.
- [ ] `entrypoint.sh` виконує лише `prisma migrate deploy`; сід, backfill та індекси не запускаються автоматично.
- [ ] Після merge у `main` `GET /version` на staging повертає SHA цього коміту.
- [ ] `npm ci && npm run check` зелений на чистому клоні без Docker і запускає ті самі кроки, що job `check` у CI (`format:check` → `lint` → `build` → `test`); pre-push hook запускає саме його.
