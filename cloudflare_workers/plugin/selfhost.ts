// Plugin Worker entry for self-hosted workerd (mode `selfhost` in cloudflare.config.ts). Capgo Cloud
// deploys index.ts and never loads this file.
// - Self-host has no Analytics Engine, so device, version, bandwidth and log stats go to Postgres
//   through the same writers the Supabase runtime registers (index.ts never imports them:
//   scripts/check_plugin_runtime_isolation.mjs keeps the hot-path bundle small).
// - Plugin reads require a replica binding: withReadReplica sets it from the environment.
import type { ExecutionContext, MessageBatch } from '@cloudflare/workers-types'
import type { SelfhostEnv } from './selfhost_env.ts'
import { registerPluginStatsSbFallbacksForDeno } from '../../supabase/functions/shared/plugin_deno_stats_fallbacks.ts'
import plugin from './index.ts'
import { withReadReplica } from './selfhost_env.ts'

registerPluginStatsSbFallbacksForDeno()

type PluginEnv = Parameters<typeof plugin.queue>[1] & SelfhostEnv

export default {
  fetch: (request: Request, env: PluginEnv, ctx: ExecutionContext) => plugin.fetch(request, withReadReplica(env), ctx),
  queue: (batch: MessageBatch<unknown>, env: PluginEnv, ctx: ExecutionContext) => plugin.queue(batch, withReadReplica(env), ctx),
}
