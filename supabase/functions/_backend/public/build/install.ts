import type { Context } from 'hono'
import { quickError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { getPublicApiUrl } from '../../utils/publicApiUrl.ts'
import { createSignedLinkToken, signedLinkSecret, verifySignedLinkToken } from '../../utils/signed_link.ts'
import { getEnv } from '../../utils/utils.ts'
import { loadStoredBuildCredentials, requireAppPermission, withAdminPg } from './credentials.ts'
import { pickSavedOutput, type SavedBuildOutput } from './outputs.ts'
import { escapeXml, formatPhoneTimestamp, formatTimeRemaining, phonePageResponse, resolveAppIconUrl, servePhoneAppIcon, type PhonePageDetail } from './phone_page.ts'

/**
 * Install page for a finished native build, opened on the phone from a link the assistant
 * gives (no Capgo login, no computer, no TestFlight):
 *
 * POST /build/install/link              -> signed install link for a build with a saved app (app.build_native)
 * GET  /build/install/:token            -> page with the Install (iOS) or Download (Android) button
 * GET  /build/install/:token/manifest.plist -> iOS over-the-air manifest (itms-services)
 * GET  /build/install/:token/file       -> redirect to a fresh download of the saved IPA/APK
 *
 * The link lives as long as the saved artifact (the build's output retention). iOS installs
 * only Ad Hoc builds on iPhones in the build's provisioning profile; Android installs any APK.
 */

interface InstallClaims extends Record<string, unknown> {
  app_id: string
  job_id: string
  platform: 'ios' | 'android'
  bundle_id: string
  title: string
  owner_org?: string
}

interface InstallPageMeta {
  name: string | null
  iconUrl: string | null
  ownerOrg: string | null
  buildOwnerOrg: string | null
  buildMode: string | null
  iosDistribution: string | null
  builtAt: string | null
}

const JOB_ID_RE = /^[\w.:-]{1,80}$/

function installBase(c: Context, token: string): string {
  return `${getPublicApiUrl(c)}/build/install/${token}`
}

interface BuilderJobLookup {
  status?: string
  output?: SavedBuildOutput
}

const FINISHED_BUILD_STATUSES = new Set(['succeeded', 'released', 'completed'])

async function fetchBuilderJobOutput(c: Context, jobId: string, platform: string): Promise<BuilderJobLookup | undefined | null> {
  try {
    const response = await fetch(`${getEnv(c, 'BUILDER_URL')}/jobs/${encodeURIComponent(jobId)}`, {
      headers: { 'x-api-key': getEnv(c, 'BUILDER_API_KEY') },
      signal: AbortSignal.timeout(15_000),
    })
    if (response.status === 404) {
      await response.body?.cancel()
      return undefined
    }
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const body = await response.json() as {
      job?: { status?: string }
      outputs?: Array<{ kind?: string, downloadUrl?: string, expiresAt?: number }>
    } | undefined
    return {
      status: typeof body?.job?.status === 'string' ? body.job.status : undefined,
      output: pickSavedOutput(body?.outputs, platform),
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Install link: builder lookup failed', job_id: jobId, error: error instanceof Error ? error.message : String(error) })
    return null
  }
}

async function fetchSavedOutput(c: Context, jobId: string, platform: string): Promise<SavedBuildOutput | undefined | null> {
  const lookup = await fetchBuilderJobOutput(c, jobId, platform)
  if (lookup === null)
    return null
  return lookup?.output
}

/** Main bundle id of the iOS app: the stored profile for the app id, else the shortest stored one (extensions have longer suffixes). */
async function iosBundleId(c: Context, appId: string): Promise<string> {
  try {
    const stored = await loadStoredBuildCredentials(c, appId, 'ios')
    const keys = Object.keys(JSON.parse(stored?.CAPGO_IOS_PROVISIONING_MAP ?? '{}'))
    if (keys.includes(appId))
      return appId
    return keys.sort((a, b) => a.length - b.length || a.localeCompare(b))[0] ?? appId
  }
  catch {
    return appId
  }
}

function requireInstallableOutput(
  output: SavedBuildOutput | undefined,
  platform: 'ios' | 'android',
  appId: string,
  jobId: string,
): SavedBuildOutput {
  if (!output) {
    const message = platform === 'ios'
      ? 'This build kept no installable app, or its file expired. Build again with build_options {"iosDistribution":"ad_hoc","outputUploadEnabled":true} (iPhones must be registered first: capgo_get_ios_device_registration_link).'
      : 'This build kept no installable app, or its file expired. Build again with build_options {"outputUploadEnabled":true} (no keystore yet? capgo_setup_android_signing creates one).'
    quickError(404, 'no_saved_app', message, { app_id: appId, job_id: jobId }, undefined, { alert: false })
  }
  if (platform === 'android' && output.kind !== 'android_apk')
    quickError(409, 'not_installable', 'This Android build saved only an App Bundle (.aab), which phones cannot install. Build again with build_options {"outputUploadEnabled":true}: Capgo builds keep the APK next to the AAB.', { app_id: appId, job_id: jobId }, undefined, { alert: false })
  return output
}

export async function createInstallLink(c: Context, body: { app_id?: unknown, job_id?: unknown }): Promise<Response> {
  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  const jobId = typeof body.job_id === 'string' ? body.job_id.trim() : ''
  if (!appId || !jobId || !JOB_ID_RE.test(jobId))
    quickError(400, 'missing_parameter', 'app_id and job_id are required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.build_native', appId)
  const build = await withAdminPg(c, async pg => (await pg.query<{ platform: string, status: string, name: string | null, owner_org?: string | null, build_config?: unknown }>(
    `SELECT br.platform, br.status, a.name, a.owner_org, br.build_config
     FROM public.build_requests AS br
     JOIN public.apps AS a ON a.app_id = br.app_id
     WHERE br.app_id = $1 AND br.builder_job_id = $2
     ORDER BY br.created_at DESC LIMIT 1`,
    [appId, jobId],
  )).rows[0])
  if (!build)
    quickError(404, 'build_not_found', 'No build with this job_id for this app.', { app_id: appId, job_id: jobId }, undefined, { alert: false })
  const platform = build.platform === 'ios' ? 'ios' : 'android'
  if (platform === 'ios' && readIosDistribution(build.build_config) === 'unsigned')
    quickError(409, 'unsigned_ios_build', `This iOS build is unsigned and cannot be installed from a phone link directly. Download, re-sign locally with a free or paid Apple ID, and install over USB/Wi-Fi with: npx @capgo/cli build ios install --job ${jobId}`, { app_id: appId, job_id: jobId }, undefined, { alert: false })
  // Check live builder state as well as DB status: hosted MCP status polling is read-only, so
  // build_requests.status may still say "running" right after the build succeeded.
  const lookup = await fetchBuilderJobOutput(c, jobId, platform)
  if (lookup === null)
    quickError(503, 'builder_unavailable', 'The build service did not answer; try again in a moment.', { app_id: appId, job_id: jobId })
  const liveStatus = lookup?.status ?? build.status
  if (!FINISHED_BUILD_STATUSES.has(build.status) && !FINISHED_BUILD_STATUSES.has(liveStatus))
    quickError(409, 'build_not_finished', `This build is ${liveStatus}; an install link exists once it succeeded. Check it with capgo_get_build_status.`, { app_id: appId, job_id: jobId, status: liveStatus }, undefined, { alert: false })
  const output = requireInstallableOutput(lookup?.output, platform, appId, jobId)
  const exp = Math.floor(new Date(output.expires_at).getTime() / 1000)
  const claims: InstallClaims = {
    app_id: appId,
    job_id: jobId,
    platform,
    bundle_id: platform === 'ios' ? await iosBundleId(c, appId) : appId,
    title: (build.name?.trim() || appId).slice(0, 100),
  }
  if (build.owner_org)
    claims.owner_org = build.owner_org
  const token = await createSignedLinkToken<InstallClaims>(signedLinkSecret(c), 'build_install', claims, exp)
  cloudlog({ requestId: c.get('requestId'), message: 'Build install link created', app_id: appId, job_id: jobId, platform })
  const url = installBase(c, token)
  const instructions = platform === 'ios'
    ? 'Open the link on a registered iPhone in Safari and tap Install. On iOS 16+, enable Settings > Privacy & Security > Developer Mode the first time.'
    : 'Open the link on the Android phone and tap Download, then open the APK and allow installs from this browser when asked.'
  return c.json({
    app_id: appId,
    job_id: jobId,
    platform,
    url,
    expires_at: output.expires_at,
    instructions,
  })
}

async function verifyInstallToken(c: Context, token: string) {
  return verifySignedLinkToken<InstallClaims>(signedLinkSecret(c), 'build_install', token)
}

function unavailablePage(reason: 'invalid' | 'expired' | 'gone'): Response {
  return phonePageResponse({
    title: 'Install link',
    badge: reason === 'invalid' ? 'Invalid Link' : 'Unavailable',
    heading: reason === 'invalid' ? 'This install link is not valid' : 'This build is no longer available',
    intro: 'Ask your assistant for a new build and install link.',
    tone: 'error',
    footer: 'Delivered via Capgo',
  }, reason === 'invalid' ? 404 : 410)
}

function readIosDistribution(buildConfig: unknown): string | null {
  if (!buildConfig || typeof buildConfig !== 'object' || Array.isArray(buildConfig))
    return null
  const dist = (buildConfig as Record<string, unknown>).iosDistribution
  return typeof dist === 'string' && dist.trim() ? dist.trim() : null
}

async function loadInstallPageMeta(c: Context, appId: string, jobId: string): Promise<InstallPageMeta | null> {
  try {
    const row = await withAdminPg(c, async pg => (await pg.query<{
      name: string | null
      icon_url: string | null
      owner_org: string | null
      build_owner_org: string | null
      build_mode: string | null
      build_config: unknown
      created_at: string | null
      completed_at: string | null
    }>(
      `SELECT a.name, a.icon_url, a.owner_org, br.owner_org AS build_owner_org, br.build_mode, br.build_config, br.created_at, br.completed_at
       FROM public.apps AS a
       LEFT JOIN public.build_requests AS br
         ON br.app_id = a.app_id AND br.builder_job_id = $2
       WHERE a.app_id = $1
       ORDER BY br.created_at DESC NULLS LAST
       LIMIT 1`,
      [appId, jobId],
    )).rows[0])
    if (!row)
      return null
    return {
      name: row.name?.trim() || null,
      iconUrl: row.icon_url?.trim() || null,
      ownerOrg: row.owner_org ?? null,
      buildOwnerOrg: row.build_owner_org ?? null,
      buildMode: row.build_mode?.trim() || null,
      iosDistribution: readIosDistribution(row.build_config),
      builtAt: row.completed_at ?? row.created_at ?? null,
    }
  }
  catch {
    return null
  }
}

async function loadBuildOwnerOrg(c: Context, appId: string, jobId: string): Promise<string | null> {
  try {
    const row = await withAdminPg(c, async pg => (await pg.query<{ owner_org: string | null }>(
      `SELECT owner_org
       FROM public.build_requests
       WHERE app_id = $1 AND builder_job_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [appId, jobId],
    )).rows[0])
    return row?.owner_org ?? null
  }
  catch {
    return null
  }
}

function formatBuildMode(mode: string | null | undefined): string | null {
  if (!mode)
    return null
  const lower = mode.toLowerCase()
  if (lower === 'release')
    return 'Release'
  if (lower === 'debug')
    return 'Debug'
  return null
}

export function formatIosDistribution(dist: string | null | undefined): string | null {
  switch (dist?.toLowerCase()) {
    case 'development':
      return 'Development'
    case 'enterprise':
      return 'Enterprise'
    case 'app_store':
      return 'App Store'
    case 'ad_hoc':
      return 'Ad Hoc'
    case 'unsigned':
      return 'Unsigned'
    default:
      return null
  }
}

export function buildInstallManifest(input: { ipaUrl: string, bundleId: string, title: string, version?: string, iconUrl?: string | null }): string {
  const iconAssets = input.iconUrl
    ? `
        <dict>
          <key>kind</key>
          <string>display-image</string>
          <key>url</key>
          <string>${escapeXml(input.iconUrl)}</string>
        </dict>
        <dict>
          <key>kind</key>
          <string>full-size-image</string>
          <key>url</key>
          <string>${escapeXml(input.iconUrl)}</string>
        </dict>`
    : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>${escapeXml(input.ipaUrl)}</string>
        </dict>${iconAssets}
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>${escapeXml(input.bundleId)}</string>
        <key>bundle-version</key>
        <string>${escapeXml(input.version ?? '1.0')}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>${escapeXml(input.title)}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
`
}

function formatCompactTimestamp(input: Date | string | number): string | null {
  const full = formatPhoneTimestamp(input)
  if (!full)
    return null
  return full.replace(/,\s*\d{4}\s*·/, ',')
}

function formatInstallExpiry(expSeconds: number): string {
  const expiresAt = formatPhoneTimestamp(expSeconds * 1000)
  if (!expiresAt)
    return new Date(expSeconds * 1000).toUTCString()
  const remaining = formatTimeRemaining(expSeconds)
  if (!remaining)
    return expiresAt
  if (expSeconds - Date.now() / 1000 >= 48 * 3600) {
    const shortDate = (expiresAt.split(' · ')[0] ?? expiresAt).replace(/,\s*\d{4}$/, '')
    return `${shortDate} (${remaining})`
  }
  return `${expiresAt.replace(/,\s*\d{4}\s*·/, ',')} (${remaining})`
}

function buildInstallDetails(input: {
  platform: 'ios' | 'android'
  distribution: string | null
  modeLabel: string | null
  builtLabel: string | null
  expiresValue: string
  jobId: string
}): PhonePageDetail[] {
  const details: PhonePageDetail[] = [
    { label: 'Platform', value: input.platform === 'ios' ? 'iOS (.ipa)' : 'Android (.apk)' },
  ]
  if (input.distribution)
    details.push({ label: 'Distribution', value: input.distribution })
  if (input.modeLabel)
    details.push({ label: 'Build Mode', value: input.modeLabel })
  if (input.builtLabel)
    details.push({ label: 'Built', value: input.builtLabel })
  details.push(
    { label: 'Expires', value: input.expiresValue },
    { label: 'Build ID', value: input.jobId, mono: true, full: true },
  )
  return details
}

function installPrimaryBadge(isIos: boolean, distribution: string | null): string {
  if (!isIos)
    return 'Android · APK'
  return distribution ? `iOS · ${distribution}` : 'iOS · IPA'
}

function resolveVerifiedInstallIcon(
  c: Context,
  meta: InstallPageMeta | null,
  expectedOwnerOrg: string | null,
  appId: string,
  iconEndpointUrl: string,
): string | null {
  if (!expectedOwnerOrg || !meta?.ownerOrg || meta.ownerOrg !== expectedOwnerOrg)
    return null
  return resolveAppIconUrl(c, meta.iconUrl, { orgId: meta.ownerOrg, appId }, iconEndpointUrl)
}

export async function installPage(c: Context, token: string): Promise<Response> {
  const verified = await verifyInstallToken(c, token)
  if (!verified.ok)
    return unavailablePage(verified.reason)
  const { claims } = verified
  const meta = await loadInstallPageMeta(c, claims.app_id, claims.job_id)
  const expectedOwnerOrg = claims.owner_org ?? meta?.buildOwnerOrg ?? null
  if (expectedOwnerOrg && meta?.ownerOrg && meta.ownerOrg !== expectedOwnerOrg)
    return unavailablePage('gone')

  const base = installBase(c, token)
  const displayName = meta?.name || claims.title || claims.app_id
  const iconUrl = resolveVerifiedInstallIcon(c, meta, expectedOwnerOrg, claims.app_id, `${base}/icon`)
  const modeLabel = formatBuildMode(meta?.buildMode)
  const builtLabel = meta?.builtAt ? formatCompactTimestamp(meta.builtAt) : null
  const expiresValue = formatInstallExpiry(claims.exp)
  const isIos = claims.platform === 'ios'
  const distribution = isIos ? formatIosDistribution(meta?.iosDistribution) : null
  const badges = [installPrimaryBadge(isIos, distribution)]
  if (modeLabel)
    badges.push(modeLabel)
  const details = buildInstallDetails({
    platform: claims.platform,
    distribution,
    modeLabel,
    builtLabel,
    expiresValue,
    jobId: claims.job_id,
  })
  const app = { name: displayName, subtitle: claims.bundle_id, iconUrl, badges }

  if (isIos) {
    const manifestUrl = `${base}/manifest.plist`
    return phonePageResponse({
      title: `Install ${displayName}`,
      badge: 'Direct Install',
      app,
      heading: 'Ready to install',
      intro: 'Tap Install, then confirm in the iOS prompt. The app appears on your Home Screen.',
      details,
      actions: [{ label: 'Install on this iPhone', href: `itms-services://?action=download-manifest&url=${encodeURIComponent(manifestUrl)}`, icon: 'download' }],
      stepsTitle: 'Quick notes',
      steps: [
        'Open this link in Safari on a registered iPhone.',
        'If iOS says "Unable to install", register this iPhone and rebuild.',
        'iOS 16+: enable Settings > Privacy & Security > Developer Mode.',
      ],
      footer: 'Delivered via Capgo · Link expires automatically',
    })
  }

  return phonePageResponse({
    title: `Install ${displayName}`,
    badge: 'Direct Download',
    app,
    heading: 'Ready to download',
    intro: 'Download and open the APK to install this build directly on Android.',
    details,
    actions: [{ label: 'Download APK', href: `${base}/file`, icon: 'download' }],
    stepsTitle: 'How to install',
    steps: [
      'Tap "Download APK" and wait for the download to finish.',
      'Open the downloaded .apk from notifications or Downloads.',
      'Allow installs from this browser when asked, then tap Install.',
    ],
    footer: 'Delivered via Capgo · Link expires automatically',
  })
}

export async function installIcon(c: Context, token: string): Promise<Response> {
  const verified = await verifyInstallToken(c, token)
  if (!verified.ok)
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  const expectedOwnerOrg = verified.claims.owner_org ?? await loadBuildOwnerOrg(c, verified.claims.app_id, verified.claims.job_id)
  return servePhoneAppIcon(c, verified.claims.app_id, expectedOwnerOrg)
}

export async function installManifest(c: Context, token: string): Promise<Response> {
  const verified = await verifyInstallToken(c, token)
  if (!verified.ok || verified.claims.platform !== 'ios')
    return new Response('not found', { status: 404 })
  const output = await fetchSavedOutput(c, verified.claims.job_id, 'ios')
  if (!output)
    return new Response('gone', { status: output === null ? 503 : 410 })
  const meta = await loadInstallPageMeta(c, verified.claims.app_id, verified.claims.job_id)
  const expectedOwnerOrg = verified.claims.owner_org ?? meta?.buildOwnerOrg ?? null
  if (expectedOwnerOrg && meta?.ownerOrg && meta.ownerOrg !== expectedOwnerOrg)
    return new Response('gone', { status: 410 })
  const base = installBase(c, token)
  const iconUrl = resolveVerifiedInstallIcon(c, meta, expectedOwnerOrg, verified.claims.app_id, `${base}/icon`)
  return new Response(buildInstallManifest({
    ipaUrl: output.url,
    bundleId: verified.claims.bundle_id,
    title: meta?.name || verified.claims.title,
    iconUrl,
  }), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

export async function installFile(c: Context, token: string): Promise<Response> {
  const verified = await verifyInstallToken(c, token)
  if (!verified.ok)
    return unavailablePage(verified.reason)
  const output = await fetchSavedOutput(c, verified.claims.job_id, verified.claims.platform)
  if (!output)
    return output === null ? new Response('The build service did not answer; try again in a moment.', { status: 503 }) : unavailablePage('gone')
  return new Response(null, { status: 302, headers: { 'Location': output.url, 'Cache-Control': 'no-store' } })
}
