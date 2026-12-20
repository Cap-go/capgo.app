// Every PostgREST table and RPC that supabase-js CLIs (8.42.3 to 8.90.0, before
// 8.90.1 dropped supabase-js) call on sb.capgo.app. Hosted PostgREST is closed to
// API clients, so the legacy_cli_manifest_warning snippet sends exactly these paths
// to /private/legacy_cli/rest, which runs them through the console query compiler;
// any other public /rest/v1 call gets a 403.
// Keep cloudflare_workers/legacy_cli_manifest_warning/index.js in sync:
// tests/legacy-cli-rest.unit.test.ts compares both lists.
export const LEGACY_CLI_REST_TABLES = new Set([
  'app_versions',
  'apps',
  'channels',
  'manifest',
  'orgs',
])

export const LEGACY_CLI_REST_RPCS = new Set([
  'check_org_members_2fa_enabled',
  'check_org_members_password_policy',
  'cli_check_permission',
  'exist_app_v2',
  'exist_app_versions',
  'get_app_versions',
  'get_channel_current_bundle_rbac',
  'get_org_members',
  'get_organization_cli_warnings',
  'get_orgs_v7',
  'get_user_id',
  'has_2fa_enabled',
  'has_usage_credits_org',
  'is_allowed_action_org',
  'is_allowed_action_org_action',
  'is_paying_org',
  'is_trial_org',
  'reject_access_due_to_2fa_for_app',
  'reject_access_due_to_2fa_for_org',
  'request_actor_email_adress',
  'request_actor_user_id',
])
