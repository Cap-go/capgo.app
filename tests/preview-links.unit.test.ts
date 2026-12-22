import { describe, expect, it } from 'vitest'
import {
  buildBundlePreviewDeepLink,
  buildChannelPreviewDeepLink,
  buildChannelPreviewLatestOptions,
  buildDeferredPreviewInstallReferrerUrl,
  canonicalizePreviewLink,
  normalizePreviewPath,
  previewLinkRawPathHasSensitiveEncoding,
  previewRawPathHasSensitiveEncoding,
  normalizeScannedPreviewValue,
  rawUrlClaimsNativeConfirmedPreview,
  stripNativeConfirmedPreviewParam,
  parseChannelPreviewDeepLink,
  parsePreviewDeepLink,
  previewLinkFromInstallReferrer,
  resolvePreviewLinkOrigin,
} from '../src/services/previewLinks.ts'

describe('channel preview deep links', () => {
  it.concurrent('generates payload-backed capgo channel preview links', () => {
    const previewUrl = buildChannelPreviewDeepLink({
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      payloadUrl: 'https://c42-com_u2eexample.preview.capgo.app/.capgo/preview.json',
    })

    expect(previewUrl).toBe('capgo://preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42&url=https%3A%2F%2Fc42-com_u2eexample.preview.capgo.app%2F.capgo%2Fpreview.json')
    expect(parseChannelPreviewDeepLink(previewUrl)).toEqual({
      type: 'channel',
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      payloadUrl: 'https://c42-com_u2eexample.preview.capgo.app/.capgo/preview.json',
    })
  })

  it.concurrent('keeps legacy channel links usable as updater payload fallback', () => {
    const previewUrl = buildChannelPreviewDeepLink({
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      origin: 'https://console.capgo.app',
    })

    const previewLink = parseChannelPreviewDeepLink(previewUrl)
    if (!previewLink)
      throw new Error('Expected generated preview link to parse')

    expect(previewLink).toEqual({
      type: 'channel',
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      payloadUrl: undefined,
    })
    expect(buildChannelPreviewLatestOptions(previewLink)).toEqual({
      appId: 'com.example.other-user-app',
      channel: 'preview',
      preview: true,
    })
  })

  it.concurrent('generates web channel preview links for app-link QR fallback', () => {
    const previewUrl = buildChannelPreviewDeepLink({
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      origin: 'https://console.capgo.app',
    })

    expect(previewUrl).toBe('https://console.capgo.app/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42')
    expect(parseChannelPreviewDeepLink(previewUrl)).toEqual({
      type: 'channel',
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      payloadUrl: undefined,
    })
  })

  it.concurrent('only parses web preview routes from trusted Capgo or local hosts', () => {
    expect(parseChannelPreviewDeepLink('https://console.capgo.app/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42')).toEqual({
      type: 'channel',
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      payloadUrl: undefined,
    })
    expect(parseChannelPreviewDeepLink('http://localhost:5173/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42')).toEqual({
      type: 'channel',
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      payloadUrl: undefined,
    })
    expect(parseChannelPreviewDeepLink('https://evil.example/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42')).toBeNull()
    expect(parseChannelPreviewDeepLink('http://console.capgo.app/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42')).toBeNull()
  })

  it.concurrent('generates compact channel preview deep links for QR codes', () => {
    const previewUrl = buildChannelPreviewDeepLink({
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
    })

    expect(previewUrl).toBe('capgo://preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42')
    expect(parseChannelPreviewDeepLink(previewUrl)).toEqual({
      type: 'channel',
      appId: 'com.example.other-user-app',
      channelId: 42,
      channelName: 'preview',
      payloadUrl: undefined,
    })
  })

  it.concurrent('parses scanned native preview links robustly', () => {
    expect(parseChannelPreviewDeepLink(' capgo://preview/channel?appId=app.capgo.capacitor.navigation&channel=production&channelId=36706 ')).toEqual({
      type: 'channel',
      appId: 'app.capgo.capacitor.navigation',
      channelId: 36706,
      channelName: 'production',
      payloadUrl: undefined,
    })
    expect(parseChannelPreviewDeepLink('capgo:/preview/channel?appId=app.capgo.capacitor.navigation&channel=production&channelId=36706')).toEqual({
      type: 'channel',
      appId: 'app.capgo.capacitor.navigation',
      channelId: 36706,
      channelName: 'production',
      payloadUrl: undefined,
    })
  })

  it.concurrent('generates bundle preview deep links with a payload URL', () => {
    const previewUrl = buildBundlePreviewDeepLink({
      appId: 'com.example.other-user-app',
      payloadUrl: 'https://42-com_u2eexample.preview.capgo.app/.capgo/preview.json',
      versionId: 42,
    })

    expect(parsePreviewDeepLink(previewUrl)).toEqual({
      type: 'bundle',
      appId: 'com.example.other-user-app',
      payloadUrl: 'https://42-com_u2eexample.preview.capgo.app/.capgo/preview.json',
      versionId: 42,
    })
  })

  it.concurrent('generates compact bundle preview deep links for QR codes', () => {
    const previewUrl = buildBundlePreviewDeepLink({
      appId: 'com.example.other-user-app',
      versionId: 42,
    })

    expect(previewUrl).toBe('capgo://preview/bundle?appId=com.example.other-user-app&versionId=42')
    expect(parsePreviewDeepLink(previewUrl)).toEqual({
      type: 'bundle',
      appId: 'com.example.other-user-app',
      payloadUrl: undefined,
      versionId: 42,
    })
  })

  it.concurrent('ignores nativeConfirmedPreview in the URL when stripping query params', () => {
    const previewUrl = 'capgo://preview/bundle?appId=com.example.other-user-app&versionId=42&nativeConfirmedPreview=1'

    expect(rawUrlClaimsNativeConfirmedPreview(previewUrl)).toBe(true)
    expect(rawUrlClaimsNativeConfirmedPreview('capgo://preview/bundle?appId=com.example.other-user-app&versionId=42')).toBe(false)
    expect(stripNativeConfirmedPreviewParam(previewUrl)).toBe('capgo://preview/bundle?appId=com.example.other-user-app&versionId=42')
    expect(parsePreviewDeepLink(previewUrl)).toEqual({
      type: 'bundle',
      appId: 'com.example.other-user-app',
      payloadUrl: undefined,
      versionId: 42,
    })
  })

  it.concurrent('generates web bundle preview links for app-link QR fallback', () => {
    const previewUrl = buildBundlePreviewDeepLink({
      appId: 'com.example.other-user-app',
      origin: 'https://console.capgo.app',
      versionId: 42,
    })

    expect(previewUrl).toBe('https://console.capgo.app/preview/bundle?appId=com.example.other-user-app&versionId=42')
    expect(parsePreviewDeepLink(previewUrl)).toEqual({
      type: 'bundle',
      appId: 'com.example.other-user-app',
      payloadUrl: undefined,
      versionId: 42,
    })
  })

  it.concurrent('extracts trusted preview links from Android install referrers', () => {
    const previewUrl = 'https://console.capgo.app/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42'
    const referrer = new URLSearchParams({
      capgo_preview: previewUrl,
      utm_source: 'qr-preview',
    }).toString()

    expect(previewLinkFromInstallReferrer(referrer)).toBe(previewUrl)
    expect(previewLinkFromInstallReferrer(encodeURIComponent(referrer))).toBe(previewUrl)
  })

  it.concurrent('strips preview payload URLs from Android install referrers', () => {
    expect(buildDeferredPreviewInstallReferrerUrl('https://console.capgo.app/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42&url=https%3A%2F%2Fpayload.example%2Fpreview.json')).toBe('https://console.capgo.app/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42')
    expect(buildDeferredPreviewInstallReferrerUrl('https://console.capgo.app/preview/bundle?appId=com.example.other-user-app&versionId=42&url=https%3A%2F%2Fpayload.example%2Fpreview.json')).toBe('https://console.capgo.app/preview/bundle?appId=com.example.other-user-app&versionId=42')
    expect(buildDeferredPreviewInstallReferrerUrl('https://console.capgo.app/preview/bundle?url=https%3A%2F%2Fpayload.example%2Fpreview.json')).toBeUndefined()
  })

  it.concurrent('rejects untrusted install referrer preview links', () => {
    const referrer = new URLSearchParams({
      capgo_preview: 'https://evil.example/preview/channel?appId=com.example.other-user-app&channel=preview&channelId=42',
    }).toString()

    expect(previewLinkFromInstallReferrer(referrer)).toBeUndefined()
  })

  it.concurrent('rejects malformed bundle preview identifiers', () => {
    expect(parsePreviewDeepLink('capgo://preview/bundle?appId=com.example.other-user-app&versionId=1.5')).toBeNull()
    expect(parsePreviewDeepLink('capgo://preview/bundle?appId=com.example.other-user-app&versionId=-1')).toBeNull()
    expect(parsePreviewDeepLink(`capgo://preview/bundle?appId=com.example.other-user-app&versionId=${Number.MAX_SAFE_INTEGER + 1}`)).toBeNull()
  })

  it.concurrent('never emits capacitor or untrusted origins from preview link builders', () => {
    expect(buildBundlePreviewDeepLink({
      appId: 'com.example.app',
      origin: 'capacitor://localhost',
      versionId: 12345,
    })).toBe('capgo://preview/bundle?appId=com.example.app&versionId=12345')

    expect(buildChannelPreviewDeepLink({
      appId: 'com.example.app',
      channelId: 7,
      channelName: 'beta',
      origin: 'capacitor://localhost',
    })).toBe('capgo://preview/channel?appId=com.example.app&channel=beta&channelId=7')

    expect(buildBundlePreviewDeepLink({
      appId: 'com.example.app',
      origin: 'https://evil.example',
      versionId: 12345,
    })).toBe('capgo://preview/bundle?appId=com.example.app&versionId=12345')
  })

  it.concurrent('resolves canonical preview origins for Capacitor native and web environments', () => {
    expect(resolvePreviewLinkOrigin({
      configuredAppUrl: 'https://console.capgo.app',
      isNativePlatform: true,
      locationOrigin: 'capacitor://localhost',
    })).toBe('https://console.capgo.app')

    expect(resolvePreviewLinkOrigin({
      configuredAppUrl: 'https://console.capgo.app',
      isNativePlatform: true,
      locationOrigin: 'https://localhost',
    })).toBe('https://console.capgo.app')

    expect(resolvePreviewLinkOrigin({
      configuredAppUrl: 'https://console.preprod.capgo.app',
      isNativePlatform: true,
      locationOrigin: 'http://localhost',
    })).toBe('https://console.preprod.capgo.app')

    expect(resolvePreviewLinkOrigin({
      configuredAppUrl: 'http://localhost:3332',
      isNativePlatform: true,
      locationOrigin: 'capacitor://localhost',
    })).toBe('https://console.capgo.app')

    expect(resolvePreviewLinkOrigin({
      isNativePlatform: true,
      locationOrigin: 'capacitor://localhost',
    })).toBe('https://console.capgo.app')

    expect(resolvePreviewLinkOrigin({
      configuredAppUrl: 'https://console.selfhost.example',
      isNativePlatform: true,
      locationOrigin: 'capacitor://localhost',
    })).toBeUndefined()

    expect(resolvePreviewLinkOrigin({
      configuredAppUrl: 'https://console.capgo.app',
      isNativePlatform: false,
      locationOrigin: 'https://console.capgo.app',
    })).toBe('https://console.capgo.app')

    expect(resolvePreviewLinkOrigin({
      isNativePlatform: false,
      locationOrigin: 'http://localhost:5173',
    })).toBe('http://localhost:5173')

    expect(resolvePreviewLinkOrigin({
      configuredAppUrl: 'https://console.selfhost.example',
      isNativePlatform: false,
      locationOrigin: 'https://console.selfhost.example',
    })).toBeUndefined()
  })

  it.concurrent('canonicalizes Capacitor local preview links to public console URLs', () => {
    expect(canonicalizePreviewLink(
      'capacitor://localhost/preview/bundle?appId=com.example.app&versionId=12345',
      {
        configuredAppUrl: 'https://console.capgo.app',
        isNativePlatform: true,
        locationOrigin: 'capacitor://localhost',
      },
    )).toBe('https://console.capgo.app/preview/bundle?appId=com.example.app&versionId=12345')

    expect(canonicalizePreviewLink(
      'https://localhost/preview/channel?appId=com.example.app&channel=beta&channelId=7&nativeConfirmedPreview=1',
      {
        configuredAppUrl: 'https://console.capgo.app',
        isNativePlatform: true,
        locationOrigin: 'https://localhost',
      },
    )).toBe('https://console.capgo.app/preview/channel?appId=com.example.app&channel=beta&channelId=7')

    expect(canonicalizePreviewLink(
      'https://evil.example/preview/bundle?appId=com.example.app&versionId=12345',
      { isNativePlatform: true },
    )).toBe('https://evil.example/preview/bundle?appId=com.example.app&versionId=12345')
  })

  it.concurrent('parses Capacitor localhost bundle and channel preview links gracefully', () => {
    expect(parsePreviewDeepLink('capacitor://localhost/preview/bundle?appId=com.example.app&versionId=12345')).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 12345,
    })

    expect(parsePreviewDeepLink('capacitor://localhost/preview/channel?appId=com.example.app&channel=beta&channelId=7')).toEqual({
      type: 'channel',
      appId: 'com.example.app',
      channelId: 7,
      channelName: 'beta',
      payloadUrl: undefined,
    })

    expect(parsePreviewDeepLink('https://localhost/preview/bundle?appId=com.example.app&versionId=12345')).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 12345,
    })

    expect(parsePreviewDeepLink('http://localhost/preview/channel?appId=com.example.app&channel=beta&channelId=7')).toEqual({
      type: 'channel',
      appId: 'com.example.app',
      channelId: 7,
      channelName: 'beta',
      payloadUrl: undefined,
    })

    expect(parsePreviewDeepLink('capacitor://evil.example/preview/bundle?appId=com.example.app&versionId=12345')).toBeNull()
    expect(parsePreviewDeepLink('capacitor://localhost/app/com.example.app/bundle/12345')).toBeNull()
  })
})

// Keep in sync with Android MainActivity and iOS SceneDelegate preview path handling.
const PREVIEW_PATH_NORMALIZATION_FIXTURES: Array<{ input: string, output: string | null }> = [
  { input: '/preview/bundle', output: '/preview/bundle' },
  { input: '/preview//bundle', output: '/preview/bundle' },
  { input: '/preview/x/../bundle', output: '/preview/bundle' },
  { input: '/preview/./channel', output: '/preview/channel' },
  { input: '/preview/%2e%2e/bundle', output: '/bundle' },
  { input: '/preview/%2Fchannel', output: '/preview/channel' },
  { input: '/preview/%2fchannel', output: '/preview/channel' },
  { input: '/../../preview/bundle', output: null },
]

describe('preview path normalization', () => {
  it.concurrent.each(PREVIEW_PATH_NORMALIZATION_FIXTURES)('normalizes $input', ({ input, output }) => {
    expect(normalizePreviewPath(input)).toBe(output)
  })

  it.concurrent('flags sensitive raw preview path encodings', () => {
    expect(previewRawPathHasSensitiveEncoding('/preview/%2Fchannel')).toBe(true)
    expect(previewRawPathHasSensitiveEncoding('/preview/x/../bundle')).toBe(true)
    expect(previewRawPathHasSensitiveEncoding('/preview\\bundle')).toBe(true)
    expect(previewRawPathHasSensitiveEncoding('/preview/bundle')).toBe(false)
  })

  it.concurrent('parses capgo links with encoded path separators like native', () => {
    expect(parsePreviewDeepLink('capgo://preview/%2Fchannel?appId=com.example.app&channel=beta')).toEqual({
      type: 'channel',
      appId: 'com.example.app',
      channelName: 'beta',
      payloadUrl: undefined,
    })
  })

  it.concurrent('parses capgo traversal links without trusting URL dot-segment normalization', () => {
    const traversalLink = 'capgo://preview/x/../bundle?appId=com.example.app&versionId=3'
    expect(parsePreviewDeepLink(traversalLink)).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 3,
    })
    expect(parsePreviewDeepLink('capgo://preview/x/../bundle?appId=com.example.app&versionId=3&nativeConfirmedPreview=1')).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 3,
    })
  })

  it.concurrent('reads encoded traversal segments from the raw https pathname', () => {
    const traversalPreview = 'https://console.capgo.app/preview%2Fx/../bundle?appId=com.example.app&versionId=3'
    expect(previewLinkRawPathHasSensitiveEncoding(traversalPreview)).toBe(true)
    expect(parsePreviewDeepLink(traversalPreview)).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 3,
    })
  })

  it.concurrent('ignores encoded native confirmation parameter names', () => {
    const encodedParam = 'capgo://preview/bundle?appId=com.example.app&versionId=1&native%43onfirmedPreview=1'
    expect(rawUrlClaimsNativeConfirmedPreview(encodedParam)).toBe(false)
    expect(stripNativeConfirmedPreviewParam(encodedParam)).toBe(encodedParam)
  })

  it.concurrent('parses single-slash capgo preview links', () => {
    const link = 'capgo:/preview/bundle?appId=com.example.app&versionId=5&nativeConfirmedPreview=1'
    expect(parsePreviewDeepLink(link)).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 5,
    })
    expect(stripNativeConfirmedPreviewParam(link)).toBe('capgo:/preview/bundle?appId=com.example.app&versionId=5')
  })

  it.concurrent('ignores userinfo embedded in a forged capgo authority host', () => {
    expect(parsePreviewDeepLink('capgo://user@preview/channel?appId=com.example.app&channel=beta&channelId=7')).toEqual({
      type: 'channel',
      appId: 'com.example.app',
      channelId: 7,
      channelName: 'beta',
      payloadUrl: undefined,
    })
  })
})

describe('scanned preview value normalization', () => {
  const deepLink = 'capgo://preview/channel?appId=com.example.app&channel=pr-12&channelId=7'

  it.concurrent.each([
    deepLink,
    `  ${deepLink}\n`,
    `"${deepLink}"`,
    `<${deepLink}>`,
    `Open on your phone: ${deepLink}.`,
    `[preview](${deepLink})`,
    `​${deepLink}﻿`,
  ])('extracts the preview link from %j', (scanned) => {
    const value = normalizeScannedPreviewValue(scanned)
    expect(value).toBe(deepLink)
    expect(parsePreviewDeepLink(value)).toMatchObject({ type: 'channel', channelName: 'pr-12', channelId: 7 })
  })

  it.concurrent('keeps https preview hosts intact', () => {
    expect(normalizeScannedPreviewValue(' https://c7-com_u2eexample.preview.capgo.app/ ')).toBe('https://c7-com_u2eexample.preview.capgo.app/')
  })

  it.concurrent('returns non-url text trimmed', () => {
    expect(normalizeScannedPreviewValue('  hello  ')).toBe('hello')
  })
})

describe('scanned preview value edge cases', () => {
  it.concurrent('keeps a clean payload verbatim, including a channel name ending in a dot', () => {
    const link = 'capgo://preview/channel?appId=com.example.app&channel=v1.&channelId=3'
    expect(normalizeScannedPreviewValue(link)).toBe(link)
    expect(normalizeScannedPreviewValue(`  ${link}\n`)).toBe(link)
  })

  it.concurrent('prefers a later capgo link over an earlier https URL', () => {
    const link = 'capgo://preview/channel?appId=io.demo&channel=main'
    expect(normalizeScannedPreviewValue(`See https://capgo.app for help, then: ${link}`)).toBe(link)
  })

  it.concurrent('keeps balanced parentheses inside the URL', () => {
    const link = 'capgo://preview/bundle?appId=x&versionId=7&url=https://example.com/foo(bar)'
    expect(normalizeScannedPreviewValue(link)).toBe(link)
    expect(normalizeScannedPreviewValue(`(open ${link})`)).toBe(link)
  })

  it.concurrent('normalizes clean and wrapped capacitor preview links without matching nested payload URLs', () => {
    const bundleLink = 'capacitor://localhost/preview/bundle?appId=com.example.app&versionId=12345'
    expect(normalizeScannedPreviewValue(bundleLink)).toBe(bundleLink)
    expect(normalizeScannedPreviewValue(`"${bundleLink}"`)).toBe(bundleLink)
    expect(normalizeScannedPreviewValue(`Open: ${bundleLink}.`)).toBe(bundleLink)

    const withPayload = 'capacitor://localhost/preview/bundle?appId=com.example.app&versionId=12345&url=https://12345-com_u2eexample.preview.capgo.app/.capgo/preview.json'
    expect(normalizeScannedPreviewValue(withPayload)).toBe(withPayload)
    expect(parsePreviewDeepLink(normalizeScannedPreviewValue(withPayload))).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: 'https://12345-com_u2eexample.preview.capgo.app/.capgo/preview.json',
      versionId: 12345,
    })
  })

  it.concurrent('preserves complete HTTP URLs containing embedded capacitor:// query parameters', () => {
    const httpWithReturnTo = 'https://downloads.example/bundle.zip?returnTo=capacitor://localhost/done'
    expect(normalizeScannedPreviewValue(httpWithReturnTo)).toBe(httpWithReturnTo)
    expect(normalizeScannedPreviewValue(`Download: ${httpWithReturnTo}`)).toBe(httpWithReturnTo)
    expect(normalizeScannedPreviewValue(`"${httpWithReturnTo}"`)).toBe(httpWithReturnTo)
  })

  it.concurrent('preserves scheme-less bare-host URLs containing embedded https:// query parameters', () => {
    const bareHostUrl = 'downloads.example/bundle.zip?source=https://app.example/'
    expect(normalizeScannedPreviewValue(bareHostUrl)).toBe(bareHostUrl)
    expect(normalizeScannedPreviewValue(`  ${bareHostUrl}  `)).toBe(bareHostUrl)
  })

  it.concurrent('preserves internal spaces inside standalone manual HTTP URLs while stripping trailing prose from preview links', () => {
    const httpWithSpace = 'https://downloads.example/my bundle.zip'
    expect(normalizeScannedPreviewValue(httpWithSpace)).toBe(httpWithSpace)
    expect(normalizeScannedPreviewValue(`  ${httpWithSpace}  `)).toBe(httpWithSpace)

    const bareHostWithSpace = 'downloads.example/my bundle.zip'
    expect(normalizeScannedPreviewValue(bareHostWithSpace)).toBe(bareHostWithSpace)

    const previewWithTrailingProse = 'https://console.capgo.app/preview/bundle?appId=com.example.app&versionId=123 please open'
    expect(normalizeScannedPreviewValue(previewWithTrailingProse)).toBe('https://console.capgo.app/preview/bundle?appId=com.example.app&versionId=123')
    expect(parsePreviewDeepLink(normalizeScannedPreviewValue(previewWithTrailingProse))).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 123,
    })
  })

  it.concurrent('preserves non-production preview base domain and maps console.development to dev.capgo.app', () => {
    expect(parsePreviewDeepLink('https://console.preprod.capgo.app/preview/bundle?appId=com.example.app&versionId=42')).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      previewBaseDomain: 'preprod.capgo.app',
      versionId: 42,
    })
    expect(parsePreviewDeepLink('https://console.development.capgo.app/preview/bundle?appId=com.example.app&versionId=42')).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      previewBaseDomain: 'dev.capgo.app',
      versionId: 42,
    })
    expect(parsePreviewDeepLink('https://console.dev.capgo.app/preview/channel?appId=com.example.app&channel=beta&channelId=7')).toEqual({
      type: 'channel',
      appId: 'com.example.app',
      channelId: 7,
      channelName: 'beta',
      payloadUrl: undefined,
      previewBaseDomain: 'dev.capgo.app',
    })
    expect(parsePreviewDeepLink('https://console.capgo.app/preview/bundle?appId=com.example.app&versionId=42')).toEqual({
      type: 'bundle',
      appId: 'com.example.app',
      payloadUrl: undefined,
      versionId: 42,
    })
  })
})
