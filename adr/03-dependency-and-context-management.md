# 03: Constructor DI + AsyncLocalStorage для залежностей і контексту запиту

## Status

Accepted

## Context

Сервісам і репозиторіям потрібні логер, репозиторії, менеджер транзакцій, а також дані запиту: `traceId`, `userId` і активна транзакція Prisma. Якщо передавати все це параметрами, сигнатури розростаються до 10–15 аргументів, а `traceId` легко загубити — і тоді рядок логу (зокрема запит до БД) лишається без нього. Водночас треба легко підмінювати реалізації: In-Memory в unit-тестах, PostgreSQL у продакшені.

## Decision Drivers

- Кожен рядок логу на кожному рівні, включно з операціями БД, містить `traceId`.
- Немає протягування `traceId`/`userId`/`tx` через параметри сервісів і репозиторіїв.
- Підміна реалізацій (In-Memory ↔ Prisma) без змін у сервісах.
- Явні, перевірювані компілятором залежності; без декораторів і `reflect-metadata`.
- Мінімум рантайм-магії й залежностей на Fastify.

## Considered Options

- **Constructor DI + Composition Root + AsyncLocalStorage**
  - _Плюси:_ залежності видно в конструкторі й перевіряє `tsc`; уся збірка в одному файлі (`src/container.ts`); ALS — вбудований механізм Node.js, контекст доступний у будь-якому `await`.
  - _Мінуси:_ ручне зв'язування в Composition Root; контекст ALS — неявна залежність (функція може викликатися поза запитом).
- **NestJS DI**
  - _Плюси:_ автоматичне зв'язування, scopes (request-scoped провайдери), готова екосистема.
  - _Мінуси:_ перехід з Fastify-застосунку на фреймворк; декоратори й `reflect-metadata`; request-scope перестворює граф залежностей на кожен запит.
- **DI-контейнер (awilix / tsyringe)**
  - _Плюси:_ автоматична реєстрація, scoped-контейнери на запит.
  - _Мінуси:_ резолв за рядковими ключами або декораторами — помилки зв'язування видно лише в рантаймі; ще одна залежність для графа з кількох класів.
- **Ручне протягування параметрів (`traceId`, `userId`, `tx`)**
  - _Плюси:_ повністю явний потік даних, нуль механізмів.
  - _Мінуси:_ роздуті сигнатури; кожен новий шар має пам'ятати про `traceId`; транзакцію треба передавати в кожен метод репозиторію.

## Decision

Обрано **Constructor DI + Composition Root + AsyncLocalStorage**:

- `src/container.ts` створює логер, репозиторії (In-Memory або Prisma), менеджер транзакцій і сервіси; `buildApp(container)` реєструє маршрути.
- `src/utils/context.ts`: хук `onRequest` відкриває ALS-контекст `{ traceId, correlationId, userId }`. `traceId` (business-process ID) завжди генерує сервер, бо клієнт, що повторює той самий `x-trace-id`, злив би логи різних запитів; вхідний `x-trace-id` стає `correlationId` для пошуку через кілька сервісів; `userId` береться з `x-user-id`; сервіси беруть `userId` через `requireUserId()`.
- `src/utils/logger.ts`: pino `mixin` додає `traceId`/`userId` з ALS у кожен рядок; вбудоване логування запитів Fastify вимкнене, бо воно писало до входу в контекст.
- `src/db/prisma-unit-of-work.ts`: `$transaction` кладе tx-клієнт в окремий ALS; репозиторії беруть `unitOfWork.client` і автоматично приєднуються до транзакції.

**Розміщення моделей (одна стратегія):**

- доменні типи й контракти модуля — `src/modules/<module>/<module>.types.ts`;
- схема БД — `prisma/schema.prisma` (міграції в `prisma/migrations`);
- in-memory записи (`OrderRecord`, `InMemoryStore`) і демо-дані — `src/db/`, бо це деталі сховища, а не домену.

## Consequences

### Positive

- Усі рядки запиту — від хука до SQL-логів розширення Prisma — мають однаковий `traceId` (перевірено тестами `context-logger` і `query-logging`).
- Сервіси не знають про Prisma: `OrdersService` залежить від `IOrdersRepository`, `IInventoryService`, `ITransactionManager`; `InventoryService` для перевірки доступу — від `IAccessService` (модуль Users), який читає роль ініціатора з `userId` у контексті.
- Unit-тести збирають той самий граф з In-Memory реалізаціями без Docker.

### Negative

- Контекст неявний: виклик сервісу поза запитом дає `traceId: "system"` і `400` від `requireUserId()`; це треба пам'ятати у фонових задачах.
- Репозиторій поза `unitOfWork.run()` працює без транзакції. Тому кожен сервісний метод, що змінює кілька рядків, сам відкриває `transactions.run()` (`OrdersService.createOrder`, `InventoryService.reserveStock`); вкладені виклики приєднуються до зовнішньої транзакції.
- Composition Root треба оновлювати вручну при появі нових залежностей.
