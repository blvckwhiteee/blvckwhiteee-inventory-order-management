# DEFENSE - Завдання 4: CI/CD, staging без SSH і міграції без простою

## Намір і критерії

Жоден PR не потрапляє в `main` без зеленого блокуючого CI, а кожен merge у `main` без SSH і без простою розгортається на публічний staging, де `GET /version` показує задеплоєний коміт. Критерії — [spec-task4.md](./spec-task4.md) §7. Робочий PR: [#6](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/pull/6), staging: https://inventory-api-staging-xpzp.onrender.com.

- **CI** ([ci.yml](./.github/workflows/ci.yml)): `check` (`npm ci` → `format:check` → `lint` → `build` → `test` на In-Memory) і `conventional-commits` (заголовок PR і коміти PR). Обидва — required status checks на `main`.
- **CD** ([cd.yml](./.github/workflows/cd.yml), [render.yaml](./render.yaml)): після зеленого CI на `push` у `main` викликається Render Deploy Hook. Render збирає `Dockerfile` і перемикає трафік лише після `200` на `/ready`. CD чекає, доки `/version` поверне `workflow_run.head_sha`.
- **Межі доступу:** у GitHub немає секретів БД; `DATABASE_URL` живе лише в Render; єдиний секрет — `RENDER_DEPLOY_HOOK_URL` у середовищі `staging`. Схему мігрує контейнер на старті, індекси й backfill — окремі кроки, сід — ніколи автоматично.

## Топ-3: перша версія ↔ spec

| #   | Що було не так у першій версії (проти якого пункту spec)                                                                                                                                                 | Виправлення (коміт)                                                                          | Правило (першопричина)                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1   | spec §4 «трафік на нову версію лише після готовності», але health check Render дивився на `/health`, який завжди `200` і БД не перевіряє                                                                 | `3530b46`: `/ready` з `SELECT 1`, без БД → `503`; Render, Docker і CD на ньому               | spec `4715c36`, adr/05 `a8fee0b`: readiness ≠ liveness                      |
| 2   | spec §1 «без простою», але `SIGTERM` не оброблявся: Node як PID 1 у контейнері ігнорує сигнал, і старий екземпляр добивався `SIGKILL` разом із запитами в обробці                                        | `8be499c`: `app.close()` дочікує запитів, нові → `503`, потім пул БД; ліміт 25 с             | spec `3eb4f54`: критерій «`docker stop` < 2 с, `shutdown complete` у логах» |
| 3   | spec §7 «перевірки CI зелені локально», але `npm run check`, `make check` і pre-push не запускали `format:check`, а lint-staged форматував лише `*.ts`: `.md`/`.yml` проходили локально й червоніли в CI | `0e36dc4`: `check` = `format:check` → `lint` → `build` → `test`; lint-staged для md/yml/json | `standards/dod.md` `9cfc391`: локальна перевірка = required job CI          |

Також: важкі міграції на staging ніхто не мав як запускати (SSH немає, CI без доступу до БД) — визначено оператора й External URL у spec `3eb4f54` і adr/06 `c441bc0`.

## Ключове рішення

[adr/05](./adr/05-ci-cd-and-deploy-platform.md): GitHub Actions + Render Blueprint і Deploy Hook — проти Fly.io (blue-green і деплой конкретного SHA, але картка й токен деплою в GitHub), SSH/Ansible (ключ у CI з доступом до сервера) і Jenkins (окремий сервер). Ціна: Deploy Hook деплоїть HEAD `main`, а не SHA, тому CD перевіряє `/version`. [adr/06](./adr/06-zero-downtime-migrations.md): схема на старті контейнера, `CONCURRENTLY`-індекси й backfill окремо — проти міграцій із CI-раннера і «усе в entrypoint» (таймаут → restart-loop).

## Аудит CI: брудний PR не зливається

Branch protection `main` (`GET /repos/…/branches/main` → `required_status_checks.contexts: ["check", "conventional-commits"]`, `enforcement_level: everyone`). Кожне порушення — окремий PR, не злитий:

| PR                                                                                     | Порушення                                    | Червоний крок                                                                                                                                           |
| -------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#8](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/pull/8)   | подвійні лапки в `src/app.ts`                | [`check` → Format](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/actions/runs/48275286233/job/148203330089?pr=8)              |
| [#9](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/pull/9)   | `const unusedVar = 123;`                     | [`check` → Lint](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/actions/runs/48275664704/job/148204646656?pr=9)                |
| [#10](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/pull/10) | `status: 'broken'` у `test/smoke.test.ts`    | [`check` → Unit and API tests](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/actions/runs/48275988732/job/148205767676?pr=10) |
| [#7](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/pull/7)   | коміт `Update stuff` (локально `type-empty`) | [`conventional-commits`](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/actions/runs/48274845198/job/148201811213?pr=7)        |

## Перевірка

1. **CD:** merge PR #6 → `21475f9` → [cd run](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/actions/runs/48268460086) `success` (спроби 1–3 впали на `Check staging configuration`, доки не було Render і змінних середовища `staging`). `GET /version` на staging → `{"version":"21475f966fa5ffd2186588dba190193e2ca1c19f"}`, `/ready` і `/health` → `200`.
2. **`make ci`** (`npm ci` + `npm run check`) → Prettier OK, lint 0, `tsc` OK, 14 файлів, **147 passed**.
3. **`make image`** → образ з `GIT_SHA` = `403dd02…`; контейнер мігрує схему, `healthy`, `/version` → `403dd02…`, `/ready` → `200`.
4. **Graceful shutdown** (`docker stop` `healthy`-контейнера): до `8be499c` (образ з `a8fee0b`) → код виходу **137** (`SIGKILL`), у логах жодного `shutdown`; після → код **0** за 0,4–0,6 с, логи `shutdown started` (`SIGTERM`) → `shutdown complete` за 5 мс.
5. **Міграції на dev-БД:** `db:migrate:indexes` → `created` (`CONCURRENTLY`) → `db:migrate:schema` як no-op → `db:migrate:data` → `updated 1`, повтор → `0`; `db:check-migrations` → `No difference detected`.
