# Inventory & Order Management API

Бекенд складу й замовлень на Node.js + TypeScript (Fastify, Prisma, PostgreSQL, Vitest).

Користувачі двох типів: працівник складу (`STAFF`) веде каталог і поповнює залишки, а покупець (`CUSTOMER`) оформлює, переглядає й скасовує свої замовлення. Основний сценарій — оформлення замовлення з атомарним списанням усіх позицій в одній транзакції: без overselling навіть при конкурентних запитах і з безпечним повтором через `Idempotency-Key`; скасування повертає товар на склад. Поза межами: автентифікація (її замінює заголовок `x-user-id`), оплата, доставка, пагінація.

- [Захист роботи - Завдання 1 (DEFENSE)](./DEFENSE.md)
- [Захист роботи - Завдання 2 (DEFENSE-task2)](./DEFENSE-task2.md)
- [Захист роботи - Завдання 3: тести й мутаційне тестування (DEFENSE-task3)](./DEFENSE-task3.md) і [специфікація Завдання 3 (spec-task3.md)](./spec-task3.md)
- [Захист роботи - Завдання 4: CI/CD і staging (DEFENSE-task4)](./DEFENSE-task4.md) і [специфікація Завдання 4 (spec-task4.md)](./spec-task4.md)
- [Захист роботи - Завдання 5: продуктивність і бібліотека з DI (DEFENSE-task5)](./DEFENSE-task5.md)
- [Специфікація Завдання 5: боттлнеки й бібліотека з DI (spec-task5.md)](./spec-task5.md) і [звіт продуктивності (docs/perf-report.md)](./docs/perf-report.md): `make load`, `make profile`, `make explain`
- [Специфікація (spec.md)](./spec.md) і [повні HTTP-контракти та матриця помилок (docs/api.md)](./docs/api.md)
- Архітектурні рішення (ADR):
  - [01: Fastify та шари застосунку](./adr/01-architecture-layers.md)
  - [02: PostgreSQL + Prisma v7](./adr/02-database-and-orm.md)
  - [03: Constructor DI + AsyncLocalStorage](./adr/03-dependency-and-context-management.md)
  - [04: Стратегія тестування й мутаційного тестування](./adr/04-testing-strategy.md)
  - [05: CI/CD на GitHub Actions і деплой на Render без SSH](./adr/05-ci-cd-and-deploy-platform.md)
  - [06: Міграції без простою](./adr/06-zero-downtime-migrations.md)
  - [07: Модуль Inventory — бібліотека `packages/inventory`](./adr/07-inventory-library-boundary.md)
  - [08: Порти й конструкторний DI для `@iom/inventory`](./adr/08-inventory-ports-and-di.md)
  - [09: Каталог сторінками з курсором за `sku`](./adr/09-catalog-keyset-pagination.md)
- [Власний DoD та стандарти](./standards/)

## CI/CD, Docker і міграції

- CI: `.github/workflows/ci.yml` (format, lint, build, test, Conventional Commits); CD: `.github/workflows/cd.yml` + `render.yaml`. Налаштування staging: створити Blueprint з `render.yaml` у Render, скопіювати Deploy Hook у GitHub-секрет `RENDER_DEPLOY_HOOK_URL` і змінну `STAGING_URL` середовища `staging`.

```bash
npm run format:check             # Prettier, як у CI
npm run lint:commits             # Conventional Commits для комітів гілки відносно origin/main
docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD) -t inventory-api .
npm run db:migrate:indexes       # до релізу: CREATE INDEX CONCURRENTLY (не на старті контейнера)
npm run db:migrate:schema        # prisma migrate deploy (контейнер робить це сам при старті)
npm run db:migrate:data          # після релізу: backfill батчами
```

## Перевірка без БД

```bash
npm ci && npm run check          # lint, build, unit/API тести (In-Memory)
npm run start:memory             # API на статичних демо-даних, без PostgreSQL
```

## Тести

```bash
npm ci && make test              # lint, build, unit/API -> integration -> E2E на ізольованій PostgreSQL (порт 5456), потім down -v
make mutation                    # Stryker для OrdersService, звіт у reports/mutation/
npm run test:coverage            # unit-тести OrdersService з порогом 100% покриття
npm run test:integration         # лише test-db/ (потрібна TEST_DATABASE_URL)
npm run test:e2e                 # лише test-e2e/: збірка, справжній процес API і fetch
```

`make test` не встановлює залежності сам: без `node_modules` він зупиняється з повідомленням «спершу npm ci». Контейнер `inventory-test` і його том видаляються завжди: після успіху, після падіння і при Ctrl+C (тоді код виходу 130).

## Запуск на PostgreSQL

```bash
cp .env.example .env             # DATABASE_URL для локального PostgreSQL
docker compose up -d             # PostgreSQL на порту ${POSTGRES_PORT:-5455}
npm run db:migrate               # prisma migrate deploy
npm run db:seed                  # демо-покупець, працівник складу і 3 товари (ідемпотентно)
npm run build && npm start       # API на порту ${PORT:-3000}
npm run test:db                  # інтеграційні тести на окремій базі TEST_DATABASE_URL
npm run db:check-migrations      # міграції == schema.prisma (exit 0, інакше 2)
```

`npm run test:db` сам створює базу з `TEST_DATABASE_URL` (за замовчуванням `inventory_test`), накатує міграції й очищує тільки її. Робоча база `DATABASE_URL` не змінюється. Без `TEST_DATABASE_URL` тести зупиняються з помилкою. Однієї тестової бази досить: тести на БД ідуть послідовно (`fileParallelism: false`) і очищують базу перед кожним тестом; для паралельних прогонів (наприклад, кількох гілок у CI) достатньо задати кожному свій `TEST_DATABASE_URL`.

`npm run db:check-migrations` застосовує всі міграції до порожньої бази `SHADOW_DATABASE_URL` і порівнює результат зі `schema.prisma` (`prisma migrate diff --exit-code`). Базу треба створити один раз: `docker compose exec postgres createdb -U admin inventory_shadow`.

Те саме через make: `make db` (Docker, міграції, сід), `make start` (збірка й запуск API), у другому терміналі `make verify`. Остання ціль проганяє сценарій нижче проти запущеного API, включно з `GET /version` (коміт запущеного коду), і друкує `N/N checks passed`.

## Приклади запитів

Демо-дані з фіксованими id однакові в обох режимах: покупець `...0001` (`CUSTOMER`) і працівник складу `...0002` (`STAFF`).

```bash
USER_ID=00000000-0000-4000-8000-000000000001   # покупець (CUSTOMER)
STAFF_ID=00000000-0000-4000-8000-000000000002  # працівник складу (STAFF)
BOLT=10000000-0000-4000-8000-000000000001
WASHER=10000000-0000-4000-8000-000000000003

# Каталог
curl -s localhost:3000/inventory

# Новий товар і поповнення: лише STAFF -> 201 / 200; покупець -> 403; без x-user-id -> 400
curl -s -X POST localhost:3000/inventory -H 'content-type: application/json' \
  -H "x-user-id: $STAFF_ID" -d '{"sku":"SCREW-4","name":"Screw 4 mm","stockQuantity":10}'
curl -s -X POST localhost:3000/inventory/$BOLT/restock -H 'content-type: application/json' \
  -H "x-user-id: $STAFF_ID" -d '{"quantity":5}'
curl -s -X POST localhost:3000/inventory/$BOLT/restock -H 'content-type: application/json' \
  -H "x-user-id: $USER_ID" -d '{"quantity":5}'

# Замовлення -> 201; повтор з тим самим Idempotency-Key -> 200 і те саме замовлення
curl -s -X POST localhost:3000/orders -H 'content-type: application/json' \
  -H "x-user-id: $USER_ID" -H 'idempotency-key: demo-order-0001' \
  -d "{\"items\":[{\"inventoryId\":\"$BOLT\",\"quantity\":2}]}"

# Нестача товару -> 409 INSUFFICIENT_STOCK
curl -s -X POST localhost:3000/orders -H 'content-type: application/json' \
  -H "x-user-id: $USER_ID" -H 'idempotency-key: demo-order-0002' \
  -d "{\"items\":[{\"inventoryId\":\"$WASHER\",\"quantity\":5}]}"

# Скасування -> 200, залишок повертається; повторне -> 409 ORDER_ALREADY_CANCELLED
# (ORDER_ID - поле "id" з відповіді на створення замовлення)
curl -s -X POST localhost:3000/orders/$ORDER_ID/cancel -H "x-user-id: $USER_ID"

# Замовлення користувача
curl -s localhost:3000/orders -H "x-user-id: $USER_ID"
```
