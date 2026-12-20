# Build context is the repo root (pnpm workspace): docker build -f backend/Dockerfile .
# The builder runs on the build host's own architecture: nothing in it is target-specific
# (bcrypt and better-sqlite3 ship prebuilds for every platform and pick one at runtime), and
# running node under QEMU for the arm64 image has crashed with SIGILL and hung a release build
# for hours.
FROM --platform=$BUILDPLATFORM node:24.24.0-alpine AS builder

ENV HUSKY=0 CI=true
RUN corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/

RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter ./backend

COPY backend/ backend/

RUN pnpm --filter ./backend build

# Self-contained production tree: package.json + dist (see "files") + prod node_modules.
RUN pnpm --filter ./backend --prod --legacy deploy /out

FROM node:24.24.0-alpine

# Only node runs here: npm, npx, corepack and yarn from the base image are dead weight that
# image scanners flag (npm bundles its own tar). apk upgrade picks up Alpine fixes that land
# between Node image releases.
RUN apk upgrade --no-cache && apk add --no-cache docker-cli docker-cli-compose && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

WORKDIR /app

COPY --from=builder /out ./

# Set by CI so the panel can tell which release it is running.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

EXPOSE 8091

# Shell form on purpose: `|| exit 1` turns any failure into unhealthy.
# hadolint ignore=DL3025
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://localhost:8091' + (process.env.BASE_PATH || '') + '/health', (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))" || exit 1

# node directly, not via npm: npm does not forward SIGTERM so `docker stop` would wait for the kill.
CMD ["node", "dist/main"]
