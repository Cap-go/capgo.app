import type { UploadReporter } from '../cli/src/bundle/reporter'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
const { getUploadCancelSignal } = await import('../cli/src/bundle/background-upload')
const { deltaWaitLimits } = await import('../cli/src/bundle/upload')
const defaultDeltaWaitLimits = { ...deltaWaitLimits }

const FILES = 8
const ZIP_DONE = 'Bundle uploaded 💪'
const DELTA_DONE = 'Delta update uploaded successfully'
const NOT_CRITICAL = 'the bundle has been uploaded without the delta files'

type Kind = 'zip' | 'delta' | 'exists' | 'record' | 'delete' | 'manifest' | 'other'
type Answer = (response: ServerResponse, request: IncomingMessage) => void

interface Seen { kind: Kind, method: string, startedAt: number }

let directory: string
let server: ReturnType<typeof createServer>
let host: string
let seen: Seen[]
let storedDeltaFiles: number
let output: string[]
let openSpinners: number
let maxOpenSpinners: number
let unhandled: unknown[]
let deltaAction: string
/** Replaces the normal answer to one kind of request. */
let faults: Partial<Record<Kind, Answer>>
/** Requests of a kind wait here until the test lets them go. */
let gates: Partial<Record<Kind, Promise<void>>>

const onUnhandled = (reason: unknown) => unhandled.push(reason)
const failWith = (status: number, body: object): Answer => (response) => {
  response.writeHead(status, { 'Tus-Resumable': '1.0.0', 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}
const count = (kind: Kind) => seen.filter(request => request.kind === kind).length
const line = (text: string) => output.findIndex(entry => entry.includes(text))
const until = (condition: () => boolean) => vi.waitFor(() => expect(condition()).toBe(true), { timeout: 5_000, interval: 5 })

function gate(kind: Kind): () => void {
  let open!: () => void
  gates[kind] = new Promise<void>(resolve => open = resolve)
  return open
}

const reporter: UploadReporter = {
  info: message => output.push(message),
  warn: message => output.push(message),
  error: message => output.push(message),
  success: message => output.push(message),
  intro: message => output.push(message),
  outro: message => output.push(message),
  spinner: () => ({
    start(message) {
      maxOpenSpinners = Math.max(maxOpenSpinners, ++openSpinners)
      output.push(message)
    },
    message() {},
    stop(message) {
      openSpinners--
      output.push(message ?? '')
    },
    error(message) {
      openSpinners--
      output.push(message)
    },
  }),
}

function kindOf(request: IncomingMessage, path: string, body: string, zipUploads: Set<string>): Kind {
  if (path.startsWith('/files/upload/')) {
    const name = Buffer.from(String(request.headers['upload-metadata'] ?? '').split(',')[0]!.split(' ')[1] ?? '', 'base64').toString()
    return name.endsWith('.zip') || zipUploads.has(path) ? 'zip' : 'delta'
  }
  if (path.startsWith('/files/read/'))
    return 'exists'
  if (path === '/bundle/upsert' && body.includes('r2_path'))
    return 'record'
  if (path === '/private/delete_failed_version')
    return 'delete'
  return path === '/private/set_manifest' ? 'manifest' : 'other'
}

function json(path: string, body: string): unknown {
  switch (path) {
    case '/files/config': return { partialUpload: true, partialUploadForced: true, TUSUpload: true, TUSUploadForced: true, maxUploadLength: 1e9, maxChunkSize: 1e8, alertUploadSize: 1e8 }
    case '/private/cli/preflight': return { user_id: 'user', org_id: 'org', app_id: 'com.test.app', warnings: [] }
    case '/private/cli/channels': return [{ id: 7, name: 'production', public: true, version: 1, rollout_version: null, rollout_enabled: false, rollout_percentage_bps: 0 }]
    case '/private/cli/permissions': return { permissions: { 'channel.promote_bundle': true } }
    case '/bundle/upsert': return { id: 42 }
    case '/files/upload_link': return { url: `${host}/plain-put` }
    case '/bundle': return []
    case '/private/request_manifest_upload': return {
      protocol_version: 1,
      version_id: 42,
      default_action: deltaAction,
      default_s3_path_prefix: 'orgs/org/apps/com.test.app/delta/',
      default_upload_target: 'files',
      upload_targets: [{ id: 'files', protocol: 'tus', upload_url: `${host}/files/upload/attachments/`, existence_check_url_prefix: `${host}/files/read/attachments/`, authorization: { type: 'header', header_name: 'X-Token', token_prefix: 't.', expires_at: Math.floor(Date.now() / 1000) + 600 } }],
      entries: (JSON.parse(body).entries as { id: number }[]).map(({ id }) => ({ id, s3_path_suffix: `${id}_file`, upload_token: 'token' })),
    }
    default: return { status: 'ok' }
  }
}

async function upload(options: Record<string, unknown> = {}) {
  return uploadBundleInternal('com.test.app', {
    apikey: 'key',
    apiHost: host,
    filesHost: host,
    path: directory,
    bundle: '1.0.1',
    channel: 'production',
    key: false,
    codeCheck: false,
    ignoreMetadataCheck: true,
    ignoreChecksumCheck: true,
    ...options,
  }, false, reporter).then(() => undefined, (error: Error) => error)
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'capgo-parallel-upload-'))
  await writeFile(join(directory, 'index.html'), '<html><head></head></html>')
  for (let index = 1; index < FILES; index++)
    await writeFile(join(directory, `file-${index}.js`), `export const value = ${index}`)
  seen = []
  storedDeltaFiles = 0
  output = []
  openSpinners = maxOpenSpinners = 0
  unhandled = []
  deltaAction = 'upload'
  faults = {}
  gates = {}
  const zipUploads = new Set<string>()
  const lengths = new Map<string, string>()
  server = createServer(async (request, response) => {
    let body = ''
    try {
      for await (const chunk of request)
        body += chunk.toString('latin1')
    }
    catch {
      return
    }
    const path = new URL(request.url!, 'http://local').pathname
    const kind = kindOf(request, path, body, zipUploads)
    seen.push({ kind, method: request.method!, startedAt: performance.now() })
    await gates[kind]
    if (faults[kind])
      return faults[kind]!(response, request)
    if (kind === 'exists') {
      response.writeHead(404)
      return response.end()
    }
    if (kind === 'zip' || kind === 'delta') {
      if (request.method === 'POST') {
        const location = `/files/upload/attachments/${lengths.size}`
        lengths.set(location, String(request.headers['upload-length']))
        if (kind === 'zip')
          zipUploads.add(location)
        // The bytes may come with the create request, or after it in a PATCH.
        if (body.length > 0 && kind === 'delta')
          storedDeltaFiles++
        response.writeHead(201, { 'Tus-Resumable': '1.0.0', 'Location': host + location, ...(body.length > 0 ? { 'Upload-Offset': String(body.length), 'X-Capgo-Manifest-Size-Receipt': 'receipt' } : {}) })
        return response.end()
      }
      if (kind === 'delta')
        storedDeltaFiles++
      response.writeHead(204, { 'Tus-Resumable': '1.0.0', 'Upload-Offset': lengths.get(path)!, 'X-Capgo-Manifest-Size-Receipt': 'receipt' })
      return response.end()
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(json(path, body)))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  host = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  vi.stubEnv('CAPGO_API_HOST', host)
  vi.stubEnv('CAPGO_FILES_HOST', host)
  vi.stubEnv('CAPGO_DISABLE_TELEMETRY', '1')
  process.on('unhandledRejection', onUnhandled)
})

afterEach(async () => {
  Object.assign(deltaWaitLimits, defaultDeltaWaitLimits)
  await new Promise(resolve => setTimeout(resolve, 20))
  process.off('unhandledRejection', onUnhandled)
  vi.unstubAllEnvs()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(directory, { recursive: true, force: true })
  expect(unhandled).toEqual([])
  // Two live spinners would overwrite each other.
  if (seen.length > 0)
    expect(maxOpenSpinners).toBe(1)
})

describe('zip and delta files sent together', () => {
  it('sends every delta file while the zip is still uploading, and prints them in the old order', async () => {
    const finishZip = gate('zip')
    const result = upload()
    await until(() => storedDeltaFiles === FILES)
    // The delta files are done, but the zip is not: nothing may say so yet.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(line(DELTA_DONE)).toBe(-1)
    expect(count('manifest')).toBe(0)
    finishZip()

    expect(await result).toBeUndefined()
    expect(line(ZIP_DONE)).toBeGreaterThan(-1)
    expect(line(ZIP_DONE)).toBeLessThan(line('Preparing delta update'))
    expect(line('Preparing delta update')).toBeLessThan(line(DELTA_DONE))
    expect([count('record'), count('manifest'), count('delete')]).toEqual([1, 1, 0])
  })

  it('writes the manifest only after slow delta files, once the zip is done', async () => {
    const finishDelta = gate('delta')
    const result = upload()
    await until(() => line(ZIP_DONE) > -1 && line('Preparing delta update') > -1)
    expect(count('manifest')).toBe(0)
    finishDelta()
    expect(await result).toBeUndefined()
    expect(count('manifest')).toBe(1)
  })

  it('keeps the plain HTTP PUT alone on the uplink, because of its total timeout', async () => {
    expect(await upload({ zip: true })).toBeUndefined()
    const put = seen.find(request => request.method === 'PUT' && request.kind === 'other')!
    expect(put.startedAt).toBeLessThan(seen.find(request => request.kind === 'delta')!.startedAt)
    expect(line(ZIP_DONE)).toBeLessThan(line('Preparing delta update'))
  })
})

describe('failures keep the order they had one after the other', () => {
  it.each([['explicit', { delta: true }], ['automatic', {}]])('stops the %s delta files before deleting the version when the zip fails', async (_name, options) => {
    faults.zip = failWith(400, { error: 'zip_refused' })
    const answerDelta = gate('delta')
    const failZip = gate('zip')
    const result = upload(options)
    await until(() => count('delta') >= FILES)
    failZip()

    expect((await result)?.message).toContain('zip_refused')
    // Late answers to the first delta requests must not start the next ones.
    answerDelta()
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(count('delta')).toBe(FILES)
    expect(count('delete')).toBe(1)
    expect(seen.at(-1)?.kind).toBe('delete')
    expect(count('manifest')).toBe(0)
    expect(line('delta')).toBe(-1)
  })

  it('does not wait for a hanging existence check when the zip fails', async () => {
    deltaAction = 'upload_if_doesnt_exist'
    faults.zip = failWith(400, { error: 'zip_refused' })
    gate('exists')
    const failZip = gate('zip')
    const result = upload()
    await until(() => count('exists') === FILES)
    failZip()
    expect((await result)?.message).toContain('zip_refused')
    expect(seen.at(-1)?.kind).toBe('delete')
    expect(count('delta')).toBe(0)
  })

  it('does not wait for a long Retry-After when the zip fails', async () => {
    deltaAction = 'upload_if_doesnt_exist'
    faults.zip = failWith(400, { error: 'zip_refused' })
    faults.exists = (response) => {
      response.writeHead(429, { 'Retry-After': '30' })
      response.end()
    }
    const failZip = gate('zip')
    const result = upload()
    await until(() => count('exists') === FILES)
    failZip()
    expect((await result)?.message).toContain('zip_refused')
    expect(count('exists')).toBe(FILES)
    expect(seen.at(-1)?.kind).toBe('delete')
  }, 10_000)

  it('does not start a long Retry-After when the zip failed just before it', async () => {
    deltaAction = 'upload_if_doesnt_exist'
    faults.zip = failWith(400, { error: 'zip_refused' })
    const failZip = gate('zip')
    let checks = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (!String(input).includes('/files/read/'))
        return realFetch(input, init)
      const signal = getUploadCancelSignal()!
      signal.throwIfAborted()
      checks++
      // Dropping the body ends only once the upload is cancelled, so the wait starts after it.
      const body = new ReadableStream({ cancel: () => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })) })
      return new Response(body, { status: 429, headers: { 'Retry-After': '30' } })
    })
    try {
      const result = upload()
      await until(() => checks === FILES)
      failZip()
      expect((await result)?.message).toContain('zip_refused')
      expect(seen.at(-1)?.kind).toBe('delete')
    }
    finally {
      vi.unstubAllGlobals()
    }
  }, 10_000)

  it('lets the zip finish, then fails with the delta error, when delta was asked for', async () => {
    faults.delta = failWith(400, { error: 'delta_refused' })
    const finishZip = gate('zip')
    const result = upload({ delta: true })
    await until(() => count('delta') >= FILES)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(line('Failed to upload')).toBe(-1)
    finishZip()

    expect((await result)?.message).toContain('delta_refused')
    expect(line(ZIP_DONE)).toBeLessThan(line('Failed to upload'))
    expect(line('Delta upload was explicitly requested but failed')).toBeGreaterThan(-1)
    // As before: the zip is stored, so the version stays.
    expect([count('record'), count('delete'), count('manifest')]).toEqual([1, 0, 0])
  })

  it('succeeds without delta when an automatic delta fails, and says so only after the zip', async () => {
    faults.delta = failWith(400, { error: 'delta_refused' })
    const finishZip = gate('zip')
    const result = upload()
    await until(() => count('delta') >= FILES)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(line(NOT_CRITICAL)).toBe(-1)
    finishZip()

    expect(await result).toBeUndefined()
    expect(line(ZIP_DONE)).toBeLessThan(line(NOT_CRITICAL))
    expect([count('record'), count('delete'), count('manifest')]).toEqual([1, 0, 0])
  })

  it.each([['explicit', { delta: true }], ['automatic', {}]])('reports only the zip error when both fail (%s delta)', async (_name, options) => {
    faults.zip = failWith(400, { error: 'zip_refused' })
    faults.delta = failWith(400, { error: 'delta_refused' })
    const failZip = gate('zip')
    const result = upload(options)
    await until(() => count('delta') >= FILES)
    await new Promise(resolve => setTimeout(resolve, 50))
    failZip()

    expect((await result)?.message).toContain('zip_refused')
    expect(output.join('\n')).not.toMatch(/delta_refused|without the delta files/)
    expect(count('delete')).toBe(1)
  })

  it('deletes the version after the zip when the server abandons the whole upload', async () => {
    faults.delta = failWith(401, { abandon_explicit_error: 'Please contact support.' })
    const finishZip = gate('zip')
    const result = upload()
    await until(() => count('delta') >= FILES)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(count('delete')).toBe(0)
    finishZip()
    expect((await result)?.message).toContain('Please contact support.')
    expect(seen.map(request => request.kind).filter(kind => kind === 'record' || kind === 'delete')).toEqual(['record', 'delete'])
  })
})

describe('recording the zip while delta files fill the uplink', () => {
  const drop: Answer = (_response, request) => request.socket.destroy()

  it('sends the request again once the delta files are done', async () => {
    faults.record = (response, request) => {
      delete faults.record
      drop(response, request)
    }
    const finishDelta = gate('delta')
    const result = upload()
    await until(() => count('record') === 1)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(count('record')).toBe(1)
    finishDelta()
    expect(await result).toBeUndefined()
    expect([count('record'), count('manifest'), count('delete')]).toEqual([2, 1, 0])
  })

  it('fails as before when it fails again, or when the server refuses it', async () => {
    faults.record = drop
    expect((await upload())?.message).toBe('Cannot finish TUS upload')
    expect([count('record'), count('delete'), count('manifest')]).toEqual([2, 1, 0])

    faults.record = failWith(400, { error: 'cannot_upsert_bundle' })
    seen.length = 0
    expect((await upload())?.message).toBe('Cannot finish TUS upload')
    expect([count('record'), count('delete'), count('manifest')]).toEqual([1, 1, 0])
  })
})

describe('bad networks', () => {
  it('stops delta files that never finish, then records the zip instead of hanging', async () => {
    deltaWaitLimits.settleMs = 200
    faults.record = (_response, request) => {
      delete faults.record
      request.socket.destroy()
    }
    // Delta requests stay pending forever: no answer, no error.
    gates.delta = new Promise<void>(() => {})
    const started = performance.now()
    expect(await upload()).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(line('Delta files are taking too long')).toBeGreaterThan(-1)
    expect(line(NOT_CRITICAL)).toBeGreaterThan(line(ZIP_DONE))
    expect([count('record'), count('delete'), count('manifest')]).toEqual([2, 0, 0])
  }, 20_000)

  it('still deletes the failed version when stalled delta files ignore the cancel', async () => {
    Object.assign(deltaWaitLimits, { settleMs: 100, cancelMs: 100 })
    faults.record = (_response, request) => request.socket.destroy()
    gates.delta = new Promise<void>(() => {})
    const started = performance.now()
    expect((await upload())?.message).toBe('Cannot finish TUS upload')
    expect(performance.now() - started).toBeLessThan(5_000)
    expect([count('record'), count('delete'), count('manifest')]).toEqual([2, 1, 0])
  }, 20_000)

  it('finishes without delta when the delta connections drop while the zip uploads', async () => {
    faults.delta = (_response, request) => request.socket.destroy()
    const finishZip = gate('zip')
    const result = upload()
    await until(() => count('delta') >= 1)
    finishZip()
    expect(await result).toBeUndefined()
    expect(line(ZIP_DONE)).toBeLessThan(line(NOT_CRITICAL))
    expect([count('record'), count('delete'), count('manifest')]).toEqual([1, 0, 0])
  }, 20_000)

  it('waits for slow delta files without failing the upload', async () => {
    let release!: () => void
    gates.delta = new Promise<void>(resolve => release = resolve)
    const result = upload()
    await until(() => line(ZIP_DONE) > -1)
    // A slow uplink: the delta files come in long after the zip.
    await new Promise(resolve => setTimeout(resolve, 300))
    release()
    expect(await result).toBeUndefined()
    expect([count('record'), count('manifest'), count('delete')]).toEqual([1, 1, 0])
  })
})

describe('CAPGO_SEQUENTIAL_UPLOAD', () => {
  it('sends the delta files only after the zip is done', async () => {
    vi.stubEnv('CAPGO_SEQUENTIAL_UPLOAD', '1')
    expect(await upload()).toBeUndefined()
    const lastZip = Math.max(...seen.filter(request => request.kind === 'zip').map(request => request.startedAt))
    const firstDelta = Math.min(...seen.filter(request => request.kind === 'delta').map(request => request.startedAt))
    expect(firstDelta).toBeGreaterThan(lastZip)
    expect(seen.findIndex(request => request.kind === 'record')).toBeLessThan(seen.findIndex(request => request.kind === 'delta'))
    expect(count('manifest')).toBe(1)
  })

  it.each([['1', true], ['true', true], ['YES', true], ['0', false], ['', false], [undefined, false]])('reads %s as %s', async (value, expected) => {
    const { sequentialUploadRequested } = await import('../cli/src/bundle/upload')
    expect(sequentialUploadRequested(value === undefined ? {} : { CAPGO_SEQUENTIAL_UPLOAD: value })).toBe(expected)
  })
})
