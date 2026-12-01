# Inventory & Order Management API
Бекенд складу й замовлень на Node.js + TypeScript (Fastify, Prisma, Vitest).

- [Захист роботи - Завдання 1 (DEFENSE)](./DEFENSE.md)
- [Захист роботи - Завдання 2 (DEFENSE-task2)](./DEFENSE-task2.md)
- [Специфікація: HTTP-контракти, схема БД, матриця помилок (spec.md)](./spec.md)
- Архітектурні рішення (ADR):
  - [01: Fastify та шари застосунку](./adr/01-architecture-layers.md)
  - [02: PostgreSQL + Prisma v7](./adr/02-database-and-orm.md)
  - [03: Constructor DI + AsyncLocalStorage](./adr/03-dependency-and-context-management.md)
- [Власний DoD та стандарти](./standards/)

## Запуск

```bash
npm ci && npm run check          # lint, build, unit/API тести (без БД)
npm run start:memory             # API на статичних демо-даних, без PostgreSQL
cp .env.example .env             # DATABASE_URL для локального PostgreSQL
docker compose up -d             # PostgreSQL на порту ${POSTGRES_PORT:-5455}
npm run test:db                  # міграції + інтеграційні тести на PostgreSQL
npm run build && npm start       # API на порту ${PORT:-3000}
```
