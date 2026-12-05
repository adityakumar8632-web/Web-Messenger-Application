# ---- Build Stage ----
FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@9.15.4 --activate

COPY package.json pnpm-workspace.yaml ./
COPY apps/server/package.json ./apps/server/

RUN pnpm install --frozen-lockfile || pnpm install

COPY apps/server/tsconfig.json ./apps/server/
COPY apps/server/src ./apps/server/src

RUN pnpm --filter @group-chat/server build

# ---- Production Stage ----
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate

COPY package.json pnpm-workspace.yaml ./
COPY apps/server/package.json ./apps/server/

RUN pnpm install --prod --frozen-lockfile || pnpm install --prod

COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY apps/server/src/infrastructure/database/migrations ./apps/server/dist/infrastructure/database/migrations

USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/health/live || exit 1

CMD ["node", "apps/server/dist/server.js"]
