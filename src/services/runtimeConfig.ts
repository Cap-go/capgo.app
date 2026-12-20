/**
 * Per-install console settings read at startup from /config.js (`window.__CAPGO_CONFIG__`), so one
 * build can be served on any domain (self-host). A missing key keeps the value baked in at build
 * time; Capgo Cloud and the mobile bundle ship an empty object. See docs/console-runtime-config.md.
 */
export interface RuntimeConfig {
  apiHost: string | undefined
  appUrl: string | undefined
  captchaKey: string | undefined
  servingPolicyUrl: string | undefined
}

const KEYS: Array<keyof RuntimeConfig> = ['apiHost', 'appUrl', 'captchaKey', 'servingPolicyUrl']
const URL_KEYS = new Set<keyof RuntimeConfig>(['apiHost', 'appUrl', 'servingPolicyUrl'])
// The console appends paths to these; servingPolicyUrl keeps its trailing slash for `new URL(id, base)`.
const NO_TRAILING_SLASH_KEYS = new Set<keyof RuntimeConfig>(['apiHost', 'appUrl'])

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:'
  }
  catch {
    return false
  }
}

/** Keeps the valid keys of a /config.js object; an invalid one is logged and left to the build-time value. */
export function parseRuntimeOverrides(raw: unknown): Partial<RuntimeConfig> {
  if (!raw || typeof raw !== 'object')
    return {}
  const record = raw as Record<string, unknown>
  const entries = KEYS.filter(key => record[key] !== undefined).flatMap((key) => {
    const value = record[key]
    if (typeof value !== 'string' || (URL_KEYS.has(key) && !isHttpUrl(value))) {
      console.error(`Ignoring invalid "${key}" in /config.js; using the build-time value`)
      return []
    }
    return [[key, NO_TRAILING_SLASH_KEYS.has(key) ? value.replace(/\/+$/, '') : value]]
  })
  return Object.fromEntries(entries)
}

let overrides: Partial<RuntimeConfig> | undefined

export function getRuntimeConfig(): RuntimeConfig {
  overrides ??= parseRuntimeOverrides((globalThis as { __CAPGO_CONFIG__?: unknown }).__CAPGO_CONFIG__)
  return {
    apiHost: import.meta.env.VITE_API_HOST as string | undefined,
    appUrl: import.meta.env.VITE_APP_URL as string | undefined,
    captchaKey: import.meta.env.VITE_CAPTCHA_KEY as string | undefined,
    servingPolicyUrl: import.meta.env.VITE_SERVING_POLICY_URL as string | undefined,
    ...overrides,
  }
}
