import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { McpContext } from './oauth_shared.ts'
import { Hono } from 'hono/tiny'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { isIPRateLimited, recordFailedAuth } from '../utils/rate_limit.ts'
import { getEnv } from '../utils/utils.ts'
import {
  AGENT_POLL_INTERVAL_SECONDS,
  AGENT_REGISTRATION_TTL_SECONDS,
  AGENT_USER_CODE_TTL_SECONDS,
  createClaimKeyPair,
  generateUserCode,
  newClaimAttemptToken,
  newClaimToken,
  normalizeLoginHint,
  openWithClaimToken,
} from './agent_identity_utils.ts'
import { getClientIpHash, getIssuer, insertWithIpLimit, oauthError, readParams, withPg } from './oauth_shared.ts'
import { MCP_OAUTH_SCOPE, sha256Hex } from './oauth_utils.ts'
import {
  clearStaleAgentIdentityIpHashes,
  deleteExpiredAgentIdentityApikeys,
  deleteExpiredAgentIdentityRegistrations,
  exchangeApprovedAgentIdentityRegistration,
  getAgentIdentityRegistrationByClaimTokenHash,
  insertAgentIdentityRegistration,
  lockExpiredAgentIdentityApikeyPrincipals,
  recordAgentIdentityPoll,
  refreshAgentIdentityClaimAttempt,
} from './queries.generated.ts'

/**
 * auth.md agent registration (https://capgo.app/auth.md, protocol https://workos.com/auth-md v0.6).
 *
 * Capgo implements the service_auth method: the agent registers with the user's email, the user signs
 * in to the console, picks organizations and types the six-digit user_code, and the agent polls the
 * token endpoint with the claim grant. The access token is a regular Capgo API key minted by the user
 * on the console page, so RBAC, org API key policies and revocation all reuse the API key system.
 * Anonymous and ID-JAG registration are not offered: every Capgo action needs a user account.
 */
export const AGENT_IDENTITY_PATH = '/agent/identity'
export const AGENT_CLAIM_PAGE_PATH = '/agent/claim'
export const AGENT_AUTH_SKILL_URL = 'https://capgo.app/auth.md'
const LEGACY_VERIFIED_EMAIL_ASSERTION = 'verified_email'

const REGISTRATION_RATE_LIMIT = { limit: 10, windowSeconds: 60 * 60 }

/**
 * Registration endpoints live on the issuer origin (https://capgo.app in production, which forwards them
 * to this worker), so they share the origin of the auth.md document and of the metadata that lists them.
 */
function agentIdentityOrigin(c: Context): string {
  return getIssuer(c)
}

export function agentAuthMetadata(c: Context) {
  const identityEndpoint = `${agentIdentityOrigin(c)}${AGENT_IDENTITY_PATH}`
  const claimEndpoint = `${identityEndpoint}/claim`
  return {
    skill: AGENT_AUTH_SKILL_URL,
    identity_endpoint: identityEndpoint,
    claim_endpoint: claimEndpoint,
    // auth.md v0.1 names (register_uri / claim_uri, verified_email under identity_assertion), still read by
    // older agents and scanners. They describe the same endpoints and the same email-based flow.
    register_uri: identityEndpoint,
    claim_uri: claimEndpoint,
    identity_types_supported: ['service_auth', 'identity_assertion'],
    identity_assertion: {
      assertion_types_supported: [LEGACY_VERIFIED_EMAIL_ASSERTION],
      credential_types_supported: ['urn:ietf:params:oauth:token-type:access_token'],
    },
  }
}

/** Profile-specific error body at /agent/identity (auth.md "Errors"). */
function agentError(c: McpContext, status: 400 | 404 | 410 | 429 | 500 | 503, error: string, description: string) {
  c.header('Cache-Control', 'no-store')
  return c.json({ error, error_description: description }, status)
}

function getWebAppUrl(c: McpContext): string {
  return getEnv(c, 'WEBAPP_URL').replace(/\/+$/, '')
}

interface ClaimAttempt {
  claimAttemptToken: string
  userCode: string
  claimAttemptTokenHash: string
  userCodeHash: string
}

async function newClaimAttempt(): Promise<ClaimAttempt> {
  const claimAttemptToken = newClaimAttemptToken()
  const userCode = generateUserCode()
  return {
    claimAttemptToken,
    userCode,
    claimAttemptTokenHash: await sha256Hex(claimAttemptToken),
    userCodeHash: await sha256Hex(userCode),
  }
}

function claimBlock(webAppUrl: string, attempt: ClaimAttempt) {
  return {
    user_code: attempt.userCode,
    expires_in: AGENT_USER_CODE_TTL_SECONDS,
    verification_uri: `${webAppUrl}${AGENT_CLAIM_PAGE_PATH}?claim_attempt_token=${encodeURIComponent(attempt.claimAttemptToken)}`,
    interval: AGENT_POLL_INTERVAL_SECONDS,
  }
}

export const app = new Hono<MiddlewareKeyVariables>()

// ---------------------------------------------------------------------------
// Step 3: register. Only service_auth is enabled.
// ---------------------------------------------------------------------------
app.post(AGENT_IDENTITY_PATH, async (c) => {
  const params = await readParams(c)
  if (params.type === 'anonymous')
    return agentError(c, 400, 'anonymous_not_enabled', 'Capgo does not offer anonymous registration: every action needs a Capgo account. Use service_auth with the user\'s email.')
  // Before v0.6 the same email flow was sent as an identity_assertion of type verified_email.
  const legacyVerifiedEmail = params.type === 'identity_assertion' && params.assertion_type === LEGACY_VERIFIED_EMAIL_ASSERTION
  if (params.type === 'identity_assertion' && !legacyVerifiedEmail)
    return agentError(c, 400, 'issuer_not_enabled', 'Capgo does not trust any ID-JAG provider yet. Use service_auth with the user\'s email.')
  if (params.type !== 'service_auth' && !legacyVerifiedEmail)
    return agentError(c, 400, 'invalid_request', 'type must be service_auth')
  const loginHint = normalizeLoginHint(legacyVerifiedEmail ? params.assertion : params.login_hint)
  if (!loginHint)
    return agentError(c, 400, 'invalid_login_hint', `${legacyVerifiedEmail ? 'assertion' : 'login_hint'} must be the user's email address`)

  const webAppUrl = getWebAppUrl(c)
  if (!webAppUrl) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'agent_identity_missing_webapp_url' })
    return agentError(c, 503, 'temporarily_unavailable', 'Agent registration is not configured')
  }

  const claimToken = newClaimToken()
  const ipHash = await getClientIpHash(c)
  const created = await insertWithIpLimit(c, 'agent_identity_registrations', ipHash, REGISTRATION_RATE_LIMIT, async (tx) => {
    // Key generation runs only after the per-IP limit passed, so rejected floods cost no crypto work.
    const [keys, attempt, claimTokenHash] = await Promise.all([createClaimKeyPair(claimToken), newClaimAttempt(), sha256Hex(claimToken)])
    // An approved registration the agent never collected left a live key behind: revoke it with the row.
    // API-key principals first: deleting a key row deletes its bindings.
    await lockExpiredAgentIdentityApikeyPrincipals.run(tx, {})
    await deleteExpiredAgentIdentityApikeys.run(tx, {})
    await deleteExpiredAgentIdentityRegistrations.run(tx, {})
    // IP hashes only feed the hourly registration limit: drop them once they are a day old.
    await clearStaleAgentIdentityIpHashes.run(tx, {})
    const row = await insertAgentIdentityRegistration.run(tx, {
      loginHint,
      claimTokenHash,
      publicKey: keys.publicKey,
      encryptedPrivateKey: keys.encryptedPrivateKey,
      claimAttemptTokenHash: attempt.claimAttemptTokenHash,
      userCodeHash: attempt.userCodeHash,
      userCodeTtlSeconds: AGENT_USER_CODE_TTL_SECONDS,
      ipHash: ipHash ?? null,
      registrationTtlSeconds: AGENT_REGISTRATION_TTL_SECONDS,
    })
    return { row, attempt }
  })
  if (!created)
    return agentError(c, 429, 'rate_limited', 'Too many registrations, try again later')
  const { row, attempt } = created

  cloudlog({ requestId: c.get('requestId'), message: 'agent_identity_registered', registrationId: row.id })
  c.header('Cache-Control', 'no-store')
  return c.json({
    registration_id: `reg_${row.id}`,
    registration_type: 'service_auth',
    claim_url: `${agentIdentityOrigin(c)}${AGENT_IDENTITY_PATH}/claim`,
    claim_token: claimToken,
    claim_token_expires: new Date(row.expires_at).toISOString(),
    post_claim_scopes: [MCP_OAUTH_SCOPE],
    claim: claimBlock(webAppUrl, attempt),
  })
})

// ---------------------------------------------------------------------------
// Step 4a: mint a fresh user_code when the previous one expired. The email must match the registration.
// ---------------------------------------------------------------------------
app.post(`${AGENT_IDENTITY_PATH}/claim`, async (c) => {
  // Invalid claim tokens count as failed auth: stop flagged IPs before parsing or querying.
  if ((await isIPRateLimited(c)).limited)
    return agentError(c, 429, 'rate_limited', 'Too many failed attempts, try again later')
  const params = await readParams(c)
  const claimToken = params.claim_token ?? ''
  const email = normalizeLoginHint(params.email)
  if (!claimToken || !email)
    return agentError(c, 400, 'invalid_request', 'claim_token and email are required')
  const webAppUrl = getWebAppUrl(c)
  if (!webAppUrl)
    return agentError(c, 503, 'temporarily_unavailable', 'Agent registration is not configured')

  const claimTokenHash = await sha256Hex(claimToken)
  const attempt = await newClaimAttempt()
  const result = await withPg(c, async (pg) => {
    const registration = await getAgentIdentityRegistrationByClaimTokenHash.run(pg, { claimTokenHash })
    if (!registration || registration.login_hint !== email)
      return { error: 'invalid_claim_token' as const }
    if (registration.expired)
      return { error: 'claim_expired' as const }
    if (registration.status !== 'pending')
      return { error: 'claimed_or_in_flight' as const }
    const updated = await refreshAgentIdentityClaimAttempt.run(pg, {
      id: registration.id,
      claimAttemptTokenHash: attempt.claimAttemptTokenHash,
      userCodeHash: attempt.userCodeHash,
      userCodeTtlSeconds: AGENT_USER_CODE_TTL_SECONDS,
    })
    return updated ? { id: registration.id, expiresAt: updated.expires_at } : { error: 'claimed_or_in_flight' as const }
  })

  if ('error' in result) {
    if (result.error === 'invalid_claim_token') {
      await recordFailedAuth(c)
      return agentError(c, 400, 'invalid_claim_token', 'claim_token is unknown or does not match this email. Register again.')
    }
    if (result.error === 'claim_expired')
      return agentError(c, 410, 'claim_expired', 'The registration expired before it was claimed. Register again.')
    return agentError(c, 400, 'claimed_or_in_flight', 'This registration was already approved, denied or exchanged.')
  }

  c.header('Cache-Control', 'no-store')
  return c.json({
    registration_id: `reg_${result.id}`,
    claim_attempt_id: `cla_${attempt.claimAttemptTokenHash.slice(0, 24)}`,
    status: 'initiated',
    expires_at: new Date(result.expiresAt).toISOString(),
    claim_attempt: claimBlock(webAppUrl, attempt),
  })
})

// ---------------------------------------------------------------------------
// Step 4c: claim grant at the token endpoint (RFC 8628 §3.5 error vocabulary).
// ---------------------------------------------------------------------------
export async function handleAgentClaimGrant(c: McpContext, params: Record<string, string>) {
  const claimToken = params.claim_token ?? ''
  if (!claimToken)
    return oauthError(c, 400, 'invalid_request', 'claim_token is required')
  const claimTokenHash = await sha256Hex(claimToken)

  const outcome = await withPg(c, async (pg) => {
    // Atomically take the approved key out: FOR UPDATE makes a concurrent poll re-check the status and miss.
    const exchanged = await exchangeApprovedAgentIdentityRegistration.run(pg, { claimTokenHash })
    if (exchanged)
      return { kind: 'approved' as const, row: exchanged }

    // Record the poll, comparing against the previous poll time for slow_down.
    const row = await recordAgentIdentityPoll.run(pg, {
      claimTokenHash,
      pollIntervalSeconds: AGENT_POLL_INTERVAL_SECONDS - 1,
    })
    return { kind: 'state' as const, row }
  })

  if (outcome.kind === 'approved') {
    const accessToken = await openWithClaimToken(outcome.row.encrypted_token ?? '', outcome.row.encrypted_private_key, claimToken)
    if (!accessToken) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'agent_identity_token_open_failed', registrationId: outcome.row.id })
      return oauthError(c, 400, 'invalid_grant', 'The claimed credential could not be opened. Register again.')
    }
    const expiresIn = outcome.row.apikey_expires_at
      ? Math.max(0, Math.floor((new Date(outcome.row.apikey_expires_at).getTime() - Date.now()) / 1000))
      : undefined
    cloudlog({ requestId: c.get('requestId'), message: 'agent_identity_token_issued', registrationId: outcome.row.id })
    c.header('Cache-Control', 'no-store')
    c.header('Pragma', 'no-cache')
    return c.json({
      access_token: accessToken,
      token_type: 'Bearer',
      scope: MCP_OAUTH_SCOPE,
      ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
    })
  }

  const row = outcome.row
  if (!row || row.status === 'exchanged') {
    await recordFailedAuth(c)
    return oauthError(c, 400, 'invalid_grant', 'claim_token is invalid or was already exchanged. Register again.')
  }
  if (row.status === 'denied')
    return oauthError(c, 400, 'access_denied', 'The user denied the registration')
  if (row.expired || row.code_expired)
    return oauthError(c, 400, 'expired_token', 'The user_code or the registration expired. Call the claim endpoint for a fresh user_code, or register again.')
  if (row.polled_too_fast)
    return oauthError(c, 400, 'slow_down', `Poll at most every ${AGENT_POLL_INTERVAL_SECONDS} seconds`)
  return oauthError(c, 400, 'authorization_pending', 'The user has not completed the claim yet')
}
