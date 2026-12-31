import type { AddressInfo, Socket } from 'node:net'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'

// The CLI runs on Node, and Bun's fetch has its own connection pool: run the real probe in Node.
const CLIENT = `
import { fileExistsAtUploadTarget } from './partial.js'
const [url, files, concurrency] = process.argv.slice(2)
const symbol = Symbol.for('undici.globalDispatcher.' + (Number.parseInt(process.versions.undici) >= 8 ? 2 : 1))
await fetch(url + 'warmup')
const real = globalThis[symbol]
let dispatched = 0
globalThis[symbol] = { dispatch: (options, handler) => { dispatched++; return real.dispatch(options, handler) } }
const results = []
let next = 0
await Promise.all(Array.from({ length: Number(concurrency) }, async () => {
  while (next < Number(files)) {
    const index = next++
    results[index] = await fileExistsAtUploadTarget(url, 'f' + index).catch(error => ({ error: error.message }))
  }
}))
console.log(JSON.stringify({ results, dispatched }))
`

interface Seen { method: string, index: number, headers: string, connection: number, nthOnConnection: number, attempt: number }
type Reply = (seen: Seen, socket: Socket) => string | void

const FOUND = 'HTTP/1.1 200 OK\r\nContent-Length: 5000\r\nX-Capgo-Manifest-Size-Receipt: receipt\r\n\r\n'
const MISSING = 'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'
const answer = (seen: Seen) => seen.index % 2 ? FOUND : MISSING
const expected = (files: number) => Array.from({ length: files }, (_, index) => index % 2 ? { exists: true, receipt: 'receipt' } : { exists: false })

let directory: string

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'capgo-head-keepalive-'))
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, '../../src/bundle/partial.ts')], target: 'node', outdir: directory })
  expect(build.success).toBe(true)
  await Bun.write(join(directory, 'package.json'), '{"type":"module"}')
  await Bun.write(join(directory, 'client.js'), CLIENT)
})

afterAll(() => rm(directory, { recursive: true, force: true }))

/** Probe files f0..fN from Node against a raw HTTP/1.1 server. */
async function probe(files: number, concurrency: number, reply: Reply) {
  const seen: Seen[] = []
  const connections = new Set<number>()
  let opened = 0
  const server = createServer((socket) => {
    const connection = ++opened
    let nthOnConnection = 0
    let pending = ''
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      pending += chunk.toString('latin1')
      for (let end = pending.indexOf('\r\n\r\n'); end >= 0; end = pending.indexOf('\r\n\r\n')) {
        const headers = pending.slice(0, end)
        pending = pending.slice(end + 4)
        const [, method, file] = headers.match(/^(\S+) \/(\w+)/)!
        if (file === 'warmup') {
          socket.write(MISSING)
          continue
        }
        connections.add(connection)
        const index = Number(file!.slice(1))
        const request = { method: method!, index, headers, connection, nthOnConnection: ++nthOnConnection, attempt: seen.filter(other => other.index === index).length + 1 }
        seen.push(request)
        const response = reply(request, socket)
        if (response)
          socket.write(response)
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    const child = spawn('node', [join(directory, 'client.js'), url, String(files), String(concurrency)], { stdio: ['ignore', 'pipe', 'inherit'] })
    let output = ''
    child.stdout.on('data', chunk => output += chunk)
    await new Promise(resolve => child.on('close', resolve))
    const { results, dispatched } = JSON.parse(output) as { results: unknown[], dispatched: number }
    return { results, dispatched, seen, connections: connections.size }
  }
  finally {
    server.close()
  }
}

describe.concurrent('existence checks on Node reuse connections', () => {
  it('sends the same HEAD requests over a few connections, through the global dispatcher', async () => {
    const run = await probe(200, 10, answer)
    expect(run.results).toEqual(expected(200))
    expect(run.seen).toHaveLength(200)
    expect(run.connections).toBeLessThan(50)
    // Proxy and certificate settings live in fetch's global dispatcher.
    expect(run.dispatched).toBe(200)
    for (const request of run.seen) {
      expect(request.method).toBe('HEAD')
      expect(request.headers).toMatch(/\r\nx-cli-version: /i)
      expect(request.headers).toMatch(/\r\ncache-control: no-cache/i)
    }
  }, 30_000)

  it.each<[string, Reply]>([
    ['closes every connection', seen => answer(seen).replace('\r\n', '\r\nConnection: close\r\n')],
    ['closes every connection without saying so', (seen, socket) => void socket.end(answer(seen))],
    ['drops every request on a reused connection', (seen, socket) => seen.nthOnConnection > 1 ? void socket.destroy() : answer(seen)],
    ['drops the first answer midway', (seen, socket) => seen.attempt === 1 && seen.index % 5 === 0 ? void socket.end(answer(seen).slice(0, 25)) : answer(seen)],
    ['sends a body after HEAD', seen => `${answer(seen)}not allowed here`],
    ['answers 503 first', seen => seen.attempt === 1 ? 'HTTP/1.1 503 Busy\r\nContent-Length: 0\r\n\r\n' : answer(seen)],
    ['answers 429 with Retry-After first', seen => seen.attempt === 1 ? 'HTTP/1.1 429 Slow\r\nRetry-After: 1\r\nContent-Length: 0\r\n\r\n' : answer(seen)],
  ])('gets every answer right when the server %s', async (_name, reply) => {
    const run = await probe(200, 20, reply)
    expect(run.results).toEqual(expected(200))
    expect(run.seen.every(request => request.method === 'HEAD')).toBe(true)
  }, 30_000)

  it.each([500, 302])('fails on HTTP %i without retrying or following it', async (status) => {
    const run = await probe(5, 1, () => `HTTP/1.1 ${status} No\r\nLocation: /f99\r\nContent-Length: 0\r\n\r\n`)
    expect(run.results).toEqual(Array.from({ length: 5 }, () => ({ error: `Cannot check whether manifest file exists (HTTP ${status})` })))
    expect(run.seen).toHaveLength(5)
  }, 30_000)

  it('fails, and never answers "missing", when the server always drops the request', async () => {
    const run = await probe(5, 5, (_seen, socket) => void socket.destroy())
    expect(run.results).toEqual(Array.from({ length: 5 }, () => ({ error: 'fetch failed' })))
    expect(run.seen).toHaveLength(20)
  }, 30_000)
})
