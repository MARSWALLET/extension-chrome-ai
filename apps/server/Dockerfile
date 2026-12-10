FROM node:22-alpine AS builder

WORKDIR /app
RUN npm install -g pnpm@12

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/extension/package.json apps/extension/

RUN pnpm install --frozen-lockfile --filter @agent/server...

COPY packages/shared packages/shared
COPY apps/server apps/server

RUN pnpm --filter @agent/shared build && pnpm --filter @agent/server build

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g pnpm@12

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/extension/package.json apps/extension/

RUN pnpm install --prod --frozen-lockfile --filter @agent/server...

COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/apps/server/dist apps/server/dist
COPY --from=builder /app/apps/server/drizzle apps/server/drizzle

WORKDIR /app/apps/server
EXPOSE 4000

CMD ["node", "dist/index.js"]
