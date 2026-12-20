import { registerPluginStatsSupabaseFallbacks } from '../_backend/plugin_runtime/utils/plugin_stats.ts'
import { trackBandwidthUsageSB, trackDevicesSB, trackDeviceUsageSB, trackLogsSB, trackVersionUsageSB } from '../_backend/utils/supabase.ts'

/**
 * Self-hosted plugin worker boot helper (cloudflare_workers/plugin/selfhost.ts).
 * Bridges isolated plugin_runtime stats writers to the Postgres writers, since
 * self-host has no Analytics Engine.
 * Must not be imported by the Cloudflare plugin worker entry (index.ts).
 */
export function registerPluginStatsPostgresFallbacks() {
  registerPluginStatsSupabaseFallbacks({
    trackLogsSB,
    trackDevicesSB,
    trackDeviceUsageSB,
    trackBandwidthUsageSB,
    trackVersionUsageSB,
  })
}
