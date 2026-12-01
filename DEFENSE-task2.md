# DEFENSE - Завдання 2: Від статичних даних до реальної БД

## Намір і критерії

HTTP API (`GET/POST /inventory`, `POST/GET /orders`, `GET /orders/:id`) спершу зроблено на In-Memory репозиторіях (`20f80d4`, перевірено через `app.inject`; запуск без БД `npm run start:memory` додано в `6510d5d`). Потім API переведено на PostgreSQL + Prisma v7 (`beff46d`), маршрути не змінювались. Критерії: [spec.md](./spec.md) §7.

## Топ-3, де V1 (`beff46d`) «зрізав кути»

Команда `npm run audit:repro -- <N>` створює тимчасовий `git worktree` і окрему базу. Пункт зараховується, лише якщо «до» падають саме перелічені тести, а «після» проходять усі.

| # | V1 проти spec | Відтворення «до» | Виправлення | Правило в `standards/dod.md` |
| --- | --- | --- | --- | --- |
| **1** | **N+1:** `orderItem` читався окремо для кожного замовлення (spec §5 п.3) | 1 + 4 операції замість 1 (V1-репозиторій на `9b407d2`, бо логування БД з'явилось лише там) | `9b407d2`: один `findMany` з `include` + лог кожного запиту з `traceId` | Списки й групові операції — одним запитом |
| **2** | **ACID:** списання без транзакції, ключ перевірявся поза нею (spec §5 п.1) | 12/12 замовлень при залишку 5, 2 замовлення на один ключ, часткове списання | `49eabf8`: Unit of Work (tx в ALS), атомарне списання, ключ у транзакції | Межу транзакції задає сервіс через `ITransactionManager` |
| **3** | **Збої БД:** будь-яка помилка Prisma → `500` (spec §6) | невідомий користувач → `500` замість `404` | `d4df562`: мапінг у глобальному `setErrorHandler` | Таймаути пулу, `traceId` у результаті транзакції, події пулу поза контекстом запиту |

Пов'язані коміти:
- **1:** `8dab689`;
- **2:** `ae8c32a`, `4090db3`, `367b293`, `36e90e2`, `0c96abd`, `b6f27e4`;
- **3:** `529639a`, `fb22a8f`, `dc51b6c` (`ECONNREFUSED` → `503`, знайдено ручним `docker compose stop`), `efd72f1`.

## Поведінка на збоях БД (повна матриця: [docs/api.md](./docs/api.md#матриця-помилок))

| Збій | Відповідь |
| --- | --- |
| БД недоступна або таймаут (`P1001`, `ECONNREFUSED`, обрив з'єднання, `57014`) | `503` + `Retry-After: 1` |
| FK користувача (`P2003`) | `404 USER_NOT_FOUND`, списання відкочується |
| Гонка однакового `Idempotency-Key` (`P2002`) | повтор транзакції → `200` з наявним замовленням |

Помилка запиту логується рядком `database error` з `traceId` цього запиту. Помилка простою пулу (`db pool error`) не належить жодному запиту, тому логується з `traceId: system` (`efd72f1`).

## Ключове рішення

* [adr/02-database-and-orm.md](./adr/02-database-and-orm.md): PostgreSQL + Prisma v7 проти Drizzle / TypeORM / сирого `pg`. Тут же описано компроміс: списання сирим SQL одним запитом.
* [adr/03-dependency-and-context-management.md](./adr/03-dependency-and-context-management.md): Constructor DI + AsyncLocalStorage (`traceId`, `userId`, tx-клієнт) проти NestJS DI і ручного протягування параметрів.

## Перевірка

1. **Чистий клон без `.env` і Docker:** `npm ci && npm run check` → exit `0`, без `warn`, 9 файлів, **78 passed**.
2. **PostgreSQL:** `docker compose up -d && npm run test:db` → 5 файлів, **19 passed**, робоча база до і після прогону однакова. `npm run db:check-migrations` → `No difference detected`.
3. **Аудит:** `npm run audit:repro` → 3/3 `REPRODUCED` (саме очікувані тести падають «до» і проходять «після»).
4. **Вручну за README:**
   * `POST /orders` → `201`, повтор → `200`, нестача → `409`, зламаний JSON → `400 VALIDATION_ERROR`;
   * `docker compose stop postgres` → `GET /inventory` дає `503`; у лозі `database error` з `traceId` запиту і `db pool error` з `traceId: system`.

**Версія, на якій виконано перевірку:** `2637c85`.
