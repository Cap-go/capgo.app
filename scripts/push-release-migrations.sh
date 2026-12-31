#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKEND_DIR="${REPO_ROOT}/backend"
if [[ ! -d "${BACKEND_DIR}/migrations" ]]; then
  echo "Migrations directory not found: ${BACKEND_DIR}/migrations" >&2
  exit 1
fi

# Supabase CLI v3 expects <workdir>/supabase/migrations and rejects config.toml
# content_path entries that resolve via symlink outside --workdir.
SUPABASE_WORKDIR="$(mktemp -d)"
trap 'rm -rf "$SUPABASE_WORKDIR"' EXIT
mkdir -p "${SUPABASE_WORKDIR}/supabase"
cp "${BACKEND_DIR}/config.toml" "${SUPABASE_WORKDIR}/supabase/config.toml"
cp -R "${BACKEND_DIR}/migrations" "${SUPABASE_WORKDIR}/supabase/migrations"
if [[ -d "${BACKEND_DIR}/templates" ]]; then
  cp -R "${BACKEND_DIR}/templates" "${SUPABASE_WORKDIR}/supabase/templates"
fi

# Keep the default order check for every migration except the five that
# landed after production had applied 20261117115240, drop_pg_net, which
# landed after production had applied 20261126121720, and build_requests_trial,
# which landed after production had applied 20261230002232.
push_migrations() {
  local db_url="$1"
  local plan
  if plan=$(supabase db push --workdir "$SUPABASE_WORKDIR" --remote="$db_url" --dry-run 2>&1); then
    supabase db push --workdir "$SUPABASE_WORKDIR" --remote="$db_url" --yes
    return
  fi
  printf '%s\n' "$plan" >&2

  local marker='Rerun the command with --include-all flag to apply these migrations:'
  [[ "$plan" == *"$marker"* ]] || return 1
  local found=false migration
  # Supabase CLI prints paths relative to --workdir (i.e. supabase/migrations/<file>.sql).
  while read -r migration; do
    case "$migration" in
      ''|'A new version of Supabase CLI is available:'*|'We recommend updating regularly'*|'Try rerunning the command with --debug'*) continue ;;
      supabase/migrations/20261117014348_console_request_fanout.sql|\
      supabase/migrations/20261117014945_stats_rollout_cron_load.sql|\
      supabase/migrations/20261117030227_app_storage_cleanup_passes.sql|\
      supabase/migrations/20261117031521_billing_profile_currency.sql|\
      supabase/migrations/20261117032322_simulator_idle_stop.sql|\
      supabase/migrations/20261125134644_drop_pg_net.sql|\
      supabase/migrations/20261229160000_build_requests_trial.sql)
        found=true ;;
      *) return 1 ;;
    esac
  done <<< "${plan#*"$marker"}"
  [[ "$found" == true ]] || return 1
  supabase db push --workdir "$SUPABASE_WORKDIR" --remote="$db_url" --include-all --yes
}

push_migrations "$DATABASE_URL"
