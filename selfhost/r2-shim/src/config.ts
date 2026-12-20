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

export function readConfig(env: Env): Config {
  const endpoint = new URL(required(env, 'S3_ENDPOINT'))
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
    || endpoint.search || endpoint.hash || (endpoint.pathname !== '/' && endpoint.pathname !== '')) {
    throw new Error('r2-shim: S3_ENDPOINT must be an http(s) origin with no path, query or credentials')
  }
  const buckets = required(env, 'S3_BUCKETS').split(',').map(b => b.trim()).filter(Boolean)
  const invalid = buckets.filter(b => !isValidBucketName(b))
  if (buckets.length === 0 || invalid.length > 0)
    throw new Error(`r2-shim: S3_BUCKETS has invalid bucket names: ${JSON.stringify(invalid)}`)
  return {
    endpoint,
    region: env.S3_REGION?.trim() || 'us-east-1',
    accessKeyId: required(env, 'S3_ACCESS_KEY_ID'),
    secretAccessKey: required(env, 'S3_SECRET_ACCESS_KEY'),
    buckets: new Set(buckets),
  }
}
