import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { CONSOLE_CONTENT_SECURITY_POLICY } from '../scripts/console-security-policy.ts'
import apiWorker from '../cloudflare_workers/api/index.ts'
import pluginWorker from '../cloudflare_workers/plugin/index.ts'
import { API_CONTENT_SECURITY_POLICY, createAllCatch, createHono, getAllowedCorsOrigin, useCors } from '../supabase/functions/_backend/utils/hono.ts'
import { createHono as createPluginHono, getAllowedCorsOrigin as getPluginAllowedCorsOrigin, useCors as usePluginCors } from '../supabase/functions/_backend/plugin_runtime/utils/hono.ts'
import { PHONE_PAGE_CONTENT_SECURITY_POLICY, phonePageResponse } from '../supabase/functions/_backend/public/build/phone_page.ts'
import { createSignedLinkToken } from '../supabase/functions/_backend/utils/signed_link.ts'

const consoleHeaders = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8')

describe('security response headers', () => {
  it.concurrent('declares the synced CSP for the console app static responses', () => {
    expect(consoleHeaders).toContain(`Content-Security-Policy: ${CONSOLE_CONTENT_SECURITY_POLICY}`)
    expect(CONSOLE_CONTENT_SECURITY_POLICY).toContain('default-src \'self\'')
    expect(CONSOLE_CONTENT_SECURITY_POLICY).toContain('script-src \'self\' https://challenges.cloudflare.com https://static.cloudflareinsights.com https://psthg.capgo.app')
    expect(CONSOLE_CONTENT_SECURITY_POLICY).toContain('frame-src \'self\' https://challenges.cloudflare.com')
    expect(CONSOLE_CONTENT_SECURITY_POLICY).toContain('frame-ancestors \'none\'')
    expect(CONSOLE_CONTENT_SECURITY_POLICY).toContain('https://api.capgo.app')
    expect(CONSOLE_CONTENT_SECURITY_POLICY).toContain('https://*.preview.capgo.app')
    expect(CONSOLE_CONTENT_SECURITY_POLICY).not.toContain('fonts.bunny.net')
  })

  it.concurrent.each([
    ['api', apiWorker, 'https://api.preprod.capgo.app/ok', 200],
    ['plugin', pluginWorker, 'https://plugin.preprod.capgo.app/ok', 200],
  ] as const)('sets the API CSP on %s worker responses', async (_name, worker, url, status) => {
    const response = await worker.fetch(new Request(url))

    expect(response.status).toBe(status)
    expect(response.headers.get('content-security-policy')).toBe(API_CONTENT_SECURITY_POLICY)
  })

  it.concurrent('sets the API CSP on files worker fallback responses', async () => {
    const app = createHono('files', 'test')
    createAllCatch(app, 'files')
    const response = await app.fetch(new Request('https://files.preprod.capgo.app/'))

    expect(response.status).toBe(404)
    expect(response.headers.get('content-security-policy')).toBe(API_CONTENT_SECURITY_POLICY)
  })

  it.concurrent.each([
    'https://123-com-example-app.preview.preprod.capgo.app/',
    'https://123-com-example-app.preview.preprod.capgo.app:8443/',
  ])('does not apply the API CSP to preview subdomain %s', async (url) => {
    const app = createHono('files', 'test')
    app.get('/', c => c.html('<!DOCTYPE html><html><body>preview</body></html>'))

    const response = await app.fetch(new Request(url))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toBeNull()
  })

  it.concurrent('preserves a route custom CSP even when middleware or DB helpers touch c.res first', async () => {
    const app = createHono('api', 'test')
    app.get('/phone-page', (c) => {
      // Mirrors withAdminPg -> safeSetResponseHeader(c, 'X-Database-Source', ...),
      // which materializes c.res before the handler returns a custom Response.
      c.res.headers.set('X-Database-Source', 'direct')
      return phonePageResponse({ title: 'Test', heading: 'Test' })
    })

    const response = await app.fetch(new Request('https://api.capgo.app/phone-page'))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toBe(PHONE_PAGE_CONTENT_SECURITY_POLICY)
    expect(response.headers.get('x-database-source')).toBe('direct')
  })

  it('keeps inline style CSP on api worker phone registration and install pages', async () => {
    const secret = 'test-secret-key-for-csp-regression-check-123456'
    vi.stubEnv('BUILD_CREDENTIALS_UPLOAD_SECRET', secret)
    try {
      const exp = Math.floor(Date.now() / 1000) + 3600
      const regToken = await createSignedLinkToken(secret, 'ios_device_registration', {
        app_id: 'com.example.app',
        owner_org: 'org-1',
        user_id: 'user-1',
        apikey_id: null,
      }, exp)
      const installToken = await createSignedLinkToken(secret, 'build_install', {
        app_id: 'com.example.app',
        job_id: 'job_123',
        platform: 'ios',
        bundle_id: 'com.example.app',
        title: 'Demo App',
      }, exp)

      const regRes = await apiWorker.fetch(new Request(`https://api.capgo.app/build/ios/register/${regToken}`), { BUILD_CREDENTIALS_UPLOAD_SECRET: secret } as any)
      expect(regRes.status).toBe(200)
      expect(regRes.headers.get('content-security-policy')).toBe(PHONE_PAGE_CONTENT_SECURITY_POLICY)

      const installRes = await apiWorker.fetch(new Request(`https://api.capgo.app/build/install/${installToken}`), { BUILD_CREDENTIALS_UPLOAD_SECRET: secret } as any)
      expect(installRes.status).toBe(200)
      expect(installRes.headers.get('content-security-policy')).toBe(PHONE_PAGE_CONTENT_SECURITY_POLICY)
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it.concurrent('does not send upgrade-insecure-requests on API CSP', async () => {
    expect(API_CONTENT_SECURITY_POLICY).not.toContain('upgrade-insecure-requests')
    const response = await apiWorker.fetch(new Request('https://api.preprod.capgo.app/ok'))
    expect(response.headers.get('content-security-policy')).not.toContain('upgrade-insecure-requests')
  })

  it.concurrent.each([
    'capacitor://localhost',
    'ionic://localhost',
    'https://localhost',
    'http://localhost',
  ])('sets CORS on api /ok for native origin %s', async (origin) => {
    const response = await apiWorker.fetch(new Request('https://api.preprod.capgo.app/ok', {
      headers: { origin },
    }))

    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    expect(response.headers.get('vary') ?? '').toMatch(/Origin/i)
  })

  it.concurrent.each([
    'https://capgo.app',
    'https://preprod.capgo.app',
    'https://development.capgo.app',
    'https://console.capgo.app',
    'https://console.capgo.com.cn',
    'https://console.preprod.capgo.app',
    'capacitor://localhost',
    'ionic://localhost',
    'localhost://localhost',
    'https://localhost',
    'http://localhost:5173',
  ])('allows trusted CORS origin %s without using wildcard', async (origin) => {
    const app = createHono('api', 'test')
    app.use('/cors-test', useCors)
    app.get('/cors-test', c => c.json({ status: 'ok' }))

    const response = await app.fetch(new Request('https://api.preprod.capgo.app/cors-test', {
      headers: { origin },
    }))

    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
  })

  it('allows the runtime WEBAPP_URL CORS origin', () => {
    vi.stubEnv('WEBAPP_URL', 'https://console.selfhost.example')
    try {
      expect(getAllowedCorsOrigin('https://console.selfhost.example', {} as Parameters<typeof getAllowedCorsOrigin>[1])).toBe('https://console.selfhost.example')
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it('allows runtime CORS_ALLOWED_ORIGINS custom native origins', () => {
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'myapp://localhost')
    try {
      expect(getAllowedCorsOrigin('myapp://localhost', {} as Parameters<typeof getAllowedCorsOrigin>[1])).toBe('myapp://localhost')
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it.concurrent('does not emit wildcard CORS for untrusted origins', async () => {
    const app = createHono('api', 'test')
    app.use('/cors-test', useCors)
    app.get('/cors-test', c => c.json({ status: 'ok' }))

    const response = await app.fetch(new Request('https://api.preprod.capgo.app/cors-test', {
      headers: { origin: 'https://evil.example' },
    }))

    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  it.concurrent('allows China console CORS origin on plugin workers', async () => {
    const origin = 'https://console.capgo.com.cn'
    expect(getPluginAllowedCorsOrigin(origin, {} as Parameters<typeof getPluginAllowedCorsOrigin>[1])).toBe(origin)

    const app = createPluginHono('plugin', 'test')
    app.use('/cors-test', usePluginCors)
    app.get('/cors-test', c => c.json({ status: 'ok' }))

    const response = await app.fetch(new Request('https://plugin.eu.capgo.app/cors-test', {
      headers: { origin },
    }))

    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
  })

  it.concurrent('does not emit wildcard CORS on rejected preflight requests', async () => {
    const app = createHono('api', 'test')
    app.use('/cors-test', useCors)
    app.get('/cors-test', c => c.json({ status: 'ok' }))

    const response = await app.fetch(new Request('https://api.preprod.capgo.app/cors-test', {
      method: 'OPTIONS',
      headers: {
        'origin': 'https://evil.example',
        'access-control-request-method': 'GET',
      },
    }))

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('access-control-allow-methods')).toContain('GET')
  })
})
