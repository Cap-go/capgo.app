import type { Context } from 'hono'
import { quickError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { getPublicApiUrl } from '../../utils/publicApiUrl.ts'
import { createSignedLinkToken, signedLinkSecret, verifySignedLinkToken } from '../../utils/signed_link.ts'
import { getEnv } from '../../utils/utils.ts'
import { loadStoredBuildCredentials, requireAppPermission, withAdminPg } from './credentials.ts'
import { pickSavedOutput, type SavedBuildOutput } from './outputs.ts'
import { escapeXml, phonePageResponse } from './phone_page.ts'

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

export async function createInstallLink(c: Context, body: { app_id?: unknown, job_id?: unknown }): Promise<Response> {
  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  const jobId = typeof body.job_id === 'string' ? body.job_id.trim() : ''
  if (!appId || !jobId || !JOB_ID_RE.test(jobId))
    quickError(400, 'missing_parameter', 'app_id and job_id are required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.build_native', appId)
  const build = await withAdminPg(c, async pg => (await pg.query<{ platform: string, status: string, name: string | null }>(
    `SELECT br.platform, br.status, a.name
     FROM public.build_requests AS br
     JOIN public.apps AS a ON a.app_id = br.app_id
     WHERE br.app_id = $1 AND br.builder_job_id = $2
     ORDER BY br.created_at DESC LIMIT 1`,
    [appId, jobId],
  )).rows[0])
  if (!build)
    quickError(404, 'build_not_found', 'No build with this job_id for this app.', { app_id: appId, job_id: jobId }, undefined, { alert: false })
  const platform = build.platform === 'ios' ? 'ios' : 'android'
  // Check live builder state as well as DB status: hosted MCP status polling is read-only, so
  // build_requests.status may still say "running" right after the build succeeded.
  const lookup = await fetchBuilderJobOutput(c, jobId, platform)
  if (lookup === null)
    quickError(503, 'builder_unavailable', 'The build service did not answer; try again in a moment.', { app_id: appId, job_id: jobId })
  const liveStatus = lookup?.status ?? build.status
  if (!FINISHED_BUILD_STATUSES.has(build.status) && !FINISHED_BUILD_STATUSES.has(liveStatus))
    quickError(409, 'build_not_finished', `This build is ${liveStatus}; an install link exists once it succeeded. Check it with capgo_get_build_status.`, { app_id: appId, job_id: jobId, status: liveStatus }, undefined, { alert: false })
  const output = lookup?.output
  if (!output) {
    quickError(404, 'no_saved_app', platform === 'ios'
      ? 'This build kept no installable app, or its file expired. Build again with build_options {"iosDistribution":"ad_hoc","outputUploadEnabled":true} (iPhones must be registered first: capgo_get_ios_device_registration_link).'
      : 'This build kept no installable app, or its file expired. Build again with build_options {"outputUploadEnabled":true} (no keystore yet? capgo_setup_android_signing creates one).', { app_id: appId, job_id: jobId }, undefined, { alert: false })
  }
  if (platform === 'android' && output.kind !== 'android_apk')
    quickError(409, 'not_installable', 'This Android build saved only an App Bundle (.aab), which phones cannot install. Build again with build_options {"outputUploadEnabled":true}: Capgo builds keep the APK next to the AAB.', { app_id: appId, job_id: jobId }, undefined, { alert: false })
  const exp = Math.floor(new Date(output.expires_at).getTime() / 1000)
  const token = await createSignedLinkToken<InstallClaims>(signedLinkSecret(c), 'build_install', {
    app_id: appId,
    job_id: jobId,
    platform,
    bundle_id: platform === 'ios' ? await iosBundleId(c, appId) : appId,
    title: (build.name?.trim() || appId).slice(0, 100),
  }, exp)
  cloudlog({ requestId: c.get('requestId'), message: 'Build install link created', app_id: appId, job_id: jobId, platform })
  const url = installBase(c, token)
  return c.json({
    app_id: appId,
    job_id: jobId,
    platform,
    url,
    expires_at: output.expires_at,
    instructions: platform === 'ios'
      ? 'Open the link on a registered iPhone in Safari and tap Install. On iOS 16+, enable Settings > Privacy & Security > Developer Mode the first time.'
      : 'Open the link on the Android phone and tap Download, then open the APK and allow installs from this browser when asked.',
  })
}

async function verifyInstallToken(c: Context, token: string) {
  return verifySignedLinkToken<InstallClaims>(signedLinkSecret(c), 'build_install', token)
}

function unavailablePage(reason: 'invalid' | 'expired' | 'gone'): Response {
  return phonePageResponse({
    title: 'Install link',
    heading: reason === 'invalid' ? 'This install link is not valid' : 'This build is no longer available',
    intro: 'Ask your assistant for a new build and install link.',
    tone: 'error',
  }, reason === 'invalid' ? 404 : 410)
}

export function buildInstallManifest(input: { ipaUrl: string, bundleId: string, title: string, version?: string }): string {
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
        </dict>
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

export async function installPage(c: Context, token: string): Promise<Response> {
  const verified = await verifyInstallToken(c, token)
  if (!verified.ok)
    return unavailablePage(verified.reason)
  const { claims } = verified
  const base = installBase(c, token)
  if (claims.platform === 'ios') {
    const manifestUrl = `${base}/manifest.plist`
    return phonePageResponse({
      title: `Install ${claims.title}`,
      heading: `Install ${claims.title}`,
      intro: 'Tap Install, then Install again in the dialog. The app appears on the home screen.',
      actions: [{ label: 'Install', href: `itms-services://?action=download-manifest&url=${encodeURIComponent(manifestUrl)}` }],
      steps: [
        'Open this page in Safari on the iPhone.',
        'If nothing happens or the app does not open ("Unable to install"), this iPhone is not registered in this build: register it with the link from your assistant, then build again.',
        'iOS 16 and later: when the app first opens, turn on Settings > Privacy & Security > Developer Mode and restart.',
      ],
      note: `Expires ${new Date(claims.exp * 1000).toUTCString()}.`,
    })
  }
  return phonePageResponse({
    title: `Install ${claims.title}`,
    heading: `Install ${claims.title}`,
    intro: 'Tap Download, open the downloaded file, and allow installing apps from this browser when Android asks.',
    actions: [{ label: 'Download', href: `${base}/file` }],
    note: `Expires ${new Date(claims.exp * 1000).toUTCString()}.`,
  })
}

export async function installManifest(c: Context, token: string): Promise<Response> {
  const verified = await verifyInstallToken(c, token)
  if (!verified.ok || verified.claims.platform !== 'ios')
    return new Response('not found', { status: 404 })
  const output = await fetchSavedOutput(c, verified.claims.job_id, 'ios')
  if (!output)
    return new Response('gone', { status: output === null ? 503 : 410 })
  return new Response(buildInstallManifest({ ipaUrl: output.url, bundleId: verified.claims.bundle_id, title: verified.claims.title }), {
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
