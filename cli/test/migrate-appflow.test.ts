import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { runMigrateAppflow } from '../src/migrate/appflow'
import { detectAppflowProject } from '../src/migrate/detect'
import { parseAppflowExport } from '../src/migrate/export-parser'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'capgo-migrate-appflow-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('migrate appflow export parser', () => {
  it('parses JSON export archives and never leaks secret values', async () => {
    const dir = await makeTempDir()
    const exportPath = join(dir, 'appflow-export.json')
    await writeFile(exportPath, JSON.stringify({
      organization: { id: 'org_1', name: 'Acme Mobile' },
      apps: [
        {
          id: 'ff00aa11',
          name: 'Acme Consumer',
          bundle_id: 'com.acme.consumer',
          channels: [
            { name: 'production', public: true },
            { name: 'staging', public: false },
          ],
          environments: [
            {
              name: 'prod-env',
              variables: { API_BASE: 'https://api.example.com' },
              secrets: { SUPER_SECRET_TOKEN: 'do-not-expose-this-value' },
            },
          ],
          native_configs: [
            { name: 'iOS Prod', platform: 'ios', bundle_id: 'com.acme.consumer' },
          ],
          destinations: [
            { name: 'App Store Connect', platform: 'ios', type: 'app_store' },
          ],
        },
      ],
    }))

    const parsed = await parseAppflowExport(exportPath)
    expect(parsed.sourceType).toBe('json')
    expect(parsed.orgName).toBe('Acme Mobile')
    expect(parsed.apps).toHaveLength(1)
    expect(parsed.apps[0].bundleId).toBe('com.acme.consumer')
    expect(parsed.channels.map(c => c.name)).toEqual(['production', 'staging'])
    expect(parsed.environments[0].variableKeys).toEqual(['API_BASE'])
    expect(parsed.environments[0].secretKeys).toEqual(['SUPER_SECRET_TOKEN'])
    expect(JSON.stringify(parsed)).not.toContain('do-not-expose-this-value')
    expect(parsed.nativeConfigs).toHaveLength(1)
    expect(parsed.destinations).toHaveLength(1)
  })

  it('parses multi-file ZIP export archives in memory', async () => {
    const dir = await makeTempDir()
    const zipPath = join(dir, 'appflow-org-export.zip')
    const zip = new AdmZip()
    zip.addFile('organization.json', Buffer.from(JSON.stringify({ name: 'Zip Org' })))
    zip.addFile('apps.json', Buffer.from(JSON.stringify([
      { id: 'aa11bb22', name: 'Zip App', bundle_id: 'com.example.zipapp' },
    ])))
    zip.addFile('channels.json', Buffer.from(JSON.stringify([
      { name: 'production', app_id: 'aa11bb22' },
      { name: 'qa', app_id: 'aa11bb22' },
    ])))
    zip.addFile('environments.json', Buffer.from(JSON.stringify([
      { name: 'ci', variables: [{ name: 'NODE_ENV' }], secrets: [{ name: 'SIGNING_PASS' }] },
    ])))
    zip.addFile('native_configs.json', Buffer.from(JSON.stringify([
      { name: 'Android Prod', platform: 'android', bundle_id: 'com.example.zipapp' },
    ])))
    zip.addFile('destinations.json', Buffer.from(JSON.stringify([
      { name: 'Google Play Production', platform: 'android', type: 'google_play' },
    ])))
    zip.writeZip(zipPath)

    const parsed = await parseAppflowExport(zipPath)
    expect(parsed.sourceType).toBe('zip')
    expect(parsed.orgName).toBe('Zip Org')
    expect(parsed.apps[0].id).toBe('aa11bb22')
    expect(parsed.channels.map(c => c.name)).toEqual(['production', 'qa'])
    expect(parsed.environments[0].secretKeys).toEqual(['SIGNING_PASS'])
    expect(parsed.nativeConfigs[0].platform).toBe('android')
    expect(parsed.destinations[0].name).toBe('Google Play Production')
  })

  it('rejects path traversal entries in ZIP archives', async () => {
    const dir = await makeTempDir()
    const zipPath = join(dir, 'malicious.zip')
    const zip = new AdmZip()
    zip.addFile('aa/escape.json', Buffer.from('{}'))
    // Patch the ZIP filename bytes directly because AdmZip.addFile normalizes '../' on creation
    const rawZip = zip.toBuffer()
    const patched = Buffer.from(rawZip.toString('latin1').replaceAll('aa/escape.json', '../escape.json'), 'latin1')
    await writeFile(zipPath, patched)

    await expect(parseAppflowExport(zipPath)).rejects.toThrow(/traversal/i)
  })
})

describe('migrate appflow security, correctness, and edge cases', () => {
  it('never executes project JS/TS config files during dry-run or detection', async () => {
    const dir = await makeTempDir()
    const markerPath = join(dir, 'side-effect-marker.txt')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.js'), `
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(markerPath)}, 'EXECUTED');
throw new Error('must not execute untrusted project config');
module.exports = {
  appId: 'com.example.untrusted',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: '11223344',
      channel: 'production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const detected = await detectAppflowProject(dir)
    expect(existsSync(markerPath)).toBe(false)
    expect(detected.configParseMode).toBe('static')
    expect(detected.appId).toBe('com.example.untrusted')
    expect(detected.channel).toBe('production')

    const dryRun = await runMigrateAppflow({ dir })
    expect(existsSync(markerPath)).toBe(false)
    expect(dryRun.mode).toBe('dry-run')
    expect(dryRun.plan.capgoAppId).toBe('com.example.untrusted')
  })

  it('rejects oversized ZIP export archives before constructing AdmZip and keeps malformed JSON secrets out of warnings', async () => {
    const dir = await makeTempDir()

    // 1. Oversized sparse ZIP (> 25 MiB)
    const hugeZipPath = join(dir, 'oversized.zip')
    await writeFile(hugeZipPath, '')
    await truncate(hugeZipPath, 25 * 1024 * 1024 + 1)
    await expect(parseAppflowExport(hugeZipPath)).rejects.toThrow(/exceeds maximum supported size/i)

    // 2. Malformed JSON entry containing an unquoted secret must not leak the secret value in warnings
    const badZipPath = join(dir, 'malformed-secret.zip')
    const zip = new AdmZip()
    zip.addFile('secrets.json', Buffer.from('{ "secrets": { "TOKEN": UNQUOTED_SUPER_SECRET_12345 } }', 'utf8'))
    zip.addFile('channels.json', Buffer.from(JSON.stringify([{ name: 'production' }]), 'utf8'))
    zip.writeZip(badZipPath)

    const parsed = await parseAppflowExport(badZipPath)
    expect(parsed.channels.map(c => c.name)).toEqual(['production'])
    expect(parsed.warnings.length).toBe(1)
    expect(parsed.warnings[0]).toContain('secrets.json')
    expect(parsed.warnings[0]).not.toContain('UNQUOTED_SUPER_SECRET_12345')
  })

  it('never sends unscoped ambient credentials (~/.capgo or CAPGO_TOKEN) to custom project localApi origins', async () => {
    const dir = await makeTempDir('capgo-migrate-custom-origin-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'custom-origin-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.customorigin',
      appName: 'CustomOrigin',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'cust1234', channel: 'Production', autoUpdateMethod: 'background' },
        CapacitorUpdater: { localApi: 'https://custom-capgo.example.com' },
      },
    }, null, 2))

    const prevToken = process.env.CAPGO_TOKEN
    process.env.CAPGO_TOKEN = 'capg_ambient_cloud_token'
    try {
      const seenKeys: Array<{ apikey: string, apiHost?: string }> = []
      let savedKeyLookedUp = false

      // 1. Custom project localApi without --apikey, project .capgo, or --api-host must refuse ambient creds
      const refused = await runMigrateAppflow(
        { dir, apply: true, createChannels: true },
        {
          checkRemoteConfig: async () => {},
          findSavedKey: () => {
            savedKeyLookedUp = true
            return 'capg_global_saved_key'
          },
          listChannels: async (_appId, opts) => {
            seenKeys.push({ apikey: opts.apikey, apiHost: opts.apiHost })
            return []
          },
          addChannel: (async () => ({ name: 'Production', outcome: 'created' as const })) as never,
        },
      )
      expect(savedKeyLookedUp).toBe(false)
      expect(seenKeys).toEqual([])
      expect(refused.channelResults).toEqual([
        expect.objectContaining({
          channel: 'Production',
          status: 'failed',
          reason: expect.stringContaining('refused to send ambient saved credentials'),
        }),
      ])

      // 2. Explicit --apikey succeeds against the custom project localApi
      const withExplicitKey = await runMigrateAppflow(
        { dir, apply: true, createChannels: true, apikey: 'capg_explicit_custom_key' },
        {
          checkRemoteConfig: async () => {},
          findSavedKey: () => 'capg_global_saved_key',
          listChannels: async (_appId, opts) => {
            seenKeys.push({ apikey: opts.apikey, apiHost: opts.apiHost })
            return []
          },
          addChannel: (async () => ({ name: 'Production', outcome: 'created' as const })) as never,
        },
      )
      expect(seenKeys).toEqual([{ apikey: 'capg_explicit_custom_key', apiHost: 'https://custom-capgo.example.com' }])
      expect(withExplicitKey.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'created' }),
      ])

      // 3. Project-local .capgo key inside projectDir succeeds for custom localApi
      seenKeys.length = 0
      await writeFile(join(dir, '.capgo'), 'capg_project_local_key\n')
      const withLocalKey = await runMigrateAppflow(
        { dir, apply: true, createChannels: true },
        {
          checkRemoteConfig: async () => {},
          findSavedKey: () => 'capg_global_saved_key',
          listChannels: async (_appId, opts) => {
            seenKeys.push({ apikey: opts.apikey, apiHost: opts.apiHost })
            return []
          },
          addChannel: (async () => ({ name: 'Production', outcome: 'created' as const })) as never,
        },
      )
      expect(seenKeys).toEqual([{ apikey: 'capg_project_local_key', apiHost: 'https://custom-capgo.example.com' }])
      expect(withLocalKey.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'created' }),
      ])

      // 4. Capgo Cloud preserves normal saved-key lookup
      const cloudDir = await makeTempDir('capgo-migrate-cloud-origin-')
      await writeFile(join(cloudDir, 'package.json'), JSON.stringify({
        name: 'cloud-origin-app',
        dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
      }))
      await writeFile(join(cloudDir, 'capacitor.config.json'), JSON.stringify({
        appId: 'com.example.cloudorigin',
        appName: 'CloudOrigin',
        webDir: 'dist',
        plugins: {
          LiveUpdates: { appId: 'cld12345', channel: 'Production', autoUpdateMethod: 'background' },
        },
      }, null, 2))
      seenKeys.length = 0
      const cloudResult = await runMigrateAppflow(
        { dir: cloudDir, apply: true, createChannels: true },
        {
          checkRemoteConfig: async () => {},
          findSavedKey: () => 'capg_global_cloud_key',
          listChannels: async (_appId, opts) => {
            seenKeys.push({ apikey: opts.apikey, apiHost: opts.apiHost })
            return []
          },
          addChannel: (async () => ({ name: 'Production', outcome: 'created' as const })) as never,
        },
      )
      expect(seenKeys).toEqual([{ apikey: 'capg_global_cloud_key', apiHost: 'https://api.capgo.app' }])
      expect(cloudResult.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'created' }),
      ])
    }
    finally {
      if (prevToken === undefined)
        delete process.env.CAPGO_TOKEN
      else
        process.env.CAPGO_TOKEN = prevToken
    }
  })
})
