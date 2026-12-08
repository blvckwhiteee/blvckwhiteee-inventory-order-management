# 05: GitHub Actions і декларативний деплой на Render без SSH

## Status

Accepted

## Context

До Завдання 4 перевірки (`npm run check`, `make test`) запускались лише локально. Тож у `main` могли потрапити зміни з поламаним форматуванням, тестами або невалідними повідомленнями комітів, а деплой не був автоматизований. Потрібні блокуючий CI на кожен PR і автоматичний деплой `main` на публічний staging без доступу до сервера по SSH і без простою. Деплой має доводити, який коміт працює (`GET /version`). CI-раннер не повинен мати доступу до БД staging/prod.

## Decision Drivers

- CI має блокувати merge через Branch Protection, а не лише попереджати.
- Немає SSH-ключів і серверів, які треба адмініструвати; інфраструктура описана в репозиторії.
- Zero-downtime: новий екземпляр отримує трафік лише після healthcheck.
- Мінімум секретів у GitHub і жодних секретів БД у CI.
- Безкоштовний тариф для навчального staging.

## Considered Options

- **GitHub Actions + Render (Blueprint `render.yaml`, Deploy Hook) (обрано):**
  - _Плюси:_
    - CI поруч із кодом, статуси інтегровані з Branch Protection;
    - Render сам збирає `Dockerfile`, `healthCheckPath: /ready` дає zero-downtime перемикання лише на готовий екземпляр;
    - безкоштовні web-сервіс і Postgres;
    - у GitHub лише один секрет — URL Deploy Hook.
  - _Мінуси:_
    - безкоштовний екземпляр засинає без трафіку, тож перший запит повільний;
    - Deploy Hook деплоїть останній коміт гілки, а не конкретний SHA, тому CD перевіряє `/version`;
    - залежність від платформи.
- **GitHub Actions + Fly.io (`flyctl deploy --build-arg GIT_SHA`, `strategy = "bluegreen"`):**
  - _Плюси:_ явний blue-green, деплой конкретного SHA, збірка образу з build-arg.
  - _Мінуси:_ потрібна платіжна картка; токен з правами деплою в GitHub; вручну налаштовувати Postgres.
- **SSH + скрипти / Ansible на VPS:**
  - _Плюси:_ повний контроль, будь-який хостинг.
  - _Мінуси:_
    - SSH-ключ у CI, який має прямий доступ до сервера й БД;
    - zero-downtime, healthcheck і rollback треба писати самому;
    - сервер треба адмініструвати.
- **Jenkins (self-hosted):**
  - _Плюси:_ гнучкі пайплайни, плагіни.
  - _Мінуси:_ окремий сервер CI, його оновлення й безпека; інтеграцію з Branch Protection треба налаштовувати окремо; для одного репозиторію це надмірно.

## Decision

- **CI:** `.github/workflows/ci.yml` на `pull_request` і `push` у `main`.
  - job `check`: `npm ci` → `format:check` → `lint` → `build` → `test` на In-Memory, без БД;
  - job `conventional-commits`: заголовок PR через `amannn/action-semantic-pull-request` і коміти діапазону PR через `wagoid/commitlint-github-action` + `commitlint.config.mjs`.
  - Обидва статуси обов'язкові в Branch Protection на `main`.
- **CD:** `.github/workflows/cd.yml` через `workflow_run` після зеленого CI на `push` у `main` викликає Render Deploy Hook. Далі опитує `GET /version`, доки той не поверне `workflow_run.head_sha`. Render (`render.yaml`, `autoDeploy: false`) сам збирає `Dockerfile` і перемикає трафік лише після `200` на `/ready` (міграція схеми виконана, БД відповідає); `/health` лишається liveness-перевіркою без БД.

## Consequences

### Positive

- PR з помилкою форматування, лінтера, тесту або невалідним комітом не можна злити.
- Деплой без SSH і без серверів; `DATABASE_URL` живе лише в Render, CI його не бачить.
- Кожен деплой перевірено: `/version` на staging дорівнює коміту, який пройшов CI.

### Negative

- Інтеграційні й E2E-тести в CI не запускаються, бо там немає БД; вони лишаються локальними (`make test`).
- Якщо два merge'і йдуть швидко поспіль, Render може задеплоїти новіший коміт, і CD попереднього впаде на перевірці `/version`.
- Безкоштовний staging засинає без трафіку; перший запит після простою може тривати десятки секунд.
- Перехід на іншу платформу потребує переписати `render.yaml` і крок деплою.
