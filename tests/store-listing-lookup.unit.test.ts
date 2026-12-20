import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findStoreListingsByAppId, normalizeAppleTrackUrl, saveStoreListings } from '../supabase/functions/_backend/public/app/store_listing_lookup.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  canUpdate: vi.fn(async () => true),
}))
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => mockPgClient(mocks.query),
  closeClient: vi.fn(),
  logPgError: vi.fn(),
}))
vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({ checkPermission: mocks.canUpdate }))

function createSaveContext() {
  return {
    get: vi.fn((key: string) => key === 'requestId' ? 'store-listing-save' : undefined),
    json: (body: unknown, status = 200) => Response.json(body, { status }),
  } as unknown as Parameters<typeof saveStoreListings>[0]
}

function createContext() {
  return {
    get: vi.fn((key: string) => key === 'requestId' ? 'store-listing-request' : undefined),
  } as unknown as Context
}

function appleResponse(results: Array<Record<string, unknown>>) {
  return Response.json({ resultCount: results.length, results })
}

function playPage(title: string, icon: string) {
  return new Response(`<meta property="og:title" content="${title}"><meta property="og:image" content="${icon}">`, {
    status: 200,
    headers: { 'content-type': 'text/html' },
  })
}

function routeFetch(routes: { apple?: (url: URL) => Response, play?: (url: URL) => Response }) {
  return vi.fn(async (input: string) => {
    const url = new URL(input)
    if (url.hostname === 'itunes.apple.com')
      return routes.apple?.(url) ?? appleResponse([])
    if (url.hostname === 'play.google.com')
      return routes.play?.(url) ?? new Response('not found', { status: 404 })
    throw new Error(`unexpected fetch ${input}`)
  })
}

describe('store listing lookup', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('normalizes App Store track URLs to the canonical id path', () => {
    expect(normalizeAppleTrackUrl('https://apps.apple.com/us/app/example/id123456789?uo=4')).toBe('https://apps.apple.com/app/id123456789')
    expect(normalizeAppleTrackUrl('https://evil.example.com/app/id123')).toBeNull()
    expect(normalizeAppleTrackUrl('not a url')).toBeNull()
  })

  it('finds both store listings by exact bundle ID', async () => {
    const fetchMock = routeFetch({
      apple: () => appleResponse([{
        bundleId: 'com.example.app',
        trackName: 'Example',
        trackViewUrl: 'https://apps.apple.com/us/app/example/id42?uo=4',
        artworkUrl512: 'https://is1-ssl.mzstatic.com/icon.png',
      }]),
      play: () => playPage('Example - Apps on Google Play', 'https://play-lh.googleusercontent.com/icon'),
    })
    vi.stubGlobal('fetch', fetchMock)

    const listings = await findStoreListingsByAppId(createContext(), 'com.example.app')

    expect(listings).toEqual({
      ios: { url: 'https://apps.apple.com/app/id42', name: 'Example', icon_url: 'https://is1-ssl.mzstatic.com/icon.png' },
      android: { url: 'https://play.google.com/store/apps/details?id=com.example.app', name: 'Example', icon_url: 'https://play-lh.googleusercontent.com/icon' },
    })
    // A US hit does not query the fallback storefronts.
    expect(fetchMock.mock.calls.filter(([url]) => new URL(String(url)).hostname === 'itunes.apple.com')).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledWith('https://itunes.apple.com/lookup?bundleId=com.example.app', expect.anything())
  })

  it('tries other storefronts when the US App Store has no match', async () => {
    const fetchMock = routeFetch({
      apple: url => url.searchParams.get('country') === 'jp'
        ? appleResponse([{ bundleId: 'com.example.app', trackName: 'Example JP', trackViewUrl: 'https://apps.apple.com/jp/app/id7' }])
        : appleResponse([]),
    })
    vi.stubGlobal('fetch', fetchMock)

    const listings = await findStoreListingsByAppId(createContext(), 'com.example.app')

    expect(listings.ios).toEqual({ url: 'https://apps.apple.com/app/id7', name: 'Example JP', icon_url: null })
    expect(listings.android).toBeNull()
  })

  it('ignores Apple results for another bundle ID', async () => {
    vi.stubGlobal('fetch', routeFetch({
      apple: () => appleResponse([{ bundleId: 'com.other.app', trackViewUrl: 'https://apps.apple.com/app/id1' }]),
    }))

    const listings = await findStoreListingsByAppId(createContext(), 'com.example.app')

    expect(listings).toEqual({ ios: null, android: null })
  })

  it('treats network errors as not found', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))

    const listings = await findStoreListingsByAppId(createContext(), 'com.example.app')

    expect(listings).toEqual({ ios: null, android: null })
  })

  it('does not query the stores for an invalid app ID', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    expect(await findStoreListingsByAppId(createContext(), 'not an id')).toEqual({ ios: null, android: null })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('save store listings', () => {
  afterEach(() => {
    mocks.query.mockReset()
    mocks.canUpdate.mockReset()
    mocks.canUpdate.mockResolvedValue(true)
  })

  it('fills only empty columns and reports what it saved', async () => {
    // The Android link was set meanwhile, so the fill-if-empty update keeps it.
    mocks.query.mockResolvedValue({ rows: [{ ios_store_url: 'https://apps.apple.com/app/id42', android_store_url: 'https://play.google.com/store/apps/details?id=com.manual' }] })

    const response = await saveStoreListings(createSaveContext(), 'com.example.app', {
      ios_store_url: 'https://apps.apple.com/app/id42',
      android_store_url: 'https://play.google.com/store/apps/details?id=com.example.app',
    })

    expect(await response.json()).toEqual({ status: 'ok', app_id: 'com.example.app', ios_store_url: 'https://apps.apple.com/app/id42', android_store_url: null })
    expect(mocks.query.mock.calls[0][0]).toContain("COALESCE(NULLIF(public.apps.ios_store_url, ''), input.ios_url)")
    expect(mocks.canUpdate).toHaveBeenCalledWith(expect.anything(), 'app.update_settings', { appId: 'com.example.app' })
  })

  it('rejects store URLs on other hosts', async () => {
    await expect(saveStoreListings(createSaveContext(), 'com.example.app', { ios_store_url: 'https://evil.example.com/app/id1' }))
      .rejects.toMatchObject({ status: 400 })
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('requires app.update_settings', async () => {
    mocks.canUpdate.mockResolvedValue(false)
    await expect(saveStoreListings(createSaveContext(), 'com.example.app', { ios_store_url: 'https://apps.apple.com/app/id1' }))
      .rejects.toMatchObject({ status: 403 })
    expect(mocks.query).not.toHaveBeenCalled()
  })
})
