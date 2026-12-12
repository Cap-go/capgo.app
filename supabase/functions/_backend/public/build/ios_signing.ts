import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { AscApp, AscClient, AscFetch } from './apple_connect.ts'
import type { AuditActor } from './credentials.ts'
import { quickError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { getEnv } from '../../utils/utils.ts'
import {
  ascClient,
  ascToken,
  AscError,
  certificateFromP12,
  certificateFingerprint,
  createDistributionCertificate,
  createP12,
  deleteCertificate,
  enableDevice,
  ensureBundleId,
  generateSigningKey,
  listApps,
  listBundleIds,
  listDistributionCertificates,
  listIosDevices as listAppleIosDevices,
  randomP12Password,
  registerDevice,
  replaceProfile,
  teamIdFromCertificate,
} from './apple_connect.ts'
import { loadStoredBuildCredentialsWithVersion, requireAppPermission, storeBuildCredentialsWithVersion, withAdminPg } from './credentials.ts'

/**
 * iOS signing without a Mac: with only the App Store Connect API key saved for the app, Capgo
 * creates (or reuses) the distribution certificate, registers the iPhones enrolled from their
 * registration link, and creates the App Store or Ad Hoc provisioning profiles, then saves
 * everything in the app's stored build credentials.
 */

export type IosDistribution = 'ad_hoc' | 'app_store'

export interface IosSigningResult {
  app_id: string
  distribution: IosDistribution
  team_id: string
  certificate: { id: string, created: boolean, expires_at?: string }
  profiles: Array<{ bundle_id: string, name: string, type: 'IOS_APP_ADHOC' | 'IOS_APP_STORE', expires_at: string, device_count: number }>
  registered_devices: number
  failed_devices: Array<{ udid: string, name: string, error: string }>
}

export const MAX_IOS_DEVICES_PER_APP = 100

interface DeviceRow {
  id: string
  udid: string
  name: string
  status: string
  apple_device_id: string | null
}

function failSigning(status: number, code: string, message: string, extra: Record<string, unknown> = {}): never {
  quickError(status, code, message, extra, undefined, { alert: false })
}

function handleAscSigningError(c: Context, appId: string, refusedMessage: string, failedMessage: string, error: unknown): never {
  if (error instanceof AscError) {
    cloudlog({ requestId: c.get('requestId'), message: refusedMessage, app_id: appId, status: error.status, code: error.code })
    const status = error.status === 401 || error.status === 403 ? 403 : error.status === 409 ? 409 : error.status >= 500 ? 502 : 400
    failSigning(status, error.status === 401 ? 'app_store_connect_unauthorized' : 'app_store_connect_error', error.status === 401
      ? 'App Store Connect rejected the saved API key (wrong key id, issuer id or .p8, or the key was revoked). Save the key again in the Capgo console.'
      : error.message, { app_id: appId })
  }
  if (error && typeof error === 'object' && 'status' in error)
    throw error
  cloudlogErr({ requestId: c.get('requestId'), message: failedMessage, app_id: appId, error })
  throw error
}

export function storedAscKey(credentials: Record<string, string> | null): { keyId: string, issuerId: string, keyContent: string } | null {
  if (!credentials?.APPLE_KEY_ID || !credentials.APPLE_ISSUER_ID || !credentials.APPLE_KEY_CONTENT)
    return null
  return { keyId: credentials.APPLE_KEY_ID, issuerId: credentials.APPLE_ISSUER_ID, keyContent: credentials.APPLE_KEY_CONTENT }
}

async function loadDevices(c: Context, appId: string): Promise<DeviceRow[]> {
  return withAdminPg(c, async pg => (await pg.query<ReyloRows['loadDevices']>(
    'SELECT id, udid, name, status, apple_device_id FROM public.build_ios_devices WHERE app_id = $1 ORDER BY created_at',
    [appId],
  )).rows)
}

function signingCredentialsSetupUrl(c: Context, appId: string): string {
  const base = (getEnv(c, 'WEBAPP_URL') || 'https://console.capgo.app').replace(/\/+$/, '')
  return `${base}/app/${encodeURIComponent(appId)}/builds/credentials#signing-credentials`
}

function sameAscKey(
  a: { keyId: string, issuerId: string, keyContent: string },
  b: { keyId: string, issuerId: string, keyContent: string } | null,
): boolean {
  return !!b && a.keyId === b.keyId && a.issuerId === b.issuerId && a.keyContent === b.keyContent
}

function isCredentialsRaceError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const status = (error as { status?: unknown }).status
  const code = (error as { cause?: { error?: unknown } }).cause?.error
  return status === 409 && (code === 'build_credentials_key_exists' || code === 'build_credentials_conflict')
}

function isDeterministicPreCommitError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const status = (error as { status?: unknown }).status
  return typeof status === 'number' && status >= 400 && status < 500
}

/** Registers with Apple every enrolled iPhone of the app and verifies stored Apple ids belong to the current team. */
export async function registerEnrolledDevices(c: Context, asc: AscClient, appId: string): Promise<{ registered: DeviceRow[], failed: IosSigningResult['failed_devices'] }> {
  const rows = await loadDevices(c, appId)
  const failed: IosSigningResult['failed_devices'] = []
  if (rows.length === 0)
    return { registered: [], failed }

  // Fetch the current Apple team's iOS devices once so stale IDs (after switching teams) or
  // disabled devices are detected and refreshed cleanly.
  let teamDevicesByUdid: Map<string, { id: string, status: string }> | null = null
  try {
    const teamDevices = await listAppleIosDevices(asc)
    teamDevicesByUdid = new Map(teamDevices.map(device => [device.udid.toUpperCase(), { id: device.id, status: device.status }]))
  }
  catch {
    teamDevicesByUdid = null
  }

  for (const row of rows) {
    const teamMatch = teamDevicesByUdid?.get(row.udid.toUpperCase())
    if (teamMatch) {
      if (teamMatch.status === 'ENABLED' && row.status === 'registered' && row.apple_device_id === teamMatch.id)
        continue
      try {
        if (teamMatch.status !== 'ENABLED')
          await enableDevice(asc, teamMatch.id)
        row.status = 'registered'
        row.apple_device_id = teamMatch.id
        await withAdminPg(c, pg => pg.query(
          'UPDATE public.build_ios_devices SET status = \'registered\', apple_device_id = $2, last_error = NULL, updated_at = now() WHERE id = $1',
          [row.id, teamMatch.id],
        ))
      }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        row.status = 'failed'
        failed.push({ udid: row.udid, name: row.name, error: message })
        await withAdminPg(c, pg => pg.query(
          'UPDATE public.build_ios_devices SET status = \'failed\', last_error = $2, updated_at = now() WHERE id = $1',
          [row.id, message.slice(0, 500)],
        ))
      }
      continue
    }
    // If we could not list team devices, keep already-registered rows; otherwise the stored ID is
    // not on this Apple team and must be re-registered.
    if (!teamDevicesByUdid && row.status === 'registered' && row.apple_device_id)
      continue
    try {
      const device = await registerDevice(asc, row.udid, row.name)
      row.status = 'registered'
      row.apple_device_id = device.id
      await withAdminPg(c, pg => pg.query(
        'UPDATE public.build_ios_devices SET status = \'registered\', apple_device_id = $2, last_error = NULL, updated_at = now() WHERE id = $1',
        [row.id, device.id],
      ))
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      row.status = 'failed'
      failed.push({ udid: row.udid, name: row.name, error: message })
      await withAdminPg(c, pg => pg.query(
        'UPDATE public.build_ios_devices SET status = \'failed\', last_error = $2, updated_at = now() WHERE id = $1',
        [row.id, message.slice(0, 500)],
      ))
    }
  }
  return { registered: rows.filter(row => row.status === 'registered' && row.apple_device_id), failed }
}

function provisioningMap(raw: string | undefined): Record<string, { profile: string, name: string }> {
  if (!raw)
    return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  }
  catch {
    return {}
  }
}

export async function setupIosSigning(c: Context, input: {
  appId: string
  actor: AuditActor
  distribution?: IosDistribution
  bundleId?: string
  bundleIds?: string[]
  fetchImpl?: AscFetch
}): Promise<IosSigningResult> {
  const { appId, actor } = input
  const initialLoaded = await loadStoredBuildCredentialsWithVersion(c, appId, 'ios', { beforeWrite: true })
  let stored = initialLoaded?.credentials ?? null
  let expectedVersion: string | null = initialLoaded?.version ?? null
  const key = storedAscKey(stored)
  if (!key) {
    const setupUrl = signingCredentialsSetupUrl(c, appId)
    failSigning(409, 'missing_app_store_connect_key', `Save an App Store Connect API key for this app first (APPLE_KEY_ID, APPLE_ISSUER_ID and the .p8 file as APPLE_KEY_CONTENT). From a phone: ask an Apple account admin to create a team API key with the Admin role in App Store Connect (Users and Access > Integrations > App Store Connect API), download the .p8, then save it at ${setupUrl}. Never paste it in chat.`, { app_id: appId, setup_url: setupUrl })
  }
  const distribution: IosDistribution = input.distribution
    ?? (stored?.CAPGO_IOS_DISTRIBUTION === 'app_store' ? 'app_store' : 'ad_hoc')

  try {
    const asc = ascClient(await ascToken(key), input.fetchImpl)

    // Devices first: an Ad Hoc setup without any registered iPhone fails before a certificate is created.
    let deviceIds: string[] = []
    let failed: IosSigningResult['failed_devices'] = []
    if (distribution === 'ad_hoc') {
      const devices = await registerEnrolledDevices(c, asc, appId)
      deviceIds = devices.registered.map(device => device.apple_device_id!)
      failed = devices.failed
      if (deviceIds.length === 0) {
        failSigning(409, 'no_registered_devices', 'Ad Hoc builds install only on registered iPhones, and none is registered for this app yet. Get a registration link with capgo_get_ios_device_registration_link (POST /build/ios/devices/link), open it on each iPhone, then run the signing setup again.', { app_id: appId, failed_devices: failed })
      }
    }

    // Certificate: reuse the stored one (it must belong to this key's team) or create one.
    let p12 = stored?.BUILD_CERTIFICATE_BASE64
    let password = stored?.P12_PASSWORD ?? ''
    let certificateContent: string
    let certificateId: string
    let certificateExpires: string | undefined
    let created = false
    if (p12) {
      try {
        certificateContent = certificateFromP12(p12, password)
      }
      catch {
        failSigning(409, 'stored_certificate_unreadable', 'The stored .p12 cannot be opened with the stored P12_PASSWORD. Save the certificate again with its password, or delete BUILD_CERTIFICATE_BASE64 so Capgo creates a new certificate.', { app_id: appId })
      }
      const fingerprint = await certificateFingerprint(certificateContent)
      const certs = await listDistributionCertificates(asc)
      let match: (typeof certs)[number] | undefined
      for (const cert of certs) {
        if (cert.content && await certificateFingerprint(cert.content) === fingerprint) {
          match = cert
          break
        }
      }
      if (!match)
        failSigning(409, 'certificate_not_in_team', 'The stored certificate is not a distribution certificate of the Apple team of this App Store Connect key (or it was revoked). Delete the stored certificate so Capgo creates a new one, or save a certificate of this team.', { app_id: appId })
      certificateId = match.id
      certificateExpires = match.expirationDate
    }
    else {
      const generated = await generateSigningKey()
      const cert = await createDistributionCertificate(asc, generated.csrPem)
      password = randomP12Password()
      p12 = createP12(cert.content, generated.privateKeyPem, password)
      certificateContent = cert.content
      certificateId = cert.id
      certificateExpires = cert.expirationDate
      created = true
      // Save the new certificate and its private key right away: if a later step fails, a retry
      // reuses it instead of creating another one (Apple limits distribution certificates).
      // Guard with onlyIfKeyAbsent so overlapping signing setups never overwrite each other's key,
      // retry once on an unrelated concurrent update, and revoke the unused cert on any failure
      // (including a failed reload after a conflict).
      const certificateIncoming: Record<string, string> = { BUILD_CERTIFICATE_BASE64: p12, P12_PASSWORD: password }
      const newTeamId = teamIdFromCertificate(cert.content)
      if (newTeamId)
        certificateIncoming.APP_STORE_CONNECT_TEAM_ID = newTeamId
      let certHandled = false
      let writeOutcomeUncertain = false
      const revokeUnusedCert = async (reason: string) => {
        await deleteCertificate(asc, cert.id).catch(revokeError =>
          cloudlogErr({ requestId: c.get('requestId'), message: reason, app_id: appId, certificate_id: cert.id, error: revokeError instanceof Error ? revokeError.message : String(revokeError) }),
        )
      }
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            writeOutcomeUncertain = true
            const saved = await storeBuildCredentialsWithVersion(c, { appId, platform: 'ios', mode: 'merge', onlyIfKeyAbsent: 'BUILD_CERTIFICATE_BASE64', expectedVersion, expectedCredentials: stored ?? undefined, incoming: certificateIncoming, actor })
            writeOutcomeUncertain = false
            stored = saved.credentials
            expectedVersion = saved.version
            certHandled = true
            break
          }
          catch (saveError) {
            if (isDeterministicPreCommitError(saveError))
              writeOutcomeUncertain = false
            if (!isCredentialsRaceError(saveError))
              throw saveError
            const reloaded = await loadStoredBuildCredentialsWithVersion(c, appId, 'ios', { beforeWrite: true })
            const latest = reloaded?.credentials ?? null
            if (!sameAscKey(key, storedAscKey(latest)))
              failSigning(409, 'build_credentials_conflict', 'The stored App Store Connect key changed while setting up signing; retry the signing setup.', { app_id: appId })
            stored = latest
            expectedVersion = reloaded?.version ?? null
            if (latest?.BUILD_CERTIFICATE_BASE64) {
              // Another concurrent setup won the certificate slot: revoke our unused duplicate and reuse the winner.
              await revokeUnusedCert('Failed to revoke duplicate iOS distribution certificate')
              certHandled = true
              p12 = latest.BUILD_CERTIFICATE_BASE64
              password = latest.P12_PASSWORD ?? ''
              certificateContent = certificateFromP12(p12, password)
              const fingerprint = await certificateFingerprint(certificateContent)
              const certs = await listDistributionCertificates(asc)
              let match: (typeof certs)[number] | undefined
              for (const candidate of certs) {
                if (candidate.content && await certificateFingerprint(candidate.content) === fingerprint) {
                  match = candidate
                  break
                }
              }
              if (!match)
                failSigning(409, 'certificate_not_in_team', 'The stored certificate is not a distribution certificate of the Apple team of this App Store Connect key (or it was revoked). Delete the stored certificate so Capgo creates a new one, or save a certificate of this team.', { app_id: appId })
              certificateId = match.id
              certificateExpires = match.expirationDate
              created = false
              break
            }
            if (attempt === 1)
              throw saveError
          }
        }
      }
      catch (error) {
        if (!certHandled) {
          let shouldRevoke = !writeOutcomeUncertain
          if (writeOutcomeUncertain) {
            try {
              const reconciled = await loadStoredBuildCredentialsWithVersion(c, appId, 'ios', { beforeWrite: true })
              shouldRevoke = reconciled?.credentials?.BUILD_CERTIFICATE_BASE64 !== p12
            }
            catch (reconcileError) {
              // Cannot confirm whether Postgres committed our certificate; keep it live rather than
              // revoking a stored private key into certificate_not_in_team on retry.
              cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to reconcile iOS certificate save state; skipping revocation', app_id: appId, certificate_id: cert.id, error: reconcileError instanceof Error ? reconcileError.message : String(reconcileError) })
              shouldRevoke = false
            }
          }
          if (shouldRevoke)
            await revokeUnusedCert('Failed to revoke unsaved iOS distribution certificate')
        }
        throw error
      }
    }
    const teamId = teamIdFromCertificate(certificateContent) || stored?.APP_STORE_CONNECT_TEAM_ID || ''

    // Generate profiles and save with optimistic CAS (`expectedVersion`) + device-set check so
    // an older concurrent setup (e.g. two iPhones registering together) can never overwrite a newer
    // profile that already includes more devices.
    const type = distribution === 'ad_hoc' ? 'IOS_APP_ADHOC' as const : 'IOS_APP_STORE' as const
    const maxProfileAttempts = 3
    let profiles: IosSigningResult['profiles'] = []
    for (let attempt = 0; attempt < maxProfileAttempts; attempt++) {
      if (attempt > 0) {
        const reloaded = await loadStoredBuildCredentialsWithVersion(c, appId, 'ios', { beforeWrite: true })
        const latest = reloaded?.credentials ?? null
        const ascKeyChanged = !sameAscKey(key, storedAscKey(latest))
        const certChanged = latest?.BUILD_CERTIFICATE_BASE64 !== p12 || (latest?.P12_PASSWORD ?? '') !== password
        if (ascKeyChanged || certChanged) {
          failSigning(409, 'build_credentials_conflict', 'The stored iOS signing certificate or App Store Connect key changed while setting up signing; retry the signing setup.', { app_id: appId })
        }
        stored = latest
        expectedVersion = reloaded?.version ?? null
        if (distribution === 'ad_hoc') {
          const devices = await registerEnrolledDevices(c, asc, appId)
          deviceIds = devices.registered.map(device => device.apple_device_id!)
          failed = devices.failed
          if (deviceIds.length === 0) {
            failSigning(409, 'no_registered_devices', 'Ad Hoc builds install only on registered iPhones, and none is registered for this app yet. Get a registration link with capgo_get_ios_device_registration_link (POST /build/ios/devices/link), open it on each iPhone, then run the signing setup again.', { app_id: appId, failed_devices: failed })
          }
        }
      }

      // Every target already in the provisioning map (app extensions included) plus any
      // requested target bundle IDs gets a profile.
      const map = provisioningMap(stored?.CAPGO_IOS_PROVISIONING_MAP)
      const bundleIds = new Set(Object.keys(map))
      for (const candidate of input.bundleIds ?? []) {
        if (candidate)
          bundleIds.add(candidate)
      }
      if (input.bundleId || bundleIds.size === 0)
        bundleIds.add(input.bundleId ?? appId)
      const generatedProfiles: IosSigningResult['profiles'] = []
      for (const bundleId of bundleIds) {
        const bundleIdResourceId = await ensureBundleId(asc, bundleId)
        const profile = await replaceProfile(asc, { bundleIdResourceId, bundleId, certificateId, type, deviceIds })
        map[bundleId] = { profile: profile.content, name: profile.name }
        generatedProfiles.push({ bundle_id: bundleId, name: profile.name, type, expires_at: profile.expirationDate, device_count: deviceIds.length })
      }

      const incoming: Record<string, string> = {
        CAPGO_IOS_PROVISIONING_MAP: JSON.stringify(map),
        CAPGO_IOS_DISTRIBUTION: distribution,
      }
      if (teamId)
        incoming.APP_STORE_CONNECT_TEAM_ID = teamId
      try {
        // Bind the device-set recheck to the credential save under the same `apps FOR UPDATE` lock
        // used by iPhone enrollment, so a concurrent enrollment either forces regeneration before
        // saving or sees the committed `CAPGO_IOS_DISTRIBUTION = 'ad_hoc'` right after.
        await storeBuildCredentialsWithVersion(c, {
          appId,
          platform: 'ios',
          mode: 'merge',
          expectedVersion,
          // The snapshot at expectedVersion (just saved or reloaded): the write enforces the version,
          // so the cached pre-read from before the certificate save cannot reject this save.
          expectedCredentials: stored ?? undefined,
          incoming,
          actor,
          verifyInTx: distribution === 'ad_hoc'
            ? async (client) => {
                const currentRows = (await client.query<ReyloRows['setupIosSigning.currentRows']>(
                  'SELECT status, apple_device_id FROM public.build_ios_devices WHERE app_id = $1',
                  [appId],
                )).rows
                const included = new Set(deviceIds)
                // Only treat pending rows or newly registered rows as new devices; failed rows that
                // retain an older team's apple_device_id must not block saving the remaining devices' profile.
                const hasNewDevice = currentRows.some(row => row.status === 'pending' || (row.status === 'registered' && Boolean(row.apple_device_id) && !included.has(row.apple_device_id!)))
                if (hasNewDevice)
                  failSigning(409, 'build_credentials_conflict', 'An iPhone enrolled while the iOS signing setup was running; retry the signing setup.', { app_id: appId })
              }
            : undefined,
        })
        profiles = generatedProfiles
        break
      }
      catch (saveError) {
        if (isCredentialsRaceError(saveError) && attempt < maxProfileAttempts - 1)
          continue
        throw saveError
      }
    }
    cloudlog({ requestId: c.get('requestId'), message: 'iOS signing set up from App Store Connect key', app_id: appId, distribution, certificate_created: created, profiles: profiles.length, devices: deviceIds.length })
    return {
      app_id: appId,
      distribution,
      team_id: teamId,
      certificate: { id: certificateId, created, expires_at: certificateExpires },
      profiles,
      registered_devices: deviceIds.length,
      failed_devices: failed,
    }
  }
  catch (error) {
    handleAscSigningError(c, appId, 'iOS signing setup refused by App Store Connect', 'iOS signing setup failed', error)
  }
}

const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/
const MAX_SIGNING_BUNDLE_IDS = 50
const APP_ID_RE = /^[\w.-]+$/

export interface RemoteIosAppsResult {
  app_id: string
  apps: AscApp[]
  bundle_ids: string[]
}

/**
 * Lists App Store Connect apps and registered bundle IDs using the app's stored encrypted
 * App Store Connect API key so the CLI can verify the local Release bundle ID against an
 * existing App Store Connect app without downloading the private `.p8` key.
 */
export async function listRemoteIosApps(c: Context, input: {
  appId: string
  fetchImpl?: AscFetch
}): Promise<RemoteIosAppsResult> {
  const { appId } = input
  // Read with beforeWrite so the pre-signing credential row (which may lack cert/profile yet)
  // never populates the Hyperdrive cache key read by /build/request right after signing setup.
  const loaded = await loadStoredBuildCredentialsWithVersion(c, appId, 'ios', { beforeWrite: true })
  const key = storedAscKey(loaded?.credentials ?? null)
  if (!key) {
    const setupUrl = signingCredentialsSetupUrl(c, appId)
    failSigning(409, 'missing_app_store_connect_key', `Save an App Store Connect API key for this app first (APPLE_KEY_ID, APPLE_ISSUER_ID and the .p8 file as APPLE_KEY_CONTENT). Save it at ${setupUrl}.`, { app_id: appId, setup_url: setupUrl })
  }
  try {
    const asc = ascClient(await ascToken(key), input.fetchImpl)
    const [apps, bundleIds] = await Promise.all([listApps(asc), listBundleIds(asc)])
    return { app_id: appId, apps, bundle_ids: bundleIds }
  }
  catch (error) {
    handleAscSigningError(c, appId, 'App Store Connect app lookup refused', 'App Store Connect app lookup failed', error)
  }
}

/** GET /build/ios/apps?app_id=... (app.update_settings): lists ASC apps & bundle IDs via stored key. */
export async function listRemoteIosAppsRoute(c: Context, rawAppId: unknown): Promise<Response> {
  const appId = typeof rawAppId === 'string' ? rawAppId.trim() : ''
  if (!appId)
    failSigning(400, 'missing_parameter', 'app_id is required')
  if (appId.length > 255 || !APP_ID_RE.test(appId))
    failSigning(400, 'invalid_parameter', 'app_id is invalid')
  await requireAppPermission(c, 'app.update_settings', appId)
  const result = await listRemoteIosApps(c, { appId })
  return c.json(result)
}

/** POST /build/ios/signing (app.update_settings): body { app_id, distribution?, bundle_id?, bundle_ids? }. */
export async function setupIosSigningRoute(c: Context, actor: AuditActor, body: Record<string, unknown>): Promise<Response> {
  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  if (!appId)
    failSigning(400, 'missing_parameter', 'app_id is required')
  if (body.distribution !== undefined && body.distribution !== 'ad_hoc' && body.distribution !== 'app_store')
    failSigning(400, 'invalid_parameter', 'distribution must be ad_hoc or app_store')
  if (body.bundle_id !== undefined && (typeof body.bundle_id !== 'string' || !BUNDLE_ID_RE.test(body.bundle_id)))
    failSigning(400, 'invalid_parameter', 'bundle_id must be an iOS bundle identifier such as com.example.app')
  let bundleIds: string[] | undefined
  if (body.bundle_ids !== undefined) {
    if (!Array.isArray(body.bundle_ids) || body.bundle_ids.length > MAX_SIGNING_BUNDLE_IDS)
      failSigning(400, 'invalid_parameter', `bundle_ids must be an array of at most ${MAX_SIGNING_BUNDLE_IDS} iOS bundle identifiers`)
    bundleIds = []
    for (const item of body.bundle_ids) {
      if (typeof item !== 'string' || !BUNDLE_ID_RE.test(item))
        failSigning(400, 'invalid_parameter', 'bundle_ids must contain valid iOS bundle identifiers such as com.example.app')
      bundleIds.push(item)
    }
  }
  await requireAppPermission(c, 'app.update_settings', appId)
  const result = await setupIosSigning(c, {
    appId,
    actor,
    distribution: body.distribution as IosDistribution | undefined,
    bundleId: body.bundle_id as string | undefined,
    bundleIds,
  })
  return c.json(result)
}
