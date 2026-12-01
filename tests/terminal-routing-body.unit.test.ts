import { describe, expect, it, vi } from 'vitest'
import { wrapMcpStreamableNamespace } from '../cloudflare_workers/terminal/lib/agent_routing.ts'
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
