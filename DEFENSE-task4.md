# DEFENSE - Завдання 4: CI/CD, staging без SSH і міграції без простою

## Намір і архітектура CI/CD

Критерії — у [spec-task4.md](./spec-task4.md) §7.

- **CI** (`.github/workflows/ci.yml`) на кожен PR і push у `main`:
  - `check`: `npm ci` → `format:check` → `lint` → `build` → `test`;
  - `conventional-commits`: заголовок PR і коміти PR.

  Обидва статуси обов'язкові для merge.

- **Межі доступу.** У GitHub немає секретів БД: тести працюють на In-Memory, а `DATABASE_URL` staging живе лише в Render (`render.yaml`). Єдиний секрет — `RENDER_DEPLOY_HOOK_URL` у середовищі `staging`.
- **CD без SSH** (`.github/workflows/cd.yml`). Після зеленого CI на `main` викликається Render Deploy Hook. Render збирає `Dockerfile` і перемикає трафік на новий екземпляр лише після `200` на `/health` (blue-green). Потім CD чекає, доки `GET /version` поверне перевірений коміт.
- **Міграції** ([adr/06](./adr/06-zero-downtime-migrations.md)):
  - `entrypoint.sh` виконує лише `db:migrate:schema` (`prisma migrate deploy`);
  - `db:migrate:indexes` (`CONCURRENTLY`) — до релізу;
  - `db:migrate:data` (backfill батчами) — після релізу;
  - `db:seed` — ніколи автоматично.

## Ключові рішення

- [adr/05-ci-cd-and-deploy-platform.md](./adr/05-ci-cd-and-deploy-platform.md): GitHub Actions + Render Blueprint і Deploy Hook проти Fly.io, SSH/Ansible і Jenkins.
- [adr/06-zero-downtime-migrations.md](./adr/06-zero-downtime-migrations.md): схема на старті контейнера, а data, indexes і seed окремо — проти міграцій із CI-раннера, release command і «усе в entrypoint».
- `GET /version` існував з Лаби 2. Коміт `93acc55` змінив джерело версії: `GIT_SHA` → `RENDER_GIT_COMMIT` → `APP_VERSION` → git → `dev`.
- **Branch Protection на `main`** (виконати один раз після першого запуску CI, щоб з'явились статуси):

```bash
gh api -X PUT repos/blvckwhiteee/blvckwhiteee-inventory-order-management/branches/main/protection \
  -H "Accept: application/vnd.github+json" --input - <<'EOF'
{ "required_status_checks": { "strict": true, "contexts": ["check", "conventional-commits"] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null, "allow_force_pushes": false, "allow_deletions": false }
EOF
```

## Аудит CI: блокування

Кожен сценарій — окрема гілка від `main` і PR у `main`. Очікуваний результат: червоний статус і кнопка merge заблокована. Локально ті самі команди повертають `exit 1` (перевірено, зміни не закомічено).

| #   | Сценарій                                                 | Падає крок                                    | Локально                      | Посилання на failed run |
| --- | -------------------------------------------------------- | --------------------------------------------- | ----------------------------- | ----------------------- |
| 1   | `const   unusedVar = 123` у `src/app.ts`                 | `check` → Format (далі Lint `no-unused-vars`) | `format:check` 1, `lint` 1    | _вставити після push_   |
| 2   | `status: 'broken'` замість `'ok'` у `test/smoke.test.ts` | `check` → Unit and API tests                  | `npm run test` 1 (1 failed)   | _вставити після push_   |
| 3   | коміт `Update stuff` (або такий самий заголовок PR)      | `conventional-commits`                        | `commitlint` 1 (`type-empty`) | _вставити після push_   |

## Перевірка

1. **Чистий клон без `.env` і Docker** (`7e77d51`): `npm ci && npm run check` → exit `0`, 13 файлів, **141 passed**. `npm run format:check` → `All matched files use Prettier code style!`. На `eeda2b1` `npm ci` іде без попереджень (commitlint 21).
2. **Workflow:** `actionlint` (`rhysd/actionlint:1.7.7`) → 0 помилок. Крок очікування `/version` з `cd.yml` відпрацював проти живого контейнера: `/version: test123 (expected test123)` → `/health` OK. `npm run lint:commits` → усі коміти гілки валідні.
3. **Docker:** `docker build --build-arg GIT_SHA=eeda2b1 -t inventory-api:eeda2b1 .` → OK (767 МБ). Контейнер на свіжій БД застосував 6 міграцій і став `healthy`; `GET /version` → `{"version":"eeda2b1"}`, сід не запускався (`User` = 0).
4. **Міграції на dev-БД:** `db:migrate:indexes` → `created` (CONCURRENTLY) → `db:migrate:schema` застосував міграцію `IF NOT EXISTS` як no-op → `db:migrate:data` → `updated 1`, повтор → `0`. `npm run test:integration` → **30 passed**; `db:check-migrations` → `No difference detected`.
5. **Версія коду** (`git rev-parse --short HEAD` коміту з кодом): `eeda2b1`.
6. **Staging** (заповнити після налаштування Render і першого merge):
   - URL: `https://<service>.onrender.com`;
   - `GET /version` → `{"version":"<sha merge-коміту>"}`;
   - CD run: _посилання_.
