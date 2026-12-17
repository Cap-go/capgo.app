import { describe, expect, it } from 'vitest'
import { gotrueJwtKeysFromContainerEnv, localApiKey, localStackEnv } from '../scripts/local-stack-env.ts'

// The anon and service_role keys `supabase start` printed (Supabase CLI local defaults).
const SUPABASE_CLI_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const SUPABASE_CLI_SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'

describe('local stack environment', () => {
  it('signs the same API keys the Supabase CLI gave', () => {
    expect(localApiKey('anon')).toBe(SUPABASE_CLI_ANON_KEY)
    expect(localApiKey('service_role')).toBe(SUPABASE_CLI_SERVICE_ROLE_KEY)
  })

  it('points tests and Workers at the gateway and the local database', () => {
    const env = localStackEnv('postgresql://postgres:postgres@127.0.0.1:54328/postgres', 54329)
    expect(env.SUPABASE_URL).toBe('http://127.0.0.1:54329')
    expect(env.SUPABASE_DB_URL).toBe('postgresql://postgres:postgres@127.0.0.1:54328/postgres')
    expect(env.MAIN_SUPABASE_DB_URL).toBe(env.SUPABASE_DB_URL)
    expect(env.SUPABASE_ANON_KEY).toBe(SUPABASE_CLI_ANON_KEY)
    expect(env.SUPABASE_SERVICE_KEY).toBe(SUPABASE_CLI_SERVICE_ROLE_KEY)
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe(SUPABASE_CLI_SERVICE_ROLE_KEY)
  })

  it('passes the running GoTrue\'s signing key on to the local GoTrue Worker', () => {
    const keys = '[{"kty":"EC","kid":"k"}]'
    expect(localStackEnv('postgresql://x', 54329).GOTRUE_JWT_KEYS).toBeUndefined()
    expect(localStackEnv('postgresql://x', 54329, keys).GOTRUE_JWT_KEYS).toBe(keys)
    expect(gotrueJwtKeysFromContainerEnv(['PATH=/bin', `GOTRUE_JWT_KEYS=${keys}`])).toBe(keys)
    expect(gotrueJwtKeysFromContainerEnv(['GOTRUE_JWT_KEYS=[]'])).toBeUndefined()
    expect(gotrueJwtKeysFromContainerEnv(['PATH=/bin'])).toBeUndefined()
    expect(gotrueJwtKeysFromContainerEnv(null)).toBeUndefined()
  })
})
