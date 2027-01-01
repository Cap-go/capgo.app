import { bodyLimit } from 'hono/body-limit'
import type { Database } from '../../utils/supabase.types.ts'
import type { RequestBuildBody } from './request.ts'
import type { BuildStatusParams } from './status.ts'
import type { SupportLogsBody } from './support_logs.ts'
import {
  ALLOWED_HEADERS,
  ALLOWED_METHODS,
  EXPOSED_HEADERS,
  MAX_UPLOAD_LENGTH_BYTES,
  TUS_EXTENSIONS,
  TUS_VERSION,
} from '../../files/util.ts'
import { recordCicdDeploy } from '../../utils/cicdDetection.ts'
import { getBodyOrQuery, honoFactory, quickError, simpleError } from '../../utils/hono.ts'
import { middlewareAuth as middlewareSession } from '../../utils/hono_jwt.ts'
import { middlewareAuth, middlewareKey } from '../../utils/hono_middleware.ts'
import { assertJwtMfaAssurance } from '../../utils/jwt_mfa_assurance.ts'
import { orgBillingGate, withServicePg } from '../../utils/org_billing_gate.ts'
import { apikeyPrincipal } from '../../utils/pg_rls.ts'
import { aiAnalyzeDeprecated } from './ai_analyze.ts'
import { buildRequestsByJob } from './build_request_lookups.ts'
import { aiAnalyzeStreamBuild } from './ai_analyze_stream.ts'
import { cancelBuild } from './cancel.ts'
import { reportBuilderCapacity } from './capacity.ts'
import {
  actorFromApikey,
  createBuildCredentialsUploadUrl,
  deleteBuildCredentials,
  getBuildCredentialsStatus,
  putBuildCredentials,
  uploadBuildCredentialsWithToken,
} from './credentials.ts'
import { deleteCodeSync, getCodeSync, putCodeSync, terminalGitSync } from './code_sync.ts'
import { setupAndroidSigningRoute } from './android_signing.ts'
import { createInstallLink, installFile, installIcon, installManifest, installPage } from './install.ts'
import { createIosRegistrationLink, deleteIosDevice, iosRegistrationCallback, iosRegistrationDone, iosRegistrationIcon, iosRegistrationPage, iosRegistrationProfile, listIosDevices } from './ios_devices.ts'
import { listRemoteIosAppsRoute, setupIosSigningRoute } from './ios_signing.ts'
import { streamBuildLogs } from './logs.ts'
import { getBuildLogsToken } from './logs_token.ts'
import { requestBuild } from './request.ts'
import { commandSimulator, readSimulator, startSimulator, stopSimulator, type SimulatorBody } from './simulator.ts'
import { startBuild } from './start.ts'
import { runTerminalTool, startTerminal, stopTerminal, TERMINAL_REQUEST_MAX_BYTES, type TerminalBody } from './terminal.ts'
import { getBuildStatus } from './status.ts'
import { uploadSupportLogs } from './support_logs.ts'
import { tusProxy } from './upload.ts'
import { abortBuildUploadParts, createBuildUploadParts } from './upload_parts.ts'
import { getBuildUploadUrl } from './upload_url.ts'
import { getBuildVariants } from './variants.ts'

export const app = honoFactory.createApp()

// Paywall (no-op without Stripe). Signed-token pages, `/capacity`, `/variants`, support logs and
// the routes that stop billable work or remove stored secrets (cancel, simulator/terminal stop,
// credential and code-sync deletion) stay open for unpaid orgs.
const appGate = orgBillingGate()
const appIdGate = orgBillingGate({ fields: { appKeys: ['appId', 'app_id'] } })
// Routes that only carry the builder job id: the job's app decides.
const jobGate = orgBillingGate({
  resolve: async (c) => {
    const jobId = c.req.param('jobId')
    if (!jobId)
      return null
    return withServicePg(c, async (pg) => {
      const rows = await buildRequestsByJob(jobId).run(pg)
      return rows.length === 1 ? { appId: rows[0].app_id } : null
    })
  },
})

// POST /build/capacity - Builder pool-size report, acknowledged only (history lives in the admin dashboard). Auth: BUILDER_API_KEY.
app.post('/capacity', async (c) => {
  return reportBuilderCapacity(c)
})

const uploadWriteMiddleware = middlewareKey(['all', 'write'])

// POST /build/simulator - Start a simulator. It uses one builder slot and build minutes, and stops after a few minutes without input.
app.post('/simulator', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<SimulatorBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return startSimulator(c, body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.get('/simulator/:id', middlewareKey(['all', 'read']), appGate, async (c) => {
  const body = await getBodyOrQuery<SimulatorBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return readSimulator(c, c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.post('/simulator/:id/stop', middlewareKey(['all', 'write']), async (c) => {
  const body = await getBodyOrQuery<SimulatorBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return stopSimulator(c, c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.post('/simulator/:id/command', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<SimulatorBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return commandSimulator(c, c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

// Terminal routes read at most TERMINAL_REQUEST_MAX_BYTES (counted while streaming) before the handler buffers the body.
const terminalBodyLimit = bodyLimit({
  maxSize: TERMINAL_REQUEST_MAX_BYTES,
  onError: () => quickError(413, 'body_too_large', 'The request is too large. Files written through the API are limited to 1 MiB.'),
})

// POST /build/terminal - Start a cloud terminal (sandboxed Linux workspace) for an app. Billed per minute, ends after 10 idle minutes or 60 minutes.
app.post('/terminal', terminalBodyLimit, middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<TerminalBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return startTerminal(c, body, apikey.user_id, Number(apikey.id), apikeyPrincipal(c, apikey.key))
})

app.post('/terminal/:id/command', terminalBodyLimit, middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<TerminalBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return runTerminalTool(c, 'run_command', c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.post('/terminal/:id/read', terminalBodyLimit, middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<TerminalBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return runTerminalTool(c, 'read_file', c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.post('/terminal/:id/write', terminalBodyLimit, middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<TerminalBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return runTerminalTool(c, 'write_file', c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.post('/terminal/:id/stop', terminalBodyLimit, middlewareKey(['all', 'write']), async (c) => {
  const body = await getBodyOrQuery<TerminalBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return stopTerminal(c, c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.post('/terminal/:id/git/push', terminalBodyLimit, middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<{ app_id?: string, message?: string }>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return terminalGitSync(c, 'push', c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

app.post('/terminal/:id/git/pull', terminalBodyLimit, middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<{ app_id?: string }>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return terminalGitSync(c, 'pull', c.req.param('id'), body, apikey.user_id, apikeyPrincipal(c, apikey.key))
})

// Code sync (GitHub repository of the cloud terminal). The token is saved only from the
// signed-in console, never through an API key (so never through an agent). See code_sync.ts.
app.get('/code-sync', middlewareAuth(), appGate, async c => getCodeSync(c, c.req.query('app_id')))

app.put('/code-sync/session', middlewareSession, appGate, async (c) => {
  const auth = c.get('auth')
  if (auth?.authType !== 'jwt' || !auth.userId)
    throw simpleError('invalid_jwt', 'Invalid JWT')
  await assertJwtMfaAssurance(c, auth)
  const body = await getBodyOrQuery<Record<string, unknown>>(c)
  return putCodeSync(c, auth.userId, body)
})

app.delete('/code-sync', middlewareAuth(), async (c) => {
  const auth = c.get('auth')
  if (!auth?.userId)
    throw simpleError('invalid_jwt', 'Invalid JWT')
  return deleteCodeSync(c, auth.userId, c.req.query('app_id'))
})

// iOS without a Mac: iPhone registration from the phone and signing from the App Store Connect key.
app.post('/ios/devices/link', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<{ app_id?: string }>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return createIosRegistrationLink(c, apikey, body.app_id)
})

app.get('/ios/devices', middlewareKey(['all', 'write', 'read']), appGate, async c => listIosDevices(c, c.req.query('app_id')))

app.delete('/ios/devices', middlewareKey(['all', 'write']), appGate, async (c) => {
  let body: { app_id?: string, udid?: string } = {}
  try {
    body = await getBodyOrQuery<{ app_id?: string, udid?: string }>(c)
  }
  catch {
    body = {}
  }
  return deleteIosDevice(c, body.app_id ?? c.req.query('app_id'), body.udid ?? c.req.query('udid'))
})

app.get('/ios/apps', middlewareKey(['all', 'write', 'read']), appGate, async c => listRemoteIosAppsRoute(c, c.req.query('app_id')))

app.post('/ios/signing', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<Record<string, unknown>>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return setupIosSigningRoute(c, actorFromApikey(c, apikey), body)
})

app.post('/android/signing', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<Record<string, unknown>>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return setupAndroidSigningRoute(c, actorFromApikey(c, apikey), body)
})

// Pages opened on the iPhone itself; auth is the signed link (7 days).
app.get('/ios/register/:token', async c => iosRegistrationPage(c, c.req.param('token')))
app.get('/ios/register/:token/icon', async c => iosRegistrationIcon(c, c.req.param('token')))
app.get('/ios/register/:token/profile', async c => iosRegistrationProfile(c, c.req.param('token')))
app.post('/ios/register/:token/callback', async c => iosRegistrationCallback(c, c.req.param('token')))
app.get('/ios/register/:token/done', async c => iosRegistrationDone(c, c.req.param('token')))

// Install page of a finished build; auth is the signed link (lives as long as the saved app).
app.post('/install/link', middlewareKey(['all', 'write', 'read']), appGate, async (c) => {
  const body = await getBodyOrQuery<{ app_id?: string, job_id?: string }>(c)
  return createInstallLink(c, body)
})
app.get('/install/:token', async c => installPage(c, c.req.param('token')))
app.get('/install/:token/icon', async c => installIcon(c, c.req.param('token')))
app.get('/install/:token/manifest.plist', async c => installManifest(c, c.req.param('token')))
app.get('/install/:token/file', async c => installFile(c, c.req.param('token')))

// POST /build/request - Request a new native build
app.post('/request', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<RequestBuildBody>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  const response = await requestBuild(c, body, apikey)
  // A native build requested from CI completes the CI/CD onboarding step.
  if (response.ok)
    await recordCicdDeploy(c, { appId: body?.app_id, product: 'builder', apikeyRbacId: apikey?.rbac_id })
  return response
})

// POST /build/start/:jobId - Start a build after uploading bundle
app.post('/start/:jobId', middlewareKey(['all', 'write']), appGate, async (c) => {
  const jobId = c.req.param('jobId')
  const body = await getBodyOrQuery<{ app_id: string }>(c)
  if (!body.app_id) {
    throw simpleError('missing_parameter', 'app_id is required in request body')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return startBuild(c, jobId, body.app_id, apikey)
})

// GET /build/status - Get build status and record billing
app.get('/status', middlewareKey(['all', 'read']), appGate, async (c) => {
  const params = await getBodyOrQuery<BuildStatusParams>(c)
  if (!params.app_id || !params.job_id) {
    throw simpleError('missing_parameter', 'app_id and job_id are required')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return getBuildStatus(c, params, apikey)
})

// GET /build/logs/:jobId - Stream build logs (SSE, requires app_id query param)
app.get('/logs/:jobId', middlewareKey(['all', 'read']), appGate, async (c) => {
  const jobId = c.req.param('jobId')
  const appId = c.req.query('app_id')
  if (!appId) {
    throw simpleError('missing_parameter', 'app_id query parameter is required')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return streamBuildLogs(c, jobId, appId, apikey, c.req.query('snapshot') === 'true')
})

// GET /build/variants?platform=ios - macOS / Xcode variants builds can be pinned to, live from the builder (console JWT or API key)
app.get('/variants', middlewareAuth(), c => getBuildVariants(c, c.req.query('platform')))

// GET /build/logs_token/:jobId - Read-only live log stream token (console JWT or API key, app.read_logs)
app.get('/logs_token/:jobId', middlewareAuth(), jobGate, c => getBuildLogsToken(c, c.req.param('jobId')))

// POST /build/cancel/:jobId - Cancel a running build
app.post('/cancel/:jobId', middlewareKey(['all', 'write']), async (c) => {
  const jobId = c.req.param('jobId')
  const body = await getBodyOrQuery<{ app_id: string }>(c)
  if (!body.app_id) {
    throw simpleError('missing_parameter', 'app_id is required in request body')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return cancelBuild(c, jobId, body.app_id, apikey)
})

// POST /build/upload_url/:jobId - Signed single-PUT URL for the project archive (TUS-free clients, hosted MCP)
app.post('/upload_url/:jobId', middlewareKey(['all', 'write']), appGate, async (c) => {
  const jobId = c.req.param('jobId')
  const body = await getBodyOrQuery<{ app_id: string }>(c)
  if (!body.app_id) {
    throw simpleError('missing_parameter', 'app_id is required in request body')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return getBuildUploadUrl(c, jobId, body.app_id, apikey)
})

// POST /build/upload_parts/:jobId - Upload the project archive as parallel parts (CLI); TUS stays the fallback
app.post('/upload_parts/:jobId', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<{ app_id: string, size: number }>(c)
  if (!body.app_id)
    throw simpleError('missing_parameter', 'app_id is required in request body')
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return createBuildUploadParts(c, c.req.param('jobId'), body.app_id, body.size, apikey)
})

// POST /build/upload_parts/:jobId/abort - Give the archive back before falling back to TUS
app.post('/upload_parts/:jobId/abort', middlewareKey(['all', 'write']), appGate, async (c) => {
  const body = await getBodyOrQuery<{ app_id: string }>(c)
  if (!body.app_id)
    throw simpleError('missing_parameter', 'app_id is required in request body')
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return abortBuildUploadParts(c, c.req.param('jobId'), body.app_id, apikey)
})

// Stored native build credentials (encrypted per app/platform). See credentials.ts.
// GET /build/credentials?app_id= - Non-secret summary per platform (app.build_native)
app.get('/credentials', middlewareKey(['all', 'write', 'read']), appGate, async (c) => {
  return getBuildCredentialsStatus(c)
})

// Console session routes: the same handlers, authorized by the signed-in user.
app.get('/credentials/session', middlewareSession, appGate, async (c) => {
  if (!c.get('auth'))
    throw simpleError('invalid_jwt', 'Invalid JWT')
  return getBuildCredentialsStatus(c)
})

app.delete('/credentials/session', middlewareSession, async (c) => {
  const auth = c.get('auth')
  if (!auth)
    throw simpleError('invalid_jwt', 'Invalid JWT')
  await assertJwtMfaAssurance(c, auth)
  return deleteBuildCredentials(c)
})

app.put('/credentials/session', middlewareSession, appGate, async (c) => {
  const auth = c.get('auth')
  if (!auth)
    throw simpleError('invalid_jwt', 'Invalid JWT')
  await assertJwtMfaAssurance(c, auth)
  return putBuildCredentials(c)
})

// PUT /build/credentials - Validate, encrypt and save credentials (app.update_settings)
app.put('/credentials', middlewareKey(['all', 'write']), appGate, async (c) => {
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return putBuildCredentials(c, apikey)
})

// DELETE /build/credentials - Delete one platform's stored credentials (app.update_settings)
app.delete('/credentials', middlewareKey(['all', 'write']), async (c) => {
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return deleteBuildCredentials(c, apikey)
})

// POST /build/credentials/upload-url - 10 minute signed upload capability (app.update_settings)
app.post('/credentials/upload-url', middlewareKey(['all', 'write']), appGate, async (c) => {
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return createBuildCredentialsUploadUrl(c, apikey)
})

// PUT /build/credentials/upload/:token - Raw credentials JSON. Auth: the signed token only;
// the minting API key's permission is re-checked at upload time.
app.put('/credentials/upload/:token', async (c) => {
  return uploadBuildCredentialsWithToken(c, c.req.param('token'))
})

// POST /build/ai_analyze - DEPRECATED (pre-streaming CLIs). Always 426 + upgrade message.
app.post('/ai_analyze', middlewareKey(['all', 'write']), async (c) => {
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return aiAnalyzeDeprecated(c, apikey)
})

// POST /build/ai_analyze_stream - Analyze a failed build's logs with AI (SSE streaming)
app.post('/ai_analyze_stream', middlewareKey(['all', 'write']), appIdGate, async (c) => {
  const body = await getBodyOrQuery<{ jobId: string, appId: string, logs: string }>(c)
  if (!body.jobId || !body.appId || typeof body.logs !== 'string') {
    throw new Error('jobId, appId, and logs are required in request body')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return aiAnalyzeStreamBuild(c, body.jobId, body.appId, apikey, body.logs)
})

// POST /build/support_logs - Upload gzipped support logs; returns a 30-day download link.
// Registered apps require app.build_native; unregistered onboarding apps require
// a current organization create-capability binding.
app.post('/support_logs', middlewareKey(['all', 'write']), async (c) => {
  const body = await getBodyOrQuery<SupportLogsBody>(c)
  if (!body || typeof body.gzB64 !== 'string' || body.gzB64.length === 0) {
    throw new Error('gzB64 is required in request body')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return uploadSupportLogs(c, apikey, body)
})

function tusOptionsResponse() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    'Tus-Resumable': TUS_VERSION,
    'Tus-Version': TUS_VERSION,
    'Tus-Max-Size': MAX_UPLOAD_LENGTH_BYTES.toString(),
    'Tus-Extension': TUS_EXTENSIONS,
  }
}

// TUS proxy endpoints - POST/HEAD/PATCH proxied to builder with API key injection
// POST /build/upload/:jobId - Create TUS upload (proxied to builder)
app.post('/upload/:jobId', middlewareKey(['all', 'write']), jobGate, async (c) => {
  const jobId = c.req.param('jobId')
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return tusProxy(c, jobId, apikey)
})

async function proxyTusHead(c: Parameters<typeof tusProxy>[0]) {
  const jobId = c.req.param('jobId')
  if (!jobId) {
    throw new Error('jobId is required in request path')
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return tusProxy(c, jobId, apikey, 'HEAD')
}

function isTusHeadProbe(c: Parameters<typeof tusProxy>[0]) {
  return c.req.method === 'HEAD' || !!c.req.header('Tus-Resumable')
}

// Hono serves HEAD through GET handlers on mounted routes.
// Accept real HEAD requests plus TUS-shaped GET probes and forward them upstream as HEAD.
app.get(
  '/upload/:jobId',
  async (c, next) => {
    if (!isTusHeadProbe(c)) {
      return c.notFound()
    }
    return next()
  },
  uploadWriteMiddleware,
  proxyTusHead,
)

app.get(
  '/upload/:jobId/*',
  async (c, next) => {
    if (!isTusHeadProbe(c)) {
      return c.notFound()
    }
    return next()
  },
  uploadWriteMiddleware,
  proxyTusHead,
)

// PATCH /build/upload/:jobId/* - Upload TUS chunk (proxied to builder)
app.patch('/upload/:jobId/*', middlewareKey(['all', 'write']), jobGate, async (c) => {
  const jobId = c.req.param('jobId')
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return tusProxy(c, jobId, apikey)
})

// OPTIONS /build/upload/:jobId - TUS capabilities (no auth needed)
app.options('/upload/:jobId', (c) => {
  return c.newResponse(null, 204, tusOptionsResponse())
})

// OPTIONS /build/upload/:jobId/* - TUS capabilities (no auth needed)
app.options('/upload/:jobId/*', (c) => {
  return c.newResponse(null, 204, tusOptionsResponse())
})
