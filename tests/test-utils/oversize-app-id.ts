import { MAX_ANALYTICS_ENGINE_INDEX_BYTES } from '../../supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'

/** Reverse-domain shaped app id longer than the Analytics Engine index byte limit. */
export function oversizeReverseDomainAppId(): string {
  const segment = 'a'.repeat(90)
  const appId = `com.${segment}.app`
  const bytes = new TextEncoder().encode(appId).length
  if (bytes <= MAX_ANALYTICS_ENGINE_INDEX_BYTES)
    throw new Error(`oversizeReverseDomainAppId fixture must exceed ${MAX_ANALYTICS_ENGINE_INDEX_BYTES} bytes, got ${bytes}`)
  if (!/^[a-z0-9]+(\.[\w-]+)+$/i.test(appId))
    throw new Error('oversizeReverseDomainAppId fixture must be reverse-domain shaped')
  return appId
}
