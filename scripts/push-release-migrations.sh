#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"

# While Supabase -> PlanetScale logical replication runs, DDL is not replicated:
# each release applies its migrations to PlanetScale first, then to Supabase,
# then refreshes the subscription so tables created by this release start
# replicating. Only additive migrations are allowed in that window (see
# supabase/replication-window.json and the "Replication window" section of
# AGENTS.md). With PLANETSCALE_DB_URL unset, only Supabase is pushed, as before.
PLANETSCALE_DB_URL="${PLANETSCALE_DB_URL:-}"
PLANETSCALE_SUBSCRIPTION="${PLANETSCALE_SUBSCRIPTION:-capgo_ps_sub}"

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

if [[ ! "$PLANETSCALE_SUBSCRIPTION" =~ ^[a-z_][a-z0-9_]*$ ]]; then
  echo "::error::PLANETSCALE_SUBSCRIPTION must be a plain lowercase identifier, got '$PLANETSCALE_SUBSCRIPTION'" >&2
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

echo 'Replication window: pushing migrations to PlanetScale first'
if ! push_migrations "$PLANETSCALE_DB_URL"; then
  echo '::error::PlanetScale migration push failed; Supabase was not touched. Fix PlanetScale, then rerun the deploy.' >&2
  exit 1
fi

echo 'Replication window: pushing migrations to Supabase'
if ! push_migrations "$DATABASE_URL"; then
  echo '::error::Supabase migration push failed after PlanetScale succeeded. PlanetScale is ahead, which additive-only migrations tolerate; fix Supabase, then rerun the deploy.' >&2
  exit 1
fi

# Must run as the subscription owner (or a member of its role); see AGENTS.md.
echo "Replication window: refreshing PlanetScale subscription $PLANETSCALE_SUBSCRIPTION"
if ! psql "$PLANETSCALE_DB_URL" --no-psqlrc --set ON_ERROR_STOP=1 --quiet \
  --command "ALTER SUBSCRIPTION $PLANETSCALE_SUBSCRIPTION REFRESH PUBLICATION"; then
  echo "::error::Migrations are applied on both databases, but REFRESH PUBLICATION failed, so tables created by this release do not replicate yet. Rerun only: ALTER SUBSCRIPTION $PLANETSCALE_SUBSCRIPTION REFRESH PUBLICATION (as the subscription owner) on PlanetScale." >&2
  exit 1
fi
