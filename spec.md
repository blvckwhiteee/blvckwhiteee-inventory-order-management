# Specification: Inventory & Order Management API

Повні HTTP-контракти, ідемпотентність і матриця помилок з кодами Prisma/PostgreSQL — у [docs/api.md](./docs/api.md). CI/CD, staging і міграції без простою — у [spec-task4.md](./spec-task4.md).

## 1. Намір

Склад і замовлення: працівник складу (`STAFF`) веде каталог і залишки, покупець (`CUSTOMER`) оформлює та скасовує замовлення з атомарним списанням, без overselling і з безпечним повтором (`Idempotency-Key`).

**Поза межами:**

- автентифікація: її замінює заголовок `x-user-id`;
- оплата, доставка, пагінація;
- керування користувачами через API: демо-користувачі створюються сідом `npm run db:seed` або є в `npm run start:memory`.

## 2. Модулі та шари

| Модуль    | Відповідальність                                 | Залежності                                                                                 |
| --------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Inventory | Каталог, залишки, атомарне списання й повернення | `IAccessService` (роль ініціатора)                                                         |
| Orders    | Замовлення, ідемпотентність, скасування          | `IInventoryService` (не таблиця `Inventory`); від Users не залежить, власника перевіряє FK |
| Users     | Ролі, перевірка доступу                          | Немає                                                                                      |

Шари:

- **Routes:** HTTP і JSON Schema;
- **Services:** бізнес-операції, доступи, міжмодульні виклики; межу транзакції задають через `ITransactionManager`;
- **Repositories:** Prisma і SQL. `$transaction` є тільки в `src/db/`, SQL — тільки в `src/db/` і `*.prisma-repository.ts`.

`traceId` (його генерує сервер), `correlationId` (вхідний `x-trace-id`), `userId` і tx-клієнт передаються через AsyncLocalStorage, залежності — через конструктори.

## 3. Основні сценарії

| Сценарій                                | Очікувана поведінка                                                                                                               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /inventory`                        | `200`, каталог за `sku`                                                                                                           |
| `POST /inventory` (`STAFF`)             | `201`; не `STAFF` → `403`; той самий `sku` → `409`                                                                                |
| `POST /inventory/:id/restock` (`STAFF`) | `200`, атомарний `+ quantity`; немає товару → `404`                                                                               |
| `POST /orders`                          | `201` і списання всіх позицій; той самий ключ і тіло → `200` без повторного списання; інше тіло → `422`; бракує → `409`, без змін |
| `GET /orders`, `GET /orders/:id`        | `200` лише власні замовлення; чуже → `404`                                                                                        |
| `POST /orders/:id/cancel` (власник)     | `200`, статус `CANCELLED`, залишки повертаються; повторне скасування → `409`                                                      |

## 4. Дані

```mermaid
erDiagram
    USER ||--o{ ORDER : places
    ORDER ||--|{ ORDER_ITEM : contains
    INVENTORY ||--o{ ORDER_ITEM : "reserved in"
    USER {
        uuid id PK
        string role "CUSTOMER | STAFF"
    }
    INVENTORY {
        uuid id PK
        string sku UK
        int stockQuantity "CHECK >= 0"
    }
    ORDER {
        uuid userId FK
        string idempotencyKey "UK with userId"
        string status "CREATED | CANCELLED"
    }
    ORDER_ITEM {
        uuid inventoryId FK
        int quantity "CHECK > 0"
    }
```

## 5. Ключові запити

1. **Оформлення:** одна транзакція `OrdersService` → `ITransactionManager.run()` (`PrismaUnitOfWork`, ReadCommitted):
   - пошук за `(userId, idempotencyKey)`;
   - один `UPDATE "Inventory" … FROM (VALUES …) WHERE stockQuantity >= qty RETURNING id` для всіх позицій;
   - `order.create`.
     `IInventoryService` приєднується до тієї ж транзакції, бо tx-клієнт лежить в ALS.
2. **Скасування:** одна транзакція:
   - `updateMany WHERE id AND status = CREATED`;
   - повернення всіх позицій одним `UPDATE … + quantity`.
     Конкурентне друге скасування отримує 0 змінених рядків → `409`.
3. **Списки:** `order.findMany({ include: { items: { include: { inventory: true } } } })`, один запит, без N+1.

## 6. Помилки

- **`400`** — валідація, зокрема зламаний JSON;
- **`403`** — не `STAFF`;
- **`404`** — немає сутності або вона чужа;
- **`409`** — нестача товару, повторне скасування, дубль `sku`;
- **`422`** — ключ з іншим тілом;
- **`503`** — БД недоступна чи таймаут, з `Retry-After`.

Деталі й коди Prisma — у [docs/api.md](./docs/api.md#матриця-помилок).

## 7. Критерії прийняття

- [ ] Сценарії з §3 повертають описані коди; помилки обробляє один глобальний `setErrorHandler`.
- [ ] Якщо бракує будь-якої позиції, транзакція відкочується: залишки не змінюються, замовлення немає.
- [ ] Повтор `POST /orders` з тим самим ключем і тілом не списує товар удруге.
- [ ] Скасування повертає залишки рівно один раз; якщо повернення не вдалося, статус не змінюється.
- [ ] Склад змінює лише `STAFF`; ініціатор і `traceId` є в кожному рядку логу, зокрема в операціях з БД разом із результатом.
- [ ] Orders працює із залишками лише через `IInventoryService`; сервіси не знають про Prisma.
- [ ] `npm ci && npm run check` зелений без Docker; `npm run test:db` працює на окремій базі.
