import type { ManifestUploadRequest, ManifestUploadResponse } from '../../src/bundle/manifest-upload'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib'
import { describe, expect, it } from 'bun:test'
import { encryptSource } from '../../src/api/crypto'
import { requestManifestUpload, resolveManifestUploadResponse } from '../../src/bundle/manifest-upload'
import { buildPartialUploadHeaders, DELTA_BROTLI_QUALITY, fileExistsAtUploadTarget, prepareManifestUploadEntries } from '../../src/bundle/partial'

const request: ManifestUploadRequest = {
  protocol_version: 1,
  version_id: 123,
  delta_encryption: { enabled: false },
  manifest_upload_auto_enabled: false,
  file_hash_format: 'sha256_hex',
  entries: [
    {
      id: 0,
      file_name: 'index.html.br',
      compression: 'brotli',
      file_hash: 'a'.repeat(64),
      uploaded_bytes_sha256: 'b'.repeat(64),
      uploaded_bytes_size: 42,
    },
    {
      id: 1,
      file_name: 'assets/logo.png',
      compression: 'none',
      file_hash: 'c'.repeat(64),
      uploaded_bytes_sha256: 'd'.repeat(64),
      uploaded_bytes_size: 84,
    },
    {
      id: 2,
      file_name: 'main.js',
      compression: 'none',
      file_hash: 'e'.repeat(64),
      uploaded_bytes_sha256: 'f'.repeat(64),
      uploaded_bytes_size: 126,
    },
  ],
}

function response(): ManifestUploadResponse {
  return {
    protocol_version: 1,
    version_id: 123,
    default_action: 'upload_if_doesnt_exist',
    default_s3_path_prefix: 'orgs/org-id/apps/com.example.app/delta/',
    default_upload_target: 'primary',
    upload_targets: [
      {
        id: 'primary',
        protocol: 'tus',
        upload_url: 'https://files.example.test/files/upload/attachments/',
        existence_check_url_prefix: 'https://files.example.test/files/read/attachments/',
        authorization: {
          type: 'header',
          header_name: 'X-Capgo-Upload-Token',
          token_prefix: 'opaque-prefix.',
          expires_at: 1,
        },
      },
      {
        id: 'secondary',
        protocol: 'tus',
        upload_url: 'https://secondary.example.test/upload/',
        existence_check_url_prefix: 'https://secondary.example.test/read/',
        authorization: {
          type: 'header',
          header_name: 'X-Future-Capability',
          token_prefix: '',
          expires_at: 2,
        },
      },
    ],
    entries: [
      { id: 0, s3_path_suffix: `hash_${request.entries[0]!.file_name}`, upload_token: 'x'.repeat(4_096) },
      {
        id: 1,
        action: 'reuse',
        s3_path: 'orgs/org-id/apps/com.example.app/server-selected/hash_assets%2Flogo.png',
        file_size_receipt: 'receipt',
      },
      {
        id: 2,
        action: 'upload',
        upload_target: 'secondary',
        s3_path_suffix: 'hash_main.js',
        upload_token: 'future-token-format',
      },
    ],
  }
}

describe('manifest upload response contract', () => {
  it('resolves all actions, mixed path forms, target overrides, and opaque tokens', () => {
    const resolved = resolveManifestUploadResponse(request, response())

    expect(resolved.entries.map(entry => entry.action)).toEqual(['upload_if_doesnt_exist', 'reuse', 'upload'])
    expect(resolved.entries[0]!.s3Path).toBe('orgs/org-id/apps/com.example.app/delta/hash_index.html.br')
    expect(resolved.entries[0]!.uploadAuthorization).toEqual({
      headerName: 'X-Capgo-Upload-Token',
      value: `opaque-prefix.${'x'.repeat(4_096)}`,
    })
    expect(resolved.entries[1]!.s3Path).toBe('orgs/org-id/apps/com.example.app/server-selected/hash_assets%2Flogo.png')
    expect(resolved.entries[1]!.fileSizeReceipt).toBe('receipt')
    expect(resolved.entries[1]!.uploadTarget).toBeUndefined()
    expect(resolved.entries[2]!.uploadTarget?.id).toBe('secondary')
    expect(resolved.entries[2]!.uploadAuthorization?.value).toBe('future-token-format')

    const headers = buildPartialUploadHeaders(resolved.entries[2])
    expect(headers['X-Future-Capability']).toBe('future-token-format')
    expect(headers.Authorization).toBeUndefined()
    expect(headers['x-cli-version']).toBeTruthy()
  })

  it('requires HTTPS for capability-bearing targets except local development loopback URLs', () => {
    const insecure = response()
    insecure.upload_targets[0]!.upload_url = 'http://files.example.test/files/upload/attachments/'
    expect(() => resolveManifestUploadResponse(request, insecure)).toThrow('must use HTTPS')

    const loopback = response()
    loopback.upload_targets[0]!.upload_url = 'http://127.0.0.1:8787/files/upload/attachments/'
    loopback.upload_targets[0]!.existence_check_url_prefix = 'http://localhost:8787/files/read/attachments/'
    expect(resolveManifestUploadResponse(request, loopback).entries).toHaveLength(3)
  })

  it('calls the private endpoint with the complete request', async () => {
    let calledPath = ''
    let calledOptions: unknown
    const resolved = await requestManifestUpload('api-key', request, { apiHost: 'https://supabase.example.test/functions/v1' }, async (path, options) => {
      calledPath = path
      calledOptions = options
      return { data: response(), error: null }
    })

    expect(calledPath).toBe('private/request_manifest_upload')
    expect(calledOptions).toMatchObject({
      apikey: 'api-key',
      body: request,
      apiHost: 'https://supabase.example.test/functions/v1',
    })
    expect(resolved.entries).toHaveLength(3)
  })
})

describe('manifest upload request entries', () => {
  it('hashes and sizes the exact bytes produced after compression and encryption', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'capgo-manifest-upload-'))
    try {
      const small = Buffer.from('plain upload bytes')
      const compressible = Buffer.from('manifest upload '.repeat(2_000))
      await writeFile(join(directory, 'plain.txt'), small)
      await writeFile(join(directory, 'large.js'), compressible)
      const manifest = [
        { file: 'plain.txt', hash: createHash('sha256').update(small).digest('hex') },
        { file: 'large.js', hash: createHash('sha256').update(compressible).digest('hex') },
      ]
      const options = {} as OptionsUpload

      const entries = await prepareManifestUploadEntries(manifest, directory, undefined, options)
      const compressed = brotliCompressSync(compressible, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: DELTA_BROTLI_QUALITY,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: compressible.byteLength,
        },
      })
      expect(entries[0]).toMatchObject({
        id: 0,
        file_name: 'plain.txt',
        compression: 'none',
        uploaded_bytes_sha256: manifest[0]!.hash,
        uploaded_bytes_size: small.byteLength,
      })
      expect(entries[1]).toMatchObject({
        id: 1,
        file_name: 'large.js.br',
        compression: 'brotli',
        uploaded_bytes_sha256: createHash('sha256').update(compressed).digest('hex'),
        uploaded_bytes_size: compressed.byteLength,
      })

      const sessionKey = Buffer.alloc(16, 7)
      const ivSessionKey = `${Buffer.alloc(16, 3).toString('base64')}:unused-for-encryption`
      const encryptedEntries = await prepareManifestUploadEntries(
        manifest.slice(0, 1),
        directory,
        { sessionKey, ivSessionKey },
        options,
      )
      const encrypted = encryptSource(small, sessionKey, ivSessionKey)
      expect(encryptedEntries[0]).toMatchObject({
        file_name: 'plain.txt',
        compression: 'none',
        uploaded_bytes_sha256: createHash('sha256').update(encrypted).digest('hex'),
        uploaded_bytes_size: encrypted.byteLength,
      })
    }
    finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe('manifest upload existence probe', () => {
  it('uses the server URL, identifies the CLI, and consumes the size receipt', async () => {
    const originalFetch = globalThis.fetch
    let requestedUrl = ''
    let requestedHeaders: Record<string, string> | undefined
    let redirectMode: RequestRedirect | undefined
    globalThis.fetch = (async (input, init) => {
      requestedUrl = String(input)
      requestedHeaders = init?.headers as Record<string, string>
      redirectMode = init?.redirect
      return new Response('', {
        status: 200,
        headers: { 'X-Capgo-Manifest-Size-Receipt': 'signed-size' },
      })
    }) as typeof fetch
    try {
      const result = await fileExistsAtUploadTarget(
        'https://files.example.test/files/read/attachments/',
        'orgs/org/apps/app/delta/hash_assets/logo.png',
      )
      expect(result).toEqual({ exists: true, receipt: 'signed-size' })
      expect(requestedUrl).toContain('/files/read/attachments/orgs%2Forg%2Fapps%2Fapp%2Fdelta%2Fhash_assets%2Flogo.png?nocache=')
      expect(requestedUrl).not.toMatch(/\.htaccess/i)
      expect(requestedHeaders?.['x-cli-version']).toBeTruthy()
      expect(requestedHeaders?.range).toBeUndefined()
      expect(redirectMode).toBe('manual')
    }
    finally {
      globalThis.fetch = originalFetch
    }
  })

  it('treats only 404 as missing', async () => {
    const originalFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch
      await expect(fileExistsAtUploadTarget('https://files.example.test/read/', 'orgs/org/apps/app/delta/file')).resolves.toEqual({ exists: false })
    }
    finally {
      globalThis.fetch = originalFetch
    }
  })
})
