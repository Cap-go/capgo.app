// Plugin Worker entry for self-hosted workerd (`env.selfhost` in wrangler.jsonc). Self-host has
// no Analytics Engine, so device, version, bandwidth and log stats go to Postgres through the
// same writers the Supabase runtime registers. Capgo Cloud deploys index.ts, which never imports
// them (scripts/check_plugin_runtime_isolation.mjs keeps the hot-path bundle small).
import { registerPluginStatsSbFallbacksForDeno } from '../../supabase/functions/shared/plugin_deno_stats_fallbacks.ts'
import plugin from './index.ts'

registerPluginStatsSbFallbacksForDeno()

export default plugin
