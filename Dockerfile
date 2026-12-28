# Multi-stage lightweight Alpine build (~110MB, zero Chromium, zero C++ toolchain)
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.11.2 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY providers ./providers
COPY apps ./apps
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @omni/dashboard build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=20128
ENV HOSTNAME=0.0.0.0
ENV DATA_DIR=/data
ENV PLUGINS_DIR=/data/plugins
ENV NODE_OPTIONS="--max-old-space-size=384"

RUN addgroup -S omni && adduser -S omni -G omni && mkdir -p /data/plugins && chown -R omni:omni /data
COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/providers ./providers
COPY --from=builder /app/apps/gateway ./apps/gateway
COPY --from=builder /app/apps/dashboard/dist ./apps/dashboard/dist

USER omni
EXPOSE 20128
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD wget -qO- http://127.0.0.1:20128/api/health || exit 1
CMD ["node", "node_modules/tsx/dist/cli.mjs", "apps/gateway/src/index.ts"]
