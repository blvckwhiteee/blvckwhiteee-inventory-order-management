# DEFENSE - Завдання 2: Від статичних даних до реальної БД

## Намір і критерії

Повний HTTP API (`GET/POST /inventory`, `POST/GET /orders`, `GET /orders/:id`) спочатку зібрано на In-Memory репозиторіях (`20f80d4`), потім переведено на PostgreSQL + Prisma v7 (`beff46d`) без змін у маршрутах і сервісах. Критерії ([spec.md](./spec.md), розділ 7): без overselling, повний відкат замовлення, ідемпотентний `POST /orders`, SQL і транзакції лише в репозиторіях, `traceId` у кожному рядку логу, детерміновані коди помилок БД.

## Топ-3, де я «зрізав кути» у V1 (`beff46d`) і виправив

| # | Що було у V1 (проти spec) | Як підтверджено | Виправлення (коміт) |
| --- | --- | --- | --- |
| **1** | **N+1:** `PrismaOrdersRepository.findAll()` читав замовлення, а потім `orderItem.findMany` для кожного (spec, розділ 5.3). Запити до БД не логувалися. | Тест `query-logging.db.test.ts` на коді V1: 1 + 4 операції (`Order.findMany` + 4 × `OrderItem.findMany`) для 4 замовлень. | Один `findMany` з `include: { items: { include: { inventory: true } } }`; розширення Prisma `query.$allOperations` логує кожну операцію (`model`, `operation`, `durationMs`, `status`) з `traceId` (`9b407d2`). |
| **2** | **ACID та ідемпотентність:** списання `findUnique` → перевірка в JS → `update` без транзакції; `Idempotency-Key` перевірявся поза транзакцією (spec, розділ 5.2, критерії 2–3). | `transactions.db.test.ts` на коді V1: 12 з 12 замовлень пройшли при залишку 5; однаковий ключ створив 2 замовлення; при нестачі другої позиції перша лишилася списаною. | `$transaction` через `PrismaUnitOfWork` (tx у ALS); атомарний `updateMany({ where: { id, stockQuantity: { gte } }, data: { decrement } })`, `count = 0` → `409` і rollback; ключ перевіряється в транзакції; стабільний порядок блокувань; `withRetry` на `P2034`/`P2002` (`49eabf8`). |
| **3** | **Збої БД:** будь-яка помилка Prisma ставала `500` (spec, розділ 6). | `errors.db.test.ts` на попередньому коміті: замовлення для неіснуючого користувача → `500` замість `404`. | Мапінг у глобальному `setErrorHandler` через `db-error-mapper.ts`, без `try/catch` у сервісах (`d4df562`). |

## Поведінка на збоях БД

| Помилка | Відповідь | Де виникає |
| --- | --- | --- |
| `P2002` (unique) | `409`: `SKU_ALREADY_EXISTS` / `IDEMPOTENCY_KEY_CONFLICT` за назвою індексу | Гонка `POST /inventory` з тим самим `sku`. Для `idempotencyKey` транзакцію спершу повторюють, і вона повертає вже створене замовлення (`200`) |
| `P2003` (FK) | `404 USER_NOT_FOUND` / `INVENTORY_NOT_FOUND`; транзакція відкочується, залишок не змінюється | `POST /orders` з `x-user-id`, якого немає в `User` |
| `P2025` | `404 RECORD_NOT_FOUND` | Поточні запити (`findUnique`, `updateMany`) його не кидають. Мапінг залишено як захисну сітку, він покритий unit-тестом |
| Втрата з'єднання (`P1001`, `P1008`, `P1017`, `P2024`, init error) | `503 DATABASE_UNAVAILABLE` + `Retry-After: 1`, рядок `error` з `traceId` | Unit-тест: реальний Prisma-клієнт до закритого порту → `503` для `GET /inventory` і `POST /orders` |
| `P2034` (serialization / deadlock) | До 3 повторів транзакції, далі `503 TRANSACTION_CONFLICT` | Конкурентні транзакції |

## Ключові рішення

* [adr/02-database-and-orm.md](./adr/02-database-and-orm.md): PostgreSQL + Prisma v7 проти Drizzle / TypeORM / сирого `pg`.
* [adr/03-dependency-and-context-management.md](./adr/03-dependency-and-context-management.md): Constructor DI + Composition Root (`src/container.ts`) + AsyncLocalStorage для `traceId`, `userId` і транзакції проти NestJS DI, DI-контейнера та ручного протягування параметрів.

## Перевірка

* **Чистий клон без `.env` і без Docker:** `npm ci && npm run check` → exit `0`, без жодного рядка `warn`/`error`. `prisma generate` (v7.10.1), `eslint .` без помилок, `tsc` збирає `dist/`, `vitest run --dir test`: 6 файлів, **54 passed** (API на In-Memory, логер, ретраї, мапінг помилок БД).
* **Інтеграційні тести на PostgreSQL 15 (Docker):** `docker compose up -d && npm run test:db` → `prisma migrate deploy` + `vitest run --dir test-db`: 4 файли, **11 passed** (N+1, `traceId` у логах БД, 12 конкурентних замовлень, 5 паралельних запитів з одним `Idempotency-Key`, rollback, FK → `404`).
* **Версія коду, на якій виконано перевірку** (`git rev-parse --short HEAD` до документаційного коміту): `d4df562`.
