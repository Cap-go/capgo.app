import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { goTrueStringEnv } from '../cloudflare_workers/gotrue/container_env.ts'

describe('GoTrue GitHub OAuth deployment configuration', () => {
  it('translates SUPABASE_AUTH_EXTERNAL_GITHUB_* secrets into GOTRUE_EXTERNAL_GITHUB_* settings', () => {
    const containerEnv = goTrueStringEnv({
      API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1/',
      SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID: '  gh-client-id  ',
      SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET: '  gh-client-secret  ',
      PORT: '9999',
    })

    expect(containerEnv).toEqual({
      API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1/',
      PORT: '9999',
      GOTRUE_EXTERNAL_GITHUB_ENABLED: 'true',
      GOTRUE_EXTERNAL_GITHUB_CLIENT_ID: 'gh-client-id',
      GOTRUE_EXTERNAL_GITHUB_SECRET: 'gh-client-secret',
      GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI: 'https://sb.capgo.app/auth/v1/callback',
    })
    expect(containerEnv).not.toHaveProperty('SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID')
    expect(containerEnv).not.toHaveProperty('SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET')
  })

  it('prefers direct GOTRUE_EXTERNAL_GITHUB_* vars over SUPABASE_AUTH_EXTERNAL_GITHUB_* fallbacks', () => {
    const containerEnv = goTrueStringEnv({
      API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1',
      GOTRUE_EXTERNAL_GITHUB_CLIENT_ID: 'direct-id',
      GOTRUE_EXTERNAL_GITHUB_SECRET: 'direct-secret',
      GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI: 'https://custom.example.com/auth/v1/callback',
      SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID: 'fallback-id',
      SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET: 'fallback-secret',
    })

    expect(containerEnv).toEqual({
      API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1',
      GOTRUE_EXTERNAL_GITHUB_ENABLED: 'true',
      GOTRUE_EXTERNAL_GITHUB_CLIENT_ID: 'direct-id',
      GOTRUE_EXTERNAL_GITHUB_SECRET: 'direct-secret',
      GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI: 'https://custom.example.com/auth/v1/callback',
    })
  })

  it.each(['false', 'FALSE', 'False', '0', 'f', 'F'])('respects an explicit GOTRUE_EXTERNAL_GITHUB_ENABLED=%s kill switch', (disabledValue) => {
    const containerEnv = goTrueStringEnv({
      API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1',
      GOTRUE_EXTERNAL_GITHUB_ENABLED: disabledValue,
      SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID: 'gh-id',
      SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET: 'gh-secret',
    })

    expect(containerEnv.GOTRUE_EXTERNAL_GITHUB_ENABLED).toBe('false')
    expect(containerEnv).not.toHaveProperty('SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID')
    expect(containerEnv).not.toHaveProperty('SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET')
  })

  it('keeps GitHub disabled when credentials are incomplete', () => {
    const missingSecret = goTrueStringEnv({
      API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1',
      GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI: 'https://sb.capgo.app/auth/v1/callback',
      SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID: 'only-id',
    })
    expect(missingSecret.GOTRUE_EXTERNAL_GITHUB_ENABLED).toBeUndefined()
    expect(missingSecret).not.toHaveProperty('GOTRUE_EXTERNAL_GITHUB_CLIENT_ID')
    expect(missingSecret).not.toHaveProperty('GOTRUE_EXTERNAL_GITHUB_SECRET')

    for (const enabledValue of ['true', '1', 't', 'T']) {
      const explicitEnabledWithoutCreds = goTrueStringEnv({
        API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1',
        GOTRUE_EXTERNAL_GITHUB_ENABLED: enabledValue,
        GOTRUE_EXTERNAL_GITHUB_CLIENT_ID: '   ',
        GOTRUE_EXTERNAL_GITHUB_SECRET: '',
      })
      expect(explicitEnabledWithoutCreds.GOTRUE_EXTERNAL_GITHUB_ENABLED).toBe('false')
      expect(explicitEnabledWithoutCreds).not.toHaveProperty('GOTRUE_EXTERNAL_GITHUB_CLIENT_ID')
      expect(explicitEnabledWithoutCreds).not.toHaveProperty('GOTRUE_EXTERNAL_GITHUB_SECRET')
    }
  })

  it('configures the GitHub callback URI and console /login + /login?to=** redirect allowlist in production wrangler.jsonc', () => {
    const wranglerRaw = readFileSync(resolve(process.cwd(), 'cloudflare_workers/gotrue/wrangler.jsonc'), 'utf8')
    expect(wranglerRaw).toContain('"GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI": "https://sb.capgo.app/auth/v1/callback"')
    const allowListMatch = wranglerRaw.match(/"GOTRUE_URI_ALLOW_LIST":\s*"([^"]+)"/)
    expect(allowListMatch).not.toBeNull()
    const allowList = allowListMatch![1].split(',')
    expect(allowList).toEqual(expect.arrayContaining([
      'http://localhost:5173/login',
      'http://localhost:5173/login?to=**',
      'https://console.capgo.app/login',
      'https://console.capgo.app/login?to=**',
      'https://console.capgo.com.cn/login',
      'https://console.capgo.com.cn/login?to=**',
    ]))
    expect(wranglerRaw).not.toContain('"GOTRUE_EXTERNAL_GITHUB_SECRET"')
    expect(wranglerRaw).not.toContain('"GOTRUE_EXTERNAL_GITHUB_CLIENT_ID"')

    const supabaseConfigRaw = readFileSync(resolve(process.cwd(), 'supabase/config.toml'), 'utf8')
    expect(supabaseConfigRaw).toContain('"http://localhost:5173/login"')
    expect(supabaseConfigRaw).toContain('"http://localhost:5173/login?to=**"')
  })

  it('configures GitHub OAuth environment variables in selfhost/compose.yml', () => {
    const composeRaw = readFileSync(resolve(process.cwd(), 'selfhost/compose.yml'), 'utf8')
    expect(composeRaw).toContain('GOTRUE_URI_ALLOW_LIST: ${CAPGO_PUBLIC_URL}/**')
    expect(composeRaw).toContain('GOTRUE_EXTERNAL_GITHUB_ENABLED: ${GOTRUE_EXTERNAL_GITHUB_ENABLED:-false}')
    expect(composeRaw).toContain('GOTRUE_EXTERNAL_GITHUB_CLIENT_ID: ${GOTRUE_EXTERNAL_GITHUB_CLIENT_ID:-${SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID:-}}')
    expect(composeRaw).toContain('GOTRUE_EXTERNAL_GITHUB_SECRET: ${GOTRUE_EXTERNAL_GITHUB_SECRET:-${SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET:-}}')
    expect(composeRaw).toContain('GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI: ${GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI:-${CAPGO_PUBLIC_URL}/auth/v1/callback}')
  })
})
