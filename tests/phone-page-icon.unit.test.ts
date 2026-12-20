import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const state = {
  appRow: null as { icon_url: string | null, owner_org: string } | null,
  downloaded: null as Response | null,
  downloadedPath: null as string | null,
}

vi.mock('../supabase/functions/_backend/public/build/credentials.ts', () => ({
  withAdminPg: async (_c: unknown, fn: (pg: any) => Promise<unknown>) =>
    fn(mockPgClient(async () => ({ rows: state.appRow ? [state.appRow] : [] }))),
}))

vi.mock('../supabase/functions/_backend/utils/image_storage.ts', () => ({
  downloadImage: async (_c: unknown, path: string) => {
    state.downloadedPath = path
    return state.downloaded
  },
}))

const { servePhoneAppIcon } = await import('../supabase/functions/_backend/public/build/phone_page.ts')

const ctx = {
  env: { SUPABASE_URL: 'https://sb.example.test' },
} as never

describe('servePhoneAppIcon', () => {
  beforeEach(() => {
    state.appRow = null
    state.downloaded = null
    state.downloadedPath = null
  })

  it('streams an owned R2 raster icon with strict image headers', async () => {
    state.appRow = { icon_url: 'org/org-1/com.example.app/icon.png', owner_org: 'org-1' }
    state.downloaded = new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { 'Content-Type': 'image/png; charset=binary' },
    })

    const res = await servePhoneAppIcon(ctx, 'com.example.app', 'org-1')
    expect(res.status).toBe(200)
    expect(state.downloadedPath).toBe('org/org-1/com.example.app/icon.png')
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe('default-src \'none\'; sandbox')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  })

  it('rejects SVG or non-raster objects stored in R2', async () => {
    state.appRow = { icon_url: 'org/org-1/com.example.app/icon.svg', owner_org: 'org-1' }
    state.downloaded = new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
      status: 200,
      headers: { 'Content-Type': 'image/svg+xml' },
    })

    const res = await servePhoneAppIcon(ctx, 'com.example.app', 'org-1')
    expect(res.status).toBe(404)
  })

  it('rejects icons after app transfer or for foreign org paths', async () => {
    state.appRow = { icon_url: 'org/org-2/com.example.app/icon.png', owner_org: 'org-2' }
    const transferred = await servePhoneAppIcon(ctx, 'com.example.app', 'org-1')
    expect(transferred.status).toBe(404)
    expect(state.downloadedPath).toBeNull()

    state.appRow = { icon_url: 'org/other-org/com.example.app/icon.png', owner_org: 'org-1' }
    const wrongPrefix = await servePhoneAppIcon(ctx, 'com.example.app', 'org-1')
    expect(wrongPrefix.status).toBe(404)
    expect(state.downloadedPath).toBeNull()
  })

  it('rejects ownerless icon requests (e.g. legacy tokens with no verifiable owner_org)', async () => {
    state.appRow = { icon_url: 'org/org-1/com.example.app/icon.png', owner_org: 'org-1' }
    state.downloaded = new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { 'Content-Type': 'image/png' },
    })

    expect((await servePhoneAppIcon(ctx, 'com.example.app', undefined)).status).toBe(404)
    expect((await servePhoneAppIcon(ctx, 'com.example.app', null)).status).toBe(404)
    expect((await servePhoneAppIcon(ctx, 'com.example.app', '')).status).toBe(404)
    expect(state.downloadedPath).toBeNull()
  })
})
