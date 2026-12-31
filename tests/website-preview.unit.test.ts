import { afterEach, describe, expect, it, vi } from 'vitest'

const {
  mockFetchPublicUrl,
  mockGetPublicHostnameValidationError,
} = vi.hoisted(() => ({
  mockFetchPublicUrl: vi.fn(),
  mockGetPublicHostnameValidationError: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/hono_jwt.ts', () => ({
  middlewareAuth: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

vi.mock('../backend/functions/_backend/utils/publicUrl.ts', () => ({
  fetchPublicUrl: mockFetchPublicUrl,
  getPublicHostnameValidationError: mockGetPublicHostnameValidationError,
}))

import { app } from '../backend/functions/_backend/private/website_preview.ts'

describe('website_preview icon base64 encoding', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('encodes binary 0x00-0xFF and multi-chunk (>32KB) icons identically to reference btoa', async () => {
    const iconBytes = new Uint8Array(40_000)
    for (let i = 0; i < iconBytes.length; i++)
      iconBytes[i] = i & 0xFF

    let expectedBinary = ''
    for (let i = 0; i < iconBytes.length; i += 0x8000)
      expectedBinary += String.fromCodePoint(...iconBytes.subarray(i, i + 0x8000))
    const expectedDataUrl = `data:image/png;base64,${btoa(expectedBinary)}`

    mockGetPublicHostnameValidationError.mockResolvedValue(null)
    mockFetchPublicUrl
      .mockResolvedValueOnce({
        error: null,
        finalUrl: 'https://example.com/',
        response: new Response(
          '<html><head><title>Example App</title><link rel="icon" href="/favicon.png"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        ),
      })
      .mockResolvedValueOnce({
        error: null,
        finalUrl: 'https://example.com/favicon.png',
        response: new Response(iconBytes, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
      })

    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ website: 'https://example.com' }),
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      website: 'https://example.com/',
      hostname: 'example.com',
      name: 'Example App',
      icon: expectedDataUrl,
    })
  })
})
