import { describe, expect, it } from 'vitest'

const { appUploadedTelemetryTags, uploadedEncryption } = await import('../cli/src/bundle/upload.ts')
const { isPostHogSkippedEvent } = await import('../backend/functions/_backend/utils/posthog_event_filter.ts')

describe('cli posthog volume guardrails', () => {
  it.concurrent('reports a full TUS upload on App Uploaded', () => {
    expect(appUploadedTelemetryTags({ encryption: 'v2', uploadMethod: 'tus', uploadSeconds: 1.23 })).toEqual({
      encryption: 'v2',
      upload_method: 'tus',
      upload_seconds: 1.23,
      delta: false,
    })
  })

  it.concurrent('reports delta-only uploads with their file counts and timing', () => {
    expect(appUploadedTelemetryTags({ encryption: 'none', deltaFiles: 12, deltaBrotliFiles: 3, deltaUploadSeconds: 4.5 })).toEqual({
      encryption: 'none',
      upload_method: 'none',
      delta: true,
      delta_files: 12,
      delta_brotli_files: 3,
      delta_upload_seconds: 4.5,
    })
  })

  it.concurrent('marks overlapping zip and delta times, and gives the real total', () => {
    expect(appUploadedTelemetryTags({ encryption: 'none', uploadMethod: 'tus', uploadSeconds: 4, deltaFiles: 12, deltaUploadSeconds: 6, uploadParallel: true, uploadTotalSeconds: 6.1 })).toMatchObject({
      upload_seconds: 4,
      delta_upload_seconds: 6,
      upload_parallel: true,
      upload_total_seconds: 6.1,
    })
  })

  it.concurrent('classifies external bundle encryption from the supplied IV session key', () => {
    expect(uploadedEncryption({}, 'v2')).toBe('v2')
    expect(uploadedEncryption({ external: 'https://cdn.example.com/b.zip' }, 'none')).toBe('none')
    expect(uploadedEncryption({ external: 'https://cdn.example.com/b.zip', ivSessionKey: 'iv:key' }, 'none')).toBe('v2')
    expect(uploadedEncryption({ external: 'https://cdn.example.com/b.zip', ivSessionKey: 'iv:key', oldEncryption: true }, 'none')).toBe('v1')
  })

  it.concurrent('drops redundant CLI events from PostHog for every CLI version', () => {
    for (const event of [
      'scan_started',
      'scan_ended',
      'CLI Command Succeeded',
      'App TUS upload',
      'App TUS done',
      'TUS upload zip performance',
      'Upload zip performance',
      'Partial upload performance',
      'Generate manifest',
      'App Partial TUS done with .br extension',
      'App encryption v2',
      'Channel Current Bundle Viewed',
      'Supabase Call',
    ]) {
      expect(isPostHogSkippedEvent(event), event).toBe(true)
    }
  })

  it.concurrent('keeps the events that saved insights and lifecycle analysis read', () => {
    for (const event of [
      'CLI Command Invoked',
      'CLI Command Failed',
      'App Uploaded',
      'Bundle Created',
      'Bundle Upload Compatibility Checked',
      'Bundle Incompatible',
      'App Too Large',
      'MCP Server Started',
      'MCP Tool Invoked',
      'User Login',
    ]) {
      expect(isPostHogSkippedEvent(event), event).toBe(false)
    }
  })
})
