// The shim's bindings, checked once per isolate.

import { isValidBucketName } from './paths'

export interface Env {
  /** The S3 server's origin, path-style, such as `http://s3:9000`. No path, query or credentials. */
  S3_ENDPOINT?: string
  /** Defaults to `us-east-1`. */
  S3_REGION?: string
  S3_ACCESS_KEY_ID?: string
  S3_SECRET_ACCESS_KEY?: string
  /** The buckets R2 may reach, comma-separated. Each R2 binding's `bucket` prop is one of them. */
  S3_BUCKETS?: string
}

export interface Config {
  endpoint: URL
  region: string
  accessKeyId: string
  secretAccessKey: string
  buckets: ReadonlySet<string>
}

function required(env: Env, name: keyof Env): string {
  const value = env[name]?.trim()
  if (!value)
    throw new Error(`r2-shim: ${name} is not set`)
  return value
}

const CONFIG_CACHE_MAX_ENTRIES = 16

interface CachedConfigEntry {
  rawEndpoint: string | undefined
  rawRegion: string | undefined
  rawAccessKeyId: string | undefined
  rawSecretAccessKey: string | undefined
  rawBuckets: string | undefined
  config: Config
}

const configCache = new Map<string, CachedConfigEntry>()
let lastConfigEntry: CachedConfigEntry | null = null

function matchesEnv(entry: CachedConfigEntry, env: Env): boolean {
  return entry.rawEndpoint === env.S3_ENDPOINT
    && entry.rawRegion === env.S3_REGION
    && entry.rawAccessKeyId === env.S3_ACCESS_KEY_ID
    && entry.rawSecretAccessKey === env.S3_SECRET_ACCESS_KEY
    && entry.rawBuckets === env.S3_BUCKETS
}

function configCacheKey(env: Env): string {
  return JSON.stringify([
    env.S3_ENDPOINT ?? null,
    env.S3_REGION ?? null,
    env.S3_ACCESS_KEY_ID ?? null,
    env.S3_SECRET_ACCESS_KEY ?? null,
    env.S3_BUCKETS ?? null,
  ])
}

export function readConfig(env: Env): Config {
  if (lastConfigEntry && matchesEnv(lastConfigEntry, env))
    return lastConfigEntry.config

  const key = configCacheKey(env)
  const cached = configCache.get(key)
  if (cached) {
    configCache.delete(key)
    configCache.set(key, cached)
    lastConfigEntry = cached
    return cached.config
  }

  const endpoint = new URL(required(env, 'S3_ENDPOINT'))
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
    || endpoint.search || endpoint.hash || (endpoint.pathname !== '/' && endpoint.pathname !== '')) {
    throw new Error('r2-shim: S3_ENDPOINT must be an http(s) origin with no path, query or credentials')
  }
  const buckets = required(env, 'S3_BUCKETS').split(',').map(b => b.trim()).filter(Boolean)
  const invalid = buckets.filter(b => !isValidBucketName(b))
  if (buckets.length === 0 || invalid.length > 0)
    throw new Error(`r2-shim: S3_BUCKETS has invalid bucket names: ${JSON.stringify(invalid)}`)
  const config: Config = {
    endpoint,
    region: env.S3_REGION?.trim() || 'us-east-1',
    accessKeyId: required(env, 'S3_ACCESS_KEY_ID'),
    secretAccessKey: required(env, 'S3_SECRET_ACCESS_KEY'),
    buckets: new Set(buckets),
  }

  if (configCache.size >= CONFIG_CACHE_MAX_ENTRIES) {
    const oldestKey = configCache.keys().next().value
    if (oldestKey !== undefined)
      configCache.delete(oldestKey)
  }
  const entry: CachedConfigEntry = {
    rawEndpoint: env.S3_ENDPOINT,
    rawRegion: env.S3_REGION,
    rawAccessKeyId: env.S3_ACCESS_KEY_ID,
    rawSecretAccessKey: env.S3_SECRET_ACCESS_KEY,
    rawBuckets: env.S3_BUCKETS,
    config,
  }
  configCache.set(key, entry)
  lastConfigEntry = entry
  return config
}
