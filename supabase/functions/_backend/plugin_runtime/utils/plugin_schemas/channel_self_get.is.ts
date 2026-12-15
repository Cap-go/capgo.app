/**
 * Zero-dependency fast predicate for channel_self GET query bodies.
 *
 * Mirrors the success path of `channelSelfGetRequestSchema` in plugin_validation.ts.
 */

import { MAX_ANALYTICS_ENGINE_INDEX_BYTES } from '../analyticsEngineWrite.ts'

const reverseDomainRegex = /^[a-z0-9]+(?:\.[\w-]+)+$/i

function isDevicePlatform(value: unknown): boolean {
  return value === 'ios' || value === 'android' || value === 'electron'
}

function isOptionalStringMaxLength(value: unknown, maxLength: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= maxLength)
}

export function isChannelSelfGetRequestBody(input: unknown): boolean {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return false

  const value = input as Record<string, unknown>

  if (typeof value.app_id !== 'string' || value.app_id.length > MAX_ANALYTICS_ENGINE_INDEX_BYTES || !reverseDomainRegex.test(value.app_id))
    return false
  if (typeof value.is_emulator !== 'boolean' || typeof value.is_prod !== 'boolean')
    return false
  if (!isDevicePlatform(value.platform))
    return false
  if (!isOptionalStringMaxLength(value.key_id, 20))
    return false

  return true
}