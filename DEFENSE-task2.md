# DEFENSE - Завдання 2: Від статичних даних до реальної БД

## Намір і критерії

Повний HTTP API (`GET/POST /inventory`, `POST/GET /orders`, `GET /orders/:id`) спершу зроблено на In-Memory репозиторіях (`20f80d4`, перевірено через `app.inject` у `npm test`; режим запуску без БД `npm run start:memory` додано пізніше в `6510d5d`). Потім API переведено на PostgreSQL + Prisma v7 (`beff46d`), маршрути при цьому не змінювались. Критерії: [spec.md](./spec.md) §7.

## Топ-3, де V1 (`beff46d`) «зрізав кути»: відтворення, виправлення, правило

Кожен рядок відтворюється командою `npm run audit:repro -- <N>`. Вона створює тимчасовий `git worktree` і окрему базу `*_audit`, проганяє тест «до» (очікує падіння) і «після» (очікує проходження).

| # | V1 проти spec | Відтворення «до» | Виправлення | Першопричина → правило |
| --- | --- | --- | --- | --- |
| **1** | **N+1:** `findAll()` читав `orderItem` окремо для кожного замовлення, запити до БД не логувалися (§5.3) | `-- 1`: на `9b407d2` з V1-репозиторієм із `beff46d` (логування з'явилося лише у виправленні) отримуємо 1 + 4 операції замість 1 | `9b407d2`: один `findMany` з `include` і логування `query.$allOperations`. `8dab689`: списання одним `UPDATE ... FROM (VALUES ...)`, однакова кількість операцій для 1 і 5 позицій | Цикл запитів не був заборонений → `dod.md`: «списки й групові операції — одним запитом» |
| **2** | **ACID:** `findUnique` → перевірка в JS → `update` без транзакції, ключ перевірявся поза транзакцією (§5.2, §7) | `-- 2`: `beff46d` + тест з `49eabf8`: 12/12 замовлень при залишку 5, 2 замовлення на один ключ, часткове списання (3 замість 5) | `49eabf8`: Unit of Work (tx в ALS), атомарне списання, ключ у транзакції. `ae8c32a`: `reserveStock` атомарний сам по собі. `4090db3`: ключ унікальний для користувача. `367b293`: `422` на інше тіло. `36e90e2`: ретраї лише `40001`/`40P01` і гонки ключа | Атомарність трималась на домовленості → `dod.md` і spec §5.2: «межу транзакції задає сервіс через `ITransactionManager`; `$transaction` і SQL — лише в `src/db/` і репозиторіях» |
| **3** | **Збої БД:** будь-яка помилка Prisma → `500` (§6) | `-- 3`: `49eabf8` + тест з `d4df562`: невідомий користувач → `500` замість `404` | `d4df562`: мапінг у `setErrorHandler`. `529639a`: таймаути пулу. `df2d5c8` / `fb22a8f`: логи пулу та commit/rollback. `dc51b6c`: `ECONNREFUSED` і обірване з'єднання → `503` (знайдено ручним `docker compose stop`: було `500`) | Сценарій «БД зникла» не перевірявся → `dod.md`: таймаути пулу, `traceId` у результаті транзакції |

Інші виправлення після рев'ю:
- `97b28c7`: коди помилок Fastify приведено до spec;
- `d7049b9`: демо-сід і приклади `curl`;
- `d6b3aae`: окрема `TEST_DATABASE_URL`;
- `bd60fee`: порядок перевірок і FK користувача в обох режимах;
- `0701320`: прибрано попередження Vitest.

## Поведінка на збоях БД

| Збій | Відповідь | Лог (усі рядки з `traceId`) |
| --- | --- | --- |
| `P2002` | `409 SKU_ALREADY_EXISTS`; для гонки однакового ключа — повтор транзакції → `200` | `db query failed`, `transaction rolled back` |
| `P2003` (FK користувача) | `404 USER_NOT_FOUND`, rollback списання | те саме |
| `P2025` | `404 RECORD_NOT_FOUND`: поточні запити його не кидають, мапінг лишено як захисну сітку (unit-тест) | `database error` |
| Втрата з'єднання (`P1001`, `ECONNREFUSED`, `Connection terminated unexpectedly`, таймаут підключення) | `503 DATABASE_UNAVAILABLE` + `Retry-After: 1` за ≤ `DB_CONNECT_TIMEOUT_MS` | `db pool error`, `database error` |
| `statement_timeout` (`57014`) / `P2034` після 3 повторів | `503 DATABASE_TIMEOUT` / `503 TRANSACTION_CONFLICT` | `transaction retry`, `transaction rolled back` |

## Ключові рішення

* [adr/02-database-and-orm.md](./adr/02-database-and-orm.md): PostgreSQL + Prisma v7 проти Drizzle / TypeORM / сирого `pg`.
* [adr/03-dependency-and-context-management.md](./adr/03-dependency-and-context-management.md): Constructor DI + AsyncLocalStorage (`traceId`, `userId`, tx-клієнт) проти NestJS DI, DI-контейнера та ручного протягування параметрів. Межу транзакції задає сервіс через `ITransactionManager`, а `$transaction` викликається лише в `src/db/prisma-unit-of-work.ts`.

## Перевірка

* **Чистий клон без `.env` і Docker:** `npm ci && npm run check` → exit `0`, жодного `warn`/`error`; `vitest run --dir test`: 9 файлів, **76 passed**.
* **PostgreSQL:** `docker compose up -d && npm run test:db` (база `TEST_DATABASE_URL`) → 5 файлів, **18 passed**. Робоча база `DATABASE_URL` до і після прогону однакова (`Inventory|Order|User = 5|1|2`).
* **Аудит:** `npm run audit:repro` → 3/3 `REPRODUCED: fails before the fix, passes after`.
* **Вручну за README на чистій базі:**
  * `db:seed` створив 1 користувача і 3 товари;
  * `POST /inventory` → `201`, `POST /orders` → `201`, повтор → `200`;
  * нестача товару → `409`, зламаний JSON → `400 VALIDATION_ERROR`;
  * `docker compose stop postgres` → `GET /inventory` дає `503` з `Retry-After: 1`, у лозі `db pool error` і `database error` з `traceId` запиту.
* **Версія коду, на якій виконано перевірку:** `dc51b6c`.
