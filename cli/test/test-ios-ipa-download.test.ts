import type { RequestListener } from 'node:http'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, WriteStream } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { downloadIpaToFile } from '../src/build/ios-ipa-download'

async function withDownload(handler: RequestListener, run: (url: string, dest: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'capgo-ipa-test-'))
  const server = createServer(handler)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    await run(`http://127.0.0.1:${address.port}/app.ipa`, join(dir, 'unsigned.ipa'))
  }
  finally {
    server.close()
    server.closeAllConnections()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('saves binary IPA bytes without replacing an existing file', async () => {
  const bytes = Buffer.from([80, 75, 3, 4, 0, 255])
  await withDownload((_, res) => res.end(bytes), async (url, dest) => {
    await downloadIpaToFile(url, dest)
    assert.deepEqual(readFileSync(dest), bytes)
    writeFileSync(dest, 'keep')
    await assert.rejects(downloadIpaToFile(url, dest), { code: 'EEXIST' })
    assert.equal(readFileSync(dest, 'utf8'), 'keep')
  })
})

test('writes the first chunk before the server sends the rest', async () => {
  const first = Buffer.alloc(128 * 1024, 42)
  const last = Buffer.alloc(4 * 1024 * 1024, 17)
  let streamed = false
  let path: string
  await withDownload(async (_, res) => {
    res.write(first)
    for (let i = 0; i < 200; i++) {
      if (existsSync(path) && statSync(path).size === first.length) {
        streamed = true
        break
      }
      await delay(10)
    }
    res.end(last)
  }, async (url, dest) => {
    path = dest
    await downloadIpaToFile(url, dest)
    assert(streamed)
    assert.deepEqual(readFileSync(dest), Buffer.concat([first, last]))
  })
})

test('removes partial downloads when the server disconnects', async () => {
  await withDownload(async (_, res) => {
    res.writeHead(200, { 'Content-Length': 1024 * 1024 })
    res.write(Buffer.alloc(64 * 1024))
    await delay(30)
    res.destroy()
  }, async (url, dest) => {
    await assert.rejects(downloadIpaToFile(url, dest))
    assert(!existsSync(dest))
  })
})

test('rejects HTTP errors and responses without a body', async () => {
  for (const status of [503, 204]) {
    await withDownload((_, res) => res.writeHead(status).end(), async (url, dest) => {
      await assert.rejects(downloadIpaToFile(url, dest), new RegExp(`HTTP ${status}`))
      assert(!existsSync(dest))
    })
  }
})

test('cancels the response and removes the file on a disk write failure', async () => {
  let closed = false
  await withDownload((_, res) => {
    const timeout = setTimeout(() => res.end(), 2000)
    res.on('close', () => {
      clearTimeout(timeout)
      closed = true
    })
    res.write(Buffer.from([0x42]))
  }, async (url, dest) => {
    const write = WriteStream.prototype._write
    try {
      WriteStream.prototype._write = function (chunk, encoding, callback) {
        if (chunk.length === 1 && chunk[0] === 0x42)
          return callback(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
        write.call(this, chunk, encoding, callback)
      }
      await assert.rejects(downloadIpaToFile(url, dest), { code: 'ENOSPC' })
      assert(!existsSync(dest))
      for (let i = 0; i < 100 && !closed; i++)
        await delay(10)
      assert(closed)
    }
    finally {
      WriteStream.prototype._write = write
    }
  })
})
