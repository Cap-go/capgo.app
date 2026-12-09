/**
 * Local free-Apple-ID (and paid-Apple-ID) iOS IPA re-signing & USB/Wi-Fi device installation.
 *
 * Commands:
 * - `capgo build ios devices`   — list USB & Wi-Fi paired iOS devices
 * - `capgo build ios install`   — re-sign an IPA (local file or Capgo build job) and install onto an iPhone
 * - `capgo build ios resign`    — re-sign an IPA locally and write the signed IPA to disk
 * - `capgo build ios refresh`   — list / renew 7-day free-Apple-ID sideloaded apps over USB or Wi-Fi
 *
 * Apple ID passwords & 2FA codes stay strictly on this machine and are never sent to Capgo.
 */

import type {
  FreeIosInstallRecord,
  IosInstallSuccessResult,
  IosTwoFactorAnswer,
  IosTwoFactorPrompt,
} from './ios-resign-helper'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { isCancel, log, password as promptPassword, select, spinner, text } from '@clack/prompts'
import { buildCliRequestHeaders } from '../analytics/cli-headers'
import { createCapgoClient, findSavedKeySilent, getConfig } from '../utils'
import { getBuilderAppId } from './app-id'
import {
  computeExpiryStatus,
  getFreeIosIpaCacheDir,
  loadFreeIosInstalls,
  missingHelperErrorMessage,
  recordFreeIosInstall,
  resolveIosResignHelperPath,
  runHelperDevices,
  runHelperInstall,
  runHelperResign,
} from './ios-resign-helper'

export interface IosDevicesCommandOptions {
  json?: boolean
  helperPath?: string
}

export interface IosInstallCommandOptions {
  job?: string
  appId?: string
  apikey?: string
  apiHost?: string
  appleId?: string
  udid?: string
  teamId?: string
  anisetteUrl?: string
  storageDir?: string
  revokeOldestCert?: boolean
  cacheIpa?: boolean
  json?: boolean
  helperPath?: string
  /** Pre-resolved download URL when chained right after `build request --install`. */
  outputUrl?: string
  /** Internal: suppress printing JSON when called from `iosRefreshCommand` so it emits one JSON envelope. */
  suppressJsonOutput?: boolean
}

export interface IosResignCommandOptions {
  output: string
  appleId?: string
  udid?: string
  deviceName?: string
  teamId?: string
  anisetteUrl?: string
  storageDir?: string
  revokeOldestCert?: boolean
  json?: boolean
  helperPath?: string
}

export interface IosRefreshCommandOptions {
  all?: boolean
  list?: boolean
  bundleId?: string
  udid?: string
  appleId?: string
  teamId?: string
  anisetteUrl?: string
  storageDir?: string
  revokeOldestCert?: boolean
  apikey?: string
  apiHost?: string
  json?: boolean
  helperPath?: string
}

function isInteractive(json?: boolean): boolean {
  return !json && process.stdin.isTTY === true && process.stdout.isTTY === true
}

function emitResultError(json: boolean | undefined, payload: { errorCode: string, message: string, hint?: string, devices?: unknown[] }): never {
  if (json) {
    console.log(JSON.stringify({ ok: false, ...payload }))
  }
  else {
    log.error(`❌ ${payload.message}`)
    if (payload.hint)
      log.info(`   ${payload.hint}`)
    if (Array.isArray(payload.devices) && payload.devices.length > 0) {
      log.info('')
      log.info('Connected iOS devices:')
      for (const dev of payload.devices as Array<{ udid: string, name?: string | null, connection: string, iosVersion?: string | null }>) {
        const version = dev.iosVersion ? ` (iOS ${dev.iosVersion})` : ''
        log.info(`  • ${dev.name || 'Unnamed iPhone'}${version} — ${dev.udid} [${dev.connection}]`)
      }
    }
  }
  process.exit(1)
}

async function resolveAppleCredentials(options: { appleId?: string, json?: boolean }): Promise<{ appleId: string, password: string }> {
  let appleId = (options.appleId ?? process.env.CAPGO_APPLE_ID ?? '').trim()
  let applePassword = process.env.CAPGO_APPLE_ID_PASSWORD ?? ''

  if (!appleId) {
    if (!isInteractive(options.json)) {
      emitResultError(options.json, {
        errorCode: 'MISSING_APPLE_CREDENTIALS',
        message: 'Apple ID email is required in non-interactive mode.',
        hint: 'Pass --apple-id <email> (or set CAPGO_APPLE_ID) and set CAPGO_APPLE_ID_PASSWORD locally. Credentials are never sent to Capgo.',
      })
    }
    const entered = await text({
      message: 'Apple ID email (free or paid — stays strictly local, never sent to Capgo):',
      placeholder: 'you@icloud.com',
      validate: value => (!value?.trim() || !value.includes('@') ? 'Enter a valid Apple ID email address' : undefined),
    })
    if (isCancel(entered))
      process.exit(1)
    appleId = String(entered).trim()
  }

  if (!applePassword) {
    if (!isInteractive(options.json)) {
      emitResultError(options.json, {
        errorCode: 'MISSING_APPLE_CREDENTIALS',
        message: 'Apple ID password is required in non-interactive mode.',
        hint: 'Set CAPGO_APPLE_ID_PASSWORD in your local environment (never sent to Capgo servers).',
      })
    }
    const entered = await promptPassword({
      message: `Apple ID password for ${appleId} (sent directly to Apple only):`,
      validate: value => (!value ? 'Password cannot be empty' : undefined),
    })
    if (isCancel(entered))
      process.exit(1)
    applePassword = String(entered)
  }

  return { appleId, password: applePassword }
}

async function promptTwoFactorInteractively(prompt: IosTwoFactorPrompt, json?: boolean): Promise<IosTwoFactorAnswer> {
  if (!isInteractive(json)) {
    return { action: 'abort' }
  }

  if (prompt.lastError)
    log.warn(`Apple 2FA note: ${prompt.lastError}`)

  if (prompt.numbers.length > 0 && (prompt.unknown || prompt.sms)) {
    const mode = await select({
      message: 'Choose Apple two-factor verification method:',
      options: [
        { value: 'code', label: 'Enter 6-digit code shown on your Apple device / SMS' },
        { value: 'devices', label: 'Send push code to trusted Apple devices' },
        ...prompt.numbers.map(n => ({
          value: `sms:${n.id}`,
          label: `Send SMS code to ${n.numberWithDialCode}`,
        })),
        { value: 'resend', label: 'Resend code' },
        { value: 'abort', label: 'Cancel' },
      ],
    })
    if (isCancel(mode) || mode === 'abort')
      return { action: 'abort' }
    if (mode === 'devices')
      return { action: 'devices' }
    if (mode === 'resend')
      return { action: 'resend' }
    if (typeof mode === 'string' && mode.startsWith('sms:'))
      return { action: 'sms', numberId: Number.parseInt(mode.slice(4), 10) }
  }

  const code = await text({
    message: 'Enter the 6-digit Apple two-factor verification code (or "r" to resend):',
    placeholder: '123456',
    validate: value => (!value?.trim() ? 'Enter the 6-digit code' : undefined),
  })
  if (isCancel(code))
    return { action: 'abort' }
  const trimmed = String(code).trim()
  if (trimmed.toLowerCase() === 'r')
    return { action: 'resend' }
  return { action: 'submit', code: trimmed }
}

async function fetchJobIpaDownloadUrl(params: {
  jobId: string
  appId?: string
  apikey?: string
  apiHost?: string
}): Promise<{ url: string, appId: string }> {
  let appId = params.appId?.trim()
  if (!appId) {
    try {
      const cfg = await getConfig(true)
      appId = getBuilderAppId(undefined, cfg.config, 'native', 'defined')
    }
    catch {
      // Ignore missing capacitor config if user passed --app-id.
    }
  }
  if (!appId) {
    throw new Error('Could not determine app ID. Pass --app-id <appId> or run inside your Capacitor project.')
  }

  const apikey = params.apikey ?? findSavedKeySilent()
  if (!apikey) {
    throw new Error('Missing Capgo API key. Run `npx @capgo/cli login` or pass --apikey <key>.')
  }

  const client = await createCapgoClient(apikey, params.apiHost, true)
  const host = client.apiHost
  const response = await fetch(
    `${host}/build/status?job_id=${encodeURIComponent(params.jobId)}&app_id=${encodeURIComponent(appId)}&platform=ios`,
    {
      headers: buildCliRequestHeaders({ authorization: apikey }),
    },
  )
  if (!response.ok) {
    const bodyText = await response.text().catch(() => '')
    throw new Error(`Failed to fetch build status for job ${params.jobId}: HTTP ${response.status} ${bodyText}`.trim())
  }

  const data = await response.json() as {
    status?: string
    saved_output?: { url?: string, kind?: string, expires_at?: string } | null
  }

  const downloadUrl = data.saved_output?.url
  if (!downloadUrl) {
    throw new Error(
      `Build job ${params.jobId} (status: ${data.status ?? 'unknown'}) has no downloadable IPA available. `
      + 'Ensure the build finished with --output-upload and the download link has not expired.',
    )
  }

  return { url: downloadUrl, appId }
}

async function downloadIpaToFile(url: string, destPath: string): Promise<void> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to download IPA from Capgo build output (HTTP ${response.status})`)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  writeFileSync(destPath, bytes)
}

function cacheUnsignedIpaForRefresh(sourcePath: string, key: string): string {
  const cacheDir = getFreeIosIpaCacheDir()
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(cacheDir, 0o700)
  }
  catch {
    // Ignore on Windows.
  }
  const safeKey = key.replace(/[^A-Za-z0-9._-]/g, '_')
  const targetPath = join(cacheDir, `${safeKey}.ipa`)
  copyFileSync(sourcePath, targetPath)
  try {
    chmodSync(targetPath, 0o600)
  }
  catch {
    // Ignore on Windows.
  }
  return targetPath
}

export async function iosDevicesCommand(options: IosDevicesCommandOptions = {}): Promise<void> {
  const helperPath = resolveIosResignHelperPath({ envPath: options.helperPath })
  if (!helperPath) {
    emitResultError(options.json, {
      errorCode: 'HELPER_NOT_INSTALLED',
      message: missingHelperErrorMessage(),
    })
  }

  const result = await runHelperDevices(helperPath)
  if (!result.ok) {
    emitResultError(options.json, result)
  }

  if (options.json) {
    console.log(JSON.stringify(result))
    return
  }

  if (result.devices.length === 0) {
    log.warn('No connected iOS devices found over USB or Wi-Fi.')
    log.info('Connect your iPhone with a USB cable (or enable Wi-Fi syncing in Finder/Apple Devices), unlock it, and tap Trust.')
    return
  }

  log.success(`Found ${result.devices.length} connected iOS device${result.devices.length === 1 ? '' : 's'}:`)
  for (const device of result.devices) {
    const version = device.iosVersion ? `iOS ${device.iosVersion}` : 'iOS'
    const model = device.productType ? ` · ${device.productType}` : ''
    log.info(`  • ${device.name || 'Unnamed iPhone'} (${version}${model}) [${device.connection}]`)
    log.info(`    UDID: ${device.udid}`)
  }
}

async function executeIosInstall(
  ipaArg: string | undefined,
  options: IosInstallCommandOptions = {},
): Promise<IosInstallSuccessResult & { cachedIpaPath?: string }> {
  const helperPath = resolveIosResignHelperPath({ envPath: options.helperPath })
  if (!helperPath) {
    emitResultError(options.json, {
      errorCode: 'HELPER_NOT_INSTALLED',
      message: missingHelperErrorMessage(),
    })
  }

  let tempDir: string | null = null
  let ipaPath = ipaArg?.trim() ? resolve(ipaArg.trim()) : ''
  let resolvedAppId = options.appId?.trim()

  try {
    if (!ipaPath && !options.job && !options.outputUrl) {
      emitResultError(options.json, {
        errorCode: 'MISSING_IPA',
        message: 'Provide an IPA path or --job <jobId> to install.',
        hint: 'Examples:\n  npx @capgo/cli build ios install ./App.ipa\n  npx @capgo/cli build ios install --job <jobId> --app-id <appId>',
      })
    }

    if (ipaPath && !existsSync(ipaPath)) {
      emitResultError(options.json, {
        errorCode: 'IPA_NOT_FOUND',
        message: `IPA or .app bundle not found at ${ipaPath}`,
      })
    }

    if (!ipaPath) {
      tempDir = mkdtempSync(join(tmpdir(), 'capgo-ios-install-'))
      const downloadedPath = join(tempDir, 'unsigned.ipa')
      const downloadSpin = options.json ? null : spinner()
      downloadSpin?.start('Downloading unsigned IPA from Capgo build output…')
      try {
        let downloadUrl = options.outputUrl
        if (!downloadUrl) {
          const fetched = await fetchJobIpaDownloadUrl({
            jobId: options.job!,
            appId: resolvedAppId,
            apikey: options.apikey,
            apiHost: options.apiHost,
          })
          downloadUrl = fetched.url
          resolvedAppId = fetched.appId
        }
        await downloadIpaToFile(downloadUrl, downloadedPath)
        downloadSpin?.stop('Downloaded unsigned IPA')
        ipaPath = downloadedPath
      }
      catch (err) {
        downloadSpin?.stop('Download failed')
        emitResultError(options.json, {
          errorCode: 'DOWNLOAD_FAILED',
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }

    const { appleId, password } = await resolveAppleCredentials({
      appleId: options.appleId,
      json: options.json,
    })

    const spin = options.json ? null : spinner()
    let spinnerRunning = false
    const startOrUpdate = (msg: string) => {
      if (!spin)
        return
      if (!spinnerRunning) {
        spin.start(msg)
        spinnerRunning = true
      }
      else {
        spin.message(msg)
      }
    }

    startOrUpdate('Preparing local iOS re-sign and install…')
    const result = await runHelperInstall(
      helperPath,
      {
        ipaPath,
        appleId,
        password,
        udid: options.udid,
        teamId: options.teamId,
        anisetteUrl: options.anisetteUrl,
        storageDir: options.storageDir,
        revokeOldestCert: options.revokeOldestCert,
      },
      {
        onProgress: (ev) => {
          startOrUpdate(`[${ev.percent}%] ${ev.message}`)
        },
        onTwoFactor: async (prompt) => {
          if (spin && spinnerRunning) {
            spin.stop('Two-factor authentication required by Apple')
            spinnerRunning = false
          }
          const answer = await promptTwoFactorInteractively(prompt, options.json)
          if (answer.action !== 'abort')
            startOrUpdate('Verifying two-factor code with Apple…')
          return answer
        },
      },
    )

    if (spin && spinnerRunning) {
      spin.stop(result.ok ? 'Installed on iPhone' : 'Install failed')
      spinnerRunning = false
    }

    if (!result.ok) {
      emitResultError(options.json, result)
    }

    // Cache a local copy of the unsigned IPA (when downloaded from a build job) so
    // `capgo build ios refresh` can re-sign it 6 days later after the R2 URL expires.
    let persistedIpaPath: string | undefined = ipaArg?.trim() ? resolve(ipaArg.trim()) : undefined
    if (!persistedIpaPath && options.cacheIpa !== false) {
      try {
        persistedIpaPath = cacheUnsignedIpaForRefresh(ipaPath, `${result.bundleId}-${options.job ?? 'latest'}`)
      }
      catch {
        // Non-fatal; user can still pass a new IPA later.
      }
    }

    const record: FreeIosInstallRecord = {
      bundleId: result.bundleId,
      signedBundleId: result.signedBundleId,
      appName: result.appName,
      ipaPath: persistedIpaPath,
      jobId: options.job,
      appId: resolvedAppId,
      deviceUdid: result.deviceUdid,
      deviceName: result.deviceName,
      appleId,
      teamId: result.teamId,
      installedAt: new Date().toISOString(),
      expiresAt: result.expiresAt,
    }
    recordFreeIosInstall(record)

    const summary = { ...result, cachedIpaPath: persistedIpaPath }
    if (options.json) {
      if (!options.suppressJsonOutput)
        console.log(JSON.stringify(summary))
      return summary
    }

    const expiry = computeExpiryStatus(result.expiresAt)
    log.success(`Installed "${result.appName}" onto ${result.deviceName} (${result.connection})!`)
    log.info(`  Signed Bundle ID: ${result.signedBundleId}`)
    log.info(`  Team ID:          ${result.teamId}${result.teamName ? ` (${result.teamName})` : ''}`)
    log.info(`  Valid until:      ${result.expiresAt} (${expiry.label})`)
    log.info('')
    log.info('First time installing with this Apple ID on this iPhone?')
    log.info('  1. Open Settings → General → VPN & Device Management → tap your Apple ID → Trust.')
    log.info('  2. On iOS 16+, enable Settings → Privacy & Security → Developer Mode (reboot once).')
    log.info('  3. Free Apple ID signatures expire after 7 days. Re-sign over USB or Wi-Fi anytime with:')
    log.info(`     npx @capgo/cli build ios refresh --bundle-id ${result.bundleId}`)
    return summary
  }
  finally {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }
}

export async function iosInstallCommand(ipaArg: string | undefined, options: IosInstallCommandOptions = {}): Promise<void> {
  await executeIosInstall(ipaArg, options)
}

export async function iosResignCommand(ipaArg: string, options: IosResignCommandOptions): Promise<void> {
  const helperPath = resolveIosResignHelperPath({ envPath: options.helperPath })
  if (!helperPath) {
    emitResultError(options.json, {
      errorCode: 'HELPER_NOT_INSTALLED',
      message: missingHelperErrorMessage(),
    })
  }

  const ipaPath = resolve(ipaArg)
  if (!existsSync(ipaPath)) {
    emitResultError(options.json, {
      errorCode: 'IPA_NOT_FOUND',
      message: `IPA or .app bundle not found at ${ipaPath}`,
    })
  }
  const outputPath = resolve(options.output)

  const { appleId, password } = await resolveAppleCredentials({
    appleId: options.appleId,
    json: options.json,
  })

  const spin = options.json ? null : spinner()
  let spinnerRunning = false
  const startOrUpdate = (msg: string) => {
    if (!spin)
      return
    if (!spinnerRunning) {
      spin.start(msg)
      spinnerRunning = true
    }
    else {
      spin.message(msg)
    }
  }

  startOrUpdate('Re-signing IPA locally with Apple ID…')
  const result = await runHelperResign(
    helperPath,
    {
      ipaPath,
      outputPath,
      appleId,
      password,
      udid: options.udid,
      deviceName: options.deviceName,
      teamId: options.teamId,
      anisetteUrl: options.anisetteUrl,
      storageDir: options.storageDir,
      revokeOldestCert: options.revokeOldestCert,
    },
    {
      onProgress: ev => startOrUpdate(`[${ev.percent}%] ${ev.message}`),
      onTwoFactor: async (prompt) => {
        if (spin && spinnerRunning) {
          spin.stop('Two-factor authentication required by Apple')
          spinnerRunning = false
        }
        const answer = await promptTwoFactorInteractively(prompt, options.json)
        if (answer.action !== 'abort')
          startOrUpdate('Verifying two-factor code with Apple…')
        return answer
      },
    },
  )

  if (spin && spinnerRunning) {
    spin.stop(result.ok ? 'Re-signed IPA written' : 'Re-sign failed')
  }

  if (!result.ok) {
    emitResultError(options.json, result)
  }

  if (options.json) {
    console.log(JSON.stringify(result))
    return
  }

  log.success(`Re-signed "${result.appName}" -> ${result.outputPath}`)
  log.info(`  Signed Bundle ID: ${result.signedBundleId}`)
  log.info(`  Team ID:          ${result.teamId}`)
  log.info(`  Valid until:      ${result.expiresAt}`)
}

export async function iosRefreshCommand(options: IosRefreshCommandOptions = {}): Promise<void> {
  const records = loadFreeIosInstalls()

  if (options.list || records.length === 0) {
    const annotated = records.map(r => ({ ...r, expiry: computeExpiryStatus(r.expiresAt) }))
    if (options.json) {
      console.log(JSON.stringify({ ok: true, installs: annotated }))
      return
    }
    if (annotated.length === 0) {
      log.info('No free-Apple-ID iOS installs tracked on this machine yet.')
      log.info('Install an unsigned build first with: npx @capgo/cli build ios install <path.ipa | --job <jobId>>')
      return
    }
    log.info('Tracked free-Apple-ID iOS installs (7-day signature window):')
    for (const item of annotated) {
      const marker = item.expiry.expired ? '🔴' : item.expiry.expiringSoon ? '🟡' : '🟢'
      log.info(`  ${marker} ${item.appName} (${item.bundleId}) on ${item.deviceName} [${item.deviceUdid}] — ${item.expiry.label}`)
      if (item.ipaPath)
        log.info(`     IPA: ${item.ipaPath}`)
    }
    return
  }

  const targets = records.filter((r) => {
    if (options.bundleId && r.bundleId !== options.bundleId && r.signedBundleId !== options.bundleId)
      return false
    if (options.udid && r.deviceUdid.toLowerCase() !== options.udid.toLowerCase())
      return false
    if (options.all || options.bundleId || options.udid)
      return true
    return computeExpiryStatus(r.expiresAt).expiringSoon
  })

  if (targets.length === 0) {
    if (options.json) {
      console.log(JSON.stringify({ ok: true, refreshed: [], message: 'No tracked installs are expiring within 48 hours. Pass --all to refresh everything.' }))
      return
    }
    log.success('All tracked free-Apple-ID installs have more than 48 hours remaining.')
    log.info('Pass --all to force re-signing all tracked apps, or --list to inspect expiry dates.')
    return
  }

  const refreshed: Array<IosInstallSuccessResult & { cachedIpaPath?: string }> = []
  for (const entry of targets) {
    const hasLocalIpa = entry.ipaPath && existsSync(entry.ipaPath)
    if (!hasLocalIpa && !entry.jobId) {
      emitResultError(options.json, {
        errorCode: 'MISSING_IPA_FOR_REFRESH',
        message: `Cannot refresh ${entry.appName} (${entry.bundleId}): cached IPA is missing and no build job ID was recorded.`,
        hint: 'Re-run `npx @capgo/cli build ios install <path.ipa>` with a fresh IPA.',
      })
    }

    const installed = await executeIosInstall(hasLocalIpa ? entry.ipaPath : undefined, {
      job: hasLocalIpa ? undefined : entry.jobId,
      appId: entry.appId,
      appleId: options.appleId ?? entry.appleId,
      udid: entry.deviceUdid,
      teamId: options.teamId ?? entry.teamId,
      anisetteUrl: options.anisetteUrl,
      storageDir: options.storageDir,
      revokeOldestCert: options.revokeOldestCert,
      apikey: options.apikey,
      apiHost: options.apiHost,
      json: options.json,
      suppressJsonOutput: options.json,
      helperPath: options.helperPath,
    })
    refreshed.push(installed)
  }

  if (options.json) {
    console.log(JSON.stringify({ ok: true, refreshed }))
  }
}
