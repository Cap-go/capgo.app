import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../backend/functions/_backend/utils/hono.ts'
import type { Database } from '../backend/functions/_backend/utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { uploadCliAppIcon } from '../backend/functions/_backend/private/cli/storage_icon.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  mockUploadImage,
  mockGetPgClient,
  mockCloseClient,
  mockCheckPermission,
} = vi.hoisted(() => ({
  mockUploadImage: vi.fn(),
  mockGetPgClient: vi.fn(),
  mockCloseClient: vi.fn(),
  mockCheckPermission: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/image_storage.ts', () => ({
  uploadImage: mockUploadImage,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: mockGetPgClient,
  closeClient: mockCloseClient,
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: mockCheckPermission,
}))

const orgId = '11111111-1111-4111-8111-111111111111'
const appId = 'com.example.iconapp'
const fakeApiKey = { id: 'key-1' } as unknown as Database['public']['Tables']['apikeys']['Row']

function createContext(body: unknown) {
  return {
    req: {
      raw: new Request('http://localhost/private/cli/storage/icon', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    },
    get: vi.fn(),
    json: (payload: unknown, status = 200) => Response.json(payload, { status }),
  } as unknown as Context<MiddlewareKeyVariables>
}

async function catchHttpException(fn: () => Promise<unknown>): Promise<HTTPException> {
  try {
    await fn()
    throw new Error('Expected HTTPException to be thrown')
  }
  catch (error) {
    expect(error).toBeInstanceOf(HTTPException)
    return error as HTTPException
  }
}

describe('uploadCliAppIcon', () => {
  beforeEach(() => {
    mockGetPgClient.mockResolvedValue(mockPgClient(async () => ({ rows: [] })))
    mockCheckPermission.mockResolvedValue(true)
    mockUploadImage.mockResolvedValue('ok')
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('decodes valid base64 binary bytes (0x00-0xFF) identically and uploads a clean Uint8Array', async () => {
    const expectedBytes = new Uint8Array(256)
    for (let i = 0; i < 256; i++)
      expectedBytes[i] = i
    const binary = String.fromCodePoint(...expectedBytes)
    const contentBase64 = btoa(binary)

    const response = await uploadCliAppIcon(
      createContext({
        app_id: appId,
        org_id: orgId,
        content_base64: contentBase64,
        content_type: 'image/png; charset=binary',
        upsert: true,
      }),
      fakeApiKey,
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ path: `org/${orgId}/${appId}/icon` })
    expect(mockUploadImage).toHaveBeenCalledTimes(1)
    const uploadedBytes = mockUploadImage.mock.calls[0]?.[2] as Uint8Array
    expect(uploadedBytes).toBeInstanceOf(Uint8Array)
    expect(uploadedBytes.constructor).toBe(Uint8Array)
    expect(uploadedBytes).toEqual(expectedBytes)
  })

  it('rejects invalid base64 payloads with 400 invalid_icon_payload before touching DB or storage', async () => {
    for (const invalidBase64 of ['not!valid@base64===', 'abcde', 'AA=A', '====']) {
      const exception = await catchHttpException(() =>
        uploadCliAppIcon(
          createContext({
            app_id: appId,
            org_id: orgId,
            content_base64: invalidBase64,
            content_type: 'image/png',
          }),
          fakeApiKey,
        ),
      )

      expect(exception.status).toBe(400)
      expect(exception.cause).toMatchObject({
        error: 'invalid_icon_payload',
      })
    }

    expect(mockGetPgClient).not.toHaveBeenCalled()
    expect(mockUploadImage).not.toHaveBeenCalled()
  })
})
