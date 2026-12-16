#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"

# While Supabase -> PlanetScale logical replication runs, DDL is not replicated:
# each release applies its migrations to PlanetScale first, then to Supabase,
# then adds the tables this release created to the Supabase publication (an
# explicit table list) and refreshes the subscription so they start
# replicating. Only additive migrations are allowed in that window (see
# supabase/replication-window.json and the "Replication window" section of
# AGENTS.md). With PLANETSCALE_DB_URL unset, only Supabase is pushed, as before.
PLANETSCALE_DB_URL="${PLANETSCALE_DB_URL:-}"
PLANETSCALE_SUBSCRIPTION="${PLANETSCALE_SUBSCRIPTION:-capgo_ps_sub}"
SUPABASE_PUBLICATION="${SUPABASE_PUBLICATION:-capgo_ps_pub}"
REPLICATION_WINDOW_CONFIG="${REPLICATION_WINDOW_CONFIG:-$(dirname "$0")/../supabase/replication-window.json}"

# Keep the default order check for every migration except the five that
# landed after production had applied 20261117115240, and drop_pg_net, which
# landed after production had applied 20261126121720.
push_migrations() {
  local db_url="$1"
  local plan
  if plan=$(supabase db push --remote="$db_url" --dry-run 2>&1); then
    supabase db push --remote="$db_url" --yes
    return
  fi
  printf '%s\n' "$plan" >&2

  local marker='Rerun the command with --include-all flag to apply these migrations:'
  [[ "$plan" == *"$marker"* ]] || return 1
  local found=false migration
  while read -r migration; do
    case "$migration" in
      ''|'A new version of Supabase CLI is available:'*|'We recommend updating regularly'*|'Try rerunning the command with --debug'*) continue ;;
      supabase/migrations/20261117014348_console_request_fanout.sql|\
      supabase/migrations/20261117014945_stats_rollout_cron_load.sql|\
      supabase/migrations/20261117030227_app_storage_cleanup_passes.sql|\
      supabase/migrations/20261117031521_billing_profile_currency.sql|\
      supabase/migrations/20261117032322_simulator_idle_stop.sql|\
      supabase/migrations/20261125134644_drop_pg_net.sql)
        found=true ;;
      *) return 1 ;;
    esac
  done <<< "${plan#*"$marker"}"
  [[ "$found" == true ]] || return 1
  supabase db push --remote="$db_url" --include-all --yes
}

if [[ -z "$PLANETSCALE_DB_URL" ]]; then
  push_migrations "$DATABASE_URL"
  exit 0
fi

for name in PLANETSCALE_SUBSCRIPTION SUPABASE_PUBLICATION; do
  if [[ ! "${!name}" =~ ^[a-z_][a-z0-9_]*$ ]]; then
    echo "::error::$name must be a plain lowercase identifier, got '${!name}'" >&2
    exit 1
  fi
done
if ! replicated_schemas="$(jq -er '.replicatedSchemas | join(",")' "$REPLICATION_WINDOW_CONFIG")" \
  || [[ ! "$replicated_schemas" =~ ^[a-z_][a-z0-9_]*(,[a-z_][a-z0-9_]*)*$ ]]; then
  echo "::error::Could not read plain schema names from replicatedSchemas in $REPLICATION_WINDOW_CONFIG; no migration was pushed" >&2
  exit 1
fi
if ! command -v psql >/dev/null 2>&1; then
  echo '::error::psql is required to refresh the PlanetScale subscription; no migration was pushed' >&2
  exit 1
fi

# The Supabase CLI reads sslrootcert as a filename, not libpq's "system"
# shortcut. Use the same CA file for both clients, including older psql builds.
if [[ "$PLANETSCALE_DB_URL" =~ ([\?\&])sslrootcert=system(\&|$) ]]; then
  for ca_bundle in /etc/ssl/certs/ca-certificates.crt /etc/ssl/cert.pem; do
    [[ -r "$ca_bundle" ]] && break
  done
  if [[ ! -r "$ca_bundle" ]]; then
    echo '::error::No system CA bundle found; set sslrootcert in PLANETSCALE_DB_URL to a readable CA file. No migration was pushed.' >&2
    exit 1
  fi
  PLANETSCALE_DB_URL="${PLANETSCALE_DB_URL/"${BASH_REMATCH[0]}"/"${BASH_REMATCH[1]}sslrootcert=$ca_bundle${BASH_REMATCH[2]}"}"
  # sslrootcert=system implies verify-full in libpq; preserve that protection.
  if [[ "$PLANETSCALE_DB_URL" =~ ([\?\&])sslmode=[^\&]*(\&|$) ]]; then
    PLANETSCALE_DB_URL="${PLANETSCALE_DB_URL/"${BASH_REMATCH[0]}"/"${BASH_REMATCH[1]}sslmode=verify-full${BASH_REMATCH[2]}"}"
  else
    PLANETSCALE_DB_URL+='&sslmode=verify-full'
  fi
fi

supabase_sql() {
  psql "$DATABASE_URL" --no-psqlrc --set ON_ERROR_STOP=1 --quiet --tuples-only --no-align --command "$1"
}

# Permanent tables in the replicated schemas (UNLOGGED and TEMP tables are never published).
list_replicated_tables() {
  supabase_sql "SELECT format('%I.%I', n.nspname, c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array('$replicated_schemas', ',')) AND c.relkind IN ('r', 'p') AND c.relpersistence = 'p' AND NOT c.relispartition"
}

# Taken before any push, so a connection problem stops the deploy before either database changes.
if ! tables_before="$(list_replicated_tables)"; then
  echo '::error::Could not list replicated tables on Supabase; no migration was pushed' >&2
  exit 1
fi

echo 'Replication window: pushing migrations to PlanetScale first'
if ! push_migrations "$PLANETSCALE_DB_URL"; then
  echo '::error::PlanetScale migration push failed; Supabase was not touched. Fix PlanetScale, then rerun the deploy.' >&2
  exit 1
fi

# Tables created on Supabase since tables_before, as a comma-separated ADD TABLE list.
new_tables_since_start() {
  local tables_after
  tables_after="$(list_replicated_tables)" || return 1
  LC_ALL=C comm -13 <(printf '%s\n' "$tables_before" | LC_ALL=C sort) <(printf '%s\n' "$tables_after" | LC_ALL=C sort) \
    | sed '/^$/d' | paste -sd, -
}

recovery_sql() {
  printf 'on Supabase: ALTER PUBLICATION %s ADD TABLE %s; then on PlanetScale: ALTER SUBSCRIPTION %s REFRESH PUBLICATION' \
    "$SUPABASE_PUBLICATION" "${1:-<new tables>}" "$PLANETSCALE_SUBSCRIPTION"
}

echo 'Replication window: pushing migrations to Supabase'
if ! push_migrations "$DATABASE_URL"; then
  echo '::error::Supabase migration push failed after PlanetScale succeeded. PlanetScale is ahead, which additive-only migrations tolerate; fix Supabase, then rerun the deploy.' >&2
  # Earlier migrations of this release may already have created tables; a rerun won't see them as new.
  if ! partial="$(new_tables_since_start)"; then
    echo "::error::Could not check which tables this failed push already created. A rerun won't publish them: compare the replicated schemas with $SUPABASE_PUBLICATION afterwards and run $(recovery_sql)" >&2
  elif [[ -n "$partial" ]]; then
    echo "::error::This failed push already created $partial on Supabase. After the rerun, run $(recovery_sql "$partial")" >&2
  fi
  exit 1
fi

if ! new_tables="$(new_tables_since_start)"; then
  echo "::error::Migrations are applied on both databases, but listing Supabase tables failed, so new tables were not published. Run $(recovery_sql)" >&2
  exit 1
fi
if [[ -n "$new_tables" ]]; then
  if ! publication_count="$(supabase_sql "SELECT count(*) FROM pg_publication WHERE pubname = '$SUPABASE_PUBLICATION'")"; then
    echo "::error::Migrations are applied on both databases, but looking up the publication failed. Run $(recovery_sql "$new_tables")" >&2
    exit 1
  fi
  if [[ "$publication_count" != 1 ]]; then
    echo "Replication window: publication $SUPABASE_PUBLICATION does not exist on Supabase; not adding $new_tables"
  else
    # Needs ownership of the publication and of each table; see docs/operations/planetscale-replication-window.md.
    echo "Replication window: adding $new_tables to publication $SUPABASE_PUBLICATION"
    if ! supabase_sql "ALTER PUBLICATION $SUPABASE_PUBLICATION ADD TABLE $new_tables"; then
      echo "::error::Migrations are applied on both databases, but adding the new tables to the publication failed. Run $(recovery_sql "$new_tables")" >&2
      exit 1
    fi
  fi
fi

# Must run as the subscription owner (or a member of its role); see AGENTS.md.
echo "Replication window: refreshing PlanetScale subscription $PLANETSCALE_SUBSCRIPTION"
if ! psql "$PLANETSCALE_DB_URL" --no-psqlrc --set ON_ERROR_STOP=1 --quiet \
  --command "ALTER SUBSCRIPTION $PLANETSCALE_SUBSCRIPTION REFRESH PUBLICATION"; then
  echo "::error::Migrations are applied on both databases, but REFRESH PUBLICATION failed, so tables created by this release do not replicate yet. Rerun only: ALTER SUBSCRIPTION $PLANETSCALE_SUBSCRIPTION REFRESH PUBLICATION (as the subscription owner) on PlanetScale." >&2
  exit 1
fi
