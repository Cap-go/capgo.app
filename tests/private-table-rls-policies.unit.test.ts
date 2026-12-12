import { createPgliteEngine, Database } from 'tinbase'
import { loadSupabaseProject } from 'tinbase/node'
import { describe, expect, it } from 'vitest'

describe('public table RLS protection', () => {
  it('enables RLS and defines a policy on every migration-owned public table', async () => {
    const project = await loadSupabaseProject(process.cwd())
    const database = await Database.create(await createPgliteEngine())

    try {
      await database.runMigrations(project.migrations)
      const missingRlsProtection = await database.query(`
        SELECT
          c.relname AS table_name,
          c.relrowsecurity AS rls_enabled,
          EXISTS (
            SELECT 1
            FROM pg_policy p
            WHERE p.polrelid = c.oid
          ) AS has_policy
        FROM pg_class c
        INNER JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND (
            NOT c.relrowsecurity
            OR NOT EXISTS (
              SELECT 1
              FROM pg_policy p
              WHERE p.polrelid = c.oid
            )
          )
        ORDER BY c.relname
      `)

      expect(missingRlsProtection.rows).toEqual([])

      const denyPolicies = await database.query(`
        WITH target_tables(table_name) AS (
          VALUES
            ('agent_identity_registrations'),
            ('ai_release_usage_daily'),
            ('app_build_credentials'),
            ('app_code_sync'),
            ('app_onboarding'),
            ('app_stats_refresh_state'),
            ('build_credentials_upload_token_uses'),
            ('build_ios_devices'),
            ('cancel_save_offers'),
            ('channel_auto_pause_attempts'),
            ('delta_gc_orphan_prefixes'),
            ('delta_gc_state'),
            ('delta_gc_unsettled_deletes'),
            ('http_dispatch_outbox'),
            ('invoice_email_deliveries'),
            ('invoice_email_preferences'),
            ('manifest_per_version'),
            ('mcp_oauth_clients'),
            ('mcp_oauth_requests'),
            ('org_stats_refresh_state'),
            ('queue_do_targets'),
            ('serving_policy_sync_failed'),
            ('serving_policy_sync_pending'),
            ('serving_policy_sync_progress'),
            ('trial_activation_receipts'),
            ('trial_schedule_recovery'),
            ('updates_cache_purge_pending'),
            ('updates_cache_purge_state')
        )
        SELECT
          target_tables.table_name,
          count(p.oid)::integer AS policy_count,
          COALESCE(bool_and(
            c.relrowsecurity
            AND NOT p.polpermissive
            AND p.polcmd = '*'
            AND p.polroles = ARRAY[0::oid]
            AND pg_get_expr(p.polqual, p.polrelid) = 'false'
            AND pg_get_expr(p.polwithcheck, p.polrelid) = 'false'
          ), false) AS denies_all_direct_access
        FROM target_tables
        INNER JOIN pg_class c ON c.relname = target_tables.table_name
        INNER JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
        LEFT JOIN pg_policy p ON p.polrelid = c.oid
        GROUP BY target_tables.table_name
        ORDER BY target_tables.table_name
      `)

      expect(denyPolicies.rows).toEqual([
        { table_name: 'agent_identity_registrations', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'ai_release_usage_daily', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'app_build_credentials', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'app_code_sync', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'app_onboarding', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'app_stats_refresh_state', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'build_credentials_upload_token_uses', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'build_ios_devices', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'cancel_save_offers', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'channel_auto_pause_attempts', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'delta_gc_orphan_prefixes', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'delta_gc_state', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'delta_gc_unsettled_deletes', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'http_dispatch_outbox', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'invoice_email_deliveries', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'invoice_email_preferences', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'manifest_per_version', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'mcp_oauth_clients', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'mcp_oauth_requests', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'org_stats_refresh_state', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'queue_do_targets', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'serving_policy_sync_failed', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'serving_policy_sync_pending', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'serving_policy_sync_progress', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'trial_activation_receipts', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'trial_schedule_recovery', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'updates_cache_purge_pending', policy_count: 1, denies_all_direct_access: true },
        { table_name: 'updates_cache_purge_state', policy_count: 1, denies_all_direct_access: true },
      ])
    }
    finally {
      await database.close()
    }
  }, 30_000)
})
