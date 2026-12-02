// Every R2 call Capgo makes, through a pinned workerd's bundled r2.js and the shim, against a real
// S3 server, each checked from the other side with the S3 client Capgo's `utils/s3.ts` uses.
//
// Needs S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY (from s3-server.sh) and
// runs only with R2_SHIM_CONFORMANCE=1. See ../../README.md.

import type { ChildProcess } from 'node:child_process'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { S3Client } from '@bradenmacdonald/s3-lite-client'
import { AwsClient } from 'aws4fetch'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

export const WORKERD_VERSION = '1.20261129.1'
const MiB = 1024 * 1024
const here = dirname(fileURLToPath(import.meta.url))
const shimRoot = join(here, '..', '..')
const enabled = process.env.R2_SHIM_CONFORMANCE === '1'
const env = {
  endpoint: process.env.S3_ENDPOINT ?? '',
  region: process.env.S3_REGION || 'us-east-1',
  accessKey: process.env.S3_ACCESS_KEY_ID ?? '',
  secretKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
  // Fixed: workerd.capnp binds R2 to this bucket.
  bucket: 'capgo-r2',
  candidate: process.env.S3_CANDIDATE || 'unknown',
  // 0 for a server known to ignore If-Match / If-None-Match on PUT (Garage): the probe still
  // reports what it answers, but R2's compare-and-swap is not fenced there, so the fence test skips.
  conditionalPut: process.env.S3_CONDITIONAL_PUT !== '0',
}
const probePort = Number(process.env.R2_SHIM_PROBE_PORT ?? 18795)
const shimPort = Number(process.env.R2_SHIM_PORT ?? 18796)
const run = `conformance-${randomUUID().slice(0, 8)}`

/** The bytes probe.js generates for `{size, seed}`. */
function bytes(size: number, seed: number): Uint8Array {
  const out = new Uint8Array(size)
  for (let i = 0; i < size; i++)
    out[i] = (i * 31 + seed) & 0xFF
  return out
}
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')
const md5 = (data: Uint8Array): string => createHash('md5').update(data).digest('hex')

interface Described {
  key: string
  size: number
  etag: string
  httpEtag: string
  version: string
  uploaded: number
  httpMetadata: Record<string, string>
  customMetadata: Record<string, string>
  range?: { offset: number, length: number }
  checksums: Record<string, string>
  byteLength?: number
  sha256?: string
  base64?: string
}

async function r2<T = Described | null>(op: Record<string, unknown>): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${probePort}/`, { method: 'POST', body: JSON.stringify(op) })
  const answer = await response.json() as { result?: T, error?: string }
  if (answer.error !== undefined)
    throw new Error(answer.error)
  return answer.result as T
}

let workerd: ChildProcess | undefined
// Keys in the bucket before the run, so the escape check only judges this run's writes.
const existing = new Set<string>()
let workerdLog = ''
const s3 = new S3Client({
  endPoint: env.endpoint || 'http://127.0.0.1:1',
  accessKey: env.accessKey,
  secretKey: env.secretKey,
  region: env.region,
  bucket: env.bucket,
  pathStyle: true,
})
const raw = new AwsClient({ accessKeyId: env.accessKey || 'x', secretAccessKey: env.secretKey || 'x', service: 's3', region: env.region, retries: 0 })
const rawUrl = (key: string): string => `${env.endpoint}/${env.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`

async function s3Missing(key: string): Promise<boolean> {
  return !(await s3.exists(key))
}

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (workerd?.exitCode !== null && workerd?.exitCode !== undefined)
      throw new Error(`workerd exited ${workerd.exitCode}:\n${workerdLog}`)
    try {
      await fetch(url, { method: 'POST', body: '{"op":"head","key":"warmup"}' })
      return
    }
    catch {
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  throw new Error(`workerd did not start:\n${workerdLog}`)
}

describe.runIf(enabled)(`R2 through the shim on ${env.candidate}`, () => {
  beforeAll(async () => {
    const build = spawnSync('bun', ['build', 'src/index.ts', '--target=browser', '--format=esm', '--outfile', 'dist/s3blobs.js'], { cwd: shimRoot, encoding: 'utf8' })
    if (build.status !== 0)
      throw new Error(`shim build failed: ${build.stderr}`)
    const created = await raw.fetch(`${env.endpoint}/${env.bucket}`, { method: 'PUT' })
    if (!created.ok && created.status !== 409)
      throw new Error(`CreateBucket: ${created.status} ${await created.text()}`)
    for await (const o of s3.listObjects({ prefix: '' }))
      existing.add(o.key)
    workerd = spawn('npx', ['--yes', `workerd@${WORKERD_VERSION}`, 'serve', '--experimental', join(here, 'workerd.capnp'), '--socket-addr', `probe=127.0.0.1:${probePort}`, '--socket-addr', `shim=127.0.0.1:${shimPort}`], {
      env: {
        ...process.env,
        S3_ENDPOINT: env.endpoint,
        S3_REGION: env.region,
        S3_ACCESS_KEY_ID: env.accessKey,
        S3_SECRET_ACCESS_KEY: env.secretKey,
        S3_BUCKETS: env.bucket,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    workerd.stdout?.on('data', (d) => { workerdLog += d })
    workerd.stderr?.on('data', (d) => { workerdLog += d })
    await waitFor(`http://127.0.0.1:${probePort}/`, 110_000)
  })

  afterAll(() => {
    workerd?.kill()
    if (workerdLog.trim())
      console.log(`workerd log:\n${workerdLog.slice(-4000)}`)
  })

  it('the S3 server honours conditional PUT (If-None-Match: *, If-Match)', async () => {
    const key = `${run}/raw-conditional`
    const put = (headers: Record<string, string> = {}, body = 'x') => raw.fetch(rawUrl(key), { method: 'PUT', headers, body })
    const results: Record<string, number> = {}
    results.create = (await put()).status
    results['if-none-match * on existing'] = (await put({ 'if-none-match': '*' })).status
    results['if-none-match * on missing'] = (await raw.fetch(rawUrl(`${key}-new`), { method: 'PUT', headers: { 'if-none-match': '*' }, body: 'y' })).status
    results['if-match wrong etag'] = (await put({ 'if-match': '"00000000000000000000000000000000"' })).status
    const etag = (await s3.statObject(key)).etag
    results['if-match right etag'] = (await put({ 'if-match': `"${etag}"` }, 'z')).status
    const summary = `${env.candidate}: ${JSON.stringify(results)}`
    console.log(summary)
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- conditional PUT ${summary}\n`)
    if (!env.conditionalPut)
      return
    expect(results).toEqual({
      'create': 200,
      'if-none-match * on existing': 412,
      'if-none-match * on missing': 200,
      'if-match wrong etag': 412,
      'if-match right etag': 200,
    })
  })

  it('put with httpMetadata, customMetadata and sha256 lands at the same key in S3', async () => {
    const key = `${run}/orgs/o1/apps/a1/small.zip`
    const data = bytes(1000, 1)
    const put = await r2({
      op: 'put',
      key,
      data: { size: 1000, seed: 1 },
      options: { httpMetadata: { contentType: 'application/zip', cacheControl: 'no-cache' }, customMetadata: { 'X-Checksum-Sha256': 'abc==' }, sha256: sha256(data) },
    })
    expect(put).toMatchObject({ key, size: 1000, etag: md5(data) })

    const stat = await s3.statObject(key)
    expect(stat.size).toBe(1000)
    expect(stat.etag).toBe(md5(data))
    expect(stat.metadata['Content-Type']).toBe('application/zip')
    expect(JSON.parse(stat.metadata['x-amz-meta-workerd-r2'] ?? '{}')).toMatchObject({ custom: { 'X-Checksum-Sha256': 'abc==' } })
    const body = new Uint8Array(await (await s3.getObject(key)).arrayBuffer())
    expect(sha256(body)).toBe(sha256(data))

    const head = await r2({ op: 'head', key })
    expect(head).toMatchObject({
      size: 1000,
      etag: md5(data),
      httpMetadata: { contentType: 'application/zip', cacheControl: 'no-cache' },
      customMetadata: { 'X-Checksum-Sha256': 'abc==' },
      checksums: { md5: md5(data), sha256: sha256(data) },
    })
  })

  it('a put whose sha256 doesn\'t match is refused and stores nothing', async () => {
    const key = `${run}/bad-digest`
    await expect(r2({ op: 'put', key, data: { size: 100, seed: 2 }, options: { sha256: '0'.repeat(64) } })).rejects.toThrow(/SHA-256|checksum/i)
    expect(await s3Missing(key)).toBe(true)
  })

  it('an object written through S3 is read through R2: head, get, range, Headers range, suffix', async () => {
    const key = `${run}/from-s3/bundle.zip`
    const data = bytes(4000, 3)
    await s3.putObject(key, data, { metadata: { 'Content-Type': 'text/plain', 'x-amz-meta-foo': 'bar' } })

    expect(await r2({ op: 'head', key })).toMatchObject({ size: 4000, etag: md5(data), httpMetadata: { contentType: 'text/plain' }, customMetadata: { foo: 'bar' } })
    const whole = await r2({ op: 'get', key })
    expect(whole?.sha256).toBe(sha256(data))
    const ranged = await r2({ op: 'get', key, options: { range: { offset: 10, length: 10 } } })
    expect([ranged?.byteLength, ranged?.range]).toEqual([10, { offset: 10, length: 10 }])
    expect(ranged?.sha256).toBe(sha256(data.subarray(10, 20)))
    const header = await r2({ op: 'get', key, rangeHeader: 'bytes=2-9' })
    expect(header?.sha256).toBe(sha256(data.subarray(2, 10)))
    const suffix = await r2({ op: 'get', key, options: { range: { suffix: 5 } } })
    expect(suffix?.sha256).toBe(sha256(data.subarray(3995)))
    expect(await r2({ op: 'head', key: `${run}/from-s3/missing.zip` })).toBeNull()
    expect(await r2({ op: 'get', key: `${run}/from-s3/missing.zip` })).toBeNull()
  })

  it('onlyIf etagDoesNotMatch * and etagMatches behave as R2 (compare-and-swap)', async () => {
    const key = `${run}/plugin-state/pointer.json`
    const first = await r2({ op: 'put', key, data: { text: '{"v":1}' }, options: { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json' } } })
    expect(first?.etag).toBe(md5(new TextEncoder().encode('{"v":1}')))
    expect(await r2({ op: 'put', key, data: { text: '{"v":2}' }, options: { onlyIf: { etagDoesNotMatch: '*' } } })).toBeNull()
    expect(await r2({ op: 'put', key, data: { text: '{"v":2}' }, options: { onlyIf: { etagMatches: '0'.repeat(32) } } })).toBeNull()
    const second = await r2({ op: 'put', key, data: { text: '{"v":3}' }, options: { onlyIf: { etagMatches: first?.etag } } })
    expect(second?.etag).toBe(md5(new TextEncoder().encode('{"v":3}')))
    expect(await (await s3.getObject(key)).text()).toBe('{"v":3}')
  })

  it.runIf(env.conditionalPut)('the shim fences a write on If-None-Match: * and If-Match itself', async () => {
    const key = `${run}/fence`
    const url = (k: string) => `http://127.0.0.1:${shimPort}/${encodeURIComponent(`${env.bucket}/${k}`)}`
    await s3.putObject(key, 'one')
    const etag = (await s3.statObject(key)).etag
    const put = (headers: Record<string, string>, body: string) => fetch(url(key), { method: 'PUT', headers: { 'content-length': String(body.length), ...headers }, body })
    expect((await put({ 'if-none-match': '*' }, 'two')).status).toBe(412)
    expect((await put({ 'if-match': '0'.repeat(32) }, 'two')).status).toBe(412)
    expect((await put({ 'if-match': etag }, 'two')).status).toBe(200)
    expect(await (await s3.getObject(key)).text()).toBe('two')
  })

  it('a put over 8 MiB streams as a native multipart upload', async () => {
    const key = `${run}/orgs/o1/apps/a1/big.zip`
    const size = 9 * MiB + 17
    const data = bytes(size, 4)
    const put = await r2({ op: 'put', key, data: { size, seed: 4 }, options: { httpMetadata: { contentType: 'application/zip' }, customMetadata: { k: 'v' } } })
    expect(put?.etag).toMatch(/-2$/)
    const stat = await s3.statObject(key)
    expect([stat.size, stat.etag]).toEqual([size, put?.etag])
    const got = await r2({ op: 'get', key })
    expect([got?.byteLength, got?.sha256, got?.customMetadata]).toEqual([size, sha256(data), { k: 'v' }])
    const across = await r2({ op: 'get', key, options: { range: { offset: 8 * MiB - 5, length: 10 } } })
    expect(across?.sha256).toBe(sha256(data.subarray(8 * MiB - 5, 8 * MiB + 5)))
  })

  it('multipart create, resume, uploadPart, complete (as the TUS upload handler does)', async () => {
    const key = `${run}/orgs/o1/apps/a1/multi.zip`
    const { uploadId } = await r2<{ uploadId: string }>({ op: 'mpCreate', key, options: { httpMetadata: { contentType: 'application/zip' }, customMetadata: { 'X-Checksum-Sha256': 'mp==' } } })
    const part1 = await r2<{ partNumber: number, etag: string }>({ op: 'mpPart', key, uploadId, partNumber: 1, data: { size: 5 * MiB, seed: 5 } })
    const part2 = await r2<{ partNumber: number, etag: string }>({ op: 'mpPart', key, uploadId, partNumber: 2, data: { size: 1234, seed: 6 } })
    expect(part1.etag).toBe(md5(bytes(5 * MiB, 5)))
    await expect(r2({ op: 'mpComplete', key, uploadId, parts: [part1, { partNumber: 2, etag: '0'.repeat(32) }] })).rejects.toThrow(/parts could not be found/)
    const done = await r2({ op: 'mpComplete', key, uploadId, parts: [part1, part2] })
    expect(done).toMatchObject({ size: 5 * MiB + 1234, httpMetadata: { contentType: 'application/zip' }, customMetadata: { 'X-Checksum-Sha256': 'mp==' } })
    expect(done?.etag).toMatch(/-2$/)
    const stat = await s3.statObject(key)
    expect([stat.size, stat.etag, stat.metadata['Content-Type']]).toEqual([5 * MiB + 1234, done?.etag, 'application/zip'])
    const whole = new Uint8Array(await (await s3.getObject(key)).arrayBuffer())
    expect(sha256(whole)).toBe(sha256(new Uint8Array([...bytes(5 * MiB, 5), ...bytes(1234, 6)])))
  })

  it('multipart abort leaves nothing behind; aborting an unknown upload succeeds', async () => {
    const key = `${run}/aborted.zip`
    const { uploadId } = await r2<{ uploadId: string }>({ op: 'mpCreate', key })
    await r2({ op: 'mpPart', key, uploadId, partNumber: 1, data: { size: 5 * MiB, seed: 7 } })
    expect(await r2({ op: 'mpAbort', key, uploadId })).toBeNull()
    expect(await s3Missing(key)).toBe(true)
    expect(await r2({ op: 'head', key })).toBeNull()
    expect(await r2({ op: 'mpAbort', key, uploadId })).toBeNull()
  })

  it('list with prefix, include customMetadata, limit/cursor and delimiter sees R2 and S3 writes', async () => {
    const prefix = `${run}/list/`
    for (const name of ['a', 'b', 'dir/c'])
      await r2({ op: 'put', key: prefix + name, data: { text: name }, options: { customMetadata: { name } } })
    await s3.putObject(`${prefix}s3-written`, 'x', { metadata: { 'x-amz-meta-name': 'from-s3' } })

    const seen: Described[] = []
    let cursor: string | undefined
    for (let page = 0; page < 10; page++) {
      const listed = await r2<{ objects: Described[], truncated: boolean, cursor?: string }>({ op: 'list', options: { prefix, limit: 2, cursor, include: ['customMetadata'] } })
      seen.push(...listed.objects)
      if (!listed.truncated)
        break
      cursor = listed.cursor
    }
    expect(seen.map(o => [o.key, o.customMetadata])).toEqual([
      [`${prefix}a`, { name: 'a' }],
      [`${prefix}b`, { name: 'b' }],
      [`${prefix}dir/c`, { name: 'dir/c' }],
      [`${prefix}s3-written`, { name: 'from-s3' }],
    ])
    const delimited = await r2<{ objects: Described[], delimitedPrefixes: string[] }>({ op: 'list', options: { prefix, delimiter: '/' } })
    expect(delimited.objects.map(o => o.key)).toEqual([`${prefix}a`, `${prefix}b`, `${prefix}s3-written`])
    expect(delimited.delimitedPrefixes).toEqual([`${prefix}dir/`])

    const viaS3: string[] = []
    for await (const o of s3.listObjects({ prefix }))
      viaS3.push(o.key)
    expect(viaS3).toEqual(seen.map(o => o.key))
  })

  it('delete through R2 is seen by S3, and through S3 by R2', async () => {
    const key = `${run}/delete/one`
    await r2({ op: 'put', key, data: { text: 'x' } })
    await r2({ op: 'delete', key })
    expect(await s3Missing(key)).toBe(true)
    await s3.putObject(`${run}/delete/two`, 'y')
    await s3.putObject(`${run}/delete/three`, 'z')
    await s3.deleteObject(`${run}/delete/two`)
    expect(await r2({ op: 'head', key: `${run}/delete/two` })).toBeNull()
    await r2({ op: 'delete', keys: [`${run}/delete/three`, `${run}/delete/never-existed`] })
    expect(await s3Missing(`${run}/delete/three`)).toBe(true)
  })

  it('keeps stored bytes as they are, Content-Encoding included', async () => {
    const key = `${run}/encoded.json.gz`
    const gzipped = Uint8Array.from([0x1F, 0x8B, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0xAB, 0xAE, 0x05, 0x00, 0x43, 0xBF, 0xA6, 0xA3, 0x02, 0x00, 0x00, 0x00])
    const base64 = Buffer.from(gzipped).toString('base64')
    await r2({ op: 'put', key, data: { base64 }, options: { httpMetadata: { contentEncoding: 'gzip', contentType: 'application/json' } } })
    // Node's fetch would gunzip a GET, so check the stored size and header on S3's side.
    const stat = await s3.statObject(key)
    expect([stat.size, stat.metadata['Content-Encoding']]).toEqual([gzipped.byteLength, 'gzip'])
    const viaR2 = await r2({ op: 'get', key })
    expect([viaR2?.base64, viaR2?.httpMetadata.contentEncoding]).toEqual([base64, 'gzip'])
  })

  it('refuses keys that climb out of the bucket, and buckets outside S3_BUCKETS', async () => {
    await expect(r2({ op: 'put', key: '../escape', data: { text: 'x' } })).rejects.toThrow(/object name is not valid/)
    await expect(r2({ op: 'put', key: 'a/../../escape', data: { text: 'x' } })).rejects.toThrow(/object name is not valid/)
    await expect(r2({ op: 'put', binding: 'R2_NOT_ALLOWED', key: 'x', data: { text: 'x' } })).rejects.toThrow()

    const shim = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${shimPort}/${path}`, init)
    for (const path of [
      encodeURIComponent(`${env.bucket}/../other/x`),
      encodeURIComponent(`${env.bucket}/a/../../x`),
      encodeURIComponent(`${env.bucket}/.`),
      encodeURIComponent(`${env.bucket}/`),
      encodeURIComponent('../x'),
      encodeURIComponent('other-bucket/x'),
      `${env.bucket}/%2e%2e/x`,
    ]) {
      const response = await shim(path, { method: 'PUT', headers: { 'content-length': '1' }, body: 'x' })
      expect(response.status, path).toBeGreaterThanOrEqual(400)
    }
    const listOther = await shim(`?list=&prefix=${encodeURIComponent('other-bucket/')}`)
    expect(listOther.status).toBe(403)
    // Nothing this run wrote landed outside its own keys.
    for await (const o of s3.listObjects({ prefix: '' })) {
      if (!existing.has(o.key))
        expect(o.key.startsWith(`${run}/`), o.key).toBe(true)
    }
  })
})
