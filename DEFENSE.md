# DEFENSE - Завдання 1: Фундамент і структура застосунку

## Що я реалізував (1–2 речення)

Заклав жорсткий, fail-fast фундамент бекенду на Fastify + Prisma v7 + PostgreSQL (у Docker), де модулі Orders та Inventory суворо ізольовані. Налаштував локальні git-хуки (Husky, lint-staged), впровадив власні стандарти розробки (DoD, MADR) та наскрізний TraceID через AsyncLocalStorage.

## Топ-3, де я «зрізав кути» / знайшов і виправив (проти spec)

| # | Що було не так у першій версії (проти якого пункту spec) | Виправлення (коміт) |
| --- | --- | --- |
| **1** | У першій версії `spec.md` модуль `Orders` напряму залежав від `Users` (порушення ізоляції модулів), а у проміжному рефакторингу (`b740dcf`) було втрачено сервіси та глобальний `setErrorHandler` (суперечило критерію прийняття в `spec.md`). | Розірвано залежність у `spec.md` (`c6de4e8`); відновлено `IInventoryService`, `InventoryService`, `OrdersService` та глобальний `setErrorHandler` у `src/app.ts` (`31fd536`). |
| **2** | Після чистого `npm ci` збірка падала через відсутність автогенерації Prisma Client (і конфлікт версій Prisma CLI), а smoke-тест на Jest падав на ESM-залежності `light-my-request` у `app.inject()`. | Додано `prisma generate` у `postinstall`/`build`, smoke-тест переведено на Vitest (`50e5ede`); версію CLI вирівняно до `prisma@^7.10.1` у `devDependencies` і обмежено запуск тестів `--dir test` (`80fe50a`). |
| **3** | Хуки `.husky` мали розширення `.yml` у кодуванні UTF-16 (не запускалися), `lint-staged`/`prettier` були відсутні в `devDependencies`, теку стандартів було названо `standarts/`, а в репозиторій потрапили службові теки IDE. | Перейменовано `standarts/` → `standards/` і видалено службові теки (`f8f16e0`); `lint-staged`/`prettier` додано в `devDependencies` (`50e5ede`); створено UTF-8 (LF) хуки `.husky/pre-commit` і `.husky/pre-push` без розширень (`80fe50a`). |

## Ключове рішення - які альтернативи зважив і чому обрав цю (ADR)

**Документ:** Вибір фреймворку та архітектурних шарів ([adr/01-architecture-layers.md](./adr/01-architecture-layers.md)).

* **Розглянуті альтернативи:**
  * **Express.js:** величезне ком'юніті, але слабка вбудована обробка асинхронних помилок і низька продуктивність.
  * **NestJS:** чудова структура з коробки, але надто високий оверхед і багато «магії» для високонавантаженого сервісу.
* **Рішення:** обрав **Fastify** із кастомною 3-шаровою Clean Architecture. Це гарантує максимальну пропускну здатність, нативну ізоляцію `TraceID` через `AsyncLocalStorage` та жорсткий перехват помилок (глобальний `setErrorHandler`), зберігаючи бізнес-логіку повністю незалежною від HTTP-транспорту.

## Перевірка

* **Чистий прогін після клонування:** `npm ci && npm run check` → `prisma generate` (v7.10.1), `eslint .` (0 помилок), `tsc -p tsconfig.json` (збірка в `dist/`), `vitest run --dir test` (`test/smoke.test.ts` - 1 passed: перевірено `GET /health` → `200 OK` і прокидання `x-trace-id`).
* **Блокування брудного коміту:** спроба коміту з невикористаною змінною `const unusedVar = 123` заблокована `.husky/pre-commit` (`lint-staged` → `eslint` повернув `@typescript-eslint/no-unused-vars`, `husky - pre-commit script failed (code 1)`).
* **Інфраструктура:** порт PostgreSQL у `docker-compose.yml` винесено у змінну `${POSTGRES_PORT:-5455}`; fail-fast перевірка БД (`SELECT now()`) виконується перед `app.listen()` (`src/index.ts`).
* **Версія коду, на якій виконано перевірку** (`git rev-parse --short HEAD`): `80fe50a`.

## Здача

* **(а)** Посилання на GitHub PR
* **(б)** Цей заповнений DEFENSE
