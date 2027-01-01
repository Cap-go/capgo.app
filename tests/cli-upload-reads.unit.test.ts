import type { UploadReporter } from '../cli/src/bundle/reporter'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../cli/src/utils/latest-version', () => ({ getLatestVersion: async () => null }))
vi.mock('../cli/src/utils', async importOriginal => ({
  ...await importOriginal<typeof import('../cli/src/utils')>(),
  getConfig: async () => ({ config: {} }),
}))

const { uploadBundleInternal } = await import('../cli/src/bundle/upload')

const CURRENT = 'GET /channel/current-bundle'
const CHANNELS = 'GET /private/cli/channels'
const PROMOTE = 'POST /private/cli/permissions channel.promote_bundle'
const CREATE = 'POST /bundle/upsert'
const LINK = 'PUT /bundle'
const LACKS_PROMOTE = 'Cannot set channel because this API key lacks channel.promote_bundle for the target channel'

type Answer = { status?: number, body?: unknown, drop?: boolean, hang?: boolean }

let directory: string
let server: ReturnType<typeof createServer>
let host: string
let calls: string[]
let aborted: string[]
let bodies: Record<string, any>
let createdChecksum: string
let createdMinVersion: string | undefined
let lines: string[]
let unhandled: unknown[]
let channels: Record<string, Record<string, unknown>>
/** Replaces the normal answer; receives how often the call was made, this one included. */
let answers: Record<string, (count: number) => Answer | undefined>
let gates: Record<string, Promise<void>>

const onUnhandled = (reason: unknown) => unhandled.push(reason)
const count = (call: string) => calls.filter(seen => seen === call).length
const reporter: UploadReporter = {
  info: message => lines.push(message),
  warn: message => lines.push(message),
  error: message => lines.push(message),
  success: message => lines.push(message),
  intro: message => lines.push(message),
  outro: message => lines.push(message),
  spinner: () => ({ start() {}, message() {}, stop: message => lines.push(message ?? ''), error: message => lines.push(message) }),
}

function defaultAnswer(path: string, query: URLSearchParams, permission?: string): Answer {
  switch (path) {
    case '/files/config': return { body: { partialUpload: false, TUSUpload: false, maxUploadLength: 1e9, maxChunkSize: 1e8, alertUploadSize: 1e8 } }
    case '/private/cli/preflight': return { body: { user_id: 'user', org_id: 'org', app_id: 'com.test.app', warnings: [] } }
    case '/private/cli/permissions': return { body: { permissions: { [permission!]: true } } }
    case '/private/cli/channels': {
      const row = channels[query.get('name')!]
      return { body: row ? [{ name: query.get('name'), public: true, version: 1, rollout_version: null, rollout_enabled: false, rollout_percentage_bps: 0, ...row }] : [] }
    }
    case '/channel/current-bundle': {
      const row = channels[query.get('channel')!]
      return row
        ? { body: { bundle_name: '1.0.0', bundle_id: 1, min_update_version: '0.9.0', checksum: row.checksum ?? 'other', native_packages: [], disable_auto_update: row.disable_auto_update ?? 'major' } }
        : { status: 400, body: { error: 'cannot_find_channel' } }
    }
    case '/bundle/upsert': return { body: { id: 42 } }
    case '/files/upload_link': return { body: { url: `${host}/plain-put` } }
    case '/bundle': return { body: [] }
    default: return { body: { status: 'ok' } }
  }
}

function upload(options: Record<string, unknown> = {}) {
  return uploadBundleInternal('com.test.app', {
    apikey: 'key',
    apiHost: host,
    filesHost: host,
    path: join(directory, 'www'),
    packageJson: join(directory, 'package.json'),
    nodeModules: join(directory, 'node_modules'),
    bundle: '1.0.1',
    channel: Object.keys(channels).join(',') || 'production',
    key: false,
    codeCheck: false,
    ...options,
  }, false, reporter)
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'capgo-upload-reads-'))
  await mkdir(join(directory, 'www'))
  await mkdir(join(directory, 'node_modules'))
  await writeFile(join(directory, 'package.json'), '{"dependencies":{}}')
  await writeFile(join(directory, 'www/index.html'), '<html><head></head></html>')
  await utimes(join(directory, 'www/index.html'), 1_700_000_000, 1_700_000_000)
  calls = []
  aborted = []
  bodies = {}
  lines = []
  unhandled = []
  answers = {}
  gates = {}
  channels = { production: { id: 7 } }
  server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request)
      raw += chunk.toString('latin1')
    const url = new URL(request.url!, 'http://local')
    const body = raw.startsWith('{') ? JSON.parse(raw) : undefined
    const permission = body?.permissions?.[0] as string | undefined
    const call = `${request.method} ${url.pathname}${permission ? ` ${permission}` : ''}`
    calls.push(call)
    bodies[call] = body
    if (call === CREATE && body.checksum)
      [createdChecksum, createdMinVersion] = [body.checksum, body.min_update_version]
    response.on('close', () => {
      if (!response.writableFinished)
        aborted.push(call)
    })
    await gates[call]
    const answer = answers[call]?.(count(call)) ?? defaultAnswer(url.pathname, url.searchParams, permission)
    if (answer.hang)
      return
    if (answer.drop)
      return void request.socket.destroy()
    response.writeHead(answer.status ?? 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(answer.body))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  host = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  vi.stubEnv('CAPGO_API_HOST', host)
  vi.stubEnv('CAPGO_FILES_HOST', host)
  vi.stubEnv('CAPGO_DISABLE_TELEMETRY', '1')
  process.on('unhandledRejection', onUnhandled)
})

afterEach(async () => {
  await new Promise(resolve => setTimeout(resolve, 20))
  process.off('unhandledRejection', onUnhandled)
  vi.unstubAllEnvs()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(directory, { recursive: true, force: true })
  expect(unhandled).toEqual([])
})

/** The checksum this upload sends, so a channel can already hold the same content. */
async function ownChecksum(): Promise<string> {
  await upload()
  const checksum = createdChecksum
  calls = []
  lines = []
  return checksum
}

describe('channel reads of a zip upload', () => {
  it('reads each channel fact once, and the target channel beside the checksum', async () => {
    let open!: () => void
    gates[CURRENT] = new Promise<void>(resolve => open = resolve)
    const result = upload()
    // The checksum answer is still missing, yet the target channel and its permission are read.
    await vi.waitFor(() => expect(count(PROMOTE)).toBe(1), { timeout: 5_000 })
    expect(count(CREATE)).toBe(0)
    open()
    await expect(result).resolves.toMatchObject({ success: true, updatedChannels: ['production'] })
    expect([count(CURRENT), count(CHANNELS), count(PROMOTE), count(LINK)]).toEqual([1, 1, 1, 1])
    expect(bodies[LINK]).toMatchObject({ channel_id: 7, version_id: 42 })
  })

  it('reads at most five target channels ahead and still updates all of them', async () => {
    channels = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(id => [`c${id}`, { id }]))
    let open!: () => void
    gates[CURRENT] = new Promise<void>(resolve => open = resolve)
    const result = upload()
    await vi.waitFor(() => expect(count(PROMOTE)).toBe(5), { timeout: 5_000 })
    expect(count(CHANNELS)).toBe(5)
    open()
    await expect(result).resolves.toMatchObject({ updatedChannels: Object.keys(channels) })
    expect([count(CURRENT), count(CHANNELS), count(PROMOTE), count(LINK)]).toEqual([7, 7, 7, 7])
  })

  it('sends no channel read when the version already exists', async () => {
    answers['GET /bundle'] = () => ({ body: [{ id: 1, name: '1.0.1' }] })
    await expect(upload()).rejects.toThrow('already exists')
    expect([count(CURRENT), count(CHANNELS), count(PROMOTE)]).toEqual([0, 0, 0])
  })

  it('keeps the metadata rule of the channel when the answer is reused', async () => {
    channels = { production: { id: 7, disable_auto_update: 'version_number' } }
    await expect(upload()).rejects.toThrow('You need to provide a min-update-version')
    expect(count(CREATE)).toBe(0)
    expect(count(CURRENT)).toBe(1)
  })

  it('takes --auto-min-update-version from the reused answer', async () => {
    await expect(upload({ autoMinUpdateVersion: true })).resolves.toMatchObject({ success: true })
    expect(count(CURRENT)).toBe(1)
    expect(lines).toContain('Auto set min-update-version to 0.9.0')
    expect(createdMinVersion).toBe('0.9.0')
  })

  it('looks the checksum up when an older server does not send it', async () => {
    answers[CURRENT] = () => ({ body: { bundle_name: '1.0.0', bundle_id: 1, native_packages: [], disable_auto_update: 'major' } })
    await expect(upload()).resolves.toMatchObject({ success: true })
    expect([count(CURRENT), count('GET /bundle')]).toEqual([1, 2])
  })
})

describe('refusals and failures of an early channel read', () => {
  it('refuses a key without channel.promote_bundle with the same message, before anything is created', async () => {
    answers[PROMOTE] = () => ({ body: { permissions: { 'channel.promote_bundle': false } } })
    await expect(upload()).rejects.toThrow(LACKS_PROMOTE)
    expect(lines.filter(line => line === LACKS_PROMOTE)).toHaveLength(1)
    expect([count(CREATE), count(LINK)]).toEqual([0, 0])
  })

  it.each<[string, string, unknown]>([
    ['permission', PROMOTE, { permissions: { 'channel.promote_bundle': false } }],
    ['channel', CHANNELS, []],
  ])('does not refuse on an early %s answer that is no longer true', async (_name, call, body) => {
    answers[call] = seen => seen === 1 ? { body } : undefined
    await expect(upload()).resolves.toMatchObject({ updatedChannels: ['production'] })
    expect(bodies[LINK]).toMatchObject({ channel_id: 7 })
  })

  it.each<[string, Answer]>([
    ['a dropped connection', { drop: true }],
    ['a server error', { status: 500, body: { error: 'boom' } }],
  ])('asks again, silently, after %s', async (_name, failure) => {
    await upload()
    const normal = lines.map(line => line.replace(/\d+\.\d+ seconds/, ''))
    for (const call of [CHANNELS, PROMOTE]) {
      calls = []
      lines = []
      answers = { [call]: seen => seen === 1 ? failure : undefined }
      await expect(upload()).resolves.toMatchObject({ success: true })
      expect(count(call)).toBe(2)
      expect(lines.map(line => line.replace(/\d+\.\d+ seconds/, ''))).toEqual(normal)
    }
  })

  it('still fails with the normal error when the channel can never be read', async () => {
    answers[CHANNELS] = () => ({ status: 500, body: { error: 'boom' } })
    await expect(upload()).rejects.toThrow('Cannot check channel production: boom')
    expect(count(CREATE)).toBe(0)
  })

  it('drops the pending read when the upload stops on the same content', async () => {
    channels = { production: { id: 7, checksum: await ownChecksum() } }
    answers[CHANNELS] = () => ({ hang: true })
    await expect(upload()).rejects.toThrow('Cannot upload the same bundle content')
    await vi.waitFor(() => expect(aborted).toEqual([CHANNELS]), { timeout: 2_000 })
    expect(count(CHANNELS)).toBe(1)
    expect(lines.join('\n')).not.toContain('Cannot check channel')
  })
})

describe('reads that stay late', () => {
  it('decides a rollout from the channel as it is after the compatibility check', async () => {
    channels = { production: { id: 7, rollout_version: 5, rollout_percentage_bps: 500 } }
    let open!: () => void
    gates[CURRENT] = new Promise<void>(resolve => open = resolve)
    const result = upload({ rolloutAdvance: true })
    await vi.waitFor(() => expect(count(CURRENT)).toBe(1), { timeout: 5_000 })
    expect(count(CHANNELS)).toBe(0)
    channels.production!.rollout_percentage_bps = 2500
    open()
    await expect(result).resolves.toMatchObject({ success: true })
    expect(bodies['POST /channel']).toMatchObject({ advanceRollout: true, rolloutPercentageBps: 2500 })
  })

  it('reads the channel again after an incompatible bundle, which can wait on a prompt', async () => {
    const plugin = join(directory, 'node_modules/camera')
    await mkdir(join(plugin, 'ios'), { recursive: true })
    await writeFile(join(plugin, 'package.json'), '{"name":"camera","version":"2.0.0","capacitor":{"ios":{"src":"ios"}}}')
    await writeFile(join(plugin, 'ios/Plugin.swift'), 'class Plugin {}')
    await writeFile(join(directory, 'package.json'), '{"dependencies":{"camera":"2.0.0"}}')
    await expect(upload()).resolves.toMatchObject({ success: true })
    expect(lines).toContain('Bundle NOT compatible with production channel')
    expect([count(CURRENT), count(CHANNELS), count(PROMOTE)]).toEqual([1, 2, 2])
  })
})
