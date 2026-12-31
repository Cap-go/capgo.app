import type { Context } from 'hono'
import type { PluginRegion } from '../plugin_runtime/utils/pluginRegionTargets.ts'
import { parsePluginRegions } from '../plugin_runtime/utils/pluginRegionTargets.ts'
import { existInEnv, getEnv } from './utils.ts'

const PLUGIN_REGION_TARGETS_ENV = 'PLUGIN_REGION_TARGETS'

export type { PluginRegion }

export const PLUGIN_REGIONS: PluginRegion[] = [
  { name: 'eu', envName: 'capgo_plugin-eu-prod', url: 'https://plugin.eu.capgo.app/ok' },
]

export function getConfiguredPluginRegions(c: Context) {
  if (!existInEnv(c, PLUGIN_REGION_TARGETS_ENV))
    return PLUGIN_REGIONS

  return parsePluginRegions(getEnv(c, PLUGIN_REGION_TARGETS_ENV))
}
