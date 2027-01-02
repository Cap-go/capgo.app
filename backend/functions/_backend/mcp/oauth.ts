import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { McpContext } from './oauth_shared.ts'
import { Hono } from 'hono/tiny'
import { markHostedMcpConnected } from '../utils/ai_onboarding_agent.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { isIPRateLimited, recordFailedAuth } from '../utils/rate_limit.ts'
import { getEnv } from '../utils/utils.ts'
import { agentAuthMetadata, app as agentIdentityApp, handleAgentClaimGrant } from './agent_identity.ts'
import { AGENT_AUTH_CLAIM_GRANT } from './agent_identity_utils.ts'
import { withPgTransaction } from '../utils/pg.ts'
import { getApiOrigin, getClientIpHash, getIssuer, getRequestOrigin, getResourceUrl, insertWithIpLimit, MCP_OAUTH_PATH, MCP_PATH, oauthError, readParams, withPg } from './oauth_shared.ts'
import {
  buildRedirectUrl,
  decryptWithCode,
  encryptWithCode,
  getPinnedClientMetadata,
  isAllowedRedirectUri,
  isClientIdMetadataUrl,
  isValidCodeChallenge,
  MCP_OAUTH_REQUEST_TTL_SECONDS,
  MCP_OAUTH_SCOPE,
  randomToken,
  redirectUriMatches,
  sanitizeClientName,
  sha256Hex,
  timingSafeEqual,
  verifyPkceS256,
} from './oauth_utils.ts'
import {
  consumeMcpOauthAuthorizationCode,
  deleteApikeyById,
  deleteExpiredMcpOauthRequests,
  deleteMcpOrAgentApikeyByToken,
  deleteUnusedMcpOauthClients,
  extendMcpOauthApikeyExpiry,
  getMcpOauthClientById,
  insertMcpOauthClient,
  insertMcpOauthRequest,
  lockMcpApikeyPrincipalsByToken,
  lockMcpOauthGrantsByApikey,
  lockMcpOauthGrantsByRefreshToken,
  lockMcpOauthRefreshGrant,
  rotateMcpOauthRefreshToken,
  setMcpOauthRefreshToken,
  touchMcpOauthClientLastUsed,
} from './queries.generated.ts'

export { getApiOrigin, getIssuer, getResourceUrl, MCP_OAUTH_PATH, MCP_PATH }

export interface McpOAuthClient {
  client_id: string
  client_name: string
  client_uri: string | null
  logo_uri: string | null
  redirect_uris: string[]
}

export const CONSENT_PAGE_PATH = '/oauth/authorize'

export function getProtectedResourceMetadataUrl(c: Context): string {
  return `${getApiOrigin(c)}/.well-known/oauth-protected-resource${MCP_PATH}`
}

function authorizationServerMetadata(c: Context) {
  const apiOrigin = getApiOrigin(c)
  return {
    issuer: getIssuer(c),
    authorization_endpoint: `${apiOrigin}${MCP_OAUTH_PATH}/authorize`,
    token_endpoint: `${apiOrigin}${MCP_OAUTH_PATH}/token`,
    registration_endpoint: `${apiOrigin}${MCP_OAUTH_PATH}/register`,
    revocation_endpoint: `${apiOrigin}${MCP_OAUTH_PATH}/revoke`,
    scopes_supported: [MCP_OAUTH_SCOPE],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token', AGENT_AUTH_CLAIM_GRANT],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: 'https://capgo.app/docs/ai/mcp/',
    // auth.md agent registration (https://capgo.app/auth.md).
    agent_auth: agentAuthMetadata(c),
  }
}

function protectedResourceMetadata(c: Context) {
  return {
    resource: getResourceUrl(c),
    resource_name: 'Capgo',
    authorization_servers: [getIssuer(c)],
    bearer_methods_supported: ['header'],
    scopes_supported: [MCP_OAUTH_SCOPE],
    resource_documentation: 'https://capgo.app/docs/ai/mcp/',
  }
}

const METADATA_DOCUMENT_MAX_BYTES = 64 * 1024
// Refresh tokens: each refresh extends the API key by the lifetime chosen at consent (1 hour to 90 days).
const MIN_REFRESH_LIFETIME_SECONDS = 60 * 60
const MAX_REFRESH_LIFETIME_SECONDS = 90 * 86_400
// A refresh token keeps working this long after its access token expires, then the user signs in again.
const REFRESH_TOKEN_GRACE_SECONDS = 30 * 86_400
// Advertise expiry a little early so clients refresh while the key still validates everywhere.
const ACCESS_TOKEN_EXPIRY_MARGIN_SECONDS = 5 * 60
// Unauthenticated endpoints that insert rows: generous for real clients, tight enough to stop floods.
const REGISTER_RATE_LIMIT = { limit: 20, windowSeconds: 60 * 60 }
const AUTHORIZE_RATE_LIMIT = { limit: 60, windowSeconds: 60 * 10 }

/** Read a response body but stop (and fail) as soon as it exceeds maxBytes. */
async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > maxBytes)
    return null
  const reader = response.body?.getReader()
  if (!reader)
    return ''
  const decoder = new TextDecoder()
  let received = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      break
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** Resolve a Client ID Metadata Document (the MCP 2025-11-25 preferred client identification). */
async function fetchClientMetadataDocument(c: McpContext, clientId: string): Promise<McpOAuthClient | null> {
  const live = await fetchLiveClientMetadataDocument(c, clientId)
  if (live)
    return live
  const pinned = getPinnedClientMetadata(clientId)
  if (!pinned)
    return null
  cloudlog({ requestId: c.get('requestId'), message: 'mcp_oauth_client_metadata_pinned_fallback', clientId })
  return { client_id: clientId, ...pinned }
}

async function fetchLiveClientMetadataDocument(c: McpContext, clientId: string): Promise<McpOAuthClient | null> {
  try {
    const response = await fetch(clientId, {
      headers: { 'accept': 'application/json', 'user-agent': 'Capgo-MCP-OAuth/1.0 (+https://capgo.app/docs/ai/mcp/)' },
      // Cloudflare Workers reject redirect: 'error' (only 'follow' | 'manual'); a 3xx is treated as a failure below.
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      cloudlog({ requestId: c.get('requestId'), message: 'mcp_oauth_client_metadata_fetch_status', clientId, status: response.status })
      return null
    }
    const text = await readBoundedText(response, METADATA_DOCUMENT_MAX_BYTES)
    if (text === null)
      return null
    const doc = JSON.parse(text) as Record<string, unknown>
    if (doc.client_id !== clientId || !Array.isArray(doc.redirect_uris))
      return null
    const redirectUris = doc.redirect_uris.filter(isAllowedRedirectUri)
    if (redirectUris.length === 0)
      return null
    return {
      client_id: clientId,
      client_name: sanitizeClientName(doc.client_name, new URL(clientId).hostname),
      client_uri: typeof doc.client_uri === 'string' ? doc.client_uri : null,
      logo_uri: typeof doc.logo_uri === 'string' ? doc.logo_uri : null,
      redirect_uris: redirectUris,
    }
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'mcp_oauth_client_metadata_fetch_failed', clientId, error: error instanceof Error ? error.message : String(error) })
    return null
  }
}

async function resolveClient(c: McpContext, clientId: string): Promise<McpOAuthClient | null> {
  if (!clientId || clientId.length > 2000)
    return null
  if (isClientIdMetadataUrl(clientId))
    return fetchClientMetadataDocument(c, clientId)
  return withPg(c, async (pg) => {
    const row = await getMcpOauthClientById.run(pg, { clientId })
    if (!row)
      return null
    return {
      ...row,
      redirect_uris: row.redirect_uris.filter((uri): uri is string => uri !== null),
    }
  })
}

export const app = new Hono<MiddlewareKeyVariables>()

app.route('/', agentIdentityApp)

// ---------------------------------------------------------------------------
// Discovery (RFC 9728 protected resource metadata + RFC 8414 authorization server metadata).
// Clients probe both the path-suffixed and root variants, so serve all of them.
// ---------------------------------------------------------------------------
app.get('/.well-known/oauth-protected-resource', c => c.json(protectedResourceMetadata(c)))
app.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, c => c.json(protectedResourceMetadata(c)))

/**
 * RFC 8414 §3.3: metadata is only valid at the issuer's own well-known URL. When the issuer is another origin
 * (production: https://capgo.app), that origin serves it and this API answers 404 here.
 */
function wellKnownAuthorizationServerMetadata(c: McpContext) {
  if (getIssuer(c) !== getRequestOrigin(c))
    return oauthError(c, 404, 'not_found', `Authorization server metadata is published by the issuer: ${getIssuer(c)}/.well-known/oauth-authorization-server`)
  return c.json(authorizationServerMetadata(c))
}
app.get('/.well-known/oauth-authorization-server', wellKnownAuthorizationServerMetadata)
app.get(`/.well-known/oauth-authorization-server${MCP_PATH}`, wellKnownAuthorizationServerMetadata)
// Source the issuer origin (capgo.app) serves at its own /.well-known/oauth-authorization-server.
app.get(`${MCP_OAUTH_PATH}/metadata`, c => c.json(authorizationServerMetadata(c)))

// OpenAI plugin domain verification: the dashboard issues a token that must be served verbatim
// (plain text, no JSON) from the MCP hostname before the server can be connected.
app.get('/.well-known/openai-apps-challenge', (c) => {
  const token = getEnv(c, 'OPENAI_APPS_CHALLENGE_TOKEN').trim()
  c.header('Cache-Control', 'no-store')
  if (!token)
    return c.text('Not found', 404)
  return c.text(token)
})

// Muse connector domain verification. Muse fetches
// `/.well-known/muse-challenge/<token>` with no credentials and requires HTTP 200
// whose body is only `muse-challenge=<token>`. The baked-in token expires 2026-12-02.
// Set MUSE_CHALLENGE_TOKEN to publish a later challenge without a code change.
const MUSE_CHALLENGE_TOKEN = '4da517a9663c456b785515ffaf40adbc4279ae7f4ebb360ad66ecf2664345878'

app.get('/.well-known/muse-challenge/:token', (c) => {
  const configured = getEnv(c, 'MUSE_CHALLENGE_TOKEN').trim()
  const expected = configured || MUSE_CHALLENGE_TOKEN
  const token = c.req.param('token')
  c.header('Cache-Control', 'no-store')
  if (!expected || token !== expected)
    return c.text('Not found', 404)
  return c.text(`muse-challenge=${expected}`)
})

// ---------------------------------------------------------------------------
// RFC 7591 Dynamic Client Registration (public clients only, PKCE required).
// ---------------------------------------------------------------------------
app.post(`${MCP_OAUTH_PATH}/register`, async (c) => {
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
  if (!body || typeof body !== 'object')
    return oauthError(c, 400, 'invalid_client_metadata', 'Expected a JSON body')

  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : []
  if (redirectUris.length === 0 || redirectUris.length > 20)
    return oauthError(c, 400, 'invalid_redirect_uri', 'redirect_uris must contain between 1 and 20 URIs')
  if (!redirectUris.every(isAllowedRedirectUri))
    return oauthError(c, 400, 'invalid_redirect_uri', 'redirect_uris must be https, http on localhost, or a private-use scheme, without fragment')

  const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code', 'refresh_token']
  if (!grantTypes.includes('authorization_code') || grantTypes.some(grant => grant !== 'authorization_code' && grant !== 'refresh_token'))
    return oauthError(c, 400, 'invalid_client_metadata', 'Only the authorization_code and refresh_token grants are supported')

  const clientName = sanitizeClientName(body.client_name, 'MCP client')
  const clientUri = typeof body.client_uri === 'string' && body.client_uri.startsWith('https://') ? body.client_uri.slice(0, 2000) : null
  const logoUri = typeof body.logo_uri === 'string' && body.logo_uri.startsWith('https://') ? body.logo_uri.slice(0, 2000) : null
  const clientId = `mcp_${randomToken(24)}`

  const ipHash = await getClientIpHash(c)
  const createdAt = await insertWithIpLimit(c, 'mcp_oauth_clients', ipHash, REGISTER_RATE_LIMIT, async (client) => {
    // Abandoned registrations are never used for a token; keep the table small.
    await deleteUnusedMcpOauthClients.run(client, {})
    const row = await insertMcpOauthClient.run(client, {
      clientId,
      clientName,
      clientUri: clientUri ?? null,
      logoUri: logoUri ?? null,
      redirectUris: redirectUris as string[],
      ipHash: ipHash ?? null,
    })
    return row.created_at
  })
  if (createdAt === null)
    return oauthError(c, 429, 'slow_down', 'Too many client registrations, try again later')

  cloudlog({ requestId: c.get('requestId'), message: 'mcp_oauth_client_registered', clientId, clientName })
  c.header('Cache-Control', 'no-store')
  return c.json({
    client_id: clientId,
    client_id_issued_at: Math.floor(new Date(createdAt ?? Date.now()).getTime() / 1000),
    client_name: clientName,
    client_uri: clientUri ?? undefined,
    logo_uri: logoUri ?? undefined,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: MCP_OAUTH_SCOPE,
  }, 201)
})

// ---------------------------------------------------------------------------
// Authorization endpoint: validate the client, persist the request, then hand the user to the
// Capgo console consent page (which handles login, SSO, 2FA and org policies).
// ---------------------------------------------------------------------------
app.get(`${MCP_OAUTH_PATH}/authorize`, async (c) => {
  const query = c.req.query()
  const clientId = query.client_id ?? ''
  const redirectUri = query.redirect_uri ?? ''

  const client = await resolveClient(c, clientId)
  if (!client)
    return oauthError(c, 400, 'invalid_client', 'Unknown client_id. Register the client first.')
  // Never redirect to an unvalidated URI: errors before this point are shown to the user directly.
  const resolvedRedirectUri = redirectUri || (client.redirect_uris.length === 1 ? client.redirect_uris[0] : '')
  if (!resolvedRedirectUri || !redirectUriMatches(client.redirect_uris, resolvedRedirectUri))
    return oauthError(c, 400, 'invalid_request', 'redirect_uri does not match a registered redirect URI')

  const redirectError = (error: string, description: string) => c.redirect(buildRedirectUrl(resolvedRedirectUri, {
    error,
    error_description: description,
    state: query.state,
    iss: getIssuer(c),
  }), 302)

  if (query.response_type !== 'code')
    return redirectError('unsupported_response_type', 'Only response_type=code is supported')
  if (query.code_challenge_method !== 'S256' || !isValidCodeChallenge(query.code_challenge ?? ''))
    return redirectError('invalid_request', 'PKCE with code_challenge_method=S256 is required')
  const requestedScopes = (query.scope ?? MCP_OAUTH_SCOPE).split(' ').filter(Boolean)
  if (requestedScopes.some(scope => scope !== MCP_OAUTH_SCOPE))
    return redirectError('invalid_scope', `Supported scope: ${MCP_OAUTH_SCOPE}`)
  if (query.resource && query.resource.replace(/\/+$/, '') !== getResourceUrl(c))
    return redirectError('invalid_target', `resource must be ${getResourceUrl(c)}`)

  const webAppUrl = getEnv(c, 'WEBAPP_URL').replace(/\/+$/, '')
  if (!webAppUrl) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'mcp_oauth_missing_webapp_url' })
    return redirectError('server_error', 'Consent page is not configured')
  }

  const ipHash = await getClientIpHash(c)
  const requestId = await insertWithIpLimit(c, 'mcp_oauth_requests', ipHash, AUTHORIZE_RATE_LIMIT, async (tx) => {
    await deleteExpiredMcpOauthRequests.run(tx, {})
    const row = await insertMcpOauthRequest.run(tx, {
      clientId: client.client_id,
      clientName: client.client_name,
      redirectUri: resolvedRedirectUri,
      state: query.state ?? null,
      scope: MCP_OAUTH_SCOPE,
      resource: query.resource ?? null,
      codeChallenge: query.code_challenge ?? '',
      issuer: getIssuer(c),
      ipHash: ipHash ?? null,
      ttlSeconds: MCP_OAUTH_REQUEST_TTL_SECONDS,
    })
    return row.id
  })
  if (requestId === null)
    return oauthError(c, 429, 'slow_down', 'Too many authorization requests, try again later')
  if (!requestId)
    return redirectError('server_error', 'Cannot create authorization request')

  return c.redirect(`${webAppUrl}${CONSENT_PAGE_PATH}?request=${encodeURIComponent(requestId)}`, 302)
})

type ApiKeyTimestamp = Date | string | null

/** Seconds until the access token should be refreshed, a little before the key actually expires. */
function accessTokenExpiresIn(apikeyExpiresAt: ApiKeyTimestamp): number | undefined {
  if (!apikeyExpiresAt)
    return undefined
  const remaining = Math.floor((new Date(apikeyExpiresAt).getTime() - Date.now()) / 1000)
  return Math.max(0, remaining > ACCESS_TOKEN_EXPIRY_MARGIN_SECONDS * 2 ? remaining - ACCESS_TOKEN_EXPIRY_MARGIN_SECONDS : remaining)
}

function tokenResponse(c: McpContext, accessToken: string, scope: string | null, apikeyExpiresAt: ApiKeyTimestamp, refreshToken: string | null) {
  const expiresIn = accessTokenExpiresIn(apikeyExpiresAt)
  c.header('Cache-Control', 'no-store')
  c.header('Pragma', 'no-cache')
  return c.json({
    access_token: accessToken,
    token_type: 'Bearer',
    scope: scope ?? MCP_OAUTH_SCOPE,
    ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
  })
}

/**
 * Store a refresh token for an exchanged authorization request. Only keys with an expiry get one: the refresh
 * extends that expiry by the lifetime the user picked at consent. Failure only means no refresh token.
 */
async function issueRefreshToken(c: McpContext, requestId: string, accessToken: string, apikeyCreatedAt: ApiKeyTimestamp, apikeyExpiresAt: ApiKeyTimestamp): Promise<string | null> {
  if (!apikeyCreatedAt || !apikeyExpiresAt)
    return null
  const lifetime = Math.floor((new Date(apikeyExpiresAt).getTime() - new Date(apikeyCreatedAt).getTime()) / 1000)
  if (!Number.isFinite(lifetime))
    return null
  const lifetimeSeconds = Math.min(MAX_REFRESH_LIFETIME_SECONDS, Math.max(MIN_REFRESH_LIFETIME_SECONDS, lifetime))
  const refreshToken = randomToken(32)
  try {
    const refreshHash = await sha256Hex(refreshToken)
    const encrypted = await encryptWithCode(accessToken, refreshToken)
    const grantedKeyHash = await sha256Hex(accessToken)
    const apikeyExpiresAtIso = typeof apikeyExpiresAt === 'string' ? apikeyExpiresAt : apikeyExpiresAt.toISOString()
    const updated = await withPg(c, async (pg) => {
      const row = await setMcpOauthRefreshToken.run(pg, {
        id: requestId,
        refreshTokenHash: refreshHash,
        encryptedRefreshToken: encrypted,
        apikeyLifetimeSeconds: lifetimeSeconds,
        apikeyExpiresAt: apikeyExpiresAtIso,
        graceSeconds: REFRESH_TOKEN_GRACE_SECONDS,
        grantedKeyHash,
      })
      return row !== null
    })
    return updated ? refreshToken : null
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'mcp_oauth_refresh_token_issue_failed', error })
    return null
  }
}

/** True when `token` is still the key's current value (plain or SHA-256 hashed). False once the key was regenerated. */
async function tokenIsCurrentKey(key: string | null, keyHash: string | null, token: string): Promise<boolean> {
  if (key !== null && timingSafeEqual(key, token))
    return true
  return keyHash !== null && timingSafeEqual(keyHash, await sha256Hex(token))
}

/** True when the key's current value hashes to `expectedHash` (SHA-256 hex). */
async function keyHasHash(key: string | null, keyHash: string | null, expectedHash: string): Promise<boolean> {
  if (keyHash !== null && timingSafeEqual(keyHash, expectedHash))
    return true
  return key !== null && timingSafeEqual(await sha256Hex(key), expectedHash)
}

interface RefreshedGrant {
  accessToken: string
  clientId: string
  scope: string | null
  apikeyExpiresAt: ApiKeyTimestamp
}

/**
 * RFC 6749 §6 refresh: hand back the same API key with its expiry extended, and rotate the refresh token
 * (OAuth 2.1 §4.3.1 for public clients). A replayed or rotated-out refresh token finds no row.
 */
async function handleRefreshGrant(c: McpContext, params: Record<string, string>) {
  const refreshToken = params.refresh_token ?? ''
  if (!refreshToken || refreshToken.length > 512)
    return oauthError(c, 400, 'invalid_request', 'refresh_token is required')
  const requestedScopes = (params.scope ?? '').split(' ').filter(Boolean)
  if (requestedScopes.some(scope => scope !== MCP_OAUTH_SCOPE))
    return oauthError(c, 400, 'invalid_scope', `Supported scope: ${MCP_OAUTH_SCOPE}`)

  const refreshHash = await sha256Hex(refreshToken)
  const nextRefreshToken = randomToken(32)
  const nextRefreshHash = await sha256Hex(nextRefreshToken)

  let clientMismatch = false
  const grant = await withPg(c, pg => withPgTransaction(pg, async (tx): Promise<RefreshedGrant | null> => {
    // Extending the key renews bindings too: take the API-key principal before the key row, like PUT /apikey.
    await lockMcpApikeyPrincipalsByToken.run(tx, { token: refreshToken, tokenHash: refreshHash })
    const row = await lockMcpOauthRefreshGrant.run(tx, {
      refreshTokenHash: refreshHash,
      graceSeconds: REFRESH_TOKEN_GRACE_SECONDS,
    })
    if (!row || row.apikey_lifetime_seconds === null)
      return null
    if (params.client_id && params.client_id !== row.client_id) {
      clientMismatch = true
      return null
    }
    const accessToken = await decryptWithCode(row.encrypted_refresh_token, refreshToken)
    if (!accessToken)
      return null
    // A regenerated key keeps its row id but no longer accepts the old value: end the grant.
    if (!await tokenIsCurrentKey(row.key, row.key_hash, accessToken))
      return null
    const encrypted = await encryptWithCode(accessToken, nextRefreshToken)
    // Key row is locked above, so a concurrent expiry edit or regeneration cannot land between the checks and this write.
    // Stay within the strictest max key lifetime of the orgs this key is bound to (enforced by a trigger too).
    const keyRow = await extendMcpOauthApikeyExpiry.run(tx, {
      apikeyId: row.apikey_id,
      lifetimeSeconds: row.apikey_lifetime_seconds,
      graceSeconds: REFRESH_TOKEN_GRACE_SECONDS,
    })
    const apikeyExpiresAt = keyRow?.expires_at ?? null
    if (!apikeyExpiresAt)
      return null
    await rotateMcpOauthRefreshToken.run(tx, {
      id: row.id,
      nextRefreshTokenHash: nextRefreshHash,
      encryptedRefreshToken: encrypted,
      apikeyExpiresAt,
      graceSeconds: REFRESH_TOKEN_GRACE_SECONDS,
      previousRefreshTokenHash: refreshHash,
    })
    if (!isClientIdMetadataUrl(row.client_id))
      await touchMcpOauthClientLastUsed.run(tx, { clientId: row.client_id })
    return { accessToken, clientId: row.client_id, scope: row.scope, apikeyExpiresAt }
  }))

  if (clientMismatch)
    return oauthError(c, 400, 'invalid_grant', 'client_id does not match the refresh token')
  if (!grant) {
    await recordFailedAuth(c)
    return oauthError(c, 400, 'invalid_grant', 'Refresh token is invalid, expired or revoked. Sign in again.')
  }
  cloudlog({ requestId: c.get('requestId'), message: 'mcp_oauth_token_refreshed', clientId: grant.clientId })
  return tokenResponse(c, grant.accessToken, grant.scope, grant.apikeyExpiresAt, nextRefreshToken)
}

// ---------------------------------------------------------------------------
// Token endpoint: exchange a single-use code (PKCE S256) for the API key minted at consent,
// or refresh an earlier grant.
// ---------------------------------------------------------------------------
app.post(`${MCP_OAUTH_PATH}/token`, async (c) => {
  const rateLimit = await isIPRateLimited(c)
  if (rateLimit.limited)
    return oauthError(c, 429, 'slow_down', 'Too many failed attempts')

  const params = await readParams(c)
  if (params.grant_type === AGENT_AUTH_CLAIM_GRANT)
    return handleAgentClaimGrant(c, params)
  if (params.grant_type === 'refresh_token')
    return handleRefreshGrant(c, params)
  if (params.grant_type !== 'authorization_code')
    return oauthError(c, 400, 'unsupported_grant_type', `Supported grant types: authorization_code, refresh_token, ${AGENT_AUTH_CLAIM_GRANT}`)
  const code = params.code ?? ''
  const verifier = params.code_verifier ?? ''
  if (!code || !verifier)
    return oauthError(c, 400, 'invalid_request', 'code and code_verifier are required')

  const codeHash = await sha256Hex(code)
  const row = await withPg(c, async (pg) => {
    // Atomically consume the code: a replayed code finds no approved row.
    const consumed = await consumeMcpOauthAuthorizationCode.run(pg, { codeHash })
    if (consumed && !isClientIdMetadataUrl(consumed.client_id))
      await touchMcpOauthClientLastUsed.run(pg, { clientId: consumed.client_id })
    return consumed
  })

  if (!row?.encrypted_token) {
    await recordFailedAuth(c)
    return oauthError(c, 400, 'invalid_grant', 'Authorization code is invalid, expired or already used')
  }
  if (params.client_id && params.client_id !== row.client_id)
    return oauthError(c, 400, 'invalid_grant', 'client_id does not match the authorization request')
  if (params.redirect_uri && params.redirect_uri !== row.redirect_uri)
    return oauthError(c, 400, 'invalid_grant', 'redirect_uri does not match the authorization request')
  if (!await verifyPkceS256(verifier, row.code_challenge)) {
    await recordFailedAuth(c)
    return oauthError(c, 400, 'invalid_grant', 'PKCE verification failed')
  }

  const accessToken = await decryptWithCode(row.encrypted_token, code)
  if (!accessToken) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'mcp_oauth_token_decrypt_failed', clientId: row.client_id })
    return oauthError(c, 400, 'invalid_grant', 'Authorization code is invalid')
  }

  const refreshToken = await issueRefreshToken(c, row.id, accessToken, row.apikey_created_at, row.apikey_expires_at)
  cloudlog({ requestId: c.get('requestId'), message: 'mcp_oauth_token_issued', clientId: row.client_id, refreshToken: refreshToken !== null })
  await markHostedMcpConnected(c, row.user_id, row.apikey_rbac_id)
  return tokenResponse(c, accessToken, row.scope, row.apikey_expires_at, refreshToken)
})

// ---------------------------------------------------------------------------
// RFC 7009 revocation: deletes the API key, but only keys minted through MCP OAuth or auth.md agent registration.
// Per the RFC, unknown tokens still get a 200.
// ---------------------------------------------------------------------------
app.post(`${MCP_OAUTH_PATH}/revoke`, async (c) => {
  const params = await readParams(c)
  const token = params.token ?? ''
  if (!token)
    return oauthError(c, 400, 'invalid_request', 'token is required')

  try {
    const tokenHash = await sha256Hex(token)
    await withPg(c, pg => withPgTransaction(pg, async (tx) => {
      // Deleting a key deletes its bindings: take the API-key principal before the key row, like PUT /apikey.
      await lockMcpApikeyPrincipalsByToken.run(tx, { token, tokenHash })
      // Lock the grant and key rows before deleting the key, like the refresh grant does, so a concurrent refresh,
      // expiry edit or regeneration waits instead of deadlocking or slipping in between the check and the delete.
      // The current refresh token, or the one a concurrent refresh just rotated out, revokes the whole grant.
      const refreshRows = await lockMcpOauthGrantsByRefreshToken.run(tx, { tokenHash })
      if (refreshRows.length > 0) {
        for (const grant of refreshRows) {
          // Delete the key only while it still has the value this grant re-issues: after a regeneration the
          // replacement key belongs to the user, not to this grant.
          if (grant.granted_key_hash && await keyHasHash(grant.key, grant.key_hash, grant.granted_key_hash))
            await deleteApikeyById.run(tx, { apikeyId: grant.apikey_id })
        }
        return
      }
      await lockMcpOauthGrantsByApikey.run(tx, { token, tokenHash })
      await deleteMcpOrAgentApikeyByToken.run(tx, { token, tokenHash })
    }))
  }
  catch (error) {
    // Never report success for a grant that may still be active. Unknown tokens still get a 200 above.
    cloudlogErr({ requestId: c.get('requestId'), message: 'mcp_oauth_revoke_failed', error })
    return oauthError(c, 503, 'temporarily_unavailable', 'Could not revoke the token, try again')
  }
  c.header('Cache-Control', 'no-store')
  return c.json({})
})
