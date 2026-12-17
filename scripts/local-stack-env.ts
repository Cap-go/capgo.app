import { spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import type { LocalDbConfig } from './local-db'
import { getLocalDbConfig, localDbUrl } from './local-db'

/**
 * Environment for tests and local Workers against `bun run db:up -- --auth` (Postgres, our
 * GoTrue and its /auth/v1 gateway, supabase/local-db.compose.yml), in place of what
 * `supabase status` printed for the Supabase stack.
 *
 * The secret and the keys are the Supabase CLI's public local defaults (supabase/cli,
 * pkg/config/apikeys.go): the same anon and service_role JWTs `supabase start` gave, so nothing
 * that worked with those keys changes. Local only; GoTrue gets the secret from the compose file.
 *
 *   bun run db:env                       print KEY=VALUE lines (CI appends them to $GITHUB_ENV)
 *   bun run db:with-env -- <command...>  run a command with that environment
 *
 * Kept out of scripts/local-db.ts, which the self-host setup image ships without this file.
 */
export const LOCAL_JWT_SECRET = 'super-secret-jwt-token-with-at-least-32-characters-long'
const LOCAL_KEY_EXPIRY = 1983812996

export type LocalKeyRole = 'anon' | 'service_role'

function base64UrlJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

/** HS256 API key for `role`, claims in the CLI's order so the token is byte-identical. */
export function localApiKey(role: LocalKeyRole): string {
  const unsigned = `${base64UrlJson({ alg: 'HS256', typ: 'JWT' })}.${base64UrlJson({ iss: 'supabase-demo', role, exp: LOCAL_KEY_EXPIRY })}`
  return `${unsigned}.${createHmac('sha256', LOCAL_JWT_SECRET).update(unsigned).digest('base64url')}`
}

/** GOTRUE_JWT_KEYS from a container's environment (`docker inspect` .Config.Env), if set. */
export function gotrueJwtKeysFromContainerEnv(containerEnv: unknown): string | undefined {
  if (!Array.isArray(containerEnv))
    return undefined
  const prefix = 'GOTRUE_JWT_KEYS='
  const entry = containerEnv.find((item): item is string => typeof item === 'string' && item.startsWith(prefix))
  const keys = entry?.slice(prefix.length)
  return keys && keys !== '[]' ? keys : undefined
}

/**
 * The signing key of this worktree's running GoTrue (a new one per `db:up -- --auth`), so the
 * local GoTrue Worker can swap the service key as production does. Undefined when GoTrue is not
 * running or Docker is unavailable: the service key then reaches GoTrue as is (it accepts HS256).
 */
export function runningGotrueJwtKeys(cfg: LocalDbConfig): string | undefined {
  const ps = spawnSync('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${cfg.project}`, '--filter', 'label=com.docker.compose.service=auth'], { encoding: 'utf8' })
  const id = ps.status === 0 ? ps.stdout.trim().split('\n')[0] : ''
  if (!id)
    return undefined
  const inspect = spawnSync('docker', ['inspect', '--format', '{{json .Config.Env}}', id], { encoding: 'utf8' })
  if (inspect.status !== 0)
    return undefined
  try {
    return gotrueJwtKeysFromContainerEnv(JSON.parse(inspect.stdout))
  }
  catch {
    return undefined
  }
}

/** The variable names tests, scripts and Workers read (both the env names and the raw status names). */
export function localStackEnv(dbUrl: string, authPort: number, gotrueJwtKeys?: string): Record<string, string> {
  const apiUrl = `http://127.0.0.1:${authPort}`
  const anon = localApiKey('anon')
  const service = localApiKey('service_role')
  return {
    SUPABASE_URL: apiUrl,
    API_URL: apiUrl,
    SUPABASE_DB_URL: dbUrl,
    MAIN_SUPABASE_DB_URL: dbUrl,
    DB_URL: dbUrl,
    SUPABASE_ANON_KEY: anon,
    ANON_KEY: anon,
    SUPABASE_SERVICE_ROLE_KEY: service,
    SUPABASE_SERVICE_KEY: service,
    SERVICE_ROLE_KEY: service,
    JWT_SECRET: LOCAL_JWT_SECRET,
    // Read by the local GoTrue Worker only (scripts/local-cloudflare-workers.ts).
    ...(gotrueJwtKeys ? { GOTRUE_JWT_KEYS: gotrueJwtKeys } : {}),
  }
}

function main(): number {
  const cfg = getLocalDbConfig()
  const env = localStackEnv(localDbUrl(cfg), cfg.authPort, runningGotrueJwtKeys(cfg))
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'env') {
    for (const [key, value] of Object.entries(env))
      console.log(`${key}=${value}`)
    return 0
  }
  if (command === 'with-env' && rest.length > 0) {
    const res = spawnSync(rest[0], rest.slice(1), { stdio: 'inherit', env: { ...process.env, ...env } })
    if (res.error) {
      console.error(`${rest[0]}: ${res.error.message}`)
      return 1
    }
    return res.status ?? 1
  }
  console.error('Usage: bun scripts/local-stack-env.ts <env|with-env <command...>>')
  return 2
}

if (import.meta.main)
  process.exit(main())
