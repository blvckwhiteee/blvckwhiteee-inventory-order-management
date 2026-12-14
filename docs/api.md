# API: повні контракти та матриця помилок

Стислий опис і критерії прийняття — у [spec.md](../spec.md). Тут — деталі, на які спирається код і тести.

## Загальне

- Помилка завжди має форму `{ "error": "<CODE>", "message": "<text>", "traceId": "<id>" }`.
- `traceId` (business-process ID) завжди генерує сервер: UUID, заголовок відповіді `x-trace-id`, є в кожному рядку логу. Вхідний `x-trace-id` клієнта зберігається як `correlationId` (лог, заголовок відповіді `x-correlation-id`) і на `traceId` не впливає.
- `x-user-id` (uuid) — ініціатор запиту. Він потрапляє в AsyncLocalStorage і в кожен рядок логу. Ролі: `CUSTOMER` (замовлення) і `STAFF` (склад).

## Ендпоінти

| Метод і шлях                  | Вхід                                                                                                                                                       | Успіх                                                                                                                             | Помилки                                                                                                                                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /inventory`              | query `limit` (int 1..100, за замовчуванням 50), `after` (`sku` останнього товару попередньої сторінки, 1..64)                                             | `200` `{ items: [{ id, sku, name, stockQuantity }], nextCursor: string                                                            | null }`, `items`за`sku`, `nextCursor = null` на останній сторінці (adr/09)                                                                               | `400`, `503` |
| `POST /inventory`             | `x-user-id` (роль `STAFF`); body `{ sku: string(1..64), name: string(1..200), stockQuantity: int ≥ 0 }`                                                    | `201` створений товар                                                                                                             | `400`, `403 FORBIDDEN`, `409 SKU_ALREADY_EXISTS`, `503`                                                                                                  |
| `POST /inventory/:id/restock` | `x-user-id` (роль `STAFF`); body `{ quantity: int ≥ 1 }`                                                                                                   | `200` товар з новим залишком (атомарний `+ quantity`)                                                                             | `400`, `403 FORBIDDEN`, `404 INVENTORY_NOT_FOUND`, `503`                                                                                                 |
| `POST /orders`                | `x-user-id`, `Idempotency-Key` (8..128 символів); body `{ items: [{ inventoryId: uuid, quantity: int ≥ 1 }] }`, 1..50 позицій без дублікатів `inventoryId` | `201` `{ id, userId, status, createdAt, items: [{ inventoryId, sku, name, quantity }] }`; повтор — `200` (див. «Ідемпотентність») | `400`, `404 USER_NOT_FOUND` / `INVENTORY_NOT_FOUND`, `409 INSUFFICIENT_STOCK`, `422 IDEMPOTENCY_KEY_REUSED`, `503`                                       |
| `GET /orders`                 | `x-user-id`                                                                                                                                                | `200` замовлення користувача з позиціями, від нових до старих (`createdAt desc`, при рівності — `id desc`)                        | `400`, `503`                                                                                                                                             |
| `GET /orders/:id`             | `x-user-id`, `id` (uuid)                                                                                                                                   | `200` замовлення з позиціями                                                                                                      | `400`, `404 ORDER_NOT_FOUND` (зокрема чуже), `503`                                                                                                       |
| `POST /orders/:id/cancel`     | `x-user-id` (власник)                                                                                                                                      | `200` замовлення зі статусом `CANCELLED`; залишки всіх позицій повертаються в тій самій транзакції                                | `400`, `404 ORDER_NOT_FOUND` (зокрема чуже), `409 ORDER_ALREADY_CANCELLED` (повторне, зокрема конкурентне скасування), `500 STOCK_RELEASE_FAILED`, `503` |

## Ідемпотентність і повтори

- **`POST /orders`.** Ключ унікальний у межах користувача (`UNIQUE (userId, idempotencyKey)`), тож такий самий ключ іншого користувача створює окреме замовлення.
  - Повтор із тим самим тілом повертає `200` і наявне замовлення без повторного списання. Тілом вважається `requestHash`: sha256 від `items`, відсортованих за `inventoryId`.
  - Той самий ключ з іншими `items` дає `422 IDEMPOTENCY_KEY_REUSED`.
  - Замовлення, створені до міграції `20261201150200_order_request_hash`, мають `requestHash = ""` і повертаються без порівняння тіла.
  - Гонка двох однакових ключів одного користувача: другий запит отримує `P2002`, його транзакція повторюється й повертає вже наявне замовлення.
- **`POST /inventory`** не має `Idempotency-Key`: природний ключ тут `sku`. Повтор після таймауту отримає `409 SKU_ALREADY_EXISTS`, тож клієнт має перевірити товар через `GET /inventory`.
- **`POST /orders/:id/cancel`** не ідемпотентний: повтор дає `409 ORDER_ALREADY_CANCELLED`, щоб клієнт бачив, що товар уже повернуто.

## Порядок перевірок у `POST /orders`

Валідація (`400`) → дублікати `inventoryId` (`400`) → `Idempotency-Key` (`200` / `422`) → товар і залишок (`404` / `409`) → користувач (`404`).

Користувача перевіряє лише FK `Order_userId_fkey` на `order.create`, бо Orders не залежить від модуля Users (рішення Завдання 1). Тому невідомий користувач із нестачею товару отримує `409`, а не `404`. In-memory режим повторює цей контракт.

## Матриця помилок

| HTTP         | Код                                                                                               | Причина                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `400`        | `VALIDATION_ERROR`                                                                                | Невалідне тіло, параметри або заголовки (`x-user-id`, `Idempotency-Key`), зламаний або порожній JSON                                                                     |
| `403`        | `FORBIDDEN`                                                                                       | Ініціатор зміни складу не має ролі `STAFF` або невідомий (однакова відповідь, щоб не розкривати існування id)                                                            |
| `404`        | `ORDER_NOT_FOUND`, `INVENTORY_NOT_FOUND`, `USER_NOT_FOUND`, `RECORD_NOT_FOUND`                    | Сутності немає або вона чужа; Prisma `P2025`, FK `P2003` (код за назвою обмеження)                                                                                       |
| `409`        | `INSUFFICIENT_STOCK`, `ORDER_ALREADY_CANCELLED`, `SKU_ALREADY_EXISTS`, `IDEMPOTENCY_KEY_CONFLICT` | Бракує залишку; повторне скасування; Prisma `P2002` (код за назвою унікального індексу); `IDEMPOTENCY_KEY_CONFLICT` — лише якщо гонка ключа не розв'язалась за 3 повтори |
| `413`, `415` | `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`                                                     | Тіло більше за ліміт Fastify; `content-type` не `application/json`                                                                                                       |
| `422`        | `IDEMPOTENCY_KEY_REUSED`                                                                          | Той самий `Idempotency-Key` з іншим тілом                                                                                                                                |
| `503`        | `DATABASE_UNAVAILABLE`, `DATABASE_TIMEOUT`, `TRANSACTION_CONFLICT`                                | Причини: див. нижче                                                                                                                                                      |
| `500`        | `INTERNAL_SERVER_ERROR`, `STOCK_RELEASE_FAILED`                                                   | Будь-яка інша необроблена помилка (і код `AppError` за замовчуванням); не вдалося повернути залишок при скасуванні (rollback)                                            |

Причини `503` (усі з заголовком `Retry-After: 1`):

- `DATABASE_UNAVAILABLE`:
  - немає з'єднання: `P1001`, `P1008`, `P1017`, `P2024`, помилка ініціалізації;
  - таймаут підключення пулу `DB_CONNECT_TIMEOUT_MS`;
  - сокетні коди `ECONNREFUSED` / `ECONNRESET`;
  - `Connection terminated unexpectedly`.
- `DATABASE_TIMEOUT`: запит перевищив `statement_timeout` (`57014`, `DB_STATEMENT_TIMEOUT_MS`).
- `TRANSACTION_CONFLICT`: `P2034` після вичерпаних повторів.

Внутрішні коди Fastify (`FST_ERR_*`) назовні не віддаються: вони лише в лозі (`fastifyCode`). Мапінг виконує лише глобальний `setErrorHandler` (`src/db/db-error-mapper.ts`), у сервісах немає `try/catch`.

Транзакція повторюється до 3 разів лише в двох випадках:

- `P2034` / `TransactionWriteConflict` (serialization `40001`, deadlock `40P01`);
- `P2002` на індексі `Order_userId_idempotencyKey_key`.

Інші порушення унікальності (наприклад, `sku`) не повторюються.
