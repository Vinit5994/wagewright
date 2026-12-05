# One image for every Wagewright service; docker-compose.yml picks what each one runs.
FROM node:22-bookworm-slim

ENV NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Dependencies first, so a code change doesn't reinstall them.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/hedera/package.json packages/hedera/
COPY packages/ens/package.json packages/ens/
COPY services/board/package.json services/board/
COPY services/gateway/package.json services/gateway/
COPY agents/specialists/package.json agents/specialists/
COPY agents/wagewright/package.json agents/wagewright/
COPY apps/web/package.json apps/web/
COPY scripts/package.json scripts/
COPY starter/package.json starter/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

ENV NODE_ENV=production
RUN mkdir -p /app/data
