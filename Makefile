.PHONY: check version test mutation

# lint, build, unit/API tests (no database needed)
check:
	npm run lint
	npm run build
	npm run test

version:
	@echo "Git SHA (App Version): $$(git rev-parse HEAD)"

# Whole test pyramid (unit -> integration -> E2E) on an isolated PostgreSQL
# (compose project "inventory-test", port 5456); always removed afterwards.
test:
	node scripts/test-all.mjs

# Mutation testing of the unit-tested domain module (Stryker; report in reports/mutation)
mutation:
	npm run test:mutation
