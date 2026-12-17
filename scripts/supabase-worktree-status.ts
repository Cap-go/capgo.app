import process from 'node:process'
import { getLocalDbConfig, localDbUrl } from './local-db'
import { localStackEnv } from './local-stack-env'

export interface SupabaseStatus {
  API_URL?: string
  DB_URL?: string
  ANON_KEY?: string
  PUBLISHABLE_KEY?: string
  SERVICE_ROLE_KEY?: string
  SECRET_KEY?: string
}

/**
 * URLs and keys of this worktree's local stack (`bun run db:up -- --auth`, scripts/local-db.ts),
 * in the shape `supabase status -o json` printed. Computed, not probed: the caller finds out
 * whether the stack is running when it connects.
 */
export function getSupabaseStatus(cwd = process.cwd()): SupabaseStatus {
  const cfg = getLocalDbConfig(cwd)
  const env = localStackEnv(localDbUrl(cfg), cfg.authPort)
  return { API_URL: env.API_URL, DB_URL: env.DB_URL, ANON_KEY: env.ANON_KEY, SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY }
}
