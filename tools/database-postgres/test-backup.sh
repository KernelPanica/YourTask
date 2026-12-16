#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
server=$(docker run -d -e POSTGRES_PASSWORD=fixture -v "$work:$work" postgres:16-alpine)
cleanup() { docker rm -fv "$server" >/dev/null; rm -rf "$work"; }
trap cleanup EXIT
for n in $(seq 1 60); do
  if docker exec "$server" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
mkdir -p "$work/bin" "$work/files/files/ab" "$work/gpg"
chmod 700 "$work/gpg"
export PGDATABASE=postgres PGUSER=postgres GNUPGHOME="$work/gpg" FIXTURE_SERVER="$server"
export FIXTURE_UID="$(id -u):$(id -g)"
for command in psql pg_dump pg_restore createdb dropdb; do
  cat > "$work/bin/$command" <<'WRAPPER'
#!/bin/sh
if [ "$(basename "$0")" = pg_dump ] && [ -n "${FIXTURE_DELAY_DUMP:-}" ]; then touch "$FIXTURE_DELAY_DUMP"; exec sleep 30; fi
exec docker exec -i --user "$FIXTURE_UID" -e PGDATABASE -e PGUSER "$FIXTURE_SERVER" "$(basename "$0")" "$@"
WRAPPER
  chmod +x "$work/bin/$command"
done
export PATH="$work/bin:$PATH"
for migration in apps/api/postgres/*.sql; do psql -Xq -v ON_ERROR_STOP=1 --single-transaction < "$migration"; done
printf 'fixture' > "$work/files/files/ab/ab-file"
hash=$(sha256sum "$work/files/files/ab/ab-file" | cut -d' ' -f1)
psql -Xq -v ON_ERROR_STOP=1 -v digest="$hash" <<'SQL'
INSERT INTO tickets(id,number,key,space_id,type_id,status_id,title,created_at,updated_at,status_changed_at)
 SELECT 'backup-ticket',1,'FIX-1','space-production','type-task',id,'Backup fixture',1,1,1 FROM scheme_statuses WHERE scheme_id='scheme-task' LIMIT 1;
INSERT INTO attachments(id,ticket_id,name,kind,mime,size,sha256,storage_key,created_at)
 VALUES('backup-file','backup-ticket','test.txt','file','text/plain',7,:'digest','ab-file',1);
UPDATE backup_settings SET running_since=42 WHERE id=1;
UPDATE maintenance_state SET manual=1 WHERE id=1;
SQL
node tools/database-postgres/snapshot.mjs stage "$work/files" "$work/stage"
test "$(psql -XAt -c 'SELECT manual=1 AND backup_token IS NULL FROM maintenance_state WHERE id=1')" = t
if node tools/database-postgres/snapshot.mjs stage "$work/missing" "$work/failure" >/dev/null 2>&1; then exit 1; fi
test "$(psql -XAt -c 'SELECT manual=1 AND backup_token IS NULL FROM maintenance_state WHERE id=1')" = t
openssl rand -hex 32 > "$work/key"
bash deploy/backup.sh backup "$work/stage" "$work/archive.gpg" "$work/key"
bash deploy/backup.sh restore "$work/archive.gpg" "$work/restored" "$work/key"
node tools/database-postgres/snapshot.mjs restore "$work/restored" restored
test "$(psql -XAt -d restored -c "SELECT title FROM tickets WHERE id='backup-ticket'")" = 'Backup fixture'
test "$(psql -XAt -d restored -c 'SELECT running_since IS NULL FROM backup_settings WHERE id=1')" = t
test "$(psql -XAt -d restored -c 'SELECT manual=1 AND backup_token IS NULL FROM maintenance_state WHERE id=1')" = t
test "$(psql -XAt -c 'SELECT running_since FROM backup_settings WHERE id=1')" = 42
if node tools/database-postgres/snapshot.mjs restore "$work/restored" restored >/dev/null 2>&1; then exit 1; fi
printf x >> "$work/restored/attachments/files/ab/ab-file"
if node tools/database-postgres/snapshot.mjs restore "$work/restored" damaged >/dev/null 2>&1; then exit 1; fi
test "$(psql -XAt -c "SELECT count(*) FROM pg_database WHERE datname='damaged'")" = 0
# Interrupt a live dump and verify the shared maintenance fence is released.
export FIXTURE_DELAY_DUMP="$work/dump-started"
node tools/database-postgres/snapshot.mjs stage "$work/files" "$work/interrupted" > "$work/interrupted.log" 2>&1 &
worker=$!
for n in $(seq 1 100); do [ ! -e "$FIXTURE_DELAY_DUMP" ] || break; sleep 0.1; done
test -e "$FIXTURE_DELAY_DUMP"
kill -TERM "$worker"
if wait "$worker"; then exit 1; fi
unset FIXTURE_DELAY_DUMP
test ! -e "$work/interrupted"
test "$(psql -XAt -c 'SELECT manual=1 AND backup_token IS NULL FROM maintenance_state WHERE id=1')" = t
echo 'PASS PostgreSQL encrypted archive, attachment checksum, isolated restore, preserved original, existing target and corruption rejected'
