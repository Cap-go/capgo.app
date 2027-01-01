import { describe, expect, it, vi } from 'vitest'

vi.mock('~/services/staleAssetErrors', () => ({
  shouldSuppressPostHogExceptionEvent: vi.fn(() => false),
}))

vi.mock('~/services/console', () => ({
  isLocal: () => false,
}))

const {
  createPosthogClientOptions,
  POSTHOG_AUTH_TOKEN_ROUTES,
  sanitizePostHogInvitationEvent,
  sanitizePostHogUrl,
  sanitizeRrwebSnapshotEvent,
  scrubSensitiveParamsEmbeddedInString,
} = await import('../src/services/posthog.ts')

describe('postHog URL sanitization', () => {

  it.concurrent('strips hash fragments and sensitive query params from known URL properties', () => {
    const secretFragment = 'sensitive-fragment-token-value'
    const sanitized = sanitizePostHogInvitationEvent({
      event: '$pageview',
      properties: {
        $current_url: `https://console.capgo.app/forgot_password?step=2&access_token=query-token#access_token=${secretFragment}&refresh_token=hash-token&type=recovery`,
        $referrer: 'https://console.capgo.app/login?token=referrer-token',
        $initial_current_url: 'https://console.capgo.app/auth?code=oauth-code&token_hash=hash-value',
        $initial_referrer: '/relative?refresh_token=rel-token#ignored=1',
        custom_http_url: 'https://api.example.com/hook?access_token=custom',
        entry_path: '/forgot_password',
        label: 'not a url',
      },
    }) as { properties: Record<string, string> }

    expect(sanitized.properties.$current_url).toBe('https://console.capgo.app/forgot_password?step=2')
    expect(sanitized.properties.$referrer).toBe('https://console.capgo.app/login')
    expect(sanitized.properties.$initial_current_url).toBe('https://console.capgo.app/auth')
    expect(sanitized.properties.$initial_referrer).toBe('/relative')
    expect(sanitized.properties.custom_http_url).toBe('https://api.example.com/hook')
    expect(sanitized.properties.entry_path).toBe('/forgot_password')
    expect(sanitized.properties.label).toBe('not a url')
    expect(JSON.stringify(sanitized)).not.toContain(secretFragment)
    expect(JSON.stringify(sanitized)).not.toContain('query-token')
    expect(JSON.stringify(sanitized)).not.toContain('hash-token')
  })

  it.concurrent('leaves normal URLs unchanged', () => {
    const url = 'https://console.capgo.app/apps/abc/channels?tab=deploy'
    expect(sanitizePostHogUrl(url)).toBe(url)
  })

  it.concurrent('removes repeated query keys when any value is sensitive', () => {
    expect(sanitizePostHogUrl('https://console.capgo.app/auth?type=signup&type=recovery&code=oauth-code'))
      .toBe('https://console.capgo.app/auth')
    expect(sanitizePostHogUrl('https://console.capgo.app/reset?type=recovery'))
      .toBe('https://console.capgo.app/reset')
  })

  it.concurrent('handles missing properties and non-object events', () => {
    expect(sanitizePostHogInvitationEvent(null)).toBeNull()
    expect(sanitizePostHogInvitationEvent({ event: '$pageview' })).toEqual({ event: '$pageview' })
  })

  it.concurrent('sanitizes nested person property bags', () => {
    const sanitized = sanitizePostHogInvitationEvent({
      event: '$identify',
      properties: {
        $set_once: {
          $initial_current_url: 'https://console.capgo.app/reset#access_token=nested',
        },
      },
    }) as any

    expect(sanitized.properties.$set_once.$initial_current_url).toBe('https://console.capgo.app/reset')
  })

  it.concurrent('sanitizes root-level person property bags beside properties', () => {
    const secret = 'root-set-once-token'
    const sanitized = sanitizePostHogInvitationEvent({
      event: '$identify',
      properties: { email: 'user@example.com' },
      $set_once: {
        $initial_current_url: `https://console.capgo.app/login?access_token=${secret}`,
      },
    }) as any

    expect(sanitized.$set_once.$initial_current_url).toBe('https://console.capgo.app/login')
    expect(JSON.stringify(sanitized)).not.toContain(secret)
  })

  it.concurrent('createPosthogClientOptions wires before_send and session replay URL masking', () => {
    const options = createPosthogClientOptions()
    expect(typeof options.before_send).toBe('function')
    expect(options.disable_capture_url_hashes).toBe(true)
    expect(typeof options.session_recording?.maskCapturedNetworkRequestFn).toBe('function')

    const leaked = 'https://console.capgo.app/forgot_password#access_token=replay-leak'
    const masked = options.session_recording.maskCapturedNetworkRequestFn({ name: leaked })
    expect(masked?.name).toBe('https://console.capgo.app/forgot_password')

    const sent = options.before_send({
      event: '$pageview',
      properties: { $current_url: leaked },
    }) as { properties: Record<string, string> }
    expect(sent.properties.$current_url).toBe('https://console.capgo.app/forgot_password')
    expect(JSON.stringify(sent)).not.toContain('replay-leak')
  })

  it.concurrent('before_send scrubs session replay meta href query params in $snapshot_data', () => {
    const options = createPosthogClientOptions()
    const inviteKey = 'invite_magic_string_org_abc'
    const leakedHref = `https://console.capgo.app/invitation?${inviteKey}=magic-value&code=oauth-code&step=1`
    const snapshotEvent = {
      event: '$snapshot',
      properties: {
        $snapshot_data: [
          { type: 4, data: { href: leakedHref, width: 1280, height: 720 } },
        ],
      },
    }

    const sent = options.before_send(snapshotEvent) as {
      properties: { $snapshot_data: Array<{ data: { href: string } }> }
    }
    expect(sent.properties.$snapshot_data[0].data.href).toBe('https://console.capgo.app/invitation?step=1')
    expect(JSON.stringify(sent)).not.toContain('oauth-code')
    expect(JSON.stringify(sent)).not.toContain('magic-value')

    const broken = { ...snapshotEvent }
    broken.properties.$snapshot_data = snapshotEvent.properties.$snapshot_data.map((item) => {
      const copy = { ...item, data: { ...item.data } }
      return copy
    })
    expect(sanitizeRrwebSnapshotEvent(broken.properties.$snapshot_data[0])).toEqual(sent.properties.$snapshot_data[0])
  })

  it.concurrent('scrubs sensitive query params embedded inside arbitrary strings', () => {
    const token = 'embedded-secret-token-value'
    const sanitized = sanitizePostHogInvitationEvent({
      event: '$exception',
      properties: {
        $exception_message: `Fetch failed for https://api.example.com/x status 401 path?access_token=${token}&ok=1`,
        $exception_list: [
          { message: `Error: redirect uri mismatch &code=oauth-code&refresh_token=rt-1` },
        ],
        label: 'plain label',
      },
    }) as { properties: Record<string, unknown> }

    expect(sanitized.properties.$exception_message).not.toContain(token)
    expect(sanitized.properties.$exception_message).toContain('ok=1')
    expect(JSON.stringify(sanitized)).not.toContain('oauth-code')
    expect(JSON.stringify(sanitized)).not.toContain('rt-1')
    expect(sanitized.properties.label).toBe('plain label')
    expect(scrubSensitiveParamsEmbeddedInString('no secrets here')).toBe('no secrets here')
  })

  it.concurrent('strips new OAuth and expiry params from query and hash-bearing URLs', () => {
    expect(sanitizePostHogUrl('https://console.capgo.app/sso-callback?provider_token=pt&id_token=it&expires_at=1&expires_in=3600&tab=1'))
      .toBe('https://console.capgo.app/sso-callback?tab=1')
    expect(sanitizePostHogUrl('https://console.capgo.app/sso-callback?tab=1#provider_refresh_token=prt&expires_in=99'))
      .toBe('https://console.capgo.app/sso-callback?tab=1')
  })

  it.concurrent('fails if replay or embedded scrub hooks are not applied end-to-end', () => {
    const options = createPosthogClientOptions()
    const href = 'https://console.capgo.app/login?code=must-not-leak'
    const viaBeforeSend = options.before_send({
      event: '$snapshot',
      properties: { $snapshot_data: [{ type: 4, data: { href } }] },
    }) as { properties: { $snapshot_data: Array<{ data: { href: string } }> } }
    expect(viaBeforeSend.properties.$snapshot_data[0].data.href).not.toContain('must-not-leak')
    const twiceSanitized = sanitizePostHogInvitationEvent(viaBeforeSend) as {
      properties: { $snapshot_data: Array<{ data: { href: string } }> }
    }
    expect(twiceSanitized.properties.$snapshot_data[0].data.href).not.toContain('must-not-leak')
  })

  it.concurrent('strips claim_attempt_token and nested redirect query values', () => {
    const secret = 'claim-attempt-secret-value'
    const nested = encodeURIComponent(`/agent/claim?claim_attempt_token=${secret}`)
    expect(sanitizePostHogUrl(`https://console.capgo.app/login?to=${nested}`))
      .toBe(`https://console.capgo.app/login?to=${encodeURIComponent('/agent/claim')}`)
    expect(sanitizePostHogUrl(`https://console.capgo.app/agent/claim?claim_attempt_token=${secret}`))
      .toBe('https://console.capgo.app/agent/claim')
  })

  it.concurrent('sanitizes nested redirect values already decoded by URLSearchParams', () => {
    const secret = 'nested-decoded-secret-token'
    const nested = encodeURIComponent(`/login?access_token=${secret}&label=100%25`)
    const url = `https://console.capgo.app/login?to=${nested}`
    const sanitized = sanitizePostHogUrl(url)
    expect(sanitized).not.toContain(secret)
    const toParam = new URL(sanitized).searchParams.get('to')
    expect(toParam).not.toContain(secret)
    expect(toParam).toMatch(/label=100%/)
  })

  it.concurrent('redacts credentials in a second URL after a benign query segment', () => {
    const token = 'second-url-access-token'
    const message = `Error https://api.example.com/a?ok=1 then https://console.capgo.app/login?access_token=${token}`
    const sanitized = scrubSensitiveParamsEmbeddedInString(message)
    expect(sanitized).not.toContain(token)
    expect(sanitized).toContain('ok=1')
  })

  it.concurrent('runs exception suppression on the raw event before sanitization', async () => {
    const { shouldSuppressPostHogExceptionEvent } = await import('~/services/staleAssetErrors')
    vi.mocked(shouldSuppressPostHogExceptionEvent).mockImplementationOnce(() => true)
    const options = createPosthogClientOptions()
    const event = {
      event: '$exception',
      properties: {
        $exception_list: [{ value: 'downloadUrl error: Failed to fetch' }],
        $exception_message: 'https://console.capgo.app/x?access_token=suppression-test-token',
      },
    }
    expect(options.before_send(event)).toBe(false)
    expect(shouldSuppressPostHogExceptionEvent).toHaveBeenCalledWith(event)
    expect(event.properties.$exception_message).toContain('suppression-test-token')
  })

  it.concurrent('documents auth routes that carry tokens in query or hash only', () => {
    expect(POSTHOG_AUTH_TOKEN_ROUTES).toContain('/invitation')
    expect(POSTHOG_AUTH_TOKEN_ROUTES).toContain('/sso-callback')
    expect(POSTHOG_AUTH_TOKEN_ROUTES.every(route => route.startsWith('/'))).toBe(true)
  })

  it.concurrent('strips tokens from malformed HTTP URLs without throwing or recursing', () => {
    const malformed = [
      'https://[invalid?access_token=malformed-token&ok=1',
      'https://%zz?code=oauth-malformed',
      'not-a-url ?access_token=embedded-in-message&x=1',
    ]
    for (const input of malformed) {
      expect(() => sanitizePostHogUrl(input)).not.toThrow()
      expect(() => scrubSensitiveParamsEmbeddedInString(input)).not.toThrow()
    }
    expect(sanitizePostHogUrl('https://[invalid?access_token=malformed-token&ok=1')).not.toContain('malformed-token')
    expect(sanitizePostHogUrl('https://[invalid?access_token=malformed-token&ok=1')).toContain('ok=1')
    expect(scrubSensitiveParamsEmbeddedInString('failed https://[invalid?access_token=loop-token')).not.toContain('loop-token')
  })

  it.concurrent('leaves data: and blob: replay href and src values unchanged', () => {
    const dataSrc = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg'
    const blobSrc = 'blob:https://console.capgo.app/00000000-0000-4000-8000-000000000000'
    const mailtoHref = 'mailto:user@example.com'

    expect(sanitizePostHogUrl(dataSrc)).toBe(dataSrc)
    expect(sanitizePostHogUrl(blobSrc)).toBe(blobSrc)
    expect(sanitizePostHogUrl(mailtoHref)).toBe(mailtoHref)

    const sanitized = sanitizePostHogInvitationEvent({
      event: '$snapshot',
      properties: {
        $snapshot_data: [
          { type: 2, data: { src: dataSrc }, childNodes: [] },
          { type: 2, data: { src: blobSrc }, childNodes: [] },
          { type: 4, data: { href: dataSrc, width: 1, height: 1 } },
        ],
      },
    }) as { properties: { $snapshot_data: Array<{ data: { src?: string, href?: string } }> } }

    expect(sanitized.properties.$snapshot_data[0].data.src).toBe(dataSrc)
    expect(sanitized.properties.$snapshot_data[1].data.src).toBe(blobSrc)
    expect(sanitized.properties.$snapshot_data[2].data.href).toBe(dataSrc)
  })

  it.concurrent('preserves object and array references on clean rrweb snapshots and CSS hex colors (copy-on-write)', () => {
    const cleanSnapshot = {
      event: '$snapshot',
      properties: {
        $current_url: 'https://console.capgo.app/apps/abc/channels?tab=deploy',
        $pathname: '/apps/abc/channels',
        $snapshot_data: [
          { type: 4, data: { href: 'https://console.capgo.app/apps/abc/channels?tab=deploy', width: 1280, height: 720 } },
          {
            type: 2,
            data: {
              node: {
                type: 0,
                id: 1,
                childNodes: [
                  {
                    type: 2,
                    tagName: 'div',
                    attributes: {
                      class: 'bg-slate-900 text-white',
                      style: 'color: #0f172a; background-color: #f8fafc; width: 100%; border: 1px solid #e2e8f0;',
                      href: '/apps/abc/channels',
                    },
                    childNodes: [
                      { type: 3, textContent: 'Deploy #42 — Q&A status? 100% healthy' },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
    }

    const sanitized = sanitizePostHogInvitationEvent(cleanSnapshot)
    expect(sanitized).toBe(cleanSnapshot)
    expect((sanitized as typeof cleanSnapshot).properties).toBe(cleanSnapshot.properties)
    expect((sanitized as typeof cleanSnapshot).properties.$snapshot_data).toBe(cleanSnapshot.properties.$snapshot_data)
  })

  it.concurrent('copy-on-write clones only the dirty branch and leaves untouched siblings by reference', () => {
    const cleanNode = {
      type: 2,
      data: {
        style: 'color: #0f172a; width: 100%;',
        text: 'Release #7 & verified?',
      },
    }
    const dirtyMeta = {
      type: 4,
      data: {
        href: 'https://console.capgo.app/login?access_token=cow-secret&tab=1',
        width: 1280,
      },
    }
    const event: {
      event: string
      properties: {
        $snapshot_data: [typeof dirtyMeta, typeof cleanNode]
      }
    } = {
      event: '$snapshot',
      properties: {
        $snapshot_data: [dirtyMeta, cleanNode],
      },
    }

    const sanitized = sanitizePostHogInvitationEvent(event) as typeof event
    expect(sanitized).not.toBe(event)
    expect(sanitized.properties.$snapshot_data[0].data.href).toBe('https://console.capgo.app/login?tab=1')
    expect(sanitized.properties.$snapshot_data[1]).toBe(cleanNode)
    // Original input is never mutated.
    expect(dirtyMeta.data.href).toContain('cow-secret')
  })

  it.concurrent('still redacts percent-encoded, uppercase, and mixed-with-hex-color sensitive params', () => {
    expect(scrubSensitiveParamsEmbeddedInString('style="color:#0f172a" ?%63ode=enc-secret&ok=1'))
      .toBe('style="color:#0f172a" &ok=1')
    expect(scrubSensitiveParamsEmbeddedInString('alert #0f172a &ACCESS_TOKEN=upper-secret'))
      .toBe('alert #0f172a ')
    expect(sanitizePostHogUrl('https://console.capgo.app/reset?type=%72ecovery&tab=1'))
      .toBe('https://console.capgo.app/reset?tab=1')
    expect(sanitizePostHogUrl('https://console.capgo.app/invitation?invite_magic%5Fstring=enc-invite&step=2'))
      .toBe('https://console.capgo.app/invitation?step=2')

    const malformed = sanitizePostHogInvitationEvent({
      event: '$pageview',
      properties: {
        $current_url: 'https://console.capgo.app/cb&code=SECRET?access_token=S2',
        $set: {
          $initial_current_url: 'https://console.capgo.app/cb&code=SECRET?access_token=S2',
        },
      },
    }) as { properties: { $current_url: string, $set: { $initial_current_url: string } } }
    expect(malformed.properties.$current_url).toBe('https://console.capgo.app/cb')
    expect(malformed.properties.$set.$initial_current_url).toBe('https://console.capgo.app/cb')
  })
})
