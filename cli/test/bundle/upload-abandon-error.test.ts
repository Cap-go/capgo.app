import { describe, expect, it } from 'bun:test'
import { ManifestUploadAbandonController, ManifestUploadAbandonError, getManifestUploadAbandonError, resolveManifestUploadAbandonScope } from '../../src/bundle/upload-abandon-error'

function detailedError(body: string): unknown {
  return {
    originalResponse: {
      getBody: () => body,
    },
  }
}

describe('manifest upload explicit abandon responses', () => {
  it('parses a full-upload abandon response and preserves the complete message', () => {
    const backendMessage = `Contact Capgo support. ${'x'.repeat(4_096)}`
    const error = getManifestUploadAbandonError(detailedError(JSON.stringify({
      abandon_explicit_error: backendMessage,
      moreInfo: { requestId: 'request-123' },
    })))

    expect(error).toBeInstanceOf(ManifestUploadAbandonError)
    expect(error?.scope).toBe('all')
    expect(error?.backendMessage).toBe(backendMessage)
    expect(error?.requestId).toBe('request-123')
    expect(error?.message).toBe(`Abandoning manifest upload. The following error occurred: ${backendMessage}\n\nRequest ID: request-123`)
  })

  it('allows manifest-only fallback only when manifest upload was auto-enabled with ZIP fallback', () => {
    const error = new ManifestUploadAbandonError('manifest', 'Manifest upload expired.')

    expect(resolveManifestUploadAbandonScope(error, true)).toBe('manifest')
    expect(resolveManifestUploadAbandonScope(error, false)).toBe('all')
  })
})

describe('ManifestUploadAbandonController', () => {
  it('aborts and rejects every active manifest upload with the same error', async () => {
    const controller = new ManifestUploadAbandonController()
    const aborts: string[] = []
    const rejections: unknown[] = []
    const firstUpload = { abort: async () => { aborts.push('first') } }
    const secondUpload = { abort: async () => { aborts.push('second') } }

    expect(controller.register(firstUpload, error => rejections.push(error))).toBe(true)
    expect(controller.register(secondUpload, error => rejections.push(error))).toBe(true)

    const abandonError = new ManifestUploadAbandonError('all', 'Authorization rejected.')
    await controller.abandon(abandonError)

    expect(aborts.sort()).toEqual(['first', 'second'])
    expect(rejections).toEqual([abandonError, abandonError])
    expect(() => controller.throwIfAbandoned()).toThrow(abandonError)
  })
})
