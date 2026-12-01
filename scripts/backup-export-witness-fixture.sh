#!/usr/bin/env bash
# Synthetic local service only. No secrets, production URL, Drive or encryption key.
set -euo pipefail
export BACKUP_READ_URL='postgresql://a01_test:a01_fixture_only@127.0.0.1:5432/a01_test'
export RESTORE_FIXTURE_URL='postgresql://a01_test:a01_fixture_only@127.0.0.1:5432/a01_restore'
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
psql_local() {
  docker run --rm -i --network host -e BACKUP_READ_URL postgres:18-alpine \
    sh -ec 'exec psql -XqAt -v ON_ERROR_STOP=1 --dbname="$BACKUP_READ_URL"' 
}
printf '%s\n' 'CREATE SCHEMA vyndi_private; CREATE TABLE vyndi_private.bi_dashboards(id integer PRIMARY KEY); INSERT INTO vyndi_private.bi_dashboards VALUES (1),(2); ALTER TABLE vyndi_private.bi_dashboards ENABLE ROW LEVEL SECURITY; CREATE TABLE public."user"(id integer PRIMARY KEY); CREATE TABLE public.fixture_orders(id integer PRIMARY KEY); INSERT INTO public.fixture_orders VALUES(1); CREATE DATABASE a01_restore;' | psql_local
# Test-only insertion of a barrier AFTER witness collection but before pg_dump.
# The exported transaction must still see the original row despite later commit.
python3 - "$tmp" <<'PY'
import pathlib,sys
s=pathlib.Path('scripts/backup-export-witness.psql').read_text()
needle=r'\o'+'\n'+r'\! pg_dump'
assert s.count(needle)==1
s=s.replace(needle,r'\o'+'\n'+r'\! touch /witness/ready; while [ ! -f /witness/continue ]; do sleep 0.1; done'+'\n'+r'\! pg_dump')
pathlib.Path(sys.argv[1],'fixture.psql').write_text(s)
PY
touch "$tmp/source-manifest.txt"
docker run --rm --network host -e BACKUP_READ_URL \
  --user "$(id -u):$(id -g)" \
  -v "$tmp:/witness" postgres:18-alpine \
  sh -ec 'exec psql -XqAt --no-password -v ON_ERROR_STOP=1 --dbname="$BACKUP_READ_URL" --file=/witness/fixture.psql' \
  > "$tmp/archive.dump" &
child=$!
for _ in $(seq 1 100); do [[ -f "$tmp/ready" ]] && break; sleep 0.1; done
if [[ ! -f "$tmp/ready" ]]; then touch "$tmp/continue"; wait "$child" || true; exit 1; fi
printf '%s\n' 'INSERT INTO vyndi_private.bi_dashboards VALUES(3); INSERT INTO public.fixture_orders VALUES(2);' | psql_local
touch "$tmp/continue"
wait "$child"
[[ "$(cat "$tmp/source-manifest.txt")" =~ ^3\|[0-9a-f]{32}\|2$ ]]
docker run --rm -i --network host -e RESTORE_FIXTURE_URL postgres:18-alpine \
  sh -ec 'exec pg_restore --dbname="$RESTORE_FIXTURE_URL" --single-transaction --exit-on-error --no-owner --no-acl --format=custom' \
  < "$tmp/archive.dump"
restored="$(docker run --rm -i --network host -e RESTORE_FIXTURE_URL postgres:18-alpine \
  sh -ec 'exec psql -XqAt -v ON_ERROR_STOP=1 --dbname="$RESTORE_FIXTURE_URL"' <<'SQL'
SELECT count(*)::text || '|' || md5(string_agg(format('%I.%I',n.nspname,c.relname), E'\n' ORDER BY n.nspname,c.relname)) || '|' || (SELECT count(*)::text FROM vyndi_private.bi_dashboards) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%';
SELECT count(*) FROM public.fixture_orders;
SQL
)"
[[ "$restored" == "$(cat "$tmp/source-manifest.txt")"$'\n1' ]]
# Exercise actual restored-data readback with a nonhistorical count.
docker run --rm -i --network host -e RESTORE_FIXTURE_URL postgres:18-alpine \
  sh -ec 'exec psql -XqAt -v ON_ERROR_STOP=1 -v expected_private_rows=2 --dbname="$RESTORE_FIXTURE_URL"' \
  < scripts/backup-restore-least-privilege.sql
# A missing or wrong expected count cannot pass the protected row check.
# Undo isolated fixture grants/policy and role before exercising the negative.
docker run --rm -i --network host -e RESTORE_FIXTURE_URL postgres:18-alpine \
  sh -ec 'exec psql -XqAt -v ON_ERROR_STOP=1 --dbname="$RESTORE_FIXTURE_URL"' <<'SQL'
DROP POLICY vyndi_isolated_restore_readback_select ON vyndi_private.bi_dashboards;
DROP OWNED BY vyndi_restore_readback;
DROP ROLE vyndi_restore_readback;
SQL
if docker run --rm -i --network host -e RESTORE_FIXTURE_URL postgres:18-alpine \
  sh -ec 'exec psql -XqAt -v ON_ERROR_STOP=1 -v expected_private_rows=3 --dbname="$RESTORE_FIXTURE_URL"' \
  < scripts/backup-restore-least-privilege.sql; then
  echo 'FAIL: incorrect protected readback count was accepted'
  exit 1
fi
# A failed pg_dump must propagate as an unsuccessful psql process.
sed 's/--format=custom/--not-a-real-option --format=custom/' scripts/backup-export-witness.psql > "$tmp/failure.psql"
if docker run --rm --network host -e BACKUP_READ_URL --user "$(id -u):$(id -g)" \
  -v "$tmp:/witness" postgres:18-alpine \
  sh -ec 'exec psql -XqAt --no-password -v ON_ERROR_STOP=1 --dbname="$BACKUP_READ_URL" --file=/witness/failure.psql' \
  > /dev/null; then
  echo 'FAIL: archive export error was accepted'
  exit 1
fi
echo 'SNAPSHOT_WITNESS_FIXTURE_PASS'
