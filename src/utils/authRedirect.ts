import { Capacitor } from '@capacitor/core'
import { getConsoleWebOrigin, GLOBAL_CONSOLE_WEB_HOST } from '~/services/consoleApiHost'
import { getRuntimeConfig } from '~/services/runtimeConfig'

const FALLBACK_AUTH_REDIRECT_ORIGIN = `https://${GLOBAL_CONSOLE_WEB_HOST}`

function normalizeHttpOrigin(value: string | undefined): string | null {
  if (!value)
    return null
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
      return null
    return parsed.origin
  }
  catch {
    return null
  }
}

export function resolveAuthRedirectOrigin(): string {
  const configuredOrigin = normalizeHttpOrigin(getRuntimeConfig().appUrl)
  if (Capacitor.isNativePlatform())
    return configuredOrigin ?? FALLBACK_AUTH_REDIRECT_ORIGIN

  const webOrigin = normalizeHttpOrigin(getConsoleWebOrigin())
  return webOrigin ?? configuredOrigin ?? FALLBACK_AUTH_REDIRECT_ORIGIN
}

export function buildAuthRedirectUrl(path: string, params?: Record<string, string | undefined>): string {
  const url = new URL(path, resolveAuthRedirectOrigin())
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined)
        url.searchParams.set(key, value)
    }
  }
  return url.toString()
}
