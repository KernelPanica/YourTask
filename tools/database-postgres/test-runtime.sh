#!/bin/sh
# Native startup, concurrent migrations and two server restart cycles. No product deployment.
set -eu
cd "$(dirname "$0")/../.."
server=; scratch=; probe=
cleanup(){
  if [ -n "$probe" ]; then kill "$probe" 2>/dev/null || true; fi
  if [ -n "$server" ]; then docker rm -fv "$server" >/dev/null; fi
  if [ -n "$scratch" ]; then rm -rf "$scratch"; fi
}
trap cleanup EXIT
scratch=$(mktemp -d)
# Docker reallocates anonymous host ports after restart; reserve an explicit fixture port.
fixture_port=$(node --input-type=module -e 'import net from "node:net";const server=net.createServer();server.listen(0,"127.0.0.1",()=>{console.log(server.address().port);server.close();});')
server=$(docker run -d -e POSTGRES_PASSWORD=fixture -p "127.0.0.1:$fixture_port:5432" postgres:16-alpine)
ready(){ for n in $(seq 1 100); do if docker exec "$server" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then return; fi; sleep .1; done; return 1; }
marker(){ for n in $(seq 1 400); do if [ -f "$TEST_RUNTIME_MARKER$1" ]; then return; fi; sleep .1; done; cat "$scratch/probe.log"; return 1; }
ready
port=$(docker port "$server" 5432/tcp)
export TEST_POSTGRES_URL="postgres://postgres:fixture@$port/postgres"
node --import tsx tools/database-postgres/migrate.mjs > "$scratch/migrate-a.log" 2>&1 & first=$!
node --import tsx tools/database-postgres/migrate.mjs > "$scratch/migrate-b.log" 2>&1 & second=$!
if ! wait "$first"; then cat "$scratch/migrate-a.log"; exit 1; fi
if ! wait "$second"; then cat "$scratch/migrate-b.log"; exit 1; fi
node --import tsx tools/database-postgres/migrate.mjs
(cd apps/api && ../../node_modules/.bin/vitest run tests/postgres-migrations.test.ts)
export TEST_RUNTIME_MARKER="$scratch/runtime"
node --import tsx tools/database-postgres/runtime-check.mjs > "$scratch/probe.log" 2>&1 & probe=$!
marker .ready
docker stop -t 1 "$server" >/dev/null
touch "$TEST_RUNTIME_MARKER.offline"
marker .failed
docker start "$server" >/dev/null
ready
touch "$TEST_RUNTIME_MARKER.resume"
marker .transaction
docker restart -t 1 "$server" >/dev/null
ready
touch "$TEST_RUNTIME_MARKER.resumed-transaction"
if ! wait "$probe"; then cat "$scratch/probe.log"; exit 1; fi
probe=
cat "$scratch/probe.log"
node --import tsx tools/database-postgres/migrate.mjs
printf '%s\n' 'Concurrent migration startup and restart acceptance passed.'
