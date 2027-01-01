import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const PROD_LATEST_VERSION = '20261230150000'

/**
 * Pending in prod when it landed (22.63.0 for the 20261117 group, 22.75.0 for
 * drop_pg_net, 32.6.0 for build_requests_trial, 32.9.0 for the 20261230 group);
 * each timestamp sorts before
 * PROD_LATEST_VERSION.
 */
const PENDING_OUT_OF_ORDER = [
  'supabase/migrations/20261117014348_console_request_fanout.sql',
  'supabase/migrations/20261117014945_stats_rollout_cron_load.sql',
  'supabase/migrations/20261117030227_app_storage_cleanup_passes.sql',
  'supabase/migrations/20261117031521_billing_profile_currency.sql',
  'supabase/migrations/20261117032322_simulator_idle_stop.sql',
  'supabase/migrations/20261125134644_drop_pg_net.sql',
  'supabase/migrations/20261229160000_build_requests_trial.sql',
  'supabase/migrations/20261230021000_index_version_meta_storage_freshness.sql',
  'supabase/migrations/20261230030000_optimize_version_files_rls.sql',
  'supabase/migrations/20261230031000_optimize_get_accessible_apps_for_apikey_v2.sql',
  'supabase/migrations/20261230062507_bound_pgmq_read_visibility.sql',
  'supabase/migrations/20261230073000_index_version_and_bandwidth_usage.sql',
  'supabase/migrations/20261230075100_wake_chart_refresh.sql',
  'supabase/migrations/20261230075657_hash_last_upload_bundle_permissions.sql',
  'supabase/migrations/20261230091000_optimize_rbac_check_permissions.sql',
  'supabase/migrations/20261230105000_on_version_update_trigger_guard.sql',
  'supabase/migrations/20261230105300_rls_set_based_and_stable_rbac.sql',
]

function extractPushReleaseAllowlist(script: string): string[] {
  const matches = script.matchAll(/supabase\/migrations\/[0-9]{14}_[^\s|)]+\.sql/g)
  return [...matches].map(m => m[0])
}

describe('push-release-migrations out-of-order allowlist', () => {
  it('lists every prod-pending migration older than the latest applied version', () => {
    const script = readFileSync(new URL('../scripts/push-release-migrations.sh', import.meta.url), 'utf8')
    const allowlist = new Set(extractPushReleaseAllowlist(script))
    expect(allowlist.size).toBe(PENDING_OUT_OF_ORDER.length)
    for (const path of PENDING_OUT_OF_ORDER) {
      expect(allowlist.has(path), `missing allowlist entry for ${path}`).toBe(true)
    }
    for (const path of allowlist) {
      const version = path.match(/^supabase\/migrations\/([0-9]{14})_/)?.[1]
      expect(version && version < PROD_LATEST_VERSION, `unexpected allowlist entry ${path}`).toBe(true)
    }
  })

  it('passes the target database URL to every supabase db push, and pushes DATABASE_URL', () => {
    const script = readFileSync(new URL('../scripts/push-release-migrations.sh', import.meta.url), 'utf8')
    const pushes = script.match(/supabase db push[^\n)]*/g) ?? []
    expect(pushes).toHaveLength(3)
    for (const push of pushes) {
      expect(push).toContain('--workdir "$SUPABASE_WORKDIR"')
      expect(push).toContain('--remote="$db_url"')
    }
    expect(script).toContain('push_migrations "$DATABASE_URL"')
  })
})