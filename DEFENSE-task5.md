# DEFENSE - Завдання 5: боттлнек за вимірами і бібліотека `@iom/inventory` з DI

## Намір і критерії

Знайти боттлнек за цифрами запущеного API, а не здогадкою, усунути його і винести найвразливіший модуль в окрему бібліотеку з типізованим контрактом і DI. Критерії — [spec-task5.md](./spec-task5.md) §5, цифри й плани — [docs/perf-report.md](./docs/perf-report.md). Робочий PR: [#13](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/pull/13), [CI на `59a935e`](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/actions/runs/49398215969) — `check` і `conventional-commits` зелені.

- **Виміри:** `make load` (k6, змішаний профіль 25/50/100 RPS + гарячий SKU, 3 повтори, перевірка бюджету кодом виходу), `make profile` (`node --cpu-prof`, `docker stats`, `pg_stat_statements`), `make explain` (`EXPLAIN (ANALYZE, BUFFERS)`); дані — `npm run db:seed:load` (10 000 товарів, 100 000 замовлень) в окремій БД `inventory_load`.
- **Боттлнек:** `GET /inventory` віддавав усі 10 000 рядків (1.1 МБ): API 97% CPU (GC 38%, Prisma 23%), БД — 1.2 мс на запит і 25% CPU. Виправлення `46e9d8b`: keyset-сторінки за `sku`, `{ items, nextCursor }`.
- **Бібліотека:** `packages/inventory` (npm workspace) — порти `InventoryRepository`, `TransactionManager`, `AccessPolicy`, `InventoryLogger`, фабрика `createInventoryService`, `InventoryError` з кодами; адаптери Prisma/In-Memory і мапінг кодів у HTTP — у застосунку (`src/container.ts`, `inventory-errors.ts`). Межу перевіряє ESLint `no-restricted-imports`.

## Топ-3: перша версія ↔ spec

| #   | Що було не так у першій версії (проти якого пункту spec)                                                                                                                                                     | Виправлення (коміт)                                                                                       | Правило (першопричина)                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | spec §3 «p50/p95/p99 на сценарій», але перцентилі рахувались за всіма запитами: k6 записує запит без відповіді з тривалістю 0, тож при 82% помилок звіт `c0e439b` показав p50 = 0.0 мс                       | `ab2ef42`: перцентилі лише за успішними відповідями; `2xx`/`5xx`/`4xx`/без відповіді/пропущені — окремо   | spec §3 і `standards/dod.md` §5 `c6813d6`                                         |
| 2   | spec §5 «прогін "після" з тими самими параметрами», але перший прогін «після» (`0ff7287`) ішов 5 год: хост засинав і тротлив CPU у 15–30 разів, і звіт показав хибну «регресію» гарячого SKU                 | `30c5871`: перевірка CPU до й після прогону, ліміт часу кожного повтору; поріг відкалібровано в `02149a7` | spec §3 «Дійсність прогону» і `standards/dod.md` §5 `c6813d6`                     |
| 3   | spec §5 і DoD §4 «мутаційна оцінка ≥ 90%, кожен вижилий класифікований», але після винесення `make mutation-api` мутував `packages/inventory/src`, не запускаючи 20 тестів пакета: 2 хибних «вижилих», 97.5% | `033ab2f`: тести пакета в `vitest.api.config.mts`; сервіс бібліотеки 80/80 = 100%                         | `standards/dod.md` §4 `2ac3eb3`: тести винесеного модуля — у його Stryker-прогоні |

Також: `GET /orders` сортувався лише за `createdAt`, і 100 000 згенерованих замовлень з однаковим часом повертались у різному порядку — `df52983` (tie-break за `id`), правило повного порядку — `c6813d6`. Коміт із рядком тіла > 100 символів пройшов локально й зробив червоним `conventional-commits` (PR [#12](https://github.com/blvckwhiteee/blvckwhiteee-inventory-order-management/pull/12) з гілки `feature/task5-performance`, закрито без мерджу; робота перенесена в #13 без переписування історії): локального хука `commit-msg` не було — `e5ef149`, правило — `standards/dod.md` §3 `59a935e`.

## Ключове рішення

[adr/07](./adr/07-inventory-library-boundary.md): виносимо Inventory, бо саме він — боттлнек і його контракт змінює виправлення; Orders як бібліотека не змінив би жодної цифри, окремий репозиторій/реєстр — другий CI і версіонування без потреби. [adr/08](./adr/08-inventory-ports-and-di.md): порти, які оголошує бібліотека, і конструкторний DI через фабрику — проти DI-контейнера (декоратори й `reflect-metadata` у бібліотеці, помилки зв'язування лише в рантаймі) і передачі Prisma Client напряму; ціна — мапінг `InventoryError` → HTTP у застосунку. [adr/09](./adr/09-catalog-keyset-pagination.md): keyset за `sku` — проти `OFFSET` (вартість росте з номером сторінки, вставки дають дублікати або пропуски) і кешу всього каталогу (серіалізація 1.1 МБ і GC — саме боттлнек — лишаються).

## Перевірка

Код — `59a935e`.

1. **`make load`, A/B 14.12 в однакових умовах** (перевірка CPU: «до» 1 973 / 1 562 мс, «після» 2 033 / 1 523 мс, ліміт 2 500): змішаний профіль 50 RPS, `/version` → `ab2ef42b…` — OK RPS 17.6, p95 41 973 мс, невдалих 65.7%, **бюджет FAIL** (код 2); `/version` → `02149a7a…` — OK RPS 50.0, p95 16.4 мс, p99 20.2 мс, невдалих 0%, **бюджет PASS**; на 100 RPS — p95 14.8 мс і 0 помилок.
2. **`make profile` (25 RPS):** латентність 13 256 → 7.2 мс, CPU API на запит 48.2 → 8.4 мс, CPU контейнера 97% → 21%, GC 38% → 1.6%.
3. **`make explain`:** каталог 10 000 рядків / 1.166 мс / 298 буферів → 51 рядок / 0.037 мс / 3 буфери, Index Scan `Inventory_sku_key` з `LIMIT`.
4. **`npm ci && npm run check`** → Prettier OK, lint 0, `tsc` OK, **164 + 20 passed**; `npm run test:db` → **38 passed**; `npm run test:e2e` → **8 passed**; `npm run test:coverage` → 100% statements і branches `OrdersService`.
5. **Мутаційне:** `make mutation` → 100%; `make mutation-api` → 94.22% (сервіс бібліотеки 100%, `db-error-mapper` 89.25% — у цьому завданні не змінювався).
6. **Межа бібліотеки:** файл у `packages/inventory/src` з імпортами `@prisma/client`, `fastify`, `pino`, `node:fs`, `../../../src/app` → ESLint **5 помилок** `no-restricted-imports`.
