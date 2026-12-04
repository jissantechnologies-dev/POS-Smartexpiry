# syntax=docker/dockerfile:1.7
# SmartExpiry images (Phase 11). The same images run in Tier 1 and Tier 2 (design §13).
#
#   docker build --target api -t smartexpiry-api .   API, worker (node apps/api/dist/worker.js) and
#                                                    migrations (node packages/db/scripts/provision.mjs)
#   docker build --target web -t smartexpiry-web .   Caddy: TLS, the web app, and /api to the API
#
# Every workspace package.json is copied so pnpm's frozen lockfile matches (it lists them all).

ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
# Prisma's migration engine needs OpenSSL, which the slim image leaves out.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY e2e/package.json e2e/

# ---------------------------------------------------------------- API
FROM base AS build-api
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter "@smartexpiry/api..."
COPY packages/shared packages/shared
COPY packages/db packages/db
COPY apps/api apps/api
RUN pnpm --filter "@smartexpiry/api..." build \
 && rm -rf apps/api/src apps/api/test packages/shared/src packages/db/src

FROM ${NODE_IMAGE} AS api
ARG VERSION=dev
ENV NODE_ENV=production APP_VERSION=${VERSION}
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# Dev dependencies stay: migrations need the Prisma CLI, and one image serves API, worker and migrate.
COPY --from=build-api --chown=node:node /app /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "apps/api/dist/main.js"]

# ---------------------------------------------------------------- web
FROM base AS build-web
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter "@smartexpiry/web..."
COPY packages/shared packages/shared
COPY apps/web apps/web
# production: no demo logins on the sign-in page. demo: lists them (apps/web/.env.demo).
ARG WEB_MODE=production
RUN pnpm --filter @smartexpiry/shared build \
 && cd apps/web && pnpm exec tsc -b && pnpm exec vite build --mode ${WEB_MODE} && rm -f dist/vercel.json

FROM caddy:2-alpine AS web
COPY infra/tier2/Caddyfile /etc/caddy/Caddyfile
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
COPY --from=build-web /app/apps/web/dist /srv
