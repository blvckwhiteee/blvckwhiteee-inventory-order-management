# Specification: Завдання 3 — піраміда тестів і мутаційне тестування

## 1. Намір

Довести, що тести ловлять баги, а не лише покривають рядки. Для цього будуємо піраміду тестів (unit → API → integration → E2E) з однією командою запуску й додаємо мутаційне тестування: кожен вижилий мутант класифікується, а для реальних прогалин тести підсилюються. Рішення — [adr/04-testing-strategy.md](./adr/04-testing-strategy.md).

## 2. Рівні

| Рівень | Де | На чому | Що перевіряє |
| --- | --- | --- | --- |
| Unit | `test/unit/` | тестові дублі репозиторіїв і `ITransactionManager` | бізнес-правила `OrdersService` |
| API | `test/` | In-Memory, `app.inject` | маршрути, валідація, коди помилок, логер, мапер помилок БД |
| Integration | `test-db/` | справжня PostgreSQL (`TEST_DATABASE_URL`, міграції), `app.inject` | рядки таблиць, rollback, конкурентність, ідемпотентність, DB-логи |
| E2E | `test-e2e/` | справжній процес `node dist/src/index.js` і HTTP (`fetch`), база `*_e2e` | точка входу, міграції, сід, мережа, доступи |

Справжній HTTP-сервер піднімається на рівні E2E. Інтеграційні тести працюють зі справжньою БД, але без мережі.

**Покриття (`test:coverage:all`):** `src/modules/**`, `src/db/**` і `src/app.ts` на тестах `test/`. Винятки й причини:
- `*.prisma-repository.ts`, `prisma.ts`, `prisma-unit-of-work.ts` працюють лише з PostgreSQL, тож їх покривають інтеграційні тести;
- `seed.ts`, `demo-data.ts`, `index.ts` — це bootstrap і дані, а не логіка.

## 3. Поза межами

- **Мутаційне тестування всього `src` та інтеграційних тестів.** Сотні мутантів, кожен із запитом до PostgreSQL, — це хвилини-години на прогін. Обрано три модулі з найщільнішою логікою.
- **E2E-сценарій `503`.** E2E ділить контейнер `inventory-test` з інтеграційними тестами, тож зупинка PostgreSQL зламала б їх. Поведінку `503` покривають API-тести мапера й сценарій з недоступною БД.
- **Навантажувальні тести та CI-конвеєр.** Перевірка лише локальна: `make test`.

## 4. Критерії прийняття

- [ ] `npm run test:coverage` → 100% statements і branches для `src/modules/orders/orders.service.ts` (поріг у команді).
- [ ] `npm run test:coverage:all` → branches ≥ 95%, lines ≥ 85% для критичної логіки (пороги у `vitest.coverage.config.mts`).
- [ ] `make mutation` → оцінка ≥ 90% (`break: 90`); `make mutation-api` → ≥ 90%. Кожен вижилий мутант класифікований у [docs/mutation-report.md](./docs/mutation-report.md).
- [ ] `npm ci && make test` на чистому клоні:
  - піднімає ізольовану PostgreSQL;
  - проганяє lint → build → unit/API з покриттям → integration → E2E (кожен глобальний setup сам мігрує свою базу);
  - після себе не лишає контейнерів і томів `inventory-test`, навіть при падінні чи Ctrl+C.
- [ ] E2E працює через справжній процес і HTTP, без `app.inject`.
