import type { BundleEncryptOptions, EncryptResult } from '../schemas/bundle'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { intro, log, outro } from '@clack/prompts'
import { parse } from '@std/semver'
import { trackEvent } from '../analytics/track'
import { encryptChecksum, encryptChecksumV3, encryptChecksumV4, encryptSource, generateSessionKey, sha256Hex } from '../api/crypto'
import { checkAlerts } from '../api/update'
import { ensurePublicKeyFromPrivateKey, ensurePublicKeyInConfig } from '../recovery/public-key'
import { CliUserError } from '../shared/cli-user-error'
import { baseKeyV2, canPromptInteractively, findProjectRoot, formatError, getConfigForWrite, getInstalledVersion } from '../utils'
import { resolveChecksumSignatureFormat } from './checksum-signature'
import { requireChecksum, requireExistingZipPath, requireZipPath } from './validate-inputs'

export type { EncryptResult } from '../schemas/bundle'


function emitJsonError(error: unknown) {
  console.error(formatError(error))
}

function emitCliUserJsonError(error: CliUserError) {
  if (/^Zip not found at /i.test(error.message)) {
    emitJsonError({ error: 'zip_not_found', message: error.message })
    return
  }
  emitJsonError({ error: error.message })
}

export async function encryptZipInternal(
  zipPath: string,
  checksum: string,
  options: BundleEncryptOptions,
  silent = false,
): Promise<EncryptResult> {
  const { json } = options
  const shouldShowPrompts = !json && !silent

  if (shouldShowPrompts) {
    intro('Encryption')
    await checkAlerts()
  }

  try {
    requireZipPath(zipPath)
    checksum = requireChecksum(checksum)
    requireExistingZipPath(zipPath)

    const interactive = canPromptInteractively({ silent: json || silent })
    const userSuppliedPrivateKey = options.keyData !== undefined || options.key !== undefined
    const keyPath = options.key || baseKeyV2
    let privateKey = options.keyData || ''
    if (!privateKey && existsSync(keyPath))
      privateKey = readFileSync(keyPath, 'utf8')

    let extConfig = await getConfigForWrite()
    const hasPublicKeyInConfig = !!extConfig.config.plugins?.CapacitorUpdater?.publicKey

    if (!hasPublicKeyInConfig) {
      if (privateKey) {
        await ensurePublicKeyFromPrivateKey(privateKey, { silent: silent || json, json })
      }
      else if (!userSuppliedPrivateKey) {
        try {
          await ensurePublicKeyInConfig({ interactive, silent: silent || json, json })
        }
        catch (error) {
          if (!interactive && error instanceof Error
            && /missing public key|missing_public_key/i.test(error.message)
            && !(error instanceof CliUserError)) {
            throw new CliUserError(error.message)
          }
          throw error
        }
      }
      extConfig = await getConfigForWrite()
    }

    if (!privateKey && existsSync(keyPath))
      privateKey = readFileSync(keyPath, 'utf8')

    const hasPrivateKeyInConfig = !!extConfig.config.plugins?.CapacitorUpdater?.privateKey
    const refreshedHasPublicKey = !!extConfig.config.plugins?.CapacitorUpdater?.publicKey

    if (hasPrivateKeyInConfig && shouldShowPrompts)
      log.warning('There is still a privateKey in the config')

    if (!refreshedHasPublicKey && !(userSuppliedPrivateKey && !privateKey)) {
      if (!silent) {
        if (json)
          emitJsonError({ error: 'missing_public_key' })
        else
          log.warning('Warning: Missing Public Key in config')
      }
      throw new CliUserError('Missing public key in config')
    }

    if (!privateKey) {
      if (!silent) {
        if (json) {
          emitJsonError({ error: 'missing_key' })
        }
        else {
          log.warning(`Cannot find a private key at ${keyPath} or as a keyData option`)
          log.error('Error: Missing key')
        }
      }
      throw new Error('Missing private key')
    }

    if (privateKey && !privateKey.startsWith('-----BEGIN RSA PRIVATE KEY-----')) {
      if (!silent) {
        if (json)
          emitJsonError({ error: 'invalid_private_key' })
        else
          log.error('The private key provided is not a valid RSA Private key')
      }
      throw new Error('Invalid private key format')
    }

    const zipFile = readFileSync(zipPath)
    const { sessionKey, ivSessionKey } = generateSessionKey(privateKey)
    const encryptedData = encryptSource(zipFile, sessionKey, ivSessionKey)

    // Determine which checksum encryption to use based on updater version
    const root = findProjectRoot()
    const updaterVersion = await getInstalledVersion('@capgo/capacitor-updater', root, options.packageJson)
    let coerced
    try {
      coerced = updaterVersion ? parse(updaterVersion) : undefined
    }
    catch {
      coerced = undefined
    }

    // V4 for updater 9+ and 5.55.0+, 6.55.0+, 7.55.0+, 8.55.0+; V3 for older 5.30.0+, 6.30.0+, 7.30.0+ and 8; V2 for older updaters
    const signatureFormat = resolveChecksumSignatureFormat(coerced)
    if (signatureFormat === 'v4' && !/^[0-9a-f]{64}$/i.test(checksum))
      throw new CliUserError('@capgo/capacitor-updater 9+ (5.55.0+, 6.55.0+, 7.55.0+, 8.55.0+) needs the SHA-256 checksum of the zip to sign encrypted bundles. Create the zip with a SHA-256 checksum (not CRC32).')

    const encodedChecksum = signatureFormat === 'v4'
      ? encryptChecksumV4(checksum, sha256Hex(encryptedData), privateKey)
      : signatureFormat === 'v3'
        ? encryptChecksumV3(checksum, privateKey)
        : encryptChecksum(checksum, privateKey)

    if (shouldShowPrompts) {
      log.info(`Encrypting checksum with ${signatureFormat.toUpperCase()} (based on updater version ${updaterVersion || 'unknown'})`)
    }

    const filenameEncrypted = `${zipPath}_encrypted.zip`

    writeFileSync(filenameEncrypted, encryptedData)

    void trackEvent({ channel: 'bundle', event: 'Bundle Encrypted', tags: {} })

    if (!silent) {
      if (json) {
        // eslint-disable-next-line no-console
        console.log(JSON.stringify({
          checksum: encodedChecksum,
          filename: filenameEncrypted,
          ivSessionKey,
        }, null, 2))
      }
      else {
        log.success(`Encoded Checksum: ${encodedChecksum}`)
        log.success(`ivSessionKey: ${ivSessionKey}`)
        log.success(`Encrypted zip saved at ${filenameEncrypted}`)
        outro('Done ✅')
      }
    }

    return {
      checksum: encodedChecksum,
      filename: filenameEncrypted,
      ivSessionKey,
    }
  }
  catch (error) {
    if (error instanceof CliUserError) {
      if (!silent) {
        if (options.json)
          emitCliUserJsonError(error)
        else
          log.error(`Error: ${error.message}`)
      }
      throw error
    }

    if (!silent) {
      if (options.json)
        emitJsonError(error)
      else
        log.error(`Error encrypting zip file ${formatError(error)}`)
    }
    throw error instanceof Error ? error : new Error(String(error))
  }
}

export async function encryptZip(zipPath: string, checksum: string, options: BundleEncryptOptions) {
  await encryptZipInternal(zipPath, checksum, options, false)
}
