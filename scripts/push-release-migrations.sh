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
# landed after production had applied 20261126121720, build_requests_trial,
# which landed after production had applied 20261230002232, and the ten
# 20261230 migrations that landed after production had applied 20261230150000.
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
      supabase/migrations/20261229160000_build_requests_trial.sql|\
      supabase/migrations/20261230021000_index_version_meta_storage_freshness.sql|\
      supabase/migrations/20261230030000_optimize_version_files_rls.sql|\
      supabase/migrations/20261230031000_optimize_get_accessible_apps_for_apikey_v2.sql|\
      supabase/migrations/20261230062507_bound_pgmq_read_visibility.sql|\
      supabase/migrations/20261230073000_index_version_and_bandwidth_usage.sql|\
      supabase/migrations/20261230075100_wake_chart_refresh.sql|\
      supabase/migrations/20261230075657_hash_last_upload_bundle_permissions.sql|\
      supabase/migrations/20261230091000_optimize_rbac_check_permissions.sql|\
      supabase/migrations/20261230105000_on_version_update_trigger_guard.sql|\
      supabase/migrations/20261230105300_rls_set_based_and_stable_rbac.sql)
        found=true ;;
      *) return 1 ;;
    esac
  done <<< "${plan#*"$marker"}"
  [[ "$found" == true ]] || return 1
  supabase db push --workdir "$SUPABASE_WORKDIR" --remote="$db_url" --include-all --yes
}

push_migrations "$DATABASE_URL"
