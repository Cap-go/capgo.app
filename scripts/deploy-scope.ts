import type { DeploymentState } from './deployment-state.ts'
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { keysForEnvironment } from './deployment-state.ts'

export type DeployTarget = 'supabase' | 'api' | 'translation' | 'files' | 'plugins' | 'gotrue' | 'terminal'
export type DeployScope = Record<DeployTarget, boolean>
type GitRunner = (args: string[]) => string

export interface DeployScopeResult {
  base: string | null
  files: string[]
  head: string
  scope: DeployScope
}

const deployTargets = ['supabase', 'api', 'translation', 'files', 'plugins', 'gotrue', 'terminal'] as const satisfies readonly DeployTarget[]
const deployTargetSchema = z.enum(deployTargets)

const workerDependencyMatchers = [
  /^cloudflare_workers\/shared\//,
  /^package\.json$/,
  /^\.npmrc$/,
  /^bunfig\.toml$/,
  /^tsconfig\.json$/,
]

const backendUtilityMatchers = [
  /^backend\/functions\/_backend\/utils\//,
]

const apiCliMatchers = [
  /^cli\/src\/ai\/sse\.ts$/,
  /^cli\/src\/mcp\/(skill-catalog\.ts|skills\.generated\.json)$/,
]

// plugin_runtime files that shared utilities and the API and MCP workers load,
// directly or through other modules. A change to one of them must redeploy the API and MCP
// workers, not only the plugin workers. tests/deploy-scope.unit.test.ts walks those imports
// and fails when a reached file is missing here.
const apiPluginRuntimeFiles = [
  'notification_queries.generated.ts',
  'plugins/stats_actions.ts',
  'queries.generated.ts',
  'utils/alert_webhook.ts',
  'utils/analyticsEngineSqlString.ts',
  'utils/analyticsEngineWrite.ts',
  'utils/analyticsWriteDedup.ts',
  'utils/appLogDebugLease.ts',
  'utils/appLogSampling.ts',
  'utils/attachmentPath.ts',
  'utils/cache.ts',
  'utils/channelSelfStore.ts',
  'utils/console_web_origins.ts',
  'utils/deviceComparison.ts',
  'utils/deviceDataCollection.ts',
  'utils/discord.ts',
  'utils/geolocation.ts',
  'utils/hono.ts',
  'utils/hyperdriveFreshRead.ts',
  'utils/legacy_channel_shutdown_contract.ts',
  'utils/logging.ts',
  'utils/on_error.ts',
  'utils/pg.ts',
  'utils/pg_cf_transport.ts',
  'utils/pg_client.ts',
  'utils/pg_driver.ts',
  'utils/pg_errors.ts',
  'utils/pg_executor.ts',
  'utils/pg_sql.ts',
  'utils/pg_transaction_mode.ts',
  'utils/plan_sql.ts',
  'utils/pluginRegionTargets.ts',
  'utils/pluginRouteHosts.generated.ts',
  'utils/pluginStateFormat.ts',
  'utils/pluginStatePrewarmLimits.ts',
  'utils/pluginStatePushPrewarm.ts',
  'utils/pluginStateRegistry.ts',
  'utils/pluginStateSelects.ts',
  'utils/pluginStateSwitch.ts',
  'utils/pluginStateValidation.ts',
  'utils/plugin_compatibility.ts',
  'utils/postgres_error.ts',
  'utils/posthog.ts',
  'utils/posthog_exception_throttle.ts',
  'utils/providerAsns.ts',
  'utils/replicaFreshness.ts',
  'utils/rollout.ts',
  'utils/servingPolicy.ts',
  'utils/servingPolicyAdmission.ts',
  'utils/servingPolicyGateway.ts',
  'utils/servingRegionIngress.ts',
  'utils/servingRegionRollout.js',
  'utils/servingRegions.ts',
  'utils/snippetEdgeAnswer.ts',
  'utils/supabase_write_guard.ts',
  'utils/updatesCacheTag.ts',
  'utils/updatesEdgeCache.ts',
  'utils/utils.ts',
  'utils/version.ts',
  'utils/version_manifest_sql.ts',
  'utils/zoneBandwidthConfig.ts',
]

const apiPluginRuntimeMatchers = apiPluginRuntimeFiles.map(file => new RegExp('^backend/functions/_backend/plugin_runtime/' + file.replaceAll('.', '\\.') + '$'))

export const deployMatchers: Record<DeployTarget, RegExp[]> = {
  // Database migrations and configuration only — Capgo Cloud no longer deploys
  // Supabase Edge Functions (all backend routes run on Cloudflare Workers).
  supabase: [
    /^backend\/config\.toml$/,
    /^backend\/migrations\//,
    /^scripts\/push-release-migrations\.sh$/,
    /^scripts\/ops\/top_queries_concurrent_indexes\.sql$/,
  ],
  api: [
    ...workerDependencyMatchers,
    ...apiCliMatchers,
    ...backendUtilityMatchers,
    /^cloudflare_workers\/api\//,
    /^cloudflare_workers\/mcp\//,
    ...apiPluginRuntimeMatchers,
    // Keep in sync with the API and MCP import walk in deploy-scope.unit.test.ts.
    /^backend\/functions\/shared\/(bank-transfer|billing-profile|bounded-formatter-cache|bundle-columns|code-sync-inputs|invite-name|invoice-email|invoice-pdf|openai-click-reference|plan-usage-pace|signup-attribution|stripe-amount)\.ts$/,
    /^backend\/functions\/_backend\/auth\//,
    /^backend\/functions\/_backend\/files\/(file_read_cache|preview-host-headers|queries\.generated|util)\.ts$/,
    /^backend\/functions\/_backend\/mcp\//,
    /^backend\/functions\/_backend\/private\//,
    /^backend\/functions\/_backend\/public\//,
    /^backend\/functions\/_backend\/triggers\//,
  ],
  translation: [
    ...workerDependencyMatchers,
    /^cloudflare_workers\/translation\//,
    /^messages\/en\.json$/,
    /^messages\/en\.context\.json$/,
  ],
  files: [
    ...workerDependencyMatchers,
    ...backendUtilityMatchers,
    /^backend\/functions\/_backend\/plugin_runtime\/utils\/(analyticsEngineWrite|cache)\.ts$/,
    /^cloudflare_workers\/files\//,
    /^backend\/functions\/_backend\/files\//,
    /^backend\/functions\/_backend\/private\/(download_link|upload_link)\.ts$/,
    /^backend\/functions\/_backend\/public\/ok\.ts$/,
    /^backend\/functions\/shared\/preview-subdomain\.ts$/,
  ],
  plugins: [
    ...workerDependencyMatchers,
    // Isolated plugin tree only — do not match shared _backend/utils (API dual-use).
    // Self-host-only shared/plugin_stats_fallbacks.ts is not deployed by CF Cloud plugin or Supabase.
    /^cloudflare_workers\/plugin\//,
    /^backend\/functions\/_backend\/plugin_runtime\//,
    /^backend\/functions\/(updates|stats|channel_self|updates_debug)\//,
  ],
  // Every rollout restarts GoTrue, so only its own folder triggers one.
  gotrue: [
    /^cloudflare_workers\/gotrue\//,
  ],
  // The worker bundles root dependencies (agents, pg), so root manifest changes deploy it
  // like the other workers.
  terminal: [
    ...workerDependencyMatchers,
    /^cloudflare_workers\/terminal\//,
  ],
}

function runGit(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

export function matchesDeployTarget(target: DeployTarget, files: string[]): boolean {
  return files.some(file => deployMatchers[target].some(pattern => pattern.test(file)))
}

export function resolveDeployScopeFromFiles(files: string[]): DeployScope {
  return deployTargets.reduce((scope, target) => {
    scope[target] = matchesDeployTarget(target, files)
    return scope
  }, {} as DeployScope)
}

export function hasMigrationChanges(files: string[]): boolean {
  return files.some(file => file.startsWith('backend/migrations/'))
}

export function requiresSchemaTypesSync(result: DeployScopeResult): boolean {
  return result.base === null || hasMigrationChanges(result.files)
}

// Generated release package/version changes are not deploy-source changes.
export function getComparableDeployHead(after: string, run: GitRunner = runGit): string {
  const subject = run(['log', '-1', '--format=%s', after])
  return subject.startsWith('chore(release):') ? run(['rev-parse', `${after}^`]) : after
}

export function resolveDeployScopeFromGit(
  head: string,
  state: DeploymentState,
  run: GitRunner = runGit,
): DeployScopeResult {
  const comparableHead = getComparableDeployHead(head, run)
  const scope: DeployScope = { supabase: false, api: false, translation: false, files: false, plugins: false, gotrue: false, terminal: false }
  const changed = new Set<string>()
  let unknownSupabase = false
  for (const key of keysForEnvironment(state.environment)) {
    const target: DeployTarget = key.startsWith('plugins_') ? 'plugins' : deployTargetSchema.parse(key)
    const entry = state.entries[key]
    if (!entry?.success || entry.pending) {
      scope[target] = true
      if (target === 'supabase')
        unknownSupabase = true
      continue
    }
    const files = entry.success.sha === head ? [] : run(['diff', '--name-only', '--diff-filter=ACMRTD', `${entry.success.sha}..${comparableHead}`]).split('\n').filter(Boolean)
    if (matchesDeployTarget(target, files))
      scope[target] = true
    if (target === 'supabase')
      files.forEach(file => changed.add(file))
  }
  return { base: unknownSupabase ? null : state.entries.supabase?.success?.sha ?? null, files: [...changed], head, scope }
}
