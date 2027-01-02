import type { RequestListener } from 'node:http'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
