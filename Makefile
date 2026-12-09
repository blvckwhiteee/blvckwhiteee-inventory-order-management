.PHONY: check ci image load profile explain version db start start-memory verify test mutation mutation-api

GIT_SHA := $(shell git rev-parse HEAD)

# format, lint, build, unit/API tests (no database needed)
check:
	npm run check

ci:
	npm ci
	npm run check

image:
	docker build --build-arg GIT_SHA=$(GIT_SHA) -t inventory-api:$(GIT_SHA) .

load: image
	docker compose up -d
	npm run db:seed:load
	node scripts/load.mjs

version:
	@echo "Git SHA (App Version): $$(git rev-parse HEAD)"

# PostgreSQL in Docker + migrations + demo seed (customer, staff, 3 items)
db:
	docker compose up -d
	npm run db:migrate
	npm run db:seed

# Build and run the API on PostgreSQL (foreground; GET /version shows the commit)
start:
	npm run build
	npm start

# Build and run the API on static in-memory data (no database)
start-memory:
	npm run build
	npm run start:memory

# README scenario against the running API (BASE_URL, default http://localhost:3000)
verify:
	npm run verify

# Whole test pyramid (unit -> integration -> E2E) on an isolated PostgreSQL
# (compose project "inventory-test", port 5456); always removed afterwards.
test:
	node scripts/test-all.mjs

# Mutation testing of the unit-tested domain module (Stryker; report in reports/mutation)
mutation:
	npm run test:mutation

# Second mutation run: inventory.service.ts + db-error-mapper.ts on the API tests (reports/mutation-api)
mutation-api:
	npm run test:mutation:api

profile: image
	docker compose up -d
	npm run db:seed:load
	node scripts/profile.mjs

explain:
	docker compose up -d
	npm run db:seed:load
	node scripts/explain.mjs
