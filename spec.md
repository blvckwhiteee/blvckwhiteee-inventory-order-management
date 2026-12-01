# Specification: Inventory & Order Management API

## 1. Намір

HTTP API складу й замовлень: облік залишків і оформлення замовлень з атомарним списанням товару, ідемпотентністю та транзакційною консистентністю (PostgreSQL + Prisma v7).

**Поза межами:** автентифікація (JWT замінено заголовком `x-user-id`), оплата, доставка, пагінація, керування користувачами через API. Демо-користувач і товари з фіксованими id створюються сідом (`npm run db:seed`) або завантажуються в режимі `npm run start:memory` (`src/db/demo-data.ts`).

## 2. Модулі та залежності

| Модуль | Відповідальність | Залежності |
| --- | --- | --- |
| Inventory | Каталог товарів і залишки, атомарне резервування | Немає |
| Orders | Оформлення й перегляд замовлень, ідемпотентність | `IInventoryService` (не БД Inventory напряму) |
| Users | Ролі `CUSTOMER` / `STAFF`, перевірка доступу ініціатора (`IAccessService`) | Немає; Inventory залежить від `IAccessService`, Orders від Users не залежить (власника перевіряє FK) |

Шари: **Routes** (HTTP + валідація входу/виходу) → **Services** (бізнес-логіка, міжмодульні виклики) → **Repositories** (Prisma/SQL). Межу транзакції задає сервіс лише через абстракцію `ITransactionManager` і не знає про Prisma; `$transaction` викликається тільки в `src/db/prisma-unit-of-work.ts`, SQL — тільки в `src/db/` та `*.prisma-repository.ts`. `traceId` і `userId` передаються через `AsyncLocalStorage`, залежності — через конструктори (Composition Root).

*Аудит залежностей (Завдання 1):* у першій версії `Orders` залежав від `Users`; виправлено — `Orders` отримує лише `userId` з контексту.

## 3. HTTP-контракти

Усі відповіді з помилкою: `{ "error": "<CODE>", "message": "<text>", "traceId": "<id>" }`. Business-process ID `traceId` завжди генерує сервер (UUID, заголовок відповіді `x-trace-id`); вхідний `x-trace-id` клієнта зберігається як `correlationId` (лог, заголовок `x-correlation-id`) і не впливає на `traceId`.

| Метод і шлях | Вхід | Успіх | Помилки |
| --- | --- | --- | --- |
| `GET /inventory` | — | `200` `[{ id, sku, name, stockQuantity }]`, сортування за `sku` | `503` |
| `POST /inventory` | заголовок `x-user-id` (uuid, роль `STAFF`); body `{ sku: string(1..64), name: string(1..200), stockQuantity: int ≥ 0 }` | `201` створений товар | `400` валідація або немає `x-user-id`, `403 FORBIDDEN` (не `STAFF` або невідомий), `409 SKU_ALREADY_EXISTS`, `503` |
| `POST /inventory/:id/restock` | заголовок `x-user-id` (роль `STAFF`); body `{ quantity: int ≥ 1 }` | `200` товар з новим залишком (атомарний `+ quantity`) | `400`, `403 FORBIDDEN`, `404 INVENTORY_NOT_FOUND`, `503` |
| `POST /orders` | заголовки `x-user-id` (uuid), `Idempotency-Key` (8..128 символів); body `{ items: [{ inventoryId: uuid, quantity: int ≥ 1 }] }` (1..50 позицій, без дублікатів `inventoryId`) | `201` `{ id, userId, status, createdAt, items[] }`; повтор того самого користувача з тим самим ключем — `200` і те саме замовлення без повторного списання. Ключ унікальний у межах користувача: такий самий ключ іншого користувача створює окреме замовлення. Повтор із тим самим ключем, але іншими `items` — `422` | `400`, `404 USER_NOT_FOUND`/`INVENTORY_NOT_FOUND`, `409 INSUFFICIENT_STOCK`, `422 IDEMPOTENCY_KEY_REUSED`, `503` |
| `GET /orders` | заголовок `x-user-id` | `200` замовлення користувача з позиціями, від нових до старих | `400`, `503` |
| `GET /orders/:id` | заголовок `x-user-id`, `id` (uuid) | `200` замовлення з позиціями | `400`, `404 ORDER_NOT_FOUND` (зокрема чуже замовлення), `503` |
| `POST /orders/:id/cancel` | заголовок `x-user-id` (власник) | `200` замовлення зі статусом `CANCELLED`; залишки всіх позицій повертаються в тій самій транзакції | `400`, `404 ORDER_NOT_FOUND` (зокрема чуже), `409 ORDER_ALREADY_CANCELLED` (повторне, зокрема конкурентне скасування), `503` |

## 4. Схема БД

```mermaid
erDiagram
    USER ||--o{ ORDER : places
    ORDER ||--|{ ORDER_ITEM : contains
    INVENTORY ||--o{ ORDER_ITEM : "reserved in"
    USER {
        uuid id PK
        string email UK
    }
    INVENTORY {
        uuid id PK
        string sku UK
        string name
        int stockQuantity "CHECK >= 0"
    }
    ORDER {
        uuid id PK
        uuid userId FK
        string idempotencyKey "UK (userId, idempotencyKey)"
        string requestHash "sha256 of sorted items"
        string status "CREATED | CANCELLED"
        datetime createdAt
    }
    ORDER_ITEM {
        uuid id PK
        uuid orderId FK
        uuid inventoryId FK
        int quantity
    }
```

## 5. Ключові запити

1. **Каталог:** `inventory.findMany({ orderBy: { sku: 'asc' } })`.
2. **Оформлення замовлення** — одна транзакція, яку відкриває `OrdersService` через `ITransactionManager.run()` (реалізація: `PrismaUnitOfWork` → `prisma.$transaction`, ReadCommitted):
   1. `order.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } })`: якщо знайдено і `requestHash` (sha256 від `items`, відсортованих за `inventoryId`) збігається, повернути наявне замовлення (`200`); якщо відрізняється — `422 IDEMPOTENCY_KEY_REUSED`. Замовлення, створені до міграції `20261201150200_order_request_hash`, мають `requestHash = ""` (відбитка немає) і повертаються за ключем без порівняння тіла (старий контракт).
   2. Усі позиції одним запитом: `UPDATE "Inventory" ... FROM (VALUES (id, qty), ...) WHERE stockQuantity >= qty RETURNING id` (`$queryRaw` у репозиторії). Повернуто менше рядків, ніж позицій → один `findMany` по невдалих id: немає товару → `404`, бракує → `409`; транзакція відкочується. Кількість запитів не залежить від кількості позицій. Сортування VALUES за `id` лише зменшує ймовірність deadlock (порядок блокувань визначає план join); deadlock `40P01` → `TransactionWriteConflict` → повтор транзакції.
   3. `order.create({ data: { userId, idempotencyKey, requestHash, items: { create: [...] } } })`. Існування користувача перевіряє лише FK `Order_userId_fkey` (`P2003` → `404 USER_NOT_FOUND`, rollback): Orders не залежить від модуля Users (рішення Завдання 1). In-memory режим повторює цей контракт набором відомих `userId`.
   4. Гонка двох однакових ключів одного користувача: `P2002` на `Order_userId_idempotencyKey_key` → повтор транзакції, який читає й повертає наявне замовлення.

   **Одна транзакція на два модулі.** `PrismaUnitOfWork.run()` кладе tx-клієнт в AsyncLocalStorage, а всі репозиторії беруть `unitOfWork.client`, тож автоматично працюють у ній. `OrdersService` не звертається до таблиці `Inventory`: він викликає `IInventoryService.reserveStock()`, чий власний `transactions.run()` бачить активну транзакцію й приєднується до неї (поза замовленням `reserveStock` відкриває власну). Будь-яка `AppError` відкочує і списання, і замовлення.

   **Порядок перевірок:** валідація (`400`) → дублікати `inventoryId` (`400`) → `Idempotency-Key` (`200`/`422`) → товар і залишок (`404`/`409`) → користувач (`404`). Тому невідомий користувач із нестачею товару отримує `409`, а не `404`.

3. **Замовлення користувача:** `order.findMany({ where: { userId }, include: { items: { include: { inventory: true } } } })` — один запит, без N+1.

## 6. Матриця помилок

| HTTP | Код | Причина |
| --- | --- | --- |
| `403` | `FORBIDDEN` | Ініціатор зміни складу не має ролі `STAFF` або невідомий (однакова відповідь, щоб не розкривати існування id) |
| `400` | `VALIDATION_ERROR` | Невалідне тіло, параметри або заголовки (`x-user-id`, `Idempotency-Key`), зламаний або порожній JSON |
| `422` | `IDEMPOTENCY_KEY_REUSED` | Той самий `Idempotency-Key` повторно використано з іншим тілом запиту |
| `413`, `415` | `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` | Тіло більше за ліміт Fastify; `content-type` не `application/json` |
| `404` | `ORDER_NOT_FOUND`, `INVENTORY_NOT_FOUND`, `USER_NOT_FOUND`, `RECORD_NOT_FOUND` | Сутності немає або вона чужа; Prisma `P2025`, FK-порушення `P2003` (код за назвою обмеження) |
| `409` | `INSUFFICIENT_STOCK`, `ORDER_ALREADY_CANCELLED`, `SKU_ALREADY_EXISTS`, `IDEMPOTENCY_KEY_CONFLICT` | Бракує залишку; Prisma `P2002` (код за назвою унікального індексу); `IDEMPOTENCY_KEY_CONFLICT` лише якщо гонка однакового ключа не розв'язалася за 3 повтори |
| `503` | `DATABASE_UNAVAILABLE`, `DATABASE_TIMEOUT`, `TRANSACTION_CONFLICT` | Немає з'єднання (`P1001`, `P1008`, `P1017`, `P2024`, помилка ініціалізації, таймаут підключення пулу `DB_CONNECT_TIMEOUT_MS`, сокетні коди `ECONNREFUSED`/`ECONNRESET` та `Connection terminated unexpectedly` після зупинки сервера); запит перевищив `statement_timeout` (`57014`, `DB_STATEMENT_TIMEOUT_MS`); `P2034` після вичерпаних ретраїв. Заголовок `Retry-After: 1` |
| `500` | `INTERNAL_SERVER_ERROR`, `STOCK_RELEASE_FAILED` | Будь-яка інша необроблена помилка (також код `AppError` за замовчуванням) |

Внутрішні коди Fastify (`FST_ERR_*`) назовні не віддаються, вони лише в лозі (`fastifyCode`).

Мапінг виконує лише глобальний `setErrorHandler` (`src/db/db-error-mapper.ts`); сервіси не містять `try/catch`. Транзакції повторюються до 3 разів лише при `P2034` / `TransactionWriteConflict` (serialization `40001`, deadlock `40P01`) і `P2002` саме на індексі `Order_userId_idempotencyKey_key` (гонка однакового ключа). Інші порушення унікальності (наприклад, `sku`) не повторюються.

## 7. Критерії прийняття

- [ ] Усі сценарії з розділу 3 повертають описані коди та форму відповіді.
- [ ] Якщо будь-якої позиції бракує, транзакція відкочується повністю: залишки не змінюються, замовлення не створюється.
- [ ] Скасування повертає залишки рівно один раз (повтор і конкурентний повтор — `409`); якщо повернення не вдалося, статус замовлення не змінюється.
- [ ] Склад змінює лише користувач з роллю `STAFF` (`403` інакше); ініціатор є в кожному рядку логу.
- [ ] Повторний `POST /orders` з тим самим `Idempotency-Key` не списує товар удруге й повертає те саме замовлення.
- [ ] `Orders` звертається до залишків лише через `IInventoryService`; сервіси задають межу транзакції лише через `ITransactionManager` і не знають про Prisma; `$transaction` і SQL є тільки в `src/db/` та `*.prisma-repository.ts`.
- [ ] Кожен рядок логу (зокрема операції з БД) містить `traceId`; помилки обробляє єдиний глобальний `setErrorHandler`.
- [ ] `npm ci && npm run check` зелений без запущеного Docker; тести з реальною БД запускаються окремо (`npm run test:db`) на власній базі `TEST_DATABASE_URL` і не змінюють робочу.
