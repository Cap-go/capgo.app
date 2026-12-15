import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decryptProviderSecretWithSecretKey,
} from '../supabase/functions/_backend/utils/nativeNotifications.ts'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const textEncoder = new TextEncoder()

const DUMMY_IOS_PEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgdummykeymaterial
-----END PRIVATE KEY-----`

const DUMMY_ANDROID_JSON = JSON.stringify({
  type: 'service_account',
  project_id: 'demo-project',
  client_email: 'firebase-adminsdk@demo-project.iam.gserviceaccount.com',
  private_key: `-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----\n`,
})

const {
  checkPermissionMock,
  closeClientMock,
  executeMock,
  getPgExecutorMock,
  getPgClientMock,
} = vi.hoisted(() => ({
  checkPermissionMock: vi.fn(),
  closeClientMock: vi.fn(),
  executeMock: vi.fn(),
  getPgExecutorMock: vi.fn(),
  getPgClientMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareAuth: () => async (_c: unknown, next: () => Promise<void>) => next(),
  middlewareKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  middlewareV2: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/rbac.ts')>()
  return {
    ...actual,
    checkPermission: checkPermissionMock,
  }
})

vi.mock('../supabase/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/pg.ts')>()
  return {
    ...actual,
    closeClient: closeClientMock,
    getPgExecutor: getPgExecutorMock,
    getPgClient: getPgClientMock,
  }
})

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '')
}

async function encryptProviderSecretForTests(secretKey: string, secretMaterial: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(secretKey))
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt'])
  const iv = new Uint8Array(12)
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, textEncoder.encode(secretMaterial))
  return `v1:${toBase64Url(iv)}:${toBase64Url(new Uint8Array(encrypted))}`
}

describe('native notification provider secrets', () => {
  it.concurrent('encrypts and decrypts provider secret material', async () => {
    const secretKey = 'round-trip-secret'
    const ciphertext = await encryptProviderSecretForTests(secretKey, DUMMY_IOS_PEM)
    expect(ciphertext.startsWith('v1:')).toBe(true)
    const decrypted = await decryptProviderSecretWithSecretKey(secretKey, ciphertext)
    expect(decrypted).toBe(DUMMY_IOS_PEM)
  })

  it.concurrent('decrypts uploaded android credential material as json', async () => {
    const secretKey = 'sender-secret'
    const ciphertext = await encryptProviderSecretForTests(secretKey, DUMMY_ANDROID_JSON)
    const plaintext = await decryptProviderSecretWithSecretKey(secretKey, ciphertext)
    const parsed = JSON.parse(plaintext) as Record<string, string>
    expect(parsed.client_email).toContain('firebase-adminsdk@demo-project.iam.gserviceaccount.com')
    expect(parsed.project_id).toBe('demo-project')
  })
})

describe('native notifications API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    checkPermissionMock.mockResolvedValue(true)
    closeClientMock.mockResolvedValue(undefined)
    getPgClientMock.mockReturnValue(mockPgClient(executeMock))
    executeMock.mockReset()
    getPgExecutorMock.mockReturnValue(mockPgExecutor(executeMock))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('never returns ciphertext from GET /providers', async () => {
    executeMock.mockResolvedValue({
      rows: [{
        id: 'provider-1',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        owner_org: '00000000-0000-4000-8000-000000000001',
        app_id: 'com.demo.app',
        provider: 'apns',
        status: 'configured',
        config: { teamId: 'TEAM', keyId: 'KEY', bundleId: 'com.demo.app' },
        secret_ref: null,
        secret_ciphertext: 'v1:abc:def',
      }],
    })

    const { app } = await import('../supabase/functions/_backend/public/notifications/index.ts')
    const response = await app.fetch(
      new Request('http://local/providers?app_id=com.demo.app'),
      { NOTIFICATIONS_TOKEN_SECRET: 'api-secret' },
      { waitUntil: () => undefined } as any,
    )

    expect(response.status).toBe(200)
    const json = await response.json() as { data: Array<Record<string, unknown>> }
    expect(json.data[0]?.has_secret).toBe(true)
    expect(json.data[0]).not.toHaveProperty('secret_ciphertext')
  })

  it('queues background send campaigns as silent background notifications', async () => {
    executeMock
      .mockResolvedValueOnce({ rows: [{ provider: 'fcm', status: 'configured', config: { projectId: 'demo-project' }, secret_ref: 'FCM_SECRET' }] })
      .mockResolvedValueOnce({ rows: [{ owner_org: '00000000-0000-4000-8000-000000000001' }] })
      .mockResolvedValue({ rows: [{ id: 'campaign-background' }] })
    const { app } = await import('../supabase/functions/_backend/public/notifications/index.ts')
    const queueSend = vi.fn().mockResolvedValue(undefined)

    const response = await app.fetch(
      new Request('http://local/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'com.demo.app',
          name: 'Background broadcast',
          kind: 'background',
          target: { broadcast: true },
          payload: { data: { reason: 'refresh' } },
          limit: 1,
        }),
      }),
      { NOTIFICATION_QUEUE: { send: queueSend } },
      { waitUntil: () => undefined } as any,
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      campaignId: 'campaign-background',
      queued: true,
    })
    expect(queueSend).toHaveBeenCalledOnce()
    expect(queueSend.mock.calls[0]?.[0]).toMatchObject({
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-background',
      payload: {
        data: { reason: 'refresh' },
        kind: 'background',
        background: true,
        silent: true,
      },
      target: { broadcast: true },
      limit: 1,
    })
  })

  it.each([null, '', true, false, -1, 1.5, '2'])('rejects invalid badge value %j on POST /badge', async (invalidBadge) => {
    const { app } = await import('../supabase/functions/_backend/public/notifications/index.ts')
    const response = await app.fetch(
      new Request('http://local/badge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'com.demo.app',
          badge: invalidBadge,
          target: { broadcast: true },
        }),
      }),
      { NOTIFICATION_QUEUE: { send: vi.fn() } },
      { waitUntil: () => undefined } as any,
    )

    expect(response.status).toBe(400)
    await expect(response.text()).resolves.toContain('Invalid badge')
  })

  it('accepts integer badge >= 0 on POST /badge and trims target keys', async () => {
    executeMock.mockResolvedValueOnce({
      rows: [{ provider: 'fcm', status: 'configured', config: { projectId: 'demo-project' }, secret_ref: 'FCM_SECRET' }],
    })
    const { app } = await import('../supabase/functions/_backend/public/notifications/index.ts')
    const queueSend = vi.fn().mockResolvedValue(undefined)

    const response = await app.fetch(
      new Request('http://local/badge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'com.demo.app',
          badge: 0,
          target: { recipientKey: '  rcpt_123  ' },
        }),
      }),
      { NOTIFICATION_QUEUE: { send: queueSend } },
      { waitUntil: () => undefined } as any,
    )

    expect(response.status).toBe(200)
    expect(queueSend).toHaveBeenCalledOnce()
    expect(queueSend.mock.calls[0]?.[0]).toMatchObject({
      kind: 'badge',
      badge: 0,
      target: { recipientKey: 'rcpt_123' },
    })
  })

  it.each([
    { externalId: '   ' },
    { recipientKey: '   ' },
    { deviceKey: '   ' },
    { externalId: 123 },
    { broadcast: 'true' },
    { broadcast: 1 },
    { broadcast: false },
  ])('rejects invalid target %j on POST /send', async (invalidTarget) => {
    const { app } = await import('../supabase/functions/_backend/public/notifications/index.ts')
    const response = await app.fetch(
      new Request('http://local/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'com.demo.app',
          target: invalidTarget,
        }),
      }),
      { NOTIFICATION_QUEUE: { send: vi.fn() } },
      { waitUntil: () => undefined } as any,
    )

    expect(response.status).toBe(400)
  })

  it('rejects invalid pushUpdateInstallMode on PUT /settings and invalid installMode on POST /update-check', async () => {
    const { app } = await import('../supabase/functions/_backend/public/notifications/index.ts')

    const settingsRes = await app.fetch(
      new Request('http://local/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'com.demo.app',
          pushUpdateEnabled: true,
          pushUpdateInstallMode: 'immediate',
        }),
      }),
      {},
      { waitUntil: () => undefined } as any,
    )
    expect(settingsRes.status).toBe(400)
    await expect(settingsRes.text()).resolves.toContain('Invalid body')

    const updateCheckRes = await app.fetch(
      new Request('http://local/update-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: 'com.demo.app',
          installMode: 'now',
          target: { broadcast: true },
        }),
      }),
      { NOTIFICATION_QUEUE: { send: vi.fn() } },
      { waitUntil: () => undefined } as any,
    )
    expect(updateCheckRes.status).toBe(400)
    await expect(updateCheckRes.text()).resolves.toContain('Invalid body')
  })
})
