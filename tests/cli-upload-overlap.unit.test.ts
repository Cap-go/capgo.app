import type { UploadReporter } from '../cli/src/bundle/reporter'
import { createServer } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const npm = vi.hoisted(() => ({ latest: (_signal?: AbortSignal): Promise<string | null> => Promise.resolve(null) }))

vi.mock('../cli/src/utils/latest-version', () => ({
  getLatestVersion: (_name: string, signal?: AbortSignal) => npm.latest(signal),
}))
vi.mock('../cli/src/utils', async importOriginal => ({
  ...await importOriginal<typeof import('../cli/src/utils')>(),
  getConfig: async () => ({ config: {} }),
}))

const { startUpdateCheck } = await import('../cli/src/api/update')
const { uploadBundleInternal } = await import('../cli/src/bundle/upload')

const PROMOTE = 'POST /private/cli/permissions channel.promote_bundle'
const DELETE = 'POST /private/cli/permissions bundle.delete'
const LINK = 'PUT /bundle'
const CREATE = 'POST /bundle/upsert'
const LACKS_PROMOTE = 'Cannot set channel because this API key lacks channel.promote_bundle for the target channel'

let calls: string[]
let answers: Record<string, (count: number) => { status?: number, body: unknown } | undefined>
let lines: string[]
let server: ReturnType<typeof createServer>
let apiHost: string

const reporter: UploadReporter = {
  info: message => lines.push(message),
  warn: message => lines.push(message),
  error: message => lines.push(message),
  success: message => lines.push(message),
  intro: message => lines.push(message),
  outro: message => lines.push(message),
  spinner: () => ({ start() {}, message() {}, stop() {}, error() {} }),
}

function defaultAnswer(path: string, permission?: string): unknown {
  if (path === '/private/cli/preflight')
    return { user_id: 'user', org_id: 'org', app_id: 'com.test.app', warnings: [] }
  if (path === '/private/cli/channels')
    return [{ id: 7, name: 'production', public: true, version: 1, rollout_version: null, rollout_enabled: false, rollout_percentage_bps: 0 }]
  if (path === '/private/cli/permissions')
    return { permissions: { [permission!]: true } }
  if (path === '/bundle/upsert')
    return { id: 42 }
  if (path === '/bundle')
    return []
  return { status: 'ok' }
}

function upload(options: Record<string, unknown> = {}) {
  return uploadBundleInternal('com.test.app', {
    apikey: 'key',
    apiHost,
    filesHost: apiHost,
    path: '.',
    bundle: '1.0.1',
    channel: 'production',
    external: 'https://example.invalid/bundle.zip',
    codeCheck: false,
    ignoreMetadataCheck: true,
    ignoreChecksumCheck: true,
    ...options,
  }, false, reporter)
}

beforeEach(async () => {
  calls = []
  answers = {}
  lines = []
  npm.latest = async () => null
  server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req)
      raw += chunk
    const path = new URL(req.url!, 'http://local').pathname
    const permission = path === '/private/cli/permissions' ? JSON.parse(raw).permissions[0] as string : undefined
    const call = `${req.method} ${path}${permission ? ` ${permission}` : ''}`
    calls.push(call)
    const answer = answers[call]?.(calls.filter(seen => seen === call).length)
    res.writeHead(answer?.status ?? 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(answer ? answer.body : defaultAnswer(path, permission)))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  apiHost = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  // Telemetry and host lookups that take no options stay on the local server.
  vi.stubEnv('CAPGO_API_HOST', apiHost)
  vi.stubEnv('CAPGO_FILES_HOST', apiHost)
  vi.stubEnv('CAPGO_DISABLE_TELEMETRY', '1')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

describe('update check beside an upload', () => {
  it('finishes the upload while npm never answers, and drops the request', async () => {
    let dropped = false
    npm.latest = signal => new Promise((resolve) => {
      signal!.addEventListener('abort', () => {
        dropped = true
        resolve(null)
      })
    })

    await expect(upload()).resolves.toMatchObject({ success: true, updatedChannels: ['production'] })
    expect(dropped).toBe(true)
    expect(lines.join('\n')).not.toContain('Update available')
  })

  it('prints the notice once, before the upload line', async () => {
    npm.latest = async () => '99.0.0'
    await upload()

    const notices = lines.filter(line => line.includes('Update available for @capgo/cli'))
    expect(notices).toHaveLength(1)
    expect(lines[0]).toContain('Uploading with CLI version')
    expect(lines.indexOf(notices[0]!)).toBeLessThan(lines.findIndex(line => line.startsWith('Upload com.test.app@1.0.1 started')))
  })

  it('still prints the notice when the upload fails', async () => {
    npm.latest = async () => '99.0.0'
    answers['POST /private/cli/preflight'] = () => ({ status: 403, body: { error: 'permission_denied' } })
    await expect(upload()).rejects.toThrow('app.upload_bundle')
    expect(lines.filter(line => line.includes('Update available for @capgo/cli'))).toHaveLength(1)
    expect(calls).not.toContain(CREATE)
  })

  it('swallows a failing check and reports nothing before npm answers', async () => {
    const warnings: string[] = []
    npm.latest = async () => {
      throw new Error('offline')
    }
    const failed = startUpdateCheck({ warn: message => warnings.push(message) })
    await new Promise(resolve => setImmediate(resolve))
    failed.report()
    npm.latest = async () => '99.0.0'
    startUpdateCheck({ warn: message => warnings.push(message) }).report()
    expect(warnings).toEqual([])
  })
})

describe('upload permission checks', () => {
  it('checks channel.promote_bundle once, before the bundle is created, and skips the unused bundle.delete check', async () => {
    await upload()
    expect(calls.filter(call => call === PROMOTE)).toHaveLength(1)
    expect(calls.indexOf(PROMOTE)).toBeLessThan(calls.indexOf(CREATE))
    expect(calls).toContain(LINK)
    expect(calls).not.toContain(DELETE)
  })

  it('sends nothing when the key lacks channel.promote_bundle', async () => {
    answers[PROMOTE] = () => ({ body: { permissions: { 'channel.promote_bundle': false } } })
    await expect(upload()).rejects.toThrow(LACKS_PROMOTE)
    expect(calls).not.toContain(CREATE)
    expect(calls).not.toContain(LINK)
  })

  it('names the missing permission when it is revoked during the upload', async () => {
    answers[PROMOTE] = count => ({ body: { permissions: { 'channel.promote_bundle': count === 1 } } })
    answers[LINK] = () => ({ status: 400, body: { error: 'cannot_access_app', message: 'You can\'t access this app' } })
    await expect(upload()).rejects.toThrow(LACKS_PROMOTE)
  })

  it('keeps the server error when the link fails for another reason', async () => {
    answers[LINK] = () => ({ status: 500, body: { error: 'cannot_set_bundle_to_channel' } })
    await expect(upload()).rejects.toThrow(/does not have the required RBAC permission\..*cannot_set_bundle_to_channel/)
  })

  it('still requires bundle.delete to delete the linked bundle', async () => {
    answers[DELETE] = () => ({ body: { permissions: { 'bundle.delete': false } } })
    await expect(upload({ deleteLinkedBundleOnUpload: true })).resolves.toMatchObject({ success: true })
    expect(calls).toContain(DELETE)
    expect(calls.some(call => call.startsWith('DELETE'))).toBe(false)
    expect(lines).toContain('Cannot delete linked bundle on upload because this API key lacks bundle.delete')
  })
})

describe('api config loaded beside the files config', () => {
  it('asks again and continues when the early request fails', async () => {
    answers['GET /private/config'] = count => count === 1 ? { status: 503, body: {} } : undefined
    await expect(upload()).resolves.toMatchObject({ success: true })
    expect(calls.filter(call => call === 'GET /private/config')).toHaveLength(2)
  })

  it('stops with the minimum version error before the preflight', async () => {
    answers['GET /private/config'] = () => ({ body: { minCliVersion: '99.0.0', minCliVersionReason: 'test floor' } })
    await expect(upload()).rejects.toThrow('99.0.0')
    expect(calls).not.toContain('POST /private/cli/preflight')
  })
})
