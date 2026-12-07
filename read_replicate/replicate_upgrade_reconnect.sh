#!/usr/bin/env bash
set -euo pipefail

# Fast Supabase Postgres upgrade reconnect for the Capgo Google EU2 replica:
# 1) Verify the replica schema already exists (otherwise direct to full reset)
# 2) Recreate the logical slot + subscription with copy_data=false (no TRUNCATE)
# 3) Repair only the rows missed during the upgrade window live across all tables
#
# Extra flags (for example --tables or --skip) are forwarded to replicate_repair.sh.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=read_replicate/common.sh
source "${SCRIPT_DIR}/common.sh"

echo "==> Reconnecting Capgo-EU replica after Supabase Postgres upgrade (fast subscription-only + live repair)..."

load_replica_target
load_source

TABLE_CSV="$(IFS=,; printf '%s' "${REPLICA_TABLES[*]}")"

SOURCE_TABLES=$(psql-17 "$SOURCE_DB_URL" -t -A -v ON_ERROR_STOP=1 \
  -v tables="$TABLE_CSV" <<'SQL'
  SELECT tablename
  FROM pg_tables
  WHERE schemaname = 'public'
    AND tablename = ANY(string_to_array(:'tables', ','))
  ORDER BY tablename;
SQL
)

if [[ -z "$SOURCE_TABLES" ]]; then
  echo "Error: none of the configured replica tables exist on source."
  exit 1
fi

SOURCE_TABLES_CSV="$(printf '%s\n' "$SOURCE_TABLES" | paste -sd, -)"

MISSING_TARGET=$(psql-17 "$REPLICA_TARGET_DB_URL" -t -A -v ON_ERROR_STOP=1 \
  -v tables="$SOURCE_TABLES_CSV" <<'SQL'
  SELECT expected.tablename
  FROM unnest(string_to_array(:'tables', ',')) AS expected(tablename)
  LEFT JOIN pg_tables existing
    ON existing.schemaname = 'public'
   AND existing.tablename = expected.tablename
  WHERE existing.tablename IS NULL
  ORDER BY expected.tablename;
SQL
)

if [[ -n "$MISSING_TARGET" ]]; then
  echo "Error: replica target is missing table(s):"
  while IFS= read -r tbl; do
    [[ -n "$tbl" ]] && echo "  - ${tbl}"
  done <<< "$MISSING_TARGET"
  echo "Run 'bun run readreplicate:upgrade:reconnect:full' for a full schema + data reload."
  exit 1
fi

echo "==> Step 1/2: Recreating slot + subscription without wiping replica data..."
READ_REPLICA_SUBSCRIPTION_ONLY=1 bash "${SCRIPT_DIR}/replicate_to_replica.sh"

UPGRADE_STATE_FILE="${READ_REPLICA_UPGRADE_STATE_FILE:-${TMPDIR:-/tmp}/capgo-readreplicate-upgrade-since-ids.txt}"
USE_FAST_WATERMARK=false
HAS_EXPLICIT_SINCE_ID=false
REPAIR_ARGS=()
for arg in "$@"; do
  if [[ "$arg" == "--fast" ]]; then
    USE_FAST_WATERMARK=true
    continue
  fi
  if [[ "$arg" == "--since-id" || "$arg" == --since-id=* ]]; then
    HAS_EXPLICIT_SINCE_ID=true
  fi
  REPAIR_ARGS+=("$arg")
done

if [[ "$USE_FAST_WATERMARK" == "true" && "$HAS_EXPLICIT_SINCE_ID" != "true" ]]; then
  if [[ -s "$UPGRADE_STATE_FILE" ]]; then
    SAVED_SINCE_IDS="$(tr -d '[:space:]' < "$UPGRADE_STATE_FILE")"
    if [[ -n "$SAVED_SINCE_IDS" ]]; then
      echo "==> --fast enabled: using teardown watermark from ${UPGRADE_STATE_FILE}: --since-id ${SAVED_SINCE_IDS}"
      REPAIR_ARGS+=("--since-id" "$SAVED_SINCE_IDS")
    fi
  else
    echo "==> WARNING: --fast requested but no teardown watermark found at ${UPGRADE_STATE_FILE}; running full row verification."
  fi
elif [[ "$HAS_EXPLICIT_SINCE_ID" != "true" && -s "$UPGRADE_STATE_FILE" ]]; then
  echo "==> Running full row verification by default (pass --fast to use saved watermark in ${UPGRADE_STATE_FILE})."
fi

echo ""
echo "==> Step 2/2: Repairing rows missed during the upgrade window..."
bash "${SCRIPT_DIR}/replicate_repair.sh" --apply ${REPAIR_ARGS[@]+"${REPAIR_ARGS[@]}"}
rm -f "$UPGRADE_STATE_FILE"

echo ""
echo "Fast reconnect complete. Verify lag / active slot with:"
echo "  bun run readreplicate:status"
