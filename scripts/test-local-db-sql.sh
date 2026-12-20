#!/usr/bin/env bash

# Runs the vitest files listed in tests/local-db-sql-tests.txt against this worktree's
# local Postgres (`bun run db:up && bun run db:provision`), without the Supabase stack.
# These files only talk to Postgres: raw SQL (`executeSQL` / `getPostgresClient`), the
# SQL test data client, and the local-DB auth shim in tests/local-stack-http.ts.
# There is no GoTrue, PostgREST, Storage or edge runtime here: SUPABASE_URL points at
# port 9 (discard), so any unexpected HTTP call fails immediately.
#
# Files that mutate global singleton tables (private.settings, cron_tasks,
# plugin_state_sync_*, updates_cache_purge_*, pgmq) are listed in
# tests/local-db-sql-serial-tests.txt and run serially (--maxWorkers=1) to prevent
# cross-file flakes; all other SQL files run in parallel across runner cores.

set -euo pipefail

LIST="tests/local-db-sql-tests.txt"
SERIAL_LIST="tests/local-db-sql-serial-tests.txt"
DB_URL="$(bun scripts/local-db.ts url)"

PARALLEL_FILES=()
SERIAL_FILES=()
while IFS= read -r file; do
  [ -z "$file" ] && continue
  if [ -f "$SERIAL_LIST" ] && grep -Fqx "$file" "$SERIAL_LIST"; then
    SERIAL_FILES+=("$file")
  else
    PARALLEL_FILES+=("$file")
  fi
done < "$LIST"

# Same boundary as the Supabase shards: stop the seeded scheduler and purge its queues
# so background cron work does not race the tests.
SUPABASE_DB_URL="$DB_URL" bun scripts/quiesce-test-scheduler.ts

run_vitest() {
  # All four variables set stops tests/test-utils.ts from starting the Supabase stack.
  # The sb_ placeholders map to service_role and anon in tests/sql-data-client.ts.
  SUPABASE_URL="http://127.0.0.1:9" \
    SUPABASE_ANON_KEY="sb_publishable_local_db_no_api" \
    SUPABASE_SERVICE_KEY="sb_secret_local_db_no_api" \
    SUPABASE_DB_URL="$DB_URL" \
    bunx vitest run "$@"
}

if [ "${#PARALLEL_FILES[@]}" -gt 0 ]; then
  run_vitest --maxWorkers=100% --maxConcurrency=4 "${PARALLEL_FILES[@]}" "$@"
fi

if [ "${#SERIAL_FILES[@]}" -gt 0 ]; then
  run_vitest --no-file-parallelism --maxWorkers=1 --maxConcurrency=1 "${SERIAL_FILES[@]}" "$@"
fi
