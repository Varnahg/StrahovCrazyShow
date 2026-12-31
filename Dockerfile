# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# pnpm validates and applies this project patch during both frozen installs.
COPY patches/ ./patches/

FROM dependencies AS production-dependencies
RUN --mount=type=cache,id=strahov-pnpm,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --store-dir=/pnpm/store

# Administrative importer shares the locked server dependencies, not game assets.
FROM production-dependencies AS rag-tools
COPY --chown=node:node tsconfig.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node shared ./shared
COPY --chown=node:node scripts/rag-import.ts ./scripts/rag-import.ts
COPY --chown=node:node scripts/docker-rag-bootstrap.ts scripts/docker-rag-secrets.mjs ./scripts/
USER node
ENTRYPOINT ["node", "--import", "tsx", "scripts/rag-import.ts"]
CMD ["status"]

FROM dependencies AS build
RUN --mount=type=cache,id=strahov-pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store
COPY --exclude=public . .
# Catch accidental broad .dockerignore exceptions before authoring archives
# silently become part of the build stage.
RUN test ! -d assets/blender
RUN --mount=type=bind,source=public,target=/app/public node scripts/check-runtime-assets.mjs
# The TypeScript check can exhaust the builder's default V8 heap.
ENV NODE_OPTIONS=--max-old-space-size=3072
# The SDK resolves / against the browser origin, including HTTPS and its port.
# The frozen install/cache key above already verifies manifests and patches.
# COPY may refresh identical input mtimes; do not let pnpm 11 reinstall them.
RUN --mount=type=bind,source=public,target=/app/public \
    VITE_MULTIPLAYER_URL=/ STRAHOV_DOCKER_COPY_PUBLIC=0 STRAHOV_RELEASE_WEBGPU=1 pnpm --config.verify-deps-before-run=false run build

# Shared by the regular game and the ARM64 release. Mount the original GLBs
# read-only so the only new asset layer contains verified Brotli responses.
FROM node:24-bookworm-slim AS cad-transfer
WORKDIR /app
COPY scripts/prepare-cad-transfer.mjs ./scripts/
COPY shared/data/assets/cad-surface-repair-20261114.json shared/data/assets/cad-budget-exteriors-20261213.json ./shared/data/assets/
RUN --mount=type=bind,source=public/models/cad-buildings/key79,target=/input-public/models/cad-buildings/key79 \
    --mount=type=bind,source=public/cad-budget/v1,target=/input-public/cad-budget/v1 \
    node scripts/prepare-cad-transfer.mjs /input-public /app/cad-transfer

FROM node:24-bookworm-slim AS runtime
LABEL cz.reomnik.strahov.multiplayer-auth=google-v1
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=2567 \
    STATIC_DIR=/app/dist \
    FEEDBACK_DIR=/data/feedback
# Keep stable public files ahead of dependencies and mutable application code.
COPY --link --chown=1000:1000 public/models/vegetation/seasonal-catalog/ ./dist/models/vegetation/seasonal-catalog/
COPY --link --chown=1000:1000 --exclude=seasonal-catalog public/models/vegetation/ ./dist/models/vegetation/
COPY --link --chown=1000:1000 --exclude=models/vegetation public/ ./dist/
COPY --link --from=cad-transfer /app/cad-transfer/ /app/cad-transfer/
ENV STRAHOV_CAD_TRANSFER_DIR=/app/cad-transfer
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json /app/tsconfig.json ./
COPY --from=build --chown=node:node /app/server ./server
COPY --from=build --chown=node:node /app/shared ./shared
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/scripts/docker-game-entrypoint.mjs /app/scripts/docker-rag-secrets.mjs ./scripts/
RUN mkdir -p /data/feedback /data/accounts && chown node:node /data/feedback /data/accounts
USER node
EXPOSE 2567
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health', { signal: AbortSignal.timeout(4000) }).then(response => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "--import", "tsx", "server/index.ts"]
