ARG YWS_CACHE_TYPE=integrated
ARG YWS_PALETTE=olive
ARG YWS_COLOR_MODE=adaptive
FROM node:24-bookworm-slim AS build
WORKDIR /app
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
ARG YWS_CACHE_TYPE

# better-sqlite3 builds a native addon during npm ci.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY vendor ./vendor
RUN npm ci

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY tools/install-appearance.mjs tools/install-cache.mjs ./tools/
COPY tools/cache-redis ./tools/cache-redis
RUN node tools/install-appearance.mjs --palette "$YWS_PALETTE" --color-mode "$YWS_COLOR_MODE"
RUN node tools/install-cache.mjs --type "$YWS_CACHE_TYPE"
RUN npm run build && npm prune --omit=dev
RUN if [ "$YWS_CACHE_TYPE" = redis ]; then npm ci --prefix tools/cache-redis --omit=dev --ignore-scripts && cp -a tools/cache-redis/node_modules/* node_modules/; fi \
    && node tools/install-cache.mjs --type "$YWS_CACHE_TYPE"

FROM node:24-bookworm-slim
ARG YWS_CACHE_TYPE
LABEL net.yws.cache-type=$YWS_CACHE_TYPE
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
LABEL net.yws.palette=$YWS_PALETTE net.yws.color-mode=$YWS_COLOR_MODE
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}"
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    YOURTASK_DATABASE_PATH=/data/yourtask.db
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends gnupg python3 tar \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/installation-cache.json ./installation-cache.json
COPY --from=build /app/installation-appearance.json ./installation-appearance.json
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/drizzle ./apps/api/drizzle
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY deploy/backup.sh ./deploy/backup.sh
COPY deploy/link-identity.mjs ./deploy/link-identity.mjs

RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/index.js"]
