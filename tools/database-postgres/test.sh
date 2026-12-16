#!/bin/sh
# Disposes of the fixture database and volume even if a migration or route test fails.
set -eu
cd "$(dirname "$0")/../.."
server=$(docker run -d -e POSTGRES_PASSWORD=fixture -p 127.0.0.1::5432 postgres:16-alpine)
redis=$(docker run -d -p 127.0.0.1::6379 redis:7-alpine)
scratch=$(mktemp -d)
cleanup(){ docker rm -fv "$server" "$redis" >/dev/null; rm -f "$scratch/dump"; rmdir "$scratch"; }
trap cleanup EXIT
for n in $(seq 1 50); do
  if docker exec "$server" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
port=$(docker port "$server" 5432/tcp)
export TEST_POSTGRES_URL="postgres://postgres:fixture@$port/postgres"
node --import tsx tools/database-postgres/migrate.mjs
(cd apps/api && ../../node_modules/.bin/vitest run tests/postgres-*.test.ts)
redis_port=$(docker port "$redis" 6379/tcp)
export TEST_POSTGRES_REDIS_URL="redis://$redis_port"
(cd apps/api && ../../node_modules/.bin/vitest run tests/postgres-product.test.ts)
unset TEST_POSTGRES_REDIS_URL
docker exec "$server" pg_dump -Fc -U postgres postgres > "$scratch/dump"
docker exec "$server" createdb -U postgres restored
docker exec -i "$server" pg_restore --exit-on-error -U postgres -d restored < "$scratch/dump"
export TEST_POSTGRES_URL="postgres://postgres:fixture@$port/restored"
(cd apps/api && ../../node_modules/.bin/vitest run tests/postgres-text-search.test.ts tests/postgres-product.test.ts)
