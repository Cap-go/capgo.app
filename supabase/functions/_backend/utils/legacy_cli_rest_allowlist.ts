// PostgREST tables and RPCs that the `bundle upload` command of supabase-js CLIs
// (older than 8.90.1) calls on sb.capgo.app. The legacy_cli_manifest_warning
// snippet sends exactly these paths to /private/legacy_cli/rest, which runs
// them through the console query compiler instead of hosted PostgREST.
// Keep cloudflare_workers/legacy_cli_manifest_warning/index.js in sync:
// tests/legacy-cli-rest.unit.test.ts compares both lists.
export const LEGACY_CLI_REST_TABLES = new Set([
  'app_versions',
  'apps',
  'channels',
])

export const LEGACY_CLI_REST_RPCS = new Set([
  'cli_check_permission',
  'exist_app_v2',
  'exist_app_versions',
  'get_app_versions',
  'get_channel_current_bundle_rbac',
  'get_organization_cli_warnings',
  'get_user_id',
  'has_usage_credits_org',
  'is_allowed_action_org',
  'is_allowed_action_org_action',
  'is_paying_org',
  'is_trial_org',
  'reject_access_due_to_2fa_for_app',
  'reject_access_due_to_2fa_for_org',
  'request_actor_user_id',
])
