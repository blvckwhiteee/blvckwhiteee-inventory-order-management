# syntax=docker/dockerfile:1

# ---- build: full dependencies, Prisma Client, TypeScript -> dist/ ----
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/inventory/package.json ./packages/inventory/package.json
# --ignore-scripts: skips husky (no .git here) and postinstall; generate runs explicitly below.
RUN npm ci --ignore-scripts

COPY packages/inventory ./packages/inventory
RUN npm run build -w @iom/inventory

COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npx prisma generate && npx tsc -p tsconfig.json

# ---- runtime: production dependencies + prisma CLI for startup migrations ----
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

COPY package.json package-lock.json ./
COPY packages/inventory/package.json ./packages/inventory/package.json
# prisma stays a devDependency; the runtime image installs the exact locked
# CLI version without saving it, only to run `prisma migrate deploy` on start.
RUN npm ci --omit=dev --ignore-scripts \
 && PRISMA_VERSION="$(node -p "require('./package-lock.json').packages['node_modules/prisma'].version")" \
 && npm install --no-save --omit=dev --ignore-scripts "prisma@${PRISMA_VERSION}" \
 && npm cache clean --force

COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npx prisma generate

COPY --from=build /app/dist ./dist
COPY --from=build /app/packages/inventory/dist ./packages/inventory/dist
COPY scripts/entrypoint.sh ./scripts/entrypoint.sh
# Defensive: strip CR in case the script was checked out with CRLF on Windows.
RUN sed -i 's/\r$//' ./scripts/entrypoint.sh && chmod +x ./scripts/entrypoint.sh

ARG GIT_SHA=dev
ENV GIT_SHA=${GIT_SHA}

USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/ready" || exit 1

ENTRYPOINT ["./scripts/entrypoint.sh"]
