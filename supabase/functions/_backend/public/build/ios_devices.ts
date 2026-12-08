import type { Context } from 'hono'
import type { Database } from '../../utils/supabase.types.ts'
import { quickError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { withPgTransaction } from '../../utils/pg.ts'
import { getPublicApiUrl } from '../../utils/publicApiUrl.ts'
import { createSignedLinkToken, signedLinkSecret, verifySignedLinkToken } from '../../utils/signed_link.ts'
import { backgroundTask } from '../../utils/utils.ts'
import { ascClient, ascToken, registerDevice } from './apple_connect.ts'
import { actorFromApikey, getAppOwnerOrg, loadStoredBuildCredentials, requireAppPermission, withAdminPg } from './credentials.ts'
import { MAX_IOS_DEVICES_PER_APP, setupIosSigning, storedAscKey } from './ios_signing.ts'
import { escapeXml, formatPhoneTimestamp, formatTimeRemaining, phonePageResponse, resolveAppIconUrl, servePhoneAppIcon, type LoadedPhoneApp } from './phone_page.ts'

/**
 * iPhone registration from the phone, for Ad Hoc installs without a computer.
 *
 * POST /build/ios/devices/link            -> signed registration link, 7 days  (app.update_settings)
 * GET  /build/ios/devices?app_id=         -> registered iPhones                (app.build_native)
 * GET  /build/ios/register/:token         -> page with the "Register this iPhone" button
 * GET  /build/ios/register/:token/profile -> Profile Service .mobileconfig (asks iOS for the UDID)
 * POST /build/ios/register/:token/callback-> iOS posts the signed device attributes here
 * GET  /build/ios/register/:token/done    -> confirmation page
 *
 * After a callback, the iPhone is registered with Apple through the app's stored App Store
 * Connect key and, when the app builds Ad Hoc, the Ad Hoc profile is regenerated with it.
 */

type ApikeyRow = Database['public']['Tables']['apikeys']['Row']

export const IOS_REGISTRATION_LINK_TTL_SECONDS = 7 * 24 * 60 * 60
const CALLBACK_MAX_BYTES = 64 * 1024

interface RegistrationClaims extends Record<string, unknown> {
  app_id: string
  owner_org: string
  user_id: string
  apikey_id: number | null
}

export interface DeviceAttributes {
  udid: string
  product: string
  version: string
  deviceName: string
}

function registrationBase(c: Context, token: string): string {
  return `${getPublicApiUrl(c)}/build/ios/register/${token}`
}

async function verifyRegistrationToken(c: Context, token: string) {
  return verifySignedLinkToken<RegistrationClaims>(signedLinkSecret(c), 'ios_device_registration', token)
}

function expiredPage(reason: 'invalid' | 'expired'): Response {
  return phonePageResponse({
    title: 'Registration link',
    badge: reason === 'expired' ? 'Expired' : 'Invalid Link',
    heading: reason === 'expired' ? 'This registration link has expired' : 'This registration link is not valid',
    intro: 'Ask your assistant (or the person who sent it) for a new iPhone registration link.',
    tone: 'error',
    footer: 'Delivered via Capgo',
  }, reason === 'expired' ? 410 : 404)
}

async function loadRegistrationApp(c: Context, appId: string): Promise<LoadedPhoneApp> {
  try {
    const row = await withAdminPg(c, async pg => (await pg.query<{ name: string | null, icon_url: string | null, owner_org: string | null }>(
      'SELECT name, icon_url, owner_org FROM public.apps WHERE app_id = $1',
      [appId],
    )).rows[0])
    return {
      name: row?.name?.trim() || appId,
      iconUrl: row?.icon_url?.trim() || null,
      ownerOrg: row?.owner_org ?? null,
    }
  }
  catch {
    return { name: appId, iconUrl: null, ownerOrg: null }
  }
}

export async function createIosRegistrationLink(c: Context, apikey: ApikeyRow, appIdInput: unknown): Promise<Response> {
  const appId = typeof appIdInput === 'string' ? appIdInput.trim() : ''
  if (!appId)
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  // Read owner_org before and after checking permission so a concurrent app transfer
  // cannot issue a registration link carrying a new owner the caller was never authorized for.
  const ownerOrg = await getAppOwnerOrg(c, appId)
  await requireAppPermission(c, 'app.update_settings', appId)
  const currentOwnerOrg = await getAppOwnerOrg(c, appId)
  if (currentOwnerOrg !== ownerOrg)
    quickError(409, 'app_owner_changed', 'This app moved to a different organization while creating the registration link; retry the request.', { app_id: appId }, undefined, { alert: false })
  const actor = actorFromApikey(c, apikey)
  const exp = Math.floor(Date.now() / 1000) + IOS_REGISTRATION_LINK_TTL_SECONDS
  const token = await createSignedLinkToken<RegistrationClaims>(signedLinkSecret(c), 'ios_device_registration', {
    app_id: appId,
    owner_org: ownerOrg,
    user_id: actor.userId,
    apikey_id: actor.apikeyId,
  }, exp)
  const stored = await loadStoredBuildCredentials(c, appId, 'ios').catch(() => null)
  return c.json({
    app_id: appId,
    url: registrationBase(c, token),
    expires_at: new Date(exp * 1000).toISOString(),
    apple_key_saved: !!storedAscKey(stored),
    max_devices: MAX_IOS_DEVICES_PER_APP,
    steps: [
      'Open the link on the iPhone, in Safari.',
      'Tap "Register this iPhone", then Allow to download the profile.',
      'Open Settings > Profile Downloaded > Install, and enter the passcode.',
      'Safari opens a confirmation page: the iPhone is registered. Build again (Ad Hoc) to include it.',
    ],
  })
}

export async function listIosDevices(c: Context, appIdInput: unknown): Promise<Response> {
  const appId = typeof appIdInput === 'string' ? appIdInput.trim() : ''
  if (!appId)
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.build_native', appId)
  const devices = await withAdminPg(c, async pg => (await pg.query<{ udid: string, name: string, product: string, os_version: string, status: string, last_error: string | null, created_at: string }>(
    'SELECT udid, name, product, os_version, status, last_error, created_at FROM public.build_ios_devices WHERE app_id = $1 ORDER BY created_at',
    [appId],
  )).rows)
  return c.json({ app_id: appId, devices, max_devices: MAX_IOS_DEVICES_PER_APP })
}

export async function deleteIosDevice(c: Context, appIdInput: unknown, udidInput: unknown): Promise<Response> {
  const appId = typeof appIdInput === 'string' ? appIdInput.trim() : ''
  const udid = typeof udidInput === 'string' ? udidInput.trim().toUpperCase() : ''
  if (!appId || !udid)
    quickError(400, 'missing_parameter', 'app_id and udid are required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.update_settings', appId)
  const deleted = await withAdminPg(c, async pg => (await pg.query<{ udid: string }>(
    'DELETE FROM public.build_ios_devices WHERE app_id = $1 AND upper(udid) = $2 RETURNING udid',
    [appId, udid],
  )).rows[0])
  if (!deleted)
    quickError(404, 'device_not_found', 'No registered iPhone with this UDID for this app.', { app_id: appId, udid }, undefined, { alert: false })
  cloudlog({ requestId: c.get('requestId'), message: 'Registered iPhone removed', app_id: appId })
  return c.json({ app_id: appId, udid: deleted.udid, deleted: true })
}

function formatRegistrationExpiryFooter(expSeconds: number): string {
  const expiresAt = formatPhoneTimestamp(expSeconds * 1000)
  if (!expiresAt)
    return 'Delivered via Capgo'
  const remaining = formatTimeRemaining(expSeconds)
  const suffix = remaining ? ` (${remaining})` : ''
  return `Delivered via Capgo · Link expires ${expiresAt}${suffix}`
}

export async function iosRegistrationPage(c: Context, token: string): Promise<Response> {
  const verified = await verifyRegistrationToken(c, token)
  if (!verified.ok)
    return expiredPage(verified.reason)
  const { claims } = verified
  const app = await loadRegistrationApp(c, claims.app_id)
  if (claims.owner_org && app.ownerOrg && app.ownerOrg !== claims.owner_org)
    return expiredPage('expired')
  const base = registrationBase(c, token)
  const verifiedIconOrg = claims.owner_org && app.ownerOrg === claims.owner_org ? app.ownerOrg : null
  const iconUrl = verifiedIconOrg
    ? resolveAppIconUrl(c, app.iconUrl, { orgId: verifiedIconOrg, appId: claims.app_id }, `${base}/icon`)
    : null
  const expiryFooter = formatRegistrationExpiryFooter(claims.exp)
  return phonePageResponse({
    title: `Register this iPhone for ${app.name}`,
    badge: 'iPhone Setup',
    app: {
      name: app.name,
      subtitle: claims.app_id,
      iconUrl,
      badges: ['iOS · Ad Hoc'],
    },
    heading: 'Register this iPhone',
    intro: 'Reads only your UDID, model, iOS version, and name so this app can be installed without TestFlight.',
    actions: [{ label: 'Register this iPhone', href: `${base}/profile`, icon: 'iphone' }],
    stepsTitle: 'How it works',
    steps: [
      'Open this link in Safari on your iPhone.',
      'Tap "Register this iPhone", then Allow.',
      'Open Settings > Profile Downloaded > Install.',
      'Confirm on the return page (profile removes itself).',
    ],
    note: 'Apple allows up to 100 iPhones per developer account per year.',
    footer: expiryFooter,
  })
}

export async function iosRegistrationIcon(c: Context, token: string): Promise<Response> {
  const verified = await verifyRegistrationToken(c, token)
  if (!verified.ok)
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  return servePhoneAppIcon(c, verified.claims.app_id, verified.claims.owner_org)
}

export function buildRegistrationMobileconfig(input: { callbackUrl: string, appName: string, payloadUuid: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <dict>
    <key>URL</key>
    <string>${escapeXml(input.callbackUrl)}</string>
    <key>DeviceAttributes</key>
    <array>
      <string>UDID</string>
      <string>PRODUCT</string>
      <string>VERSION</string>
      <string>DEVICE_NAME</string>
    </array>
  </dict>
  <key>PayloadOrganization</key>
  <string>Capgo</string>
  <key>PayloadDisplayName</key>
  <string>${escapeXml(`Register iPhone for ${input.appName}`.slice(0, 120))}</string>
  <key>PayloadDescription</key>
  <string>Sends this iPhone's identifier (UDID) to Capgo so the app can be installed on it. Nothing is installed or changed on the iPhone.</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
  <key>PayloadUUID</key>
  <string>${escapeXml(input.payloadUuid)}</string>
  <key>PayloadIdentifier</key>
  <string>app.capgo.device-registration.${escapeXml(input.payloadUuid)}</string>
  <key>PayloadType</key>
  <string>Profile Service</string>
</dict>
</plist>
`
}

export async function iosRegistrationProfile(c: Context, token: string): Promise<Response> {
  const verified = await verifyRegistrationToken(c, token)
  if (!verified.ok)
    return expiredPage(verified.reason)
  const app = await loadRegistrationApp(c, verified.claims.app_id)
  if (verified.claims.owner_org && app.ownerOrg && app.ownerOrg !== verified.claims.owner_org)
    return expiredPage('expired')
  const body = buildRegistrationMobileconfig({
    callbackUrl: `${registrationBase(c, token)}/callback`,
    appName: app.name,
    payloadUuid: crypto.randomUUID().toUpperCase(),
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'application/x-apple-aspen-config',
      'Content-Disposition': 'attachment; filename="register-iphone.mobileconfig"',
      'Cache-Control': 'no-store',
    },
  })
}

function plistString(xml: string, key: string): string {
  const match = new RegExp(String.raw`<key>${key}</key>\s*<string>([^<]*)</string>`).exec(xml)
  return match?.[1]?.trim() ?? ''
}

function decodeXmlText(value: string): string {
  return value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', '\'').replaceAll('&apos;', '\'').replaceAll('&amp;', '&')
}

/**
 * Reads the device attributes iOS posts after the profile is installed. The body is a CMS
 * (PKCS#7) signed message whose content is a plist; the plist is in clear inside it.
 */
export function parseDeviceAttributes(body: Uint8Array): DeviceAttributes | null {
  let text = ''
  for (const byte of body)
    text += String.fromCodePoint(byte)
  const start = text.indexOf('<?xml')
  const end = text.indexOf('</plist>', start)
  if (start === -1 || end === -1)
    return null
  // The plist is UTF-8; re-decode only its bytes so device names keep their accents.
  const xml = new TextDecoder().decode(body.slice(start, end + '</plist>'.length))
  const udid = plistString(xml, 'UDID')
  if (!/^[A-F0-9-]{24,64}$/i.test(udid))
    return null
  return {
    udid: udid.toUpperCase(),
    product: decodeXmlText(plistString(xml, 'PRODUCT')).slice(0, 100),
    version: decodeXmlText(plistString(xml, 'VERSION')).slice(0, 50),
    deviceName: decodeXmlText(plistString(xml, 'DEVICE_NAME')).slice(0, 100),
  }
}

async function readBody(c: Context): Promise<Uint8Array | null> {
  const stream = c.req.raw.body
  if (!stream)
    return new Uint8Array()
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      break
    total += value.byteLength
    if (total > CALLBACK_MAX_BYTES) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Registers the new iPhone with Apple and refreshes the Ad Hoc profile (best effort, in the background). */
async function registerWithApple(c: Context, claims: RegistrationClaims, device: DeviceAttributes) {
  try {
    // Leads into setupIosSigning (a credentials write): read with the write-path cache key.
    const stored = await loadStoredBuildCredentials(c, claims.app_id, 'ios', { beforeWrite: true })
    const key = storedAscKey(stored)
    if (!key)
      return
    if (stored?.CAPGO_IOS_DISTRIBUTION === 'ad_hoc' && stored.BUILD_CERTIFICATE_BASE64) {
      await setupIosSigning(c, {
        appId: claims.app_id,
        actor: { userId: claims.user_id, apikeyId: claims.apikey_id, apikeyName: null },
        distribution: 'ad_hoc',
      })
      return
    }
    const registered = await registerDevice(ascClient(await ascToken(key)), device.udid, device.deviceName || device.product)
    await withAdminPg(c, pg => pg.query(
      'UPDATE public.build_ios_devices SET status = \'registered\', apple_device_id = $3, last_error = NULL, updated_at = now() WHERE app_id = $1 AND udid = $2',
      [claims.app_id, device.udid, registered.id],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'iPhone registration with Apple failed', app_id: claims.app_id, error: error instanceof Error ? error.message : String(error) })
    await withAdminPg(c, pg => pg.query(
      'UPDATE public.build_ios_devices SET status = \'failed\', last_error = $3, updated_at = now() WHERE app_id = $1 AND udid = $2 AND status <> \'registered\'',
      [claims.app_id, device.udid, (error instanceof Error ? error.message : String(error)).slice(0, 500)],
    )).catch(() => {})
  }
}

export async function iosRegistrationCallback(c: Context, token: string): Promise<Response> {
  const verified = await verifyRegistrationToken(c, token)
  if (!verified.ok)
    return new Response('registration link expired', { status: verified.reason === 'expired' ? 410 : 404 })
  const body = await readBody(c)
  const device = body ? parseDeviceAttributes(body) : null
  if (!device)
    return new Response('invalid device attributes', { status: 400 })
  const { claims } = verified
  const enrollment = await withAdminPg(c, pg => withPgTransaction(pg, async (client) => {
    // Lock the app row on a single pinned connection so concurrent app transfers and
    // concurrent device enrollments serialize atomically on the same app.
    const appRow = (await client.query<{ owner_org: string }>(
      'SELECT owner_org FROM public.apps WHERE app_id = $1 FOR UPDATE',
      [claims.app_id],
    )).rows[0]
    if (!appRow)
      return { status: 'not_found' as const }
    if (claims.owner_org && appRow.owner_org !== claims.owner_org)
      return { status: 'owner_mismatch' as const }
    const inserted = (await client.query<{ inserted: boolean }>(
      `WITH current AS (SELECT count(*)::int AS n FROM public.build_ios_devices WHERE app_id = $1)
       INSERT INTO public.build_ios_devices (app_id, owner_org, udid, name, product, os_version)
       SELECT $1, $2, $3, $4, $5, $6
       WHERE (SELECT n FROM current) < $7
          OR EXISTS (SELECT 1 FROM public.build_ios_devices WHERE app_id = $1 AND udid = $3)
       ON CONFLICT (app_id, udid) DO UPDATE SET
         name = EXCLUDED.name, product = EXCLUDED.product, os_version = EXCLUDED.os_version, owner_org = EXCLUDED.owner_org,
         status = CASE WHEN public.build_ios_devices.status = 'registered' THEN 'registered' ELSE 'pending' END,
         last_error = CASE WHEN public.build_ios_devices.status = 'registered' THEN public.build_ios_devices.last_error ELSE NULL END,
         updated_at = now()
       RETURNING true AS inserted`,
      [claims.app_id, appRow.owner_org, device.udid, device.deviceName, device.product, device.version, MAX_IOS_DEVICES_PER_APP],
    )).rows
    return inserted.length > 0 ? { status: 'ok' as const } : { status: 'full' as const }
  }))
  if (enrollment.status === 'not_found')
    return new Response('app not found', { status: 404 })
  if (enrollment.status === 'owner_mismatch')
    return new Response('registration link no longer valid', { status: 410 })
  const base = registrationBase(c, token)
  if (enrollment.status === 'full') {
    cloudlog({ requestId: c.get('requestId'), message: 'iPhone registration refused: device limit', app_id: claims.app_id })
    return c.redirect(`${base}/done?status=full`, 301)
  }
  cloudlog({ requestId: c.get('requestId'), message: 'iPhone registered from registration profile', app_id: claims.app_id, product: device.product })
  await backgroundTask(c, registerWithApple(c, claims, device))
  return c.redirect(`${base}/done`, 301)
}

export async function iosRegistrationDone(c: Context, token: string): Promise<Response> {
  const verified = await verifyRegistrationToken(c, token)
  if (!verified.ok)
    return expiredPage(verified.reason)
  const { claims } = verified
  const app = await loadRegistrationApp(c, claims.app_id)
  if (claims.owner_org && app.ownerOrg && app.ownerOrg !== claims.owner_org)
    return expiredPage('expired')
  const verifiedIconOrg = claims.owner_org && app.ownerOrg === claims.owner_org ? app.ownerOrg : null
  const iconUrl = verifiedIconOrg
    ? resolveAppIconUrl(c, app.iconUrl, { orgId: verifiedIconOrg, appId: claims.app_id }, `${registrationBase(c, token)}/icon`)
    : null
  const appCard = {
    name: app.name,
    subtitle: claims.app_id,
    iconUrl,
    badges: ['iOS · Ad Hoc'],
  }
  if (c.req.query('status') === 'full') {
    return phonePageResponse({
      title: 'iPhone not registered',
      badge: 'Limit Reached',
      app: appCard,
      heading: 'Device limit reached',
      intro: `Capgo registers at most ${MAX_IOS_DEVICES_PER_APP} iPhones per app, matching Apple's yearly limit per developer account.`,
      tone: 'error',
      footer: 'Delivered via Capgo',
    })
  }
  let hasAppleKey = false
  try {
    hasAppleKey = storedAscKey(await loadStoredBuildCredentials(c, claims.app_id, 'ios')) !== null
  }
  catch {
    hasAppleKey = false
  }
  return phonePageResponse({
    title: 'iPhone registered',
    badge: 'Registered',
    app: appCard,
    heading: 'This iPhone is registered',
    intro: hasAppleKey
      ? 'Go back to your assistant, run iOS signing setup (Ad Hoc), and ask for a new iOS build: the install link it gives will work on this iPhone.'
      : 'This iPhone is saved for the app. Before an Ad Hoc build can include it, the app owner must save an App Store Connect API key in Capgo (Builds > Credentials) and run iOS signing setup.',
    tone: 'success',
    note: 'iOS 16 and later: the first time you open the app, turn on Settings > Privacy & Security > Developer Mode, then restart the iPhone when asked.',
    footer: 'Delivered via Capgo',
  })
}
