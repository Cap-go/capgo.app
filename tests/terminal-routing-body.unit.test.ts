import { describe, expect, it, vi } from 'vitest'
import { wrapMcpStreamableNamespace } from '../cloudflare_workers/terminal/lib/agent_routing.ts'
import { readSessionJsonBody, TERMINAL_SESSION_BODY_MAX_BYTES } from '../cloudflare_workers/terminal/lib/http.ts'
import { readBodyTextWithinLimit, validateTerminalMcpPostBody } from '../cloudflare_workers/terminal/lib/mcp_serve.ts'

vi.mock('@cloudflare/sandbox', () => ({
  Files: class {},
}))

describe('wrapMcpStreamableNamespace', () => {
  it('calls native namespace methods with the real namespace as receiver', async () => {
    // Native DurableObjectNamespace methods reject a foreign `this` (e.g. a Proxy).
    class NativeNamespace {
      #brand = true
      idFromName(name: string) {
        if (!this.#brand)
          throw new TypeError('Illegal invocation')
        return { toString: () => `id:${name}` }
      }
    }
    const target = new NativeNamespace()
    const wrapped = await wrapMcpStreamableNamespace(target as unknown as DurableObjectNamespace<never>, 'org:app:s1')
    expect(wrapped.idFromName('agent').toString()).toBe('id:agent')
  })
})

describe('MCP POST body size limit', () => {
  function chunkedRequest(chunks: number, chunkBytes: number) {
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= chunks) {
          controller.close()
          return
        }
        pulled++
        controller.enqueue(new Uint8Array(chunkBytes).fill(0x20))
      },
    }, { highWaterMark: 0 })
    // No content-length: a chunked upload.
    const request = new Request('https://terminal.test/terminal/mcp', { method: 'POST', body, duplex: 'half' } as RequestInit)
    return { request, pulled: () => pulled }
  }

  it('returns 413 and stops reading once a chunked body passes 4 MiB', async () => {
    const { request, pulled } = chunkedRequest(64, 1024 * 1024)
    const response = await validateTerminalMcpPostBody(request)
    expect(response).toBeInstanceOf(Response)
    expect((response as Response).status).toBe(413)
    expect(pulled()).toBeLessThanOrEqual(6)
  })

  it('reads a body within the limit', async () => {
    const text = await readBodyTextWithinLimit(new Request('https://t/', { method: 'POST', body: '{"a":"é"}' }), 1024)
    expect(text).toBe('{"a":"é"}')
    expect(await readBodyTextWithinLimit(new Request('https://t/', { method: 'POST', body: 'x'.repeat(11) }), 10)).toBeNull()
  })
})

describe('session route body size limit', () => {
  function chunkedBody(totalBytes: number) {
    let sent = 0
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= totalBytes) {
          controller.close()
          return
        }
        const size = Math.min(4096, totalBytes - sent)
        sent += size
        controller.enqueue(new Uint8Array(size).fill(0x20))
      },
    }, { highWaterMark: 0 })
  }

  it('parses a small JSON body', async () => {
    const request = new Request('https://api.capgo.app/terminal/sessions', { method: 'POST', body: JSON.stringify({ session_key: 'o:a:s' }) })
    expect(await readSessionJsonBody(request)).toEqual({ raw: { session_key: 'o:a:s' } })
  })

  it('returns 400 for invalid JSON', async () => {
    const result = await readSessionJsonBody(new Request('https://api.capgo.app/terminal/sessions', { method: 'POST', body: '{nope' }))
    expect(result).toBeInstanceOf(Response)
    expect((result as Response).status).toBe(400)
  })

  it('returns 413 on a declared content-length over the limit without reading the body', async () => {
    const request = new Request('https://api.capgo.app/terminal/sessions', {
      method: 'POST',
      headers: { 'content-length': String(TERMINAL_SESSION_BODY_MAX_BYTES + 1) },
      body: '{}',
    })
    const result = await readSessionJsonBody(request)
    expect((result as Response).status).toBe(413)
  })

  it('returns 413 on a chunked body over the limit, counting bytes actually read', async () => {
    const request = new Request('https://api.capgo.app/terminal/sessions', {
      method: 'POST',
      body: chunkedBody(TERMINAL_SESSION_BODY_MAX_BYTES * 64),
      duplex: 'half',
    } as RequestInit)
    const result = await readSessionJsonBody(request)
    expect((result as Response).status).toBe(413)
  })
})
