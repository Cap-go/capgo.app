import { S3Client } from '@bradenmacdonald/s3-lite-client'
import { build } from 'esbuild'
import { Hono } from 'hono'
import { Miniflare } from 'miniflare'
import { describe, expect, it, vi } from 'vitest'
import { imageObjectKey, IMAGE_SIGNED_URL_TTL_SECONDS, presignImageUrl, presignImageUrlSync } from '../backend/functions/_backend/utils/image_storage.ts'
import { initS3 } from '../backend/functions/_backend/utils/s3.ts'
import { presignS3GetUrlSync } from '../backend/functions/_backend/utils/s3_sign.ts'
import { createSignedImageUrl, getStorageAllowedOrigins } from '../backend/functions/_backend/utils/storage.ts'
import { COMPATIBILITY_DATE } from '../cloudflare_workers/shared/cloudflare-config.ts'

interface ParityCase {
  name: string
  endPoint: string
  bucket: string
  objectName: string
  accessKey: string
  secretKey: string
  region: string
  pathStyle?: boolean
  sessionToken?: string
  expirySeconds?: number
  parameters?: Record<string, string>
  requestDate: Date
}

const PARITY_CASES: ParityCase[] = [
  {
    name: 'standard R2 app icon path',
    endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com',
    bucket: 'capgo',
    objectName: 'images/org/22222222-2222-4222-8222-222222222222/com.example.app/icon.png',
    accessKey: 'test-access-key-id',
    secretKey: 'test-secret-access-key',
    region: 'auto',
    expirySeconds: 604800,
    requestDate: new Date('2026-12-30T09:26:35.456Z'),
  },
  {
    name: 'standard user avatar path with 1s expiry',
    endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com/',
    bucket: 'capgo-preprod',
    objectName: 'images/11111111-1111-4111-8111-111111111111/avatar.webp',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    expirySeconds: 1,
    requestDate: new Date('2026-01-01T00:00:00.000Z'),
  },
  {
    name: 'spaces, RFC 3986 punctuation (!\'()*+%,#&=@:;,~$[]), and UTF-8 (accented, CJK, emoji)',
    endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com',
    bucket: 'capgo',
    objectName: 'images/org/org-1/hello world! \'quoted\' (1)*2+3%20#4&5=6@7:8;9,0$a[b]~c café 日本語 🚀.png',
    accessKey: 'test-access-key-id',
    secretKey: 'test-secret-access-key',
    region: 'auto',
    expirySeconds: 3600,
    requestDate: new Date('2026-06-15T23:59:59.999Z'),
  },
  {
    name: 'custom HTTP port with Supabase Storage pathPrefix',
    endPoint: 'http://127.0.0.1:54321/storage/v1/s3',
    bucket: 'capgo-local',
    objectName: 'images/org/org-1/logo/my logo.png',
    accessKey: 'local-key',
    secretKey: 'local-secret',
    region: 'us-east-1',
    expirySeconds: 900,
    requestDate: new Date('2026-07-04T12:34:56.000Z'),
  },
  {
    name: 'pathPrefix with trailing slash and custom HTTPS port',
    endPoint: 'https://storage.internal.example:8443/storage/v1/s3/',
    bucket: 'my.bucket-1',
    objectName: 'images/org/org-1/logo/a.png',
    accessKey: 'key-with-port',
    secretKey: 'secret-with-port',
    region: 'eu-west-2',
    expirySeconds: 86400,
    requestDate: new Date('2026-07-05T00:00:00.000Z'),
  },
  {
    name: 'explicit default HTTPS port 443 omitted from Host',
    endPoint: 'https://r2.example.com:443',
    bucket: 'capgo',
    objectName: 'images/org/org-1/logo/default-443.png',
    accessKey: 'key-443',
    secretKey: 'secret-443',
    region: 'auto',
    expirySeconds: 600,
    requestDate: new Date('2026-08-10T10:20:30.000Z'),
  },
  {
    name: 'explicit default HTTP port 80 omitted from Host',
    endPoint: 'http://minio.local:80',
    bucket: 'capgo',
    objectName: 'images/org/org-1/logo/default-80.png',
    accessKey: 'key-80',
    secretKey: 'secret-80',
    region: 'us-west-2',
    expirySeconds: 600,
    requestDate: new Date('2026-08-10T10:20:30.000Z'),
  },
  {
    name: 'bare hostname without scheme (defaults to HTTPS:443)',
    endPoint: 'S3.EU-WEST-2.AMAZONAWS.COM',
    bucket: 'capgo',
    objectName: 'images/org/org-1/logo/bare-host.png',
    accessKey: 'key-bare',
    secretKey: 'secret-bare',
    region: 'eu-west-2',
    expirySeconds: 300,
    requestDate: new Date('2026-09-01T18:00:00.000Z'),
  },
  {
    name: 'virtual-hosted-style URL (pathStyle: false)',
    endPoint: 'https://s3.us-east-1.amazonaws.com',
    bucket: 'capgo-assets',
    objectName: 'images/org/org-1/logo/vhost.png',
    accessKey: 'key-vhost',
    secretKey: 'secret-vhost',
    region: 'us-east-1',
    pathStyle: false,
    expirySeconds: 1800,
    requestDate: new Date('2026-10-01T08:15:00.000Z'),
  },
  {
    name: 'temporary STS credentials with sessionToken (X-Amz-Security-Token canonical ordering)',
    endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com',
    bucket: 'capgo',
    objectName: 'images/org/org-1/logo/sts.png',
    accessKey: 'ASIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    sessionToken: 'FwoGZXIvYXdzEBYaD+test/token=123',
    region: 'us-east-1',
    expirySeconds: 900,
    requestDate: new Date('2026-11-11T11:11:11.000Z'),
  },
  {
    name: 'extra query parameters sorted into canonical query',
    endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com',
    bucket: 'capgo',
    objectName: 'images/org/org-1/logo/extra.png',
    accessKey: 'test-access-key-id',
    secretKey: 'test-secret-access-key',
    region: 'auto',
    expirySeconds: 1200,
    parameters: {
      'z-custom': 'val',
      'a-param': 'hello world',
      'response-content-type': 'image/png',
    },
    requestDate: new Date('2026-12-01T00:00:01.000Z'),
  },
  {
    name: 'IPv6 host with custom port',
    endPoint: 'http://[::1]:9000',
    bucket: 'capgo',
    objectName: 'images/org/org-1/logo/ipv6.png',
    accessKey: 'ipv6-key',
    secretKey: 'ipv6-secret',
    region: 'us-east-1',
    expirySeconds: 60,
    requestDate: new Date('2026-12-15T14:00:00.000Z'),
  },
]

describe('presignS3GetUrlSync byte-for-byte parity with @bradenmacdonald/s3-lite-client', () => {
  it.each(PARITY_CASES)('matches s3-lite-client byte-for-byte: $name', async (tc) => {
    const liteClient = new S3Client({
      endPoint: tc.endPoint,
      bucket: tc.bucket,
      accessKey: tc.accessKey,
      secretKey: tc.secretKey,
      sessionToken: tc.sessionToken,
      region: tc.region,
      pathStyle: tc.pathStyle ?? true,
    })

    const expected = await liteClient.getPresignedUrl('GET', tc.objectName, {
      expirySeconds: tc.expirySeconds,
      parameters: tc.parameters,
      requestDate: tc.requestDate,
    })

    const actual = presignS3GetUrlSync({
      endPoint: tc.endPoint,
      bucket: tc.bucket,
      objectName: tc.objectName,
      accessKey: tc.accessKey,
      secretKey: tc.secretKey,
      sessionToken: tc.sessionToken,
      region: tc.region,
      pathStyle: tc.pathStyle,
      expirySeconds: tc.expirySeconds,
      parameters: tc.parameters,
      requestDate: tc.requestDate,
    })

    expect(actual).toBe(expected)
  })

  it('rotates cached kSigning cleanly across UTC midnight, regions, credentials, and cache eviction', async () => {
    const base = {
      endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      bucket: 'capgo',
      objectName: 'images/org/org-1/logo/rotate.png',
      accessKey: 'rotate-key',
      expirySeconds: 604800,
    }

    // Exercise > 70 distinct (secretKey, date, region) combinations so the bounded kSigning cache evicts and refills.
    for (let i = 0; i < 72; i++) {
      const day = String((i % 28) + 1).padStart(2, '0')
      const month = String((Math.floor(i / 28) % 12) + 1).padStart(2, '0')
      const date = new Date(`2026-${month}-${day}T23:59:59.000Z`)
      const region = i % 2 === 0 ? 'auto' : 'eu-west-2'
      const secretKey = `secret-key-${i % 10}`

      const lite = new S3Client({
        endPoint: base.endPoint,
        bucket: base.bucket,
        accessKey: base.accessKey,
        secretKey,
        region,
        pathStyle: true,
      })
      const expected = await lite.getPresignedUrl('GET', base.objectName, {
        expirySeconds: base.expirySeconds,
        requestDate: date,
      })
      const actual = presignS3GetUrlSync({
        ...base,
        secretKey,
        region,
        requestDate: date,
      })
      expect(actual).toBe(expected)
    }

    // Verify midnight boundary specifically (same secret/region, 1 second apart across UTC day rollover).
    const beforeMidnight = new Date('2026-12-30T23:59:59.000Z')
    const afterMidnight = new Date('2026-12-31T00:00:00.000Z')
    const lite = new S3Client({
      endPoint: base.endPoint,
      bucket: base.bucket,
      accessKey: base.accessKey,
      secretKey: 'midnight-secret',
      region: 'auto',
      pathStyle: true,
    })
    expect(presignS3GetUrlSync({ ...base, secretKey: 'midnight-secret', region: 'auto', requestDate: beforeMidnight }))
      .toBe(await lite.getPresignedUrl('GET', base.objectName, { expirySeconds: base.expirySeconds, requestDate: beforeMidnight }))
    expect(presignS3GetUrlSync({ ...base, secretKey: 'midnight-secret', region: 'auto', requestDate: afterMidnight }))
      .toBe(await lite.getPresignedUrl('GET', base.objectName, { expirySeconds: base.expirySeconds, requestDate: afterMidnight }))
  })

  it('rejects invalid expiry bounds, missing credentials, invalid bucket/object, and pathPrefix with pathStyle=false', () => {
    const valid = {
      endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      bucket: 'capgo',
      objectName: 'images/org/org-1/logo/a.png',
      accessKey: 'key',
      secretKey: 'secret',
      region: 'auto',
    }

    expect(() => presignS3GetUrlSync({ ...valid, expirySeconds: 0 })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, expirySeconds: -5 })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, expirySeconds: 604801 })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, expirySeconds: Number.NaN })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, accessKey: '' })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, secretKey: '' })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, accessKey: 'ASIATEMPKEY' })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, bucket: '' })).toThrow()
    expect(() => presignS3GetUrlSync({ ...valid, objectName: '' })).toThrow()
    expect(() => presignS3GetUrlSync({
      ...valid,
      endPoint: 'http://127.0.0.1:54321/storage/v1/s3',
      pathStyle: false,
    })).toThrow()
  })
})

describe('presignImageUrl and cached storage allowed origins', () => {
  async function withWorkerContext<T>(
    env: Record<string, string>,
    headers: Record<string, string>,
    fn: (c: any) => Promise<T> | T,
  ): Promise<T> {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
    let out: T | undefined
    let failure: unknown
    try {
      const app = new Hono<{ Bindings: Record<string, string> }>()
      app.get('/test', async (c) => {
        try {
          out = await fn(c)
        }
        catch (error) {
          failure = error
        }
        return c.text('ok')
      })
      await app.request('http://127.0.0.1:8787/test', { headers }, env)
      if (failure)
        throw failure
      return out as T
    }
    finally {
      vi.unstubAllGlobals()
    }
  }

  it('matches initS3(c).getPresignedUrl byte-for-byte for R2 and rewritten local Supabase Storage', async () => {
    const fixedDate = new Date('2026-12-30T09:00:00.000Z')
    const r2Env = {
      S3_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      S3_BUCKET: 'capgo',
      S3_REGION: 'auto',
      S3_ACCESS_KEY_ID: 'r2-key',
      S3_SECRET_ACCESS_KEY: 'r2-secret',
    }
    await withWorkerContext(r2Env, {}, async (c) => {
      const expected = await initS3(c).getPresignedUrl('GET', imageObjectKey('org/org-1/com.app/icon.png'), {
        expirySeconds: IMAGE_SIGNED_URL_TTL_SECONDS,
        requestDate: fixedDate,
      })
      expect(presignImageUrlSync(c, 'org/org-1/com.app/icon.png', IMAGE_SIGNED_URL_TTL_SECONDS * 2, fixedDate)).toBe(expected)
      expect(await presignImageUrl(c, 'org/org-1/com.app/icon.png', IMAGE_SIGNED_URL_TTL_SECONDS * 2, fixedDate)).toBe(expected)
    })

    const localEnv = {
      S3_ENDPOINT: 'http://127.0.0.1:54321/storage/v1/s3',
      S3_BUCKET: 'capgo-local',
      S3_REGION: 'us-east-1',
      S3_ACCESS_KEY_ID: 'local-key',
      S3_SECRET_ACCESS_KEY: 'local-secret',
    }
    await withWorkerContext(localEnv, {
      'X-Forwarded-Host': 'kong',
      'X-Forwarded-Port': '8000',
      'X-Forwarded-Proto': 'http',
    }, async (c) => {
      const expected = await initS3(c).getPresignedUrl('GET', imageObjectKey('org/org-1/logo/a b.png'), {
        expirySeconds: 3600,
        requestDate: fixedDate,
      })
      expect(await presignImageUrl(c, 'org/org-1/logo/a b.png', 3600, fixedDate)).toBe(expected)
    })
  })

  it('memoizes allowed origins across repeated calls, protects against caller mutation, and refreshes when env changes', async () => {
    const envA = {
      SUPABASE_URL: 'https://a.supabase.co/storage/v1',
      SUPABASE_REPLICATE_URL: 'https://replica-a.supabase.co',
    }
    const envB = {
      SUPABASE_URL: 'https://b.supabase.co',
      SUPABASE_REPLICATE_URL: 'https://b.supabase.co/duplicate',
    }

    await withWorkerContext(envA, {}, (c) => {
      const first = getStorageAllowedOrigins(c)
      expect(first).toEqual(['https://a.supabase.co', 'https://replica-a.supabase.co'])
      first.push('https://evil.example')
      expect(getStorageAllowedOrigins(c)).toEqual(['https://a.supabase.co', 'https://replica-a.supabase.co'])
    })

    await withWorkerContext(envB, {}, (c) => {
      expect(getStorageAllowedOrigins(c)).toEqual(['https://b.supabase.co'])
    })
  })

  it('presigns owned relative and storage-URL paths via createSignedImageUrl without calling S3Client', async () => {
    const env = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_REPLICATE_URL: 'https://replica.example.supabase.co',
      S3_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      S3_BUCKET: 'capgo',
      S3_REGION: 'auto',
      S3_ACCESS_KEY_ID: 'r2-key',
      S3_SECRET_ACCESS_KEY: 'r2-secret',
    }

    await withWorkerContext(env, {}, async (c) => {
      const rel = await createSignedImageUrl(c, 'org/org-1/com.app/icon.png', { orgId: 'org-1', appId: 'com.app' })
      expect(rel).toMatch(/^https:\/\/0123456789abcdef\.r2\.cloudflarestorage\.com\/capgo\/images\/org\/org-1\/com\.app\/icon\.png\?X-Amz-Algorithm=AWS4-HMAC-SHA256&/)

      const legacy = await createSignedImageUrl(
        c,
        'https://example.supabase.co/storage/v1/object/sign/images/org/org-1/logo/a.png?token=old',
        { orgId: 'org-1' },
      )
      expect(legacy).toMatch(/^https:\/\/0123456789abcdef\.r2\.cloudflarestorage\.com\/capgo\/images\/org\/org-1\/logo\/a\.png\?X-Amz-Algorithm=AWS4-HMAC-SHA256&/)

      // External CDN URL stays untouched.
      expect(await createSignedImageUrl(c, 'https://cdn.example/logo.png', { orgId: 'org-1' })).toBe('https://cdn.example/logo.png')
      // data: URI is rejected (not treated as relative path).
      expect(await createSignedImageUrl(c, 'data:image/png;base64,AAAA', { orgId: 'org-1' })).toBeNull()
    })
  })
})

describe('real workerd (Miniflare) compatibility and byte-for-byte parity', () => {
  it('produces byte-for-byte identical presigned URLs to s3-lite-client inside workerd', async () => {
    const workerSource = String.raw`
import { S3Client } from '@bradenmacdonald/s3-lite-client'
import { Hono } from 'hono'
import { presignS3GetUrlSync } from './backend/functions/_backend/utils/s3_sign.ts'
import { createSignedImageUrl } from './backend/functions/_backend/utils/storage.ts'

const app = new Hono()

app.get('/verify', async (c) => {
  const fixedDate = new Date('2026-12-30T09:26:35.000Z')
  const cases = [
    {
      endPoint: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      bucket: 'capgo',
      objectName: 'images/org/org-1/com.app/icon.png',
      accessKey: 'r2-key',
      secretKey: 'r2-secret',
      region: 'auto',
      pathStyle: true,
      expirySeconds: 604800,
    },
    {
      endPoint: 'http://127.0.0.1:54321/storage/v1/s3',
      bucket: 'capgo-local',
      objectName: "images/org/org-1/café (1)! 🚀.png",
      accessKey: 'ASIAIOSFODNN7EXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      sessionToken: 'FwoGZXIvYXdzEBYaD+test/token=123',
      region: 'us-east-1',
      pathStyle: true,
      expirySeconds: 900,
    },
    {
      endPoint: 'https://s3.eu-west-2.amazonaws.com:8443',
      bucket: 'capgo-vhost',
      objectName: 'images/user-1/avatar.png',
      accessKey: 'vhost-key',
      secretKey: 'vhost-secret',
      region: 'eu-west-2',
      pathStyle: false,
      expirySeconds: 3600,
    },
  ]

  const mismatches = []
  for (const tc of cases) {
    const lite = new S3Client({
      endPoint: tc.endPoint,
      bucket: tc.bucket,
      accessKey: tc.accessKey,
      secretKey: tc.secretKey,
      sessionToken: tc.sessionToken,
      region: tc.region,
      pathStyle: tc.pathStyle,
    })
    const expected = await lite.getPresignedUrl('GET', tc.objectName, {
      expirySeconds: tc.expirySeconds,
      requestDate: fixedDate,
    })
    const actual = presignS3GetUrlSync({
      ...tc,
      requestDate: fixedDate,
    })
    if (actual !== expected)
      mismatches.push({ objectName: tc.objectName, expected, actual })
  }

  const signedViaStorage = await createSignedImageUrl(
    c,
    'org/22222222-2222-4222-8222-222222222222/com.example.app/icon.png',
    { orgId: '22222222-2222-4222-8222-222222222222', appId: 'com.example.app' },
  )

  return c.json({
    mismatches,
    signedViaStorage,
  })
})

export default { fetch: (req: Request, env: unknown, ctx: ExecutionContext) => app.fetch(req, env as never, ctx) }
`

    const built = await build({
      stdin: { contents: workerSource, resolveDir: process.cwd(), loader: 'ts' },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      conditions: ['workerd', 'worker', 'browser'],
      external: ['node:*'],
      write: false,
    })

    const mf = new Miniflare({
      workers: [{
        config: {
          name: 's3-presign-workerd',
          compatibilityDate: COMPATIBILITY_DATE,
          compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
          manifest: {
            mainModule: 'worker.mjs',
            modules: {
              'worker.mjs': { type: 'esm', contents: built.outputFiles[0]!.text },
            },
          },
          env: {
            SUPABASE_URL: { type: 'text', value: 'https://example.supabase.co' },
            SUPABASE_REPLICATE_URL: { type: 'text', value: 'https://replica.example.supabase.co' },
            S3_ENDPOINT: { type: 'text', value: 'https://0123456789abcdef.r2.cloudflarestorage.com' },
            S3_BUCKET: { type: 'text', value: 'capgo' },
            S3_REGION: { type: 'text', value: 'auto' },
            S3_ACCESS_KEY_ID: { type: 'text', value: 'workerd-access-key' },
            S3_SECRET_ACCESS_KEY: { type: 'text', value: 'workerd-secret-key' },
          },
        },
      }],
    })

    try {
      const response = await mf.dispatchFetch('http://s3-presign-workerd.test/verify')
      expect(response.status).toBe(200)
      const body = await response.json() as { mismatches: unknown[], signedViaStorage: string | null }
      expect(body.mismatches).toEqual([])
      expect(body.signedViaStorage).toMatch(
        /^https:\/\/0123456789abcdef\.r2\.cloudflarestorage\.com\/capgo\/images\/org\/22222222-2222-4222-8222-222222222222\/com\.example\.app\/icon\.png\?X-Amz-Algorithm=AWS4-HMAC-SHA256&.*&X-Amz-Signature=[0-9a-f]{64}$/,
      )
    }
    finally {
      await mf.dispose()
    }
  })
})
