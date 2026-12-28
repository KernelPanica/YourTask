ARG YWS_DATABASE_TYPE=integrated
ARG YWS_SESSION_TYPE=integrated
ARG YWS_CACHE_TYPE=integrated
ARG YWS_PALETTE=olive
ARG YWS_COLOR_MODE=adaptive
FROM postgres:16-trixie AS postgres-client
RUN mkdir /selected-tools && for tool in pg_dump pg_restore psql createdb dropdb; do cp "/usr/lib/postgresql/16/bin/$tool" /selected-tools/; done

FROM node:24-trixie-slim AS build
WORKDIR /app
ARG VITE_YOURTASK_FIRST_SSO_ORIGIN=""
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
ARG YWS_CACHE_TYPE
ARG YWS_SESSION_TYPE
ARG YWS_DATABASE_TYPE

# better-sqlite3 ships N-API prebuilds; no native compiler toolchain is needed.

COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY vendor ./vendor
RUN npm ci --ignore-scripts

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY tools/sdk-compile-css.mjs tools/install-appearance.mjs tools/install-cache.mjs tools/install-sessions.mjs tools/install-database.mjs ./tools/
COPY tools/cache-redis ./tools/cache-redis
COPY tools/database-postgres/package*.json ./tools/database-postgres/
RUN node tools/install-appearance.mjs --palette "$YWS_PALETTE" --color-mode "$YWS_COLOR_MODE"
RUN node tools/install-cache.mjs --type "$YWS_CACHE_TYPE"
RUN node tools/install-sessions.mjs --type "$YWS_SESSION_TYPE"
RUN node tools/install-database.mjs --type "$YWS_DATABASE_TYPE"
RUN npm run build && npm prune --omit=dev
RUN if [ "$YWS_CACHE_TYPE" = redis ] || [ "$YWS_SESSION_TYPE" = redis ]; then npm ci --prefix tools/cache-redis --omit=dev --ignore-scripts && cp -a tools/cache-redis/node_modules/* node_modules/; fi \
    && node tools/install-cache.mjs --type "$YWS_CACHE_TYPE" \
    && node tools/install-sessions.mjs --type "$YWS_SESSION_TYPE" \
    && node tools/install-database.mjs --type "$YWS_DATABASE_TYPE" \
    && if [ "$YWS_CACHE_TYPE" != redis ] && [ "$YWS_SESSION_TYPE" != redis ]; then rm -rf node_modules/@redis/client; fi \
    && if [ "$YWS_DATABASE_TYPE" = postgres ]; then npm ci --prefix tools/database-postgres --omit=dev --ignore-scripts && cp -a tools/database-postgres/node_modules/* node_modules/ && rm -rf node_modules/better-sqlite3 node_modules/bindings node_modules/file-uri-to-path apps/api/drizzle; else rm -rf apps/api/postgres node_modules/@yourworkspace/postgres apps/api/node_modules/@yourworkspace/postgres node_modules/pg; fi

# Only selected migrations and recovery assets cross the runtime stage boundary.
COPY tools/database-postgres/snapshot.mjs tools/database-postgres/libpq-options.json /tmp/
COPY --from=postgres-client /selected-tools /tmp/pg-tools
RUN mkdir -p /runtime-db/apps/api /runtime-db/tools/database-postgres /runtime-tools \
    && if [ "$YWS_DATABASE_TYPE" = postgres ]; then cp /tmp/pg-tools/* /runtime-tools/ && cp -r apps/api/postgres /runtime-db/apps/api/ && cp /tmp/snapshot.mjs /tmp/libpq-options.json /runtime-db/tools/database-postgres/; else cp -r apps/api/drizzle /runtime-db/apps/api/; fi

FROM node:24-trixie-slim AS runtime
ARG PRODUCT_VERSION=""
LABEL org.opencontainers.image.version="$PRODUCT_VERSION"
ARG YWS_CACHE_TYPE
ARG YWS_SESSION_TYPE
ARG YWS_DATABASE_TYPE
LABEL net.yws.cache-type=$YWS_CACHE_TYPE net.yws.session-type=$YWS_SESSION_TYPE net.yws.database-type=$YWS_DATABASE_TYPE
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
LABEL net.yws.palette=$YWS_PALETTE net.yws.color-mode=$YWS_COLOR_MODE
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}"
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    YOURTASK_DATABASE_PATH=/data/yourtask.db \
    YOURTASK_DATABASE_TYPE=$YWS_DATABASE_TYPE
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends gnupg tar \
    && if [ "$YWS_DATABASE_TYPE" = postgres ]; then apt-get install -y --no-install-recommends libpq5 libreadline8t64 liblz4-1 libzstd1; fi \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/installation-database.json ./installation-database.json
COPY --from=build /app/installation-sessions.json ./installation-sessions.json
COPY --from=build /app/installation-cache.json ./installation-cache.json
COPY --from=build /app/installation-appearance.json ./installation-appearance.json
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/scripts/ods-xml.mjs /app/apps/api/scripts/read-roadmap-ods.mjs ./apps/api/scripts/
COPY --from=build /runtime-db/ ./
COPY --from=build /runtime-tools/ /usr/local/bin/
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY deploy/backup.sh deploy/restore-archive.mjs ./deploy/
COPY deploy/link-identity.mjs ./deploy/link-identity.mjs

RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/index.js"]

FROM runtime AS installed-integrated-integrated
FROM installed-integrated-integrated AS installed-sqlite-integrated
FROM runtime AS installed-integrated-redis
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
ARG YWS_CACHE_TYPE
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}.integrated.redis"
FROM installed-integrated-redis AS installed-sqlite-redis
FROM runtime AS installed-postgres-integrated
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
ARG YWS_CACHE_TYPE
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}.postgres.integrated"
FROM runtime AS installed-postgres-redis
ARG YWS_PALETTE
ARG YWS_COLOR_MODE
ARG YWS_CACHE_TYPE
LABEL io.ecosystem.build-profile="${YWS_PALETTE}.${YWS_COLOR_MODE}.${YWS_CACHE_TYPE}.postgres.redis"

FROM installed-${YWS_DATABASE_TYPE}-${YWS_SESSION_TYPE}
