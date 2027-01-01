import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uploadInParallelParts } from '../src/build/parallel-upload'

const MB = 1024 * 1024
const PART = 5 * MB
type Fault = 'drop' | 'status' | 'html' | 'forbidden' | 'silent'

function fakeServer() {
  const state = {
    parts: new Map<number, Buffer>(),
    calls: [] as string[],
    apiKeys: [] as (string | undefined)[],
    partKeys: [] as (string | undefined)[],
    faults: new Map<number, Fault[]>(),
    createStatus: 200,
    /** Answers a probe after this many ms (an empty one at once), or never. */
    probe: 5 as number | 'silent' | 'small_only' | 'html' | 'drop',
    probed: [] as number[],
    partDelay: 0,
    completeReplies: [] as ('lost' | number)[],
    completed: false,
    active: 0,
    peak: 0,
    partsUrl: undefined as string | undefined,
    size: 0,
  }
  const server = createServer(async (req, res) => {
    const url = req.url!
    const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (req.method === 'PUT') {
      const n = Number(url.split('/').pop())
      state.calls.push(`part ${n}`)
      state.partKeys.push(req.headers.authorization)
      const fault = state.faults.get(n)?.shift()
      if (fault === 'drop') {
        req.once('data', () => req.socket.destroy())
        return
      }
      if (fault === 'silent')
        return void req.resume()
      state.peak = Math.max(state.peak, ++state.active)
      const chunks: Buffer[] = []
      try {
        for await (const chunk of req) chunks.push(chunk as Buffer)
      }
      catch {
        return // the client gave up on this part
      }
      finally {
        setTimeout(() => state.active--, state.partDelay - 50)
      }
      if (fault === 'status')
        return json(503, {})
      if (fault === 'forbidden')
        return json(401, {})
      if (fault === 'html')
        return void res.writeHead(200).end('<html>sign in</html>')
      await new Promise(resolve => setTimeout(resolve, state.partDelay))
      state.parts.set(n, Buffer.concat(chunks))
      return json(200, { partNumber: n, etag: `e${n}` })
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (url === '/parts/tok/probe') {
      if (state.probe === 'silent')
        return
      if (state.probe === 'drop')
        return void req.socket.destroy()
      if (state.probe === 'html')
        return void res.writeHead(200).end('<html>sign in</html>')
      const bytes = Number(req.headers['content-length'])
      if (state.probe === 'small_only' && bytes)
        return
      state.probed.push(bytes)
      await new Promise(resolve => setTimeout(resolve, bytes ? Number(state.probe) : 0))
      return json(200, { status: 'ok' })
    }
    if (url.startsWith('/parts/tok/complete')) {
      state.calls.push('complete')
      const reply = state.completeReplies.shift()
      const { parts } = JSON.parse(raw)
      if (typeof reply === 'number')
        return json(reply, {})
      state.completed = parts.every((p: { partNumber: number, etag: string }, i: number) => p.partNumber === i + 1 && p.etag === `e${i + 1}`)
      if (reply === 'lost')
        return void req.socket.destroy()
      return json(200, { status: 'ok' })
    }
    state.apiKeys.push(req.headers.authorization)
    if (url.endsWith('/abort')) {
      state.calls.push('abort')
      return json(200, { completed: state.completed })
    }
    state.calls.push('create')
    if (state.createStatus !== 200)
      return json(state.createStatus, {})
    state.size = JSON.parse(raw).size
    json(200, { parts_url: state.partsUrl ?? `http://127.0.0.1:${port()}/parts/tok`, part_size: PART, part_count: Math.ceil(state.size / PART), concurrency: 16 })
  })
  const port = () => (server.address() as { port: number }).port
  return { server, state, port }
}

let fake: ReturnType<typeof fakeServer>
let dir: string
beforeEach(async () => {
  fake = fakeServer()
  await new Promise<void>(resolve => fake.server.listen(0, '127.0.0.1', resolve))
  dir = mkdtempSync(join(tmpdir(), 'capgo-parts-'))
})
afterEach(() => {
  fake.server.closeAllConnections()
  fake.server.close()
  rmSync(dir, { recursive: true, force: true })
})

function run(size: number, extra: { onProgress?: (n: number) => void, idle?: number, probe?: number } = {}) {
  const data = randomBytes(size)
  const path = join(dir, 'project.zip')
  writeFileSync(path, data)
  const stored = () => createHash('sha256').update(Buffer.concat([...fake.state.parts].sort(([a], [b]) => a - b).map(([, b]) => b))).digest('hex')
  const sha = createHash('sha256').update(data).digest('hex')
  const result = uploadInParallelParts({
    host: `http://127.0.0.1:${fake.port()}`,
    jobId: 'job-1',
    appId: 'com.example.app',
    headers: { authorization: 'key' },
    path,
    size,
    onProgress: extra.onProgress,
    timeouts: { api: 2000, connect: 300, probe: extra.probe ?? 5000, idle: extra.idle ?? 2000, retryDelays: [5, 5, 5] },
  })
  return { result, stored, sha }
}

describe('uploadInParallelParts', () => {
  it('stores identical bytes, in parallel, without sending the API key to the upload host', async () => {
    const seen: number[] = []
    const { result, stored, sha } = run(42 * MB + 7, { onProgress: n => seen.push(n) })
    expect(await result).toEqual({ uploaded: true })
    expect(stored()).toBe(sha)
    expect(fake.state.parts.size).toBe(9)
    expect(fake.state.peak).toBeGreaterThan(1)
    expect(Math.max(...seen)).toBe(42 * MB + 7)
    expect(fake.state.apiKeys).toEqual(['key'])
    expect(fake.state.partKeys.every(key => key === undefined)).toBe(true)
  })

  it('leaves empty, tiny and one-part files to TUS without a request', async () => {
    for (const size of [0, 1, PART])
      expect(await run(size).result).toEqual({ uploaded: false, reason: 'small_file' })
    expect(fake.state.calls).toEqual([])
  })

  it('sends only the failed parts again after a dropped connection or a 5xx', async () => {
    fake.state.faults.set(2, ['drop'])
    fake.state.faults.set(3, ['status', 'status'])
    const { result, stored, sha } = run(22 * MB)
    expect(await result).toEqual({ uploaded: true })
    expect(stored()).toBe(sha)
    const count = (n: number) => fake.state.calls.filter(call => call === `part ${n}`).length
    expect([1, 2, 3, 4, 5].map(count)).toEqual([1, 2, 3, 1, 1])
  })

  it('asks again when the answer of the completion is lost', async () => {
    fake.state.completeReplies = ['lost', 502]
    const { result } = run(11 * MB)
    expect(await result).toEqual({ uploaded: true })
    expect(fake.state.calls.filter(call => call.startsWith('part'))).toHaveLength(3)
  })

  it('does not upload again when only the answers of a stored upload were lost', async () => {
    fake.state.completeReplies = ['lost', 'lost', 'lost', 'lost']
    expect(await run(11 * MB).result).toEqual({ uploaded: true })
    expect(fake.state.calls.at(-1)).toBe('abort')
  })

  it.each([
    ['a part that keeps failing', () => fake.state.faults.set(1, ['status', 'status', 'status', 'status']), 'part_503'],
    ['an expired session', () => fake.state.faults.set(1, ['forbidden']), 'part_401'],
    ['a filtering proxy page', () => fake.state.faults.set(1, ['html']), 'part_invalid'],
    ['a refused completion', () => { fake.state.completeReplies = [409] }, 'complete_409'],
  ])('gives the archive back before TUS after %s', async (_name, arrange, reason) => {
    arrange()
    expect(await run(11 * MB).result).toEqual({ uploaded: false, reason })
    expect(fake.state.calls.at(-1)).toBe('abort')
  })

  it('gives up at once when the upload host is blocked', async () => {
    fake.state.partsUrl = 'http://127.0.0.1:9/parts/tok'
    expect(await run(11 * MB).result).toEqual({ uploaded: false, reason: 'ECONNREFUSED' })
    expect(fake.state.calls).toEqual(['create', 'abort'])
  })

  it('gives up when the upload host swallows the bytes', async () => {
    for (const n of [1, 2, 3])
      fake.state.faults.set(n, ['silent'])
    expect(await run(11 * MB, { idle: 200 }).result).toEqual({ uploaded: false, reason: 'timeout' })
    expect(fake.state.calls.at(-1)).toBe('abort')
  })

  it('gives up after the probe time when the network swallows everything', async () => {
    fake.state.probe = 'silent'
    expect(await run(11 * MB, { probe: 200 }).result).toEqual({ uploaded: false, reason: 'timeout' })
    expect(fake.state.calls).toEqual(['create', 'abort'])
  })

  it('gives up after the probe time when the network only lets small requests through', async () => {
    fake.state.probe = 'small_only'
    fake.state.faults.set(1, ['silent'])
    expect(await run(11 * MB, { probe: 600, idle: 5000 }).result).toEqual({ uploaded: false, reason: 'timeout' })
    expect(fake.state.calls).toEqual(['create', 'part 1', 'abort'])
  })

  it.each([['html', 'part_invalid'], ['drop', 'ECONNRESET']] as const)('gives up without sending a part when every probe gets %s', async (probe, reason) => {
    fake.state.probe = probe
    expect(await run(11 * MB).result).toEqual({ uploaded: false, reason })
    expect(fake.state.calls).toEqual(['create', 'abort'])
  })

  it('uses two connections when 1 MB of probes comes back late, and more once a part proves the uplink fast', async () => {
    fake.state.probe = 600
    fake.state.partDelay = 4100
    const slow = run(14 * MB, { idle: 6000 })
    expect(await slow.result).toEqual({ uploaded: true })
    expect(slow.stored()).toBe(slow.sha)
    expect(fake.state.peak).toBe(2)
    expect(fake.state.probed).toEqual([0, ...Array.from({ length: 16 }, () => 64 * 1024)])
    fake.state.partDelay = 100
    expect(await run(60 * MB).result).toEqual({ uploaded: true })
    expect(fake.state.peak).toBeGreaterThan(4)
  }, 30_000)

  it('sends a silent part again once another part was answered', async () => {
    fake.state.faults.set(2, ['silent'])
    const { result, stored, sha } = run(22 * MB, { idle: 700 })
    expect(await result).toEqual({ uploaded: true })
    expect(stored()).toBe(sha)
  })

  it.each([[404, 'not_offered', false], [501, 'not_offered', false], [403, 'create_403', false], [500, 'create_500', true]] as const)('uses TUS when the server answers %d', async (status, reason, aborts) => {
    fake.state.createStatus = status
    expect(await run(11 * MB).result).toEqual({ uploaded: false, reason })
    expect(fake.state.calls).toEqual(aborts ? ['create', 'abort'] : ['create'])
  })
})
