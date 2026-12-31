import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ResolvedManifestUpload } from '../../src/bundle/manifest-upload'
import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { uploadPartial } from '../../src/bundle/partial'
import { runWithUploadReporter } from '../../src/bundle/reporter'

const MB = 1024 * 1024
const SINGLE_REQUEST_MAX = 256 * 1024
const RECEIPT = 'X-Capgo-Manifest-Size-Receipt'

interface SeenRequest {
  method: string
  file: string
  bytes: number
  headers: IncomingMessage['headers']
}

/** Return true when the hook answered (or killed) the request itself. */
type Hook = (seen: SeenRequest, req: IncomingMessage, res: ServerResponse, state: TusState) => boolean | void

interface TusState {
  requests: SeenRequest[]
  stored: Map<string, Buffer>
  store: (file: string, offset: number, body: Buffer) => number
}

/** Minimal TUS server with the contract of the files worker: a receipt only once every byte is stored. */
async function withTusServer<T>(hook: Hook, run: (url: string, state: TusState) => Promise<T>): Promise<T> {
  const lengths = new Map<string, number>()
  const state: TusState = {
    requests: [],
    stored: new Map(),
    store(file, offset, body) {
      const bytes = Buffer.concat([(state.stored.get(file) ?? Buffer.alloc(0)).subarray(0, offset), body])
      state.stored.set(file, bytes)
      return bytes.length
    },
  }
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req)
      chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    const method = req.method!
    const file = method === 'POST'
      ? Buffer.from(String(req.headers['upload-metadata']).match(/filename (\S+?)(?:,|$)/)![1]!, 'base64').toString()
      : decodeURIComponent(req.url!.slice('/upload/'.length))
    const seen = { method, file, bytes: body.length, headers: req.headers }
    state.requests.push(seen)
    if (method === 'POST')
      lengths.set(file, Number(req.headers['upload-length']))
    if (hook(seen, req, res, state))
      return
    const offset = method === 'HEAD'
      ? state.stored.get(file)?.length ?? 0
      : state.store(file, Number(req.headers['upload-offset'] ?? 0), body)
    const length = lengths.get(file)!
    res.writeHead(method === 'POST' ? 201 : method === 'PATCH' ? 204 : 200, {
      'Tus-Resumable': '1.0.0',
      'Upload-Offset': String(offset),
      ...(method === 'POST' ? { Location: `/upload/${encodeURIComponent(file)}` } : {}),
      ...(method === 'HEAD' ? { 'Upload-Length': String(length) } : {}),
      ...(offset === length ? { [RECEIPT]: `receipt-${file}` } : {}),
    })
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/upload/`, state)
  }
  finally {
    server.closeAllConnections()
    server.close()
  }
}

const silentReporter = {
  info: () => {},
  warn: () => {},
  error: () => {},
  success: () => {},
  spinner: () => ({ start: () => {}, message: () => {}, stop: () => {}, error: () => {} }),
} as unknown as UploadReporter

async function uploadFiles(url: string, sizes: number[], options: Partial<OptionsUpload> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'capgo-delta-single-request-'))
  try {
    const files = sizes.map((size, index) => {
      const bytes = Buffer.alloc(size, `file ${index} `)
      return { name: `f${index}.js`, bytes, hash: createHash('sha256').update(bytes).digest('hex') }
    })
    for (const file of files)
      await writeFile(join(directory, file.name), file.bytes)
    const manifestUpload = {
      response: {},
      entries: files.map((file, id) => ({
        request: {
          id,
          file_name: file.name,
          compression: 'none',
          file_hash: file.hash,
          uploaded_bytes_sha256: file.hash,
          uploaded_bytes_size: file.bytes.length,
        },
        action: 'upload',
        s3Path: file.name,
        uploadTarget: { id: 'files', protocol: 'tus', upload_url: url, existence_check_url_prefix: url },
        uploadAuthorization: { headerName: 'X-Capgo-Upload-Token', value: `token-${id}` },
      })),
    } as unknown as ResolvedManifestUpload
    const results = await runWithUploadReporter(silentReporter, () => uploadPartial(
      'api-key',
      files.map(file => ({ file: file.name, hash: file.hash })),
      directory,
      'com.example.app',
      'org-id',
      undefined,
      { disableBrotli: true, userRequestedDelta: true, tusChunkSize: 95 * MB, ...options } as OptionsUpload,
      manifestUpload,
    ))
    return { files, results }
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function expectAllStored(state: TusState, upload: Awaited<ReturnType<typeof uploadFiles>>) {
  expect(upload.results?.map(result => result.file_size_receipt)).toEqual(upload.files.map(file => `receipt-${file.name}`))
  for (const file of upload.files)
    expect(state.stored.get(file.name)?.equals(file.bytes)).toBe(true)
}

function methods(state: TusState, file = 'f0.js') {
  return state.requests.filter(request => request.file === file).map(request => `${request.method} ${request.bytes}`)
}

describe('single-request delta upload', () => {
  it('sends files up to 256 KB in the create request and bigger ones as POST then PATCH', async () => {
    await withTusServer(() => {}, async (url, state) => {
      const upload = await uploadFiles(url, [0, 1, SINGLE_REQUEST_MAX, SINGLE_REQUEST_MAX + 1])
      expectAllStored(state, upload)
      expect(methods(state, 'f0.js')).toEqual(['POST 0'])
      expect(methods(state, 'f1.js')).toEqual(['POST 1'])
      expect(methods(state, 'f2.js')).toEqual([`POST ${SINGLE_REQUEST_MAX}`])
      expect(methods(state, 'f3.js')).toEqual(['POST 0', `PATCH ${SINGLE_REQUEST_MAX + 1}`])
      const create = state.requests.find(request => request.file === 'f1.js')!
      expect(create.headers).toMatchObject({
        'x-capgo-upload-token': 'token-1',
        'upload-length': '1',
        'content-type': 'application/offset+octet-stream',
      })
    })
  })

  it('keeps the chunked flow for files bigger than --tus-chunk-size', async () => {
    await withTusServer(() => {}, async (url, state) => {
      expectAllStored(state, await uploadFiles(url, [250], { tusChunkSize: 100 }))
      expect(methods(state)).toEqual(['POST 0', 'PATCH 100', 'PATCH 100', 'PATCH 50'])
    })
  })

  it('falls back to POST then PATCH once a server refuses bytes in the create request', async () => {
    await withTusServer((seen, _req, res) => {
      if (seen.method !== 'POST' || seen.bytes === 0)
        return false
      res.writeHead(415).end()
      return true
    }, async (url, state) => {
      expectAllStored(state, await uploadFiles(url, [10, 20, 30], { deltaUploadConcurrency: 1 }))
      expect(methods(state, 'f0.js')).toEqual(['POST 10', 'POST 0', 'PATCH 10'])
      // The next files do not try again.
      expect(methods(state, 'f1.js')).toEqual(['POST 0', 'PATCH 20'])
      expect(methods(state, 'f2.js')).toEqual(['POST 0', 'PATCH 30'])
    })
  })

  it.each([
    ['without an offset', {}, ['POST 10', 'HEAD 0', 'PATCH 10']],
    ['with offset 0', { 'Upload-Offset': '0' }, ['POST 10', 'PATCH 10']],
  ])('sends the bytes again when the server ignored them and answered %s', async (_name, headers, expected) => {
    await withTusServer((seen, _req, res) => {
      if (seen.method !== 'POST')
        return false
      res.writeHead(201, { ...headers, Location: `/upload/${seen.file}` }).end()
      return true
    }, async (url, state) => {
      expectAllStored(state, await uploadFiles(url, [10]))
      expect(methods(state)).toEqual(expected)
    })
  })

  it('continues from the offset when the server kept only part of the create body', async () => {
    await withTusServer((seen, _req, res, state) => {
      if (seen.method !== 'POST')
        return false
      state.store(seen.file, 0, Buffer.from('file 0 fil'))
      res.writeHead(201, { 'Upload-Offset': '10', 'Location': `/upload/${seen.file}` }).end()
      return true
    }, async (url, state) => {
      expectAllStored(state, await uploadFiles(url, [100]))
      expect(methods(state)).toEqual(['POST 100', 'PATCH 90'])
    })
  })

  it.each([
    ['the connection drops', 0],
    ['the server answers 503', 503],
    ['the server answers 409', 409],
    ['a firewall answers 200 with its own page', 200],
  ])('retries as a resumable POST then PATCH when %s', async (_name, status) => {
    await withTusServer((seen, req, res, state) => {
      if (state.requests.length > 1)
        return false
      state.store(seen.file, 0, Buffer.alloc(seen.bytes))
      if (status === 0)
        req.socket.destroy()
      else
        res.writeHead(status).end()
      return true
    }, async (url, state) => {
      expectAllStored(state, await uploadFiles(url, [10, 20], { deltaUploadConcurrency: 1 }))
      expect(methods(state)).toEqual(['POST 10', 'POST 0', 'PATCH 10'])
      // One failure says nothing about the next files.
      expect(methods(state, 'f1.js')).toEqual(['POST 20'])
    })
  })

  it('resumes from the stored bytes when the retry drops too', async () => {
    await withTusServer((seen, req, _res, state) => {
      const isFirstPatch = seen.method === 'PATCH' && state.requests.filter(request => request.method === 'PATCH').length === 1
      if (state.requests.length > 1 && !isFirstPatch)
        return false
      state.store(seen.file, 0, Buffer.from('file 0 fil'))
      req.socket.destroy()
      return true
    }, async (url, state) => {
      expectAllStored(state, await uploadFiles(url, [100]))
      expect(methods(state)).toEqual(['POST 100', 'POST 0', 'PATCH 100', 'HEAD 0', 'PATCH 90'])
    })
  })

  it.each([
    ['429 is not retried', 429, ['POST 10']],
    ['a real refusal still fails', 403, ['POST 10', 'POST 0']],
  ])('fails the upload: %s', async (_name, status, expected) => {
    await withTusServer((_seen, _req, res) => {
      res.writeHead(status).end()
      return true
    }, async (url, state) => {
      await expect(uploadFiles(url, [10])).rejects.toThrow(`response code: ${status}`)
      expect(methods(state)).toEqual(expected)
    })
  })

  it('never reports a file as uploaded without its size receipt', async () => {
    await withTusServer((seen, _req, res) => {
      res.writeHead(201, { 'Upload-Offset': String(seen.bytes), 'Location': `/upload/${seen.file}` }).end()
      return true
    }, async (url) => {
      await expect(uploadFiles(url, [10])).rejects.toThrow('did not return a size receipt')
    })
  })
})
