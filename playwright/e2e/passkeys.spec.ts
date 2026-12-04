import type { Locator, Page } from '@playwright/test'
import { createHmac } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '../support/commands'
import { gotrue, localServiceKey, localSqlClient, localSupabaseAnonKey } from '../support/localSupabase'

// Dedicated seed users (supabase/seed.sql): this spec adds passkeys and a TOTP factor to them.
const PASSWORD = 'testtest'
const PASSKEY_USER = { id: 'c0ffee00-5a55-4e00-8a00-000000000001', email: 'passkey@capgo.app' }
const TOTP_USER = { id: 'c0ffee00-5a55-4e00-8a00-000000000002', email: 'passkey-totp@capgo.app' }
const SETTINGS_PATH = '/settings/account/security'
const SETTINGS_URL = /\/settings\/account\/security/
const LOGIN_PATH = `/login/?to=${encodeURIComponent(SETTINGS_PATH)}`

// RFC 6238 code (SHA-1, 30 s, 6 digits) for a base32 secret, like an authenticator app.
function totp(secret: string, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const char of secret.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
  const key = Buffer.from(bits.match(/.{8}/g)!.map(byte => Number.parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)))
  const hmac = createHmac('sha1', key).update(counter).digest()
  const offset = hmac[hmac.length - 1] & 0x0F
  return String((hmac.readUInt32BE(offset) & 0x7FFFFFFF) % 1_000_000).padStart(6, '0')
}

// PR screenshots, only with CAPGO_PR_SCREENSHOTS=1 (see AGENTS.md).
async function snapshot(target: Locator, name: string) {
  if (!process.env.CAPGO_PR_SCREENSHOTS)
    return
  const dir = resolve(process.cwd(), '.context/pr-screenshots')
  mkdirSync(dir, { recursive: true })
  await target.screenshot({ path: resolve(dir, `${name}.png`), animations: 'disabled' })
}

async function admin(method: string, path: string) {
  const { payload, error } = await gotrue(localServiceKey(), method, path)
  if (error)
    throw error
  return payload
}

// Remove what an earlier run left: TOTP factors and passkeys.
async function resetUser(id: string) {
  for (const factor of await admin('GET', `admin/users/${id}/factors`) ?? [])
    await admin('DELETE', `admin/users/${id}/factors/${factor.id}`)
  for (const passkey of await admin('GET', `admin/users/${id}/passkeys`) ?? [])
    await admin('DELETE', `admin/users/${id}/passkeys/${passkey.id}`)
}

// Enrolls and verifies a TOTP factor through the auth API; returns its secret.
async function enrollTotp({ id, email }: { id: string, email: string }) {
  // Capgo only lets a user enroll TOTP shortly after an email OTP check (see ManageTwoFactor.vue).
  const { error } = await localSqlClient().from('user_security').upsert({ user_id: id, email_otp_verified_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error)
    throw error
  const call = async (method: string, path: string, body: unknown, jwt?: string) => {
    const { payload, error } = await gotrue(localSupabaseAnonKey, method, path, body, jwt)
    if (error)
      throw error
    return payload
  }
  const { access_token: token } = await call('POST', 'token?grant_type=password', { email, password: PASSWORD, gotrue_meta_security: {} })
  const factor = await call('POST', 'factors', { factor_type: 'totp', friendly_name: 'e2e' }, token)
  const challenge = await call('POST', `factors/${factor.id}/challenge`, {}, token)
  await call('POST', `factors/${factor.id}/verify`, { challenge_id: challenge.id, code: totp(factor.totp.secret) }, token)
  return factor.totp.secret as string
}

// A platform authenticator with resident keys and user verification, like Touch ID.
async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
}

async function signInWithPassword(page: Page, email: string, totpSecret?: string) {
  await page.goto(LOGIN_PATH)
  await page.fill('[data-test="email"]', email)
  await page.locator('[data-test="submit"]').waitFor({ state: 'visible', timeout: 10_000 })
  await page.fill('[data-test="password"]', PASSWORD)
  await page.click('[data-test="submit"]')
  if (totpSecret)
    await enterTotp(page, totpSecret)
  await page.waitForURL(SETTINGS_URL, { timeout: 30_000 })
}

async function enterTotp(page: Page, secret: string) {
  await expect(page.locator('[data-test="verify"]')).toBeVisible({ timeout: 15_000 })
  // Next time step: GoTrue accepts one step of skew, and it differs from the code used to enroll.
  await page.fill('[data-test="2fa-code"]', totp(secret, Date.now() + 30_000))
  await page.click('[data-test="verify"]')
}

// A fresh browser state: the console keeps its session in localStorage only.
async function signOutLocally(page: Page) {
  await page.evaluate(() => localStorage.removeItem('capgo.console.auth'))
  await page.goto(LOGIN_PATH)
}

async function addPasskey(page: Page) {
  const section = page.locator('[data-test="passkeys-section"]')
  await expect(section).toBeVisible({ timeout: 15_000 })
  await section.locator('[data-test="add-passkey"]').click()
  await expect(section.locator('[data-test="passkey-row"]')).toHaveCount(1)
  return section
}

test.describe('Passkeys', () => {
  test.beforeEach(async () => {
    await resetUser(PASSKEY_USER.id)
    await resetUser(TOTP_USER.id)
  })

  test.afterEach(async () => {
    await resetUser(PASSKEY_USER.id)
    await resetUser(TOTP_USER.id)
  })

  test('adds a passkey in settings, signs in with it, then renames and deletes it', async ({ page }) => {
    await addVirtualAuthenticator(page)
    await signInWithPassword(page, PASSKEY_USER.email)
    await expect(page.locator('[data-test="passkeys-empty"]')).toBeVisible({ timeout: 15_000 })
    await addPasskey(page)

    await signOutLocally(page)
    await snapshot(page.locator('[data-test="login-form"]'), 'passkey-login')
    await page.locator('[data-test="passkey-login-button"]').click()
    // The accepted animation (fingerprint to check mark) plays before the redirect.
    await expect(page.locator('[data-test="passkey-login-button"]')).toHaveAttribute('data-passkey-accepted', 'true', { timeout: 15_000 })
    await page.waitForURL(SETTINGS_URL, { timeout: 30_000 })

    const section = page.locator('[data-test="passkeys-section"]')
    const row = section.locator('[data-test="passkey-row"]')
    await expect(row).toHaveCount(1, { timeout: 15_000 })
    await expect(row).not.toContainText('Never used')
    await snapshot(section, 'passkeys-settings')

    await row.locator('[data-test="passkey-rename"]').click()
    await row.locator('[data-test="passkey-name-input"]').fill('Work laptop')
    await row.locator('[data-test="passkey-name-save"]').click()
    await expect(row.locator('[data-test="passkey-name"]')).toHaveText('Work laptop')

    await row.locator('[data-test="passkey-delete"]').click()
    await page.locator('[data-test="confirm-button"]').click()
    await expect(section.locator('[data-test="passkeys-empty"]')).toBeVisible()
  })

  test('a user with TOTP still enters the code after signing in with a passkey', async ({ page }) => {
    const secret = await enrollTotp(TOTP_USER)
    await addVirtualAuthenticator(page)
    // Adding a passkey needs an aal2 session, so this sign-in goes through the TOTP step.
    await signInWithPassword(page, TOTP_USER.email, secret)
    await addPasskey(page)

    await signOutLocally(page)
    await page.locator('[data-test="passkey-login-button"]').click()
    await enterTotp(page, secret)
    await page.waitForURL(SETTINGS_URL, { timeout: 30_000 })
  })
})
