import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { CAPGO_ZONE_ID, refreshAppleTestNetworks } from '../utils/appleTestNetworksRefresh.ts'
import { BRES, middlewareAPISecret, simpleError } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'
import { zoneAnalyticsToken, zoneBandwidthTags } from '../utils/zoneBandwidth.ts'

/**
 * Daily job (cron_tasks apple_test_networks, 04:17 UTC): refreshes the Apple
 * App Review networks the plugin workers block for apps with
 * `block_provider_infra_requests` (utils/appleTestNetworksRefresh.ts).
 *
 * Only where the capgo.app zone analytics are readable (hosted production,
 * FILES_BANDWIDTH_ZONE_TAGS): PLUGIN_STATE is shared by every environment, so
 * one writer is enough. A failure leaves the stored list in place and fails
 * the message, which the queue retries.
 */
export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, async (c) => {
  if (!zoneBandwidthTags(c).includes(CAPGO_ZONE_ID))
    return c.json(BRES)
  const token = zoneAnalyticsToken(c)
  if (!token)
    throw simpleError('missing_zone_analytics_token', 'CF_ZONE_ANALYTICS_TOKEN (or CF_ANALYTICS_TOKEN) is not set')
  const store = (c.env as { PLUGIN_STATE?: KVNamespace } | undefined)?.PLUGIN_STATE
  if (!store)
    throw simpleError('missing_plugin_state', 'PLUGIN_STATE is not bound')

  const { generatedAt, networks } = await refreshAppleTestNetworks(token, store)
  cloudlog({ requestId: c.get('requestId'), message: 'cron_apple_test_networks', generatedAt, networks: networks.length })
  return c.json({ status: 'ok', generatedAt, networks: networks.length })
})
