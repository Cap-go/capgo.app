import { createHmac } from 'node:crypto'

/**
 * Environment for tests and local Workers against `bun run db:up -- --auth` (Postgres, our
 * GoTrue and its /auth/v1 gateway, supabase/local-db.compose.yml), in place of what
 * `supabase status` printed for the Supabase stack.
 *
 * The secret and the keys are the Supabase CLI's public local defaults (supabase/cli,
 * pkg/config/apikeys.go): the same anon and service_role JWTs `supabase start` gave, so nothing
 * that worked with those keys changes. Local only; GoTrue gets the secret from the compose file.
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

/** The variable names tests, scripts and Workers read (both the env names and the raw status names). */
export function localStackEnv(dbUrl: string, authPort: number): Record<string, string> {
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
  }
}
