import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { getActiveChannels } from '../src/api/channels'
import { assertMinCliVersion } from '../src/api/min-cli-version'
import { withCwd } from '../src/build/cwd'
import { loadConfigTarget } from '../src/config'
import { getUpdaterVersionToInstall } from '../src/init/command'
import { hasMigrateAppflowApplyFailure, runMigrateAppflow } from '../src/migrate/appflow'
import { mcpMigrateAppflowInputSchema } from '../src/mcp/tool-schemas'
import { migrateAppflowOptionsSchema } from '../src/schemas/migrate'
import { detectAppflowProject, extractStaticCapacitorConfig, stripXmlComments } from '../src/migrate/detect'
import { parseAppflowExport } from '../src/migrate/export-parser'
import { buildAppflowMigrationPlan } from '../src/migrate/plan'
import { decodeJsStringLiteralBody, maskTsJsCommentsPreserveStrings } from '../src/migrate/ts-scanner'

const offlineDeps = { checkRemoteConfig: async () => {} }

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

describe('migrate appflow detection', () => {
  it('detects Appflow packages, capacitor.config.json, and ionic.config.json', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'sample-app',
      dependencies: {
        '@capacitor/core': '^7.0.0',
        '@capacitor/live-updates': '^0.4.0',
        '@ionic-enterprise/auth': '^4.2.0',
      },
      devDependencies: {
        '@ionic/appflow': '^1.0.0',
      },
    }, null, 2))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.demo',
      appName: 'Demo App',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'a1b2c3d4',
          channel: 'Production',
          autoUpdateMethod: 'background',
          maxVersions: 3,
          minBackgroundDuration: 30,
          key: 'live_update_public.pem',
        },
      },
    }, null, 2))
    await writeFile(join(dir, 'ionic.config.json'), JSON.stringify({
      name: 'Demo App',
      id: 'a1b2c3d4',
      type: 'angular',
    }, null, 2))

    const detected = await detectAppflowProject(dir)
    expect(detected.appId).toBe('com.example.demo')
    expect(detected.appflowAppId).toBe('a1b2c3d4')
    expect(detected.channel).toBe('Production')
    expect(detected.updateMethod).toBe('background')
    expect(detected.maxVersions).toBe(3)
    expect(detected.minBackgroundDuration).toBe(30)
    expect(detected.signingKeyPath).toBe('live_update_public.pem')
    expect(detected.detectedPackages.map(p => p.name).sort()).toEqual([
      '@capacitor/live-updates',
      '@ionic-enterprise/auth',
      '@ionic/appflow',
    ])
  })

  it('extracts Appflow config from capacitor.config.ts including static fallback for unresolvable imports', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'ts-app',
      dependencies: {
        '@capacitor/live-updates': '^0.4.0',
      },
    }))
    // Intentionally references a non-existent module at runtime so runtime load fails and static fallback runs
    await writeFile(join(dir, 'capacitor.config.ts'), `
import type { CapacitorConfig } from '@capacitor/cli';
import { customHelper } from 'non-existent-local-helper-pkg';

const extra = customHelper();
const config: CapacitorConfig = {
  appId: 'com.example.tsapp',
  appName: 'TS App',
  webDir: 'www',
  plugins: {
    LiveUpdates: {
      appId: 'deadbeef',
      channel: 'staging',
      autoUpdateMethod: 'auto',
      maxVersions: 2,
    },
  },
};

export default config;
`)

    const detected = await detectAppflowProject(dir)
    expect(detected.configFileKind).toBe('ts')
    expect(detected.configParseMode).toBe('static')
    expect(detected.appId).toBe('com.example.tsapp')
    expect(detected.appflowAppId).toBe('deadbeef')
    expect(detected.channel).toBe('staging')
    expect(detected.updateMethod).toBe('auto')
    expect(detected.maxVersions).toBe(2)
  })

  it('ignores line and block comments while preserving string URLs during static fallback detection', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'commented-ts-app',
      dependencies: {
        '@capacitor/live-updates': '^0.4.0',
      },
    }))
    await writeFile(join(dir, 'capacitor.config.ts'), `
import type { CapacitorConfig } from '@capacitor/cli';
import { customHelper } from 'non-existent-local-helper-pkg';

const apiBase = 'https://example.com/api'; // appId: 'com.example.inline-comment'
const templateUrl = \`https://cdn.example.com/\${/* appId: 'com.example.tpl-comment' */ 'v1'} // keep-in-template\`;
const docHint = "appId: 'com.example.in-string'";
const _unused = customHelper(apiBase, templateUrl, docHint);

// plugins: {
//   LiveUpdates: {
//     appId: 'commented-plugins-app',
//     channel: 'commented-plugins-channel',
//   },
// },
const config: CapacitorConfig = {
  // appId: 'com.example.old',
  /* appId: 'com.example.older', */
  server: {
    url: 'https://app.example.com/live',
  },
  appId: 'com.example.actual',
  appName: 'Actual // App',
  webDir: 'dist',
  plugins: {
    // CapacitorUpdater: {
    //   appId: 'com.example.old',
    // },
    // LiveUpdates: {
    //   appId: 'commented-live-app',
    //   channel: 'commented-channel',
    // },
    LiveUpdates: {
      /* appId: 'block-commented-live-app', */
      // channel: 'line-commented-channel',
      appId: 'actual-live-app',
      channel: 'production',
      autoUpdateMethod: 'background',
      key: 'https://keys.example.com/live_update.pem',
    },
  },
};

export default config;
`)

    const detected = await detectAppflowProject(dir)
    expect(detected.configFileKind).toBe('ts')
    expect(detected.configParseMode).toBe('static')
    expect(detected.appId).toBe('com.example.actual')
    expect(detected.appName).toBe('Actual // App')
    expect(detected.webDir).toBe('dist')
    expect(detected.appflowAppId).toBe('actual-live-app')
    expect(detected.channel).toBe('production')
    expect(detected.updateMethod).toBe('background')
    expect(detected.signingKeyPath).toBe('https://keys.example.com/live_update.pem')
    expect(detected.hasExistingCapgoUpdaterConfig).toBe(false)

    // Planner must target com.example.actual (not com.example.old) across generated commands
    const migration = await runMigrateAppflow({ dir })
    expect(migration.plan.capgoAppId).toBe('com.example.actual')
    expect(migration.plan.suggestedUpdaterConfig.appId).toBeUndefined()
    expect(migration.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add production com.example.actual --default --create-only',
    ])
    expect(migration.plan.ciCommands.bundleUpload).toContain('com.example.actual')
    expect(migration.plan.ciCommands.bundleUpload).not.toContain('com.example.old')

    // Verify scanner preserves strings/URLs/escapes/template expressions while masking comments
    const scanned = maskTsJsCommentsPreserveStrings([
      `const url = 'https://capgo.app/docs' // appId: 'com.example.old'`,
      `const esc = 'it\\'s // still a string' /* appId: 'com.example.older' */`,
      'const tpl = `https://a.test/${/* secret */ "ok"} // inside template`',
    ].join('\n'))
    expect(scanned).toContain(`'https://capgo.app/docs'`)
    expect(scanned).toContain(`'it\\'s // still a string'`)
    expect(scanned).toContain('`https://a.test/${')
    expect(scanned).toContain('// inside template`')
    expect(scanned).not.toContain('com.example.old')
    expect(scanned).not.toContain('com.example.older')
    expect(scanned).not.toContain('secret')
  })

  it('scopes static fallback extraction to the exported config object and ignores helper or nested objects', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'scoped-static-app',
      dependencies: {
        '@capacitor/live-updates': '^0.4.0',
      },
    }))
    await writeFile(join(dir, 'capacitor.config.ts'), `
import { missingHelper } from 'non-existent-local-helper-pkg';

const example = {
  appId: 'com.example.unused',
  appName: 'Unused Example',
  plugins: {
    LiveUpdates: {
      appId: 'deadbeef',
      channel: 'UnusedChannel',
    },
  },
};

const _ignored = missingHelper(example);

export default {
  server: {
    appId: 'com.example.nested-wrong',
    url: 'https://app.example.com',
  },
  appId: 'com.example.actual',
  appName: 'Actual',
  webDir: 'dist',
  plugins: {
    OtherPlugin: {
      appId: 'com.example.other-plugin',
      LiveUpdates: {
        appId: 'nested-other-live',
        channel: 'NestedWrong',
      },
    },
    LiveUpdates: {
      nested: {
        appId: 'nested-live-wrong',
        channel: 'NestedChannelWrong',
      },
      appId: 'actual123',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const detected = await detectAppflowProject(dir)
    expect(detected.configParseMode).toBe('static')
    expect(detected.appId).toBe('com.example.actual')
    expect(detected.appName).toBe('Actual')
    expect(detected.webDir).toBe('dist')
    expect(detected.appflowAppId).toBe('actual123')
    expect(detected.channel).toBe('Production')
    expect(detected.updateMethod).toBe('background')

    const migration = await runMigrateAppflow({ dir })
    expect(migration.plan.capgoAppId).toBe('com.example.actual')
    expect(migration.plan.appflowAppIds).toEqual(['actual123'])
    expect(migration.plan.defaultChannel).toBe('Production')
    expect(migration.plan.suggestedUpdaterConfig.appId).toBeUndefined()
    expect(migration.plan.configPatch.canAutoApply).toBe(true)
    expect(migration.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add Production com.example.actual --default --create-only',
    ])
    expect(migration.plan.ciCommands.bundleUpload).toContain('com.example.actual')
    expect(migration.plan.ciCommands.bundleUpload).not.toContain('com.example.unused')
  })

  it('does not scrape helper objects during static fallback when the exported config cannot be resolved', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'dynamic-static-app',
      dependencies: {
        '@capacitor/live-updates': '^0.4.0',
      },
    }))
    await writeFile(join(dir, 'capacitor.config.ts'), `
import { buildConfig } from 'non-existent-local-helper-pkg';

const example = {
  appId: 'com.example.unused',
  appName: 'Unused Example',
  plugins: {
    LiveUpdates: {
      appId: 'deadbeef',
      channel: 'Staging',
    },
  },
};

export default buildConfig(example);
`)

    const detected = await detectAppflowProject(dir)
    expect(detected.configParseMode).toBe('static')
    expect(detected.appId).toBeUndefined()
    expect(detected.appName).toBeUndefined()
    expect(detected.appflowAppId).toBeUndefined()
    expect(detected.channel).toBeUndefined()

    const migration = await runMigrateAppflow({ dir })
    expect(migration.plan.capgoAppId).toBeUndefined()
    expect(migration.plan.configPatch.canAutoApply).toBe(false)
    expect(migration.plan.ciCommands.bundleUpload).not.toContain('com.example.unused')
    expect(migration.plan.ciCommands.createChannels).toEqual([])
  })

  it('detects legacy cordova-plugin-ionic variables from package.json and config.xml', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'cordova-hybrid',
      dependencies: {
        'cordova-plugin-ionic': '^5.5.0',
      },
      cordova: {
        plugins: {
          'cordova-plugin-ionic': {
            APP_ID: '11223344',
            CHANNEL_NAME: 'beta',
            UPDATE_METHOD: 'none',
            MAX_STORE: '4',
          },
        },
      },
    }))
    await writeFile(join(dir, 'config.xml'), `<?xml version='1.0' encoding='utf-8'?>
<widget id="com.example.hybrid" version="1.0.0">
  <name>HybridApp</name>
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <variable name="MIN_BACKGROUND_DURATION" value="60" />
  </plugin>
</widget>`)

    const detected = await detectAppflowProject(dir)
    expect(detected.appId).toBe('com.example.hybrid')
    expect(detected.appflowAppId).toBe('11223344')
    expect(detected.channel).toBe('beta')
    expect(detected.updateMethod).toBe('none')
    expect(detected.maxVersions).toBe(4)
    expect(detected.minBackgroundDuration).toBe(60)
    expect(detected.detectedPackages.map(p => p.name)).toEqual(['cordova-plugin-ionic'])
  })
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

  it('classifies array-form export documents by filename rather than parent directory path', async () => {
    const dir = await makeTempDir()
    const envDir = join(dir, 'env')
    await mkdir(envDir, { recursive: true })
    const appsPath = join(envDir, 'apps.json')
    await writeFile(appsPath, JSON.stringify([
      {
        id: 'ee11ff22',
        name: 'Env Parent App',
        bundle_id: 'com.example.envparent',
        channels: [{ name: 'production' }, { name: 'staging' }],
      },
    ]))

    const parsedJson = await parseAppflowExport(appsPath)
    expect(parsedJson.apps).toHaveLength(1)
    expect(parsedJson.apps[0]).toEqual({
      id: 'ee11ff22',
      name: 'Env Parent App',
      bundleId: 'com.example.envparent',
      orgId: undefined,
      channels: ['production', 'staging'],
    })
    expect(parsedJson.channels.map(c => c.name)).toEqual(['production', 'staging'])
    expect(parsedJson.environments).toHaveLength(0)

    const zipPath = join(dir, 'nested-env-dir.zip')
    const zip = new AdmZip()
    zip.addFile('env/apps.json', Buffer.from(JSON.stringify([
      {
        id: 'ee33ff44',
        name: 'Zip Subdir App',
        bundle_id: 'com.example.zipsubdir',
        channels: [{ name: 'production' }],
      },
    ])))
    zip.writeZip(zipPath)

    const parsedZip = await parseAppflowExport(zipPath)
    expect(parsedZip.apps).toHaveLength(1)
    expect(parsedZip.apps[0].id).toBe('ee33ff44')
    expect(parsedZip.apps[0].bundleId).toBe('com.example.zipsubdir')
    expect(parsedZip.channels.map(c => c.name)).toEqual(['production'])
    expect(parsedZip.environments).toHaveLength(0)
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

describe('migrate appflow dry-run, apply, and channel creation', () => {
  it('defaults to dry-run without modifying capacitor.config.json', async () => {
    const dir = await makeTempDir()
    const original = JSON.stringify({
      appId: 'com.example.dryrun',
      appName: 'DryRun',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: '1234abcd',
          channel: 'production',
          autoUpdateMethod: 'auto',
          maxVersions: 2,
        },
      },
    }, null, 2)
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), original)

    const result = await runMigrateAppflow({ dir, createChannels: true })
    expect(result.mode).toBe('dry-run')
    expect(result.configWritten).toBe(false)
    expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(original)
    expect(result.plan.suggestedUpdaterConfig).toEqual({
      autoUpdate: 'atInstall',
      defaultChannel: 'production',
      autoDeleteFailed: true,
      autoDeletePrevious: true,
    })
    expect(result.plan.ciCommands.bundleUpload).toBe('npx @capgo/cli@latest bundle upload com.example.dryrun --channel production')
    expect(result.plan.ciCommands.buildIos).toBe('npx @capgo/cli@latest build request com.example.dryrun --platform ios')
    expect(result.channelResults).toEqual([
      { channel: 'production', status: 'skipped', reason: 'dry-run mode (pass --apply --create-channels to create in Capgo)' },
    ])
  })

  it('writes CapacitorUpdater config to capacitor.config.json in --apply mode and creates channels', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.applyjson',
      appName: 'ApplyJson',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'abcd1234',
          channel: 'production',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))
    const exportPath = join(dir, 'export.json')
    await writeFile(exportPath, JSON.stringify({
      channels: [{ name: 'production' }, { name: 'staging' }],
    }))

    const createdCalls: Array<{ channel: string, appId: string, isDefault?: boolean }> = []
    const result = await runMigrateAppflow(
      {
        dir,
        export: exportPath,
        apply: true,
        createChannels: true,
        apikey: 'fake-test-key',
      },
      {
        ...offlineDeps,
        listChannels: async () => [],
        addChannel: async (channelId, appId, opts) => {
          createdCalls.push({ channel: channelId, appId, isDefault: opts.default })
          return { name: channelId }
        },
      },
    )

    expect(result.mode).toBe('apply')
    expect(result.configWritten).toBe(true)
    const written = JSON.parse(await readFile(join(dir, 'capacitor.config.json'), 'utf8'))
    expect(written.plugins.CapacitorUpdater).toEqual({
      autoUpdate: true,
      defaultChannel: 'production',
    })
    // Keeps existing LiveUpdates intact until user finishes code migration
    expect(written.plugins.LiveUpdates.appId).toBe('abcd1234')
    expect(createdCalls).toEqual([
      { channel: 'production', appId: 'com.example.applyjson', isDefault: true },
      { channel: 'staging', appId: 'com.example.applyjson', isDefault: false },
    ])
    expect(result.channelResults.every(c => c.status === 'created')).toBe(true)
  })

  it('surgically inserts CapacitorUpdater into capacitor.config.ts without mangling user code', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const tsSource = `// Custom user comment preserved
const config = {
  appId: 'com.example.tsapply',
  appName: 'TsApply',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'cafe1234',
      channel: 'production',
      autoUpdateMethod: 'none',
    },
  },
};

export default config;
`
    await writeFile(join(dir, 'capacitor.config.ts'), tsSource)

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.configWritten).toBe(true)
    const updated = await readFile(join(dir, 'capacitor.config.ts'), 'utf8')
    expect(updated).toContain('// Custom user comment preserved')
    expect(updated).toContain('CapacitorUpdater: {')
    expect(updated).toContain('autoUpdate: false,')
    expect(updated).toContain(`defaultChannel: 'production',`)
    expect(updated).toContain('LiveUpdates: {')
  })

  it('refuses to mangle dynamic capacitor.config.ts and emits a clean snippet preview', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const dynamicTs = `export default () => ({ appId: 'com.example.dynamic', plugins: { LiveUpdates: { appId: '1234', channel: 'prod' } } });\n`
    await writeFile(join(dir, 'capacitor.config.ts'), dynamicTs)

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.configWritten).toBe(false)
    expect(await readFile(join(dir, 'capacitor.config.ts'), 'utf8')).toBe(dynamicTs)
    expect(result.plan.configPatch.canAutoApply).toBe(false)
    expect(result.plan.configPatch.diff).toContain('CapacitorUpdater: {')
  })

  it('runs end-to-end via built dist/index.js migrate appflow --json', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.smoke',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: '99887766',
          channel: 'production',
          autoUpdateMethod: 'background',
        },
      },
    }))

    const cliDir = join(import.meta.dirname, '..')
    const proc = spawnSync(process.execPath, ['dist/index.js', 'migrate', 'appflow', '--dir', dir, '--json'], {
      cwd: cliDir,
      encoding: 'utf8',
      env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' },
    })
    expect(proc.status).toBe(0)
    const parsed = JSON.parse(proc.stdout)
    expect(parsed.mode).toBe('dry-run')
    expect(parsed.plan.capgoAppId).toBe('com.example.smoke')
    expect(parsed.plan.channels).toEqual(['production'])
  })

  it('excludes non-OTA @ionic-enterprise/* packages from uninstall commands while keeping informational notes', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'enterprise-app',
      dependencies: {
        '@capacitor/live-updates': '^0.4.0',
        '@ionic-enterprise/auth': '^4.2.0',
        '@ionic-enterprise/identity-vault': '^5.11.0',
      },
      devDependencies: {
        '@ionic/appflow': '^1.0.0',
      },
    }, null, 2))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.enterprise',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'abcd9876',
          channel: 'production',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))

    const result = await runMigrateAppflow({ dir })
    expect(result.plan.ciCommands.uninstallAppflow).toBe('npm uninstall @capacitor/live-updates @ionic/appflow')
    expect(result.plan.ciCommands.uninstallAppflow).not.toContain('@ionic-enterprise/auth')
    expect(result.plan.ciCommands.uninstallAppflow).not.toContain('@ionic-enterprise/identity-vault')

    const swapStep = result.plan.checklist.find(step => step.id === 'swap-packages')
    expect(swapStep?.command).toContain('npm uninstall @capacitor/live-updates @ionic/appflow')
    expect(swapStep?.command).not.toContain('@ionic-enterprise/auth')
    expect(swapStep?.command).not.toContain('@ionic-enterprise/identity-vault')
    expect(result.plan.mappingNotes.some(note => note.includes('@ionic-enterprise/auth') && note.includes('@ionic-enterprise/identity-vault'))).toBe(true)

    // When only non-OTA @ionic-enterprise/* packages exist, never emit an uninstall command
    const onlyEnterpriseDir = await makeTempDir()
    await writeFile(join(onlyEnterpriseDir, 'package.json'), JSON.stringify({
      name: 'auth-only-app',
      dependencies: {
        '@ionic-enterprise/auth': '^4.2.0',
      },
    }, null, 2))
    await writeFile(join(onlyEnterpriseDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.authonly',
      webDir: 'dist',
    }, null, 2))

    const onlyEnterpriseResult = await runMigrateAppflow({ dir: onlyEnterpriseDir })
    expect(onlyEnterpriseResult.plan.ciCommands.uninstallAppflow).toBeUndefined()
    expect(onlyEnterpriseResult.plan.checklist.find(step => step.id === 'swap-packages')).toBeUndefined()
    expect(onlyEnterpriseResult.plan.mappingNotes.some(note => note.includes('@ionic-enterprise/auth'))).toBe(true)
  })

  it('scopes channels in multi-app exports to the matching app and warns on ambiguity', async () => {
    const dir = await makeTempDir()
    const exportPath = join(dir, 'org-export.json')
    await writeFile(exportPath, JSON.stringify({
      organization: { id: 'org_multi', name: 'Multi App Org' },
      apps: [
        {
          id: 'aaaa1111',
          name: 'Alpha App',
          bundle_id: 'com.acme.alpha',
          channels: [{ name: 'alpha-prod' }, { name: 'alpha-qa' }],
        },
        {
          id: 'bbbb2222',
          name: 'Beta App',
          bundle_id: 'com.acme.beta',
          channels: [{ name: 'beta-prod' }, { name: 'beta-staging' }],
        },
      ],
    }, null, 2))

    // 1. Matches Beta App via local capacitor.config.json bundle ID
    const betaDir = await makeTempDir()
    await writeFile(join(betaDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.acme.beta',
      webDir: 'dist',
    }, null, 2))

    const createdCalls: Array<{ channel: string, appId: string }> = []
    const betaResult = await runMigrateAppflow(
      {
        dir: betaDir,
        export: exportPath,
        apply: true,
        createChannels: true,
        apikey: 'fake-key',
      },
      {
        ...offlineDeps,
        listChannels: async () => [],
        addChannel: async (channelId, appId) => {
          createdCalls.push({ channel: channelId, appId })
          return { name: channelId }
        },
      },
    )

    expect(betaResult.plan.matchedExportAppId).toBe('bbbb2222')
    expect(betaResult.plan.appflowAppIds).toEqual(['bbbb2222'])
    expect(betaResult.plan.channels).toEqual(['beta-prod', 'beta-staging'])
    expect(betaResult.plan.defaultChannel).toBe('beta-prod')
    expect(createdCalls).toEqual([
      { channel: 'beta-prod', appId: 'com.acme.beta' },
      { channel: 'beta-staging', appId: 'com.acme.beta' },
    ])

    // 2. Unmatched multi-app export refuses to merge unrelated apps' channels and warns
    const unmatchedDir = await makeTempDir()
    await writeFile(join(unmatchedDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.acme.unmatched',
      webDir: 'dist',
    }, null, 2))

    const unmatchedCreated: string[] = []
    const ambiguousResult = await runMigrateAppflow(
      {
        dir: unmatchedDir,
        export: exportPath,
        apply: true,
        createChannels: true,
        apikey: 'fake-key',
      },
      {
        ...offlineDeps,
        addChannel: async (channelId) => {
          unmatchedCreated.push(channelId)
          return { name: channelId }
        },
      },
    )

    expect(ambiguousResult.plan.matchedExportAppId).toBeUndefined()
    expect(ambiguousResult.plan.channels).toEqual([])
    expect(ambiguousResult.plan.defaultChannel).toBeUndefined()
    expect(ambiguousResult.plan.warnings.some(w => w.includes('--app-id') && w.includes('aaaa1111') && w.includes('bbbb2222'))).toBe(true)
    expect(unmatchedCreated).toEqual([])

    // 3. Explicit --app-id disambiguates multi-app export cleanly
    const disambiguatedResult = await runMigrateAppflow({
      dir: unmatchedDir,
      export: exportPath,
      appId: 'com.acme.alpha',
    })
    expect(disambiguatedResult.plan.matchedExportAppId).toBe('aaaa1111')
    expect(disambiguatedResult.plan.capgoAppId).toBe('com.acme.alpha')
    expect(disambiguatedResult.plan.channels).toEqual(['alpha-prod', 'alpha-qa'])
    expect(disambiguatedResult.plan.defaultChannel).toBe('alpha-prod')
  })

  it('preserves existing CapacitorUpdater settings in capacitor.config.json and reports conflicts', async () => {
    const dir = await makeTempDir()
    const originalConfig = JSON.stringify({
      appId: 'com.example.existingjson',
      appName: 'ExistingJson',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'beef1234',
          channel: 'production',
        },
        CapacitorUpdater: {
          autoUpdate: false,
          defaultChannel: 'custom-existing',
          statsUrl: 'https://stats.example.com',
        },
      },
    }, null, 2)
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), originalConfig)

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.configWritten).toBe(false)
    expect(result.plan.configPatch.canAutoApply).toBe(false)
    expect(result.plan.configPatch.reason).toContain('already contains a CapacitorUpdater block')
    expect(result.plan.configPatch.reason).toContain('autoUpdate')
    expect(result.plan.configPatch.reason).toContain('defaultChannel')
    expect(result.plan.warnings.some(w => w.includes('already contains a CapacitorUpdater block'))).toBe(true)
    expect(result.plan.configPatch.diff).toContain('"CapacitorUpdater"')
    expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(originalConfig)
  })

  it('marks the selected default channel with --default in createChannels regardless of export order', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.order',
      webDir: 'dist',
    }, null, 2))
    const exportPath = join(dir, 'ordered-export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [
        {
          id: 'cc11dd22',
          name: 'Ordered App',
          bundle_id: 'com.example.order',
          channels: [{ name: 'staging' }, { name: 'production' }],
        },
      ],
    }, null, 2))

    const result = await runMigrateAppflow({ dir, export: exportPath })
    expect(result.plan.channels).toEqual(['staging', 'production'])
    expect(result.plan.defaultChannel).toBe('production')
    expect(result.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add staging com.example.order --create-only',
      'npx @capgo/cli@latest channel add production com.example.order --default --create-only',
    ])
  })

  it('persists overridden --app-id in CapacitorUpdater config for JSON and TS configs', async () => {
    const jsonDir = await makeTempDir()
    await writeFile(join(jsonDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(jsonDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.original.app',
      appName: 'OriginalApp',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'abcd1234',
          channel: 'production',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))

    const jsonResult = await runMigrateAppflow({
      dir: jsonDir,
      appId: 'com.override.app',
      apply: true,
    }, offlineDeps)
    expect(jsonResult.configWritten).toBe(true)
    expect(jsonResult.plan.capgoAppId).toBe('com.override.app')
    expect(jsonResult.plan.suggestedUpdaterConfig).toEqual({
      appId: 'com.override.app',
      autoUpdate: true,
      defaultChannel: 'production',
    })
    const writtenJson = JSON.parse(await readFile(join(jsonDir, 'capacitor.config.json'), 'utf8'))
    expect(writtenJson.appId).toBe('com.original.app')
    expect(writtenJson.plugins.CapacitorUpdater).toEqual({
      appId: 'com.override.app',
      autoUpdate: true,
      defaultChannel: 'production',
    })

    // Also verify TS formatting persists appId when overridden
    const tsDir = await makeTempDir()
    await writeFile(join(tsDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(tsDir, 'capacitor.config.ts'), `const config = {
  appId: 'com.original.tsapp',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'abcd1234',
      channel: 'production',
    },
  },
};

export default config;
`)

    const tsResult = await runMigrateAppflow({
      dir: tsDir,
      appId: 'com.override.tsapp',
      apply: true,
    }, offlineDeps)
    expect(tsResult.configWritten).toBe(true)
    const writtenTs = await readFile(join(tsDir, 'capacitor.config.ts'), 'utf8')
    expect(writtenTs).toContain(`appId: 'com.override.tsapp',`)
    expect(writtenTs).toContain('CapacitorUpdater: {')
  })

  it('ignores commented and stringified plugins blocks when patching capacitor.config.ts', async () => {
    // 1. Block comment, line comment, and template literal before the real plugins block
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const tsWithCommentedPlugins = `/*
Example legacy config:
const example = {
  plugins: {
    LiveUpdates: {
      appId: '00000000',
    },
  },
};
*/
// Reference snippet:
//   plugins: {
const docSample = \`
  plugins: {
    LiveUpdates: {}
  }
\`;
const regexCheck = /don't break \\/* lexer/;

const config = {
  appId: 'com.example.commented',
  appName: 'Commented',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'cafe1234',
      channel: 'production',
      autoUpdateMethod: 'background',
    },
  },
};

export default config;
`
    await writeFile(join(dir, 'capacitor.config.ts'), tsWithCommentedPlugins)

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.plan.configPatch.canAutoApply).toBe(true)
    expect(result.configWritten).toBe(true)

    const updated = await readFile(join(dir, 'capacitor.config.ts'), 'utf8')
    const commentEnd = updated.indexOf('*/')
    const updaterPos = updated.indexOf('CapacitorUpdater: {')
    const realConfigPos = updated.indexOf('const config = {')
    expect(commentEnd).toBeGreaterThan(-1)
    expect(realConfigPos).toBeGreaterThan(commentEnd)
    expect(updaterPos).toBeGreaterThan(realConfigPos)
    expect(updated.slice(0, commentEnd)).not.toContain('CapacitorUpdater')

    // Loading the patched TS config statically confirms detection, and loadConfigTarget verifies executable TS
    const verifyDir = await makeTempDir()
    const verifyConfigPath = join(verifyDir, 'capacitor.config.ts')
    await writeFile(verifyConfigPath, updated)
    const redetected = await detectAppflowProject(verifyDir)
    expect(redetected.configParseMode).toBe('static')
    expect(redetected.hasExistingCapgoUpdaterConfig).toBe(true)
    expect(redetected.existingCapgoUpdaterConfig).toEqual({
      autoUpdate: true,
      defaultChannel: 'production',
    })
    const loadedRuntime = await loadConfigTarget(verifyConfigPath) as { plugins?: { CapacitorUpdater?: Record<string, unknown> } }
    expect(loadedRuntime.plugins?.CapacitorUpdater).toEqual({
      autoUpdate: true,
      defaultChannel: 'production',
    })

    // 2. Only a commented plugins block (no real active plugins block) must refuse auto-apply
    const commentOnlyDir = await makeTempDir()
    await writeFile(join(commentOnlyDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const commentOnlySource = `/*
  plugins: {
    LiveUpdates: { appId: '00000000' }
  }
*/
const config = {
  appId: 'com.example.commentonly',
  webDir: 'dist',
};
export default config;
`
    await writeFile(join(commentOnlyDir, 'capacitor.config.ts'), commentOnlySource)

    const commentOnlyResult = await runMigrateAppflow({ dir: commentOnlyDir, apply: true }, offlineDeps)
    expect(commentOnlyResult.plan.configPatch.canAutoApply).toBe(false)
    expect(commentOnlyResult.configWritten).toBe(false)
    expect(await readFile(join(commentOnlyDir, 'capacitor.config.ts'), 'utf8')).toBe(commentOnlySource)

    // 3. Multiple active plugins blocks must refuse auto-apply as ambiguous
    const multiDir = await makeTempDir()
    await writeFile(join(multiDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const multiPluginsSource = `const devConfig = {
  appId: 'com.example.dev',
  plugins: {
    LiveUpdates: { appId: '11111111', channel: 'dev' },
  },
};
const prodConfig = {
  appId: 'com.example.prod',
  plugins: {
    LiveUpdates: { appId: '22222222', channel: 'production' },
  },
};
export default process.env.PROD ? prodConfig : devConfig;
`
    await writeFile(join(multiDir, 'capacitor.config.ts'), multiPluginsSource)

    const multiResult = await runMigrateAppflow({ dir: multiDir, apply: true }, offlineDeps)
    expect(multiResult.plan.configPatch.canAutoApply).toBe(false)
    expect(multiResult.configWritten).toBe(false)
    expect(multiResult.plan.configPatch.reason).toContain('multiple active plugins blocks')
    expect(await readFile(join(multiDir, 'capacitor.config.ts'), 'utf8')).toBe(multiPluginsSource)
  })

  it('preserves existing Capgo channels case-sensitively and aborts on channel list failures', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.preserve',
      webDir: 'dist',
    }, null, 2))
    const exportPath = join(dir, 'channels-export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [
        {
          id: 'aa11bb22',
          bundle_id: 'com.example.preserve',
          channels: [{ name: 'production' }, { name: 'Production' }, { name: 'staging' }],
        },
      ],
    }, null, 2))

    // 1. Existing channel "production" is preserved (never passed to addChannel), while
    //    case-distinct "Production" and missing "staging" are created.
    const createdCalls: Array<{ channel: string, appId: string, isDefault?: boolean }> = []
    const result = await runMigrateAppflow(
      {
        dir,
        export: exportPath,
        apply: true,
        createChannels: true,
        apikey: 'fake-key',
      },
      {
        ...offlineDeps,
        listChannels: async () => [{ name: 'production' }],
        addChannel: async (channelId, appId, opts) => {
          createdCalls.push({ channel: channelId, appId, isDefault: opts.default })
          return { name: channelId }
        },
      },
    )

    expect(createdCalls).toEqual([
      { channel: 'Production', appId: 'com.example.preserve', isDefault: false },
      { channel: 'staging', appId: 'com.example.preserve', isDefault: false },
    ])
    expect(result.channelResults).toEqual([
      {
        channel: 'production',
        status: 'exists',
        reason: 'already exists in Capgo (preserved existing configuration)',
      },
      { channel: 'Production', status: 'created' },
      { channel: 'staging', status: 'created' },
    ])

    // 2. If listing existing channels fails, never call addChannel (prevents unlinking existing bundles)
    const createdOnError: string[] = []
    const errorResult = await runMigrateAppflow(
      {
        dir,
        export: exportPath,
        apply: true,
        createChannels: true,
        apikey: 'fake-key',
      },
      {
        ...offlineDeps,
        listChannels: async () => {
          throw new Error('Cannot list channels. Missing app.read_channels permission.')
        },
        addChannel: async (channelId) => {
          createdOnError.push(channelId)
          return { name: channelId }
        },
      },
    )

    expect(createdOnError).toEqual([])
    expect(errorResult.channelResults).toHaveLength(3)
    expect(errorResult.channelResults.every(outcome =>
      outcome.status === 'failed' && outcome.reason?.includes('app.read_channels'),
    )).toBe(true)
  })

  it('uses quiet credential lookup in JSON mode and keeps stdout valid JSON with CAPGO_TOKEN', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.jsonkey',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: '12345678',
          channel: 'production',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))

    const quietArgs: Array<boolean | undefined> = []
    const result = await runMigrateAppflow(
      {
        dir,
        apply: true,
        createChannels: true,
        json: true,
      },
      {
        ...offlineDeps,
        findSavedKey: (quiet) => {
          quietArgs.push(quiet)
          return 'saved-token'
        },
        listChannels: async () => [{ name: 'production' }],
        addChannel: async (channelId) => ({ name: channelId }),
      },
    )
    expect(quietArgs).toEqual([true])
    expect(result.channelResults).toEqual([
      {
        channel: 'production',
        status: 'exists',
        reason: 'already exists in Capgo (preserved existing configuration)',
      },
    ])

    // Non-JSON mode passes quiet = false
    const nonJsonQuietArgs: Array<boolean | undefined> = []
    await runMigrateAppflow(
      {
        dir,
        apply: true,
        createChannels: true,
      },
      {
        ...offlineDeps,
        findSavedKey: (quiet) => {
          nonJsonQuietArgs.push(quiet)
          return 'saved-token'
        },
        listChannels: async () => [{ name: 'production' }],
        addChannel: async (channelId) => ({ name: channelId }),
      },
    )
    expect(nonJsonQuietArgs).toEqual([false])

    // End-to-end CLI binary check: CAPGO_TOKEN in --json --apply --create-channels produces pure JSON
    const e2eDir = await makeTempDir()
    await writeFile(join(e2eDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(e2eDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.jsone2e',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: '99887766',
          channel: 'production',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))

    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith('/channel') && req.method === 'GET') {
          return Response.json([{ id: 1, name: 'production', public: true }])
        }
        return Response.json({ status: 'ok' })
      },
    })

    try {
      const cliDir = join(import.meta.dirname, '..')
      const proc = Bun.spawn(
        [
          process.execPath,
          'dist/index.js',
          'migrate',
          'appflow',
          '--dir',
          e2eDir,
          '--apply',
          '--create-channels',
          '--json',
          '--api-host',
          server.url.origin,
        ],
        {
          cwd: cliDir,
          stdout: 'pipe',
          stderr: 'pipe',
          env: {
            ...process.env,
            CAPGO_TOKEN: 'test-env-token',
            CAPGO_DISABLE_TELEMETRY: '1',
          },
        },
      )
      const [exitCode, stdout] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
      ])
      expect(exitCode).toBe(0)
      expect(stdout).not.toContain('Use CAPGO_TOKEN')
      const parsed = JSON.parse(stdout)
      expect(parsed.mode).toBe('apply')
      expect(parsed.configWritten).toBe(true)
      expect(parsed.channelResults).toEqual([
        {
          channel: 'production',
          status: 'exists',
          reason: 'already exists in Capgo (preserved existing configuration)',
        },
      ])
    }
    finally {
      server.stop(true)
    }
  })

  it('only auto-patches plugins blocks that belong to the statically exported config object', async () => {
    // 1. Helper object with plugins: { followed by exported config without plugins -> refuse auto-apply
    const helperDir = await makeTempDir()
    await writeFile(join(helperDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const helperSource = `const exampleConfig = {
  appId: 'com.example.helper',
  plugins: {
    LiveUpdates: { appId: '11111111', channel: 'production' },
  },
};

export default {
  appId: 'com.example.real',
  webDir: 'dist',
};
`
    await writeFile(join(helperDir, 'capacitor.config.ts'), helperSource)

    const helperResult = await runMigrateAppflow({ dir: helperDir, apply: true }, offlineDeps)
    expect(helperResult.plan.configPatch.canAutoApply).toBe(false)
    expect(helperResult.configWritten).toBe(false)
    expect(await readFile(join(helperDir, 'capacitor.config.ts'), 'utf8')).toBe(helperSource)

    // 2. Dynamic export replacing helper's plugins -> refuse auto-apply
    const dynamicReplaceDir = await makeTempDir()
    await writeFile(join(dynamicReplaceDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const dynamicReplaceSource = `function getPlugins() {
  return {};
}
const helper = {
  appId: 'com.example.helper',
  plugins: {
    LiveUpdates: { appId: '22222222', channel: 'production' },
  },
};
export default {
  ...helper,
  plugins: getPlugins(),
};
`
    await writeFile(join(dynamicReplaceDir, 'capacitor.config.ts'), dynamicReplaceSource)

    const dynamicReplaceResult = await runMigrateAppflow({ dir: dynamicReplaceDir, apply: true }, offlineDeps)
    expect(dynamicReplaceResult.plan.configPatch.canAutoApply).toBe(false)
    expect(dynamicReplaceResult.configWritten).toBe(false)
    expect(await readFile(join(dynamicReplaceDir, 'capacitor.config.ts'), 'utf8')).toBe(dynamicReplaceSource)

    // 3. Exported variable mutated before export -> refuse auto-apply
    const mutatedDir = await makeTempDir()
    await writeFile(join(mutatedDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const mutatedSource = `const config = {
  appId: 'com.example.mutated',
  plugins: {
    LiveUpdates: { appId: '33333333', channel: 'production' },
  },
};
config.plugins = {} as any;
export default config;
`
    await writeFile(join(mutatedDir, 'capacitor.config.ts'), mutatedSource)

    const mutatedResult = await runMigrateAppflow({ dir: mutatedDir, apply: true }, offlineDeps)
    expect(mutatedResult.plan.configPatch.canAutoApply).toBe(false)
    expect(mutatedResult.configWritten).toBe(false)
    expect(await readFile(join(mutatedDir, 'capacitor.config.ts'), 'utf8')).toBe(mutatedSource)

    // 4. Nested plugins block not at top-level of exported config -> refuse auto-apply
    const nestedDir = await makeTempDir()
    await writeFile(join(nestedDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const nestedSource = `export default {
  appId: 'com.example.nested',
  webDir: 'dist',
  custom: {
    plugins: {
      Other: {},
    },
  },
};
`
    await writeFile(join(nestedDir, 'capacitor.config.ts'), nestedSource)

    const nestedResult = await runMigrateAppflow({ dir: nestedDir, apply: true }, offlineDeps)
    expect(nestedResult.plan.configPatch.canAutoApply).toBe(false)
    expect(nestedResult.configWritten).toBe(false)
    expect(await readFile(join(nestedDir, 'capacitor.config.ts'), 'utf8')).toBe(nestedSource)

    // 5. Direct `export default { ... } satisfies CapacitorConfig` -> auto-applies cleanly
    const directExportDir = await makeTempDir()
    await writeFile(join(directExportDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const directExportSource = `import type { CapacitorConfig } from '@capacitor/cli';

export default {
  appId: 'com.example.direct',
  appName: 'Direct',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: '44444444',
      channel: 'production',
      autoUpdateMethod: 'background',
    },
  },
} satisfies CapacitorConfig;
`
    await writeFile(join(directExportDir, 'capacitor.config.ts'), directExportSource)

    const directResult = await runMigrateAppflow({ dir: directExportDir, apply: true }, offlineDeps)
    expect(directResult.plan.configPatch.canAutoApply).toBe(true)
    expect(directResult.configWritten).toBe(true)
    const directUpdated = await readFile(join(directExportDir, 'capacitor.config.ts'), 'utf8')
    expect(directUpdated).toContain('CapacitorUpdater: {')

    // 6. Helper with plugins: { PLUS exported config with its own plugins: { -> patches ONLY exported config
    const helperAndExportDir = await makeTempDir()
    await writeFile(join(helperAndExportDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const helperAndExportSource = `const referenceExample = {
  appId: 'com.example.unused',
  plugins: {
    UnusedPlugin: { enabled: false },
  },
};

const config = {
  appId: 'com.example.exported',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: '55555555',
      channel: 'production',
      autoUpdateMethod: 'background',
    },
  },
};

export default config;
`
    await writeFile(join(helperAndExportDir, 'capacitor.config.ts'), helperAndExportSource)

    const helperAndExportResult = await runMigrateAppflow({ dir: helperAndExportDir, apply: true }, offlineDeps)
    expect(helperAndExportResult.plan.configPatch.canAutoApply).toBe(true)
    expect(helperAndExportResult.configWritten).toBe(true)
    const helperAndExportUpdated = await readFile(join(helperAndExportDir, 'capacitor.config.ts'), 'utf8')
    const configStart = helperAndExportUpdated.indexOf('const config = {')
    const updaterPos = helperAndExportUpdated.indexOf('CapacitorUpdater: {')
    expect(updaterPos).toBeGreaterThan(configStart)
    expect(helperAndExportUpdated.slice(0, configStart)).not.toContain('CapacitorUpdater')

    // Verify static detection and runtime TS export of CapacitorUpdater
    const verifyDir = await makeTempDir()
    const verifyConfigPath = join(verifyDir, 'capacitor.config.ts')
    await writeFile(verifyConfigPath, helperAndExportUpdated)
    const redetected = await detectAppflowProject(verifyDir)
    expect(redetected.configParseMode).toBe('static')
    expect(redetected.hasExistingCapgoUpdaterConfig).toBe(true)
    expect(redetected.existingCapgoUpdaterConfig).toEqual({
      autoUpdate: true,
      defaultChannel: 'production',
    })
    const loadedRuntime = await loadConfigTarget(verifyConfigPath) as { plugins?: { CapacitorUpdater?: Record<string, unknown> } }
    expect(loadedRuntime.plugins?.CapacitorUpdater).toEqual({
      autoUpdate: true,
      defaultChannel: 'production',
    })
  })

  it('preserves case-distinct channel names in Appflow export parsing and migration plan', async () => {
    const dir = await makeTempDir()
    // 1. Object-form channel records with case-distinct names under the same app
    const objectExportPath = join(dir, 'case-channels-objects.json')
    await writeFile(objectExportPath, JSON.stringify({
      apps: [
        { id: 'cc11dd22', name: 'Case App', bundle_id: 'com.example.caseapp' },
      ],
      channels: [
        { name: 'production', app_id: 'cc11dd22' },
        { name: 'Production', app_id: 'cc11dd22' },
        { name: 'production', app_id: 'cc11dd22' },
      ],
    }, null, 2))

    const parsedObjects = await parseAppflowExport(objectExportPath)
    expect(parsedObjects.channels.map(c => c.name)).toEqual(['production', 'Production'])

    // 2. String-form channel records with case-distinct names
    const stringExportPath = join(dir, 'case-channels-strings.json')
    await writeFile(stringExportPath, JSON.stringify({
      id: 'cc11dd22',
      bundle_id: 'com.example.caseapp',
      channels: ['production', 'Production', 'staging', 'Staging', 'production'],
    }, null, 2))

    const parsedStrings = await parseAppflowExport(stringExportPath)
    expect(parsedStrings.channels.map(c => c.name)).toEqual(['production', 'Production', 'staging', 'Staging'])

    // 3. Migration plan preserves both case-distinct channels in plan.channels and createChannels commands
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.caseapp',
      webDir: 'dist',
    }, null, 2))

    const planResult = await runMigrateAppflow({ dir, export: objectExportPath })
    expect(planResult.plan.channels).toEqual(['production', 'Production'])
    expect(planResult.plan.defaultChannel).toBe('production')
    expect(planResult.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add production com.example.caseapp --default --create-only',
      'npx @capgo/cli@latest channel add Production com.example.caseapp --create-only',
    ])
  })

  it('selects a @capgo/capacitor-updater release compatible with the project Capacitor major', async () => {
    // 1. Capacitor 6 project -> @capgo/capacitor-updater@^6.0.0 (matching getUpdaterVersionToInstall)
    const cap6Dir = await makeTempDir()
    await writeFile(join(cap6Dir, 'package.json'), JSON.stringify({
      name: 'cap6-appflow-app',
      dependencies: {
        '@capacitor/core': '^6.1.2',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    await writeFile(join(cap6Dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.cap6',
      webDir: 'dist',
    }, null, 2))

    const cap6Result = await runMigrateAppflow({ dir: cap6Dir })
    const expectedCap6 = getUpdaterVersionToInstall('6.1.2', false).versionToInstall
    expect(expectedCap6).toBe('^6.0.0')
    expect(cap6Result.plan.detected.capacitorVersion).toBe('^6.1.2')
    expect(cap6Result.plan.detected.capacitorMajor).toBe(6)
    expect(cap6Result.plan.ciCommands.installUpdater).toBe(`npm install @capgo/capacitor-updater@${expectedCap6} && npx cap sync`)
    const cap6SwapStep = cap6Result.plan.checklist.find(step => step.id === 'swap-packages')
    expect(cap6SwapStep?.command).toBe('npm uninstall @capacitor/live-updates && npm install @capgo/capacitor-updater@^6.0.0 && npx cap sync')
    expect(cap6Result.plan.mappingNotes.some(note => note.includes('@capgo/capacitor-updater@^6.0.0'))).toBe(true)

    // 2. Capacitor 7 project -> @capgo/capacitor-updater@^7.0.0 (matching getUpdaterVersionToInstall)
    const cap7Dir = await makeTempDir()
    await writeFile(join(cap7Dir, 'package.json'), JSON.stringify({
      name: 'cap7-appflow-app',
      dependencies: {
        '@capacitor/core': '~7.4.0',
      },
    }, null, 2))
    await writeFile(join(cap7Dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.cap7',
      webDir: 'dist',
    }, null, 2))

    const cap7Result = await runMigrateAppflow({ dir: cap7Dir })
    const expectedCap7 = getUpdaterVersionToInstall('7.4.0', false).versionToInstall
    expect(expectedCap7).toBe('^7.0.0')
    expect(cap7Result.plan.detected.capacitorMajor).toBe(7)
    expect(cap7Result.plan.ciCommands.installUpdater).toBe(`npm install @capgo/capacitor-updater@${expectedCap7} && npx cap sync`)
    const cap7InstallStep = cap7Result.plan.checklist.find(step => step.id === 'install-updater')
    expect(cap7InstallStep?.command).toBe('npm install @capgo/capacitor-updater@^7.0.0 && npx cap sync')

    // 3. Capacitor 9 (latest) project -> @capgo/capacitor-updater@latest
    const cap9Dir = await makeTempDir()
    await writeFile(join(cap9Dir, 'package.json'), JSON.stringify({
      name: 'cap9-appflow-app',
      dependencies: {
        '@capacitor/core': '^9.0.0',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    await writeFile(join(cap9Dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.cap9',
      webDir: 'dist',
    }, null, 2))

    const cap9Result = await runMigrateAppflow({ dir: cap9Dir })
    const expectedCap9 = getUpdaterVersionToInstall('9.0.0', false).versionToInstall
    expect(expectedCap9).toBe('latest')
    expect(cap9Result.plan.detected.capacitorMajor).toBe(9)
    expect(cap9Result.plan.ciCommands.installUpdater).toBe('npm install @capgo/capacitor-updater@latest && npx cap sync')

    // 4. Unknown / absent Capacitor version -> falls back cleanly to latest without spurious warning
    const unknownDir = await makeTempDir()
    await writeFile(join(unknownDir, 'package.json'), JSON.stringify({
      name: 'no-cap-app',
      dependencies: {
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    await writeFile(join(unknownDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.nocap',
      webDir: 'dist',
    }, null, 2))

    const unknownResult = await runMigrateAppflow({ dir: unknownDir })
    expect(unknownResult.plan.detected.capacitorMajor).toBeUndefined()
    expect(unknownResult.plan.ciCommands.installUpdater).toBe('npm install @capgo/capacitor-updater@latest && npx cap sync')
    expect(unknownResult.plan.warnings).toEqual([])

    // 5. Fallback to @capacitor/cli in devDependencies with partial semver range (^6 / 6.x)
    const cliFallbackDir = await makeTempDir()
    await writeFile(join(cliFallbackDir, 'package.json'), JSON.stringify({
      name: 'cli-fallback-app',
      devDependencies: {
        '@capacitor/cli': '6.x',
      },
    }, null, 2))
    await writeFile(join(cliFallbackDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.clifallback',
      webDir: 'dist',
    }, null, 2))

    const cliFallbackResult = await runMigrateAppflow({ dir: cliFallbackDir })
    expect(cliFallbackResult.plan.detected.capacitorMajor).toBe(6)
    expect(cliFallbackResult.plan.ciCommands.installUpdater).toBe('npm install @capgo/capacitor-updater@^6.0.0 && npx cap sync')

    // 6. Workspace/catalog protocol resolves installed version from node_modules
    const workspaceDir = await makeTempDir()
    await writeFile(join(workspaceDir, 'package.json'), JSON.stringify({
      name: 'workspace-app',
      dependencies: {
        '@capacitor/core': 'catalog:',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    await mkdir(join(workspaceDir, 'node_modules', '@capacitor', 'core'), { recursive: true })
    await writeFile(join(workspaceDir, 'node_modules', '@capacitor', 'core', 'package.json'), JSON.stringify({
      name: '@capacitor/core',
      version: '7.2.1',
    }, null, 2))
    await writeFile(join(workspaceDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.workspace',
      webDir: 'dist',
    }, null, 2))

    const workspaceResult = await runMigrateAppflow({ dir: workspaceDir })
    expect(workspaceResult.plan.detected.capacitorVersion).toBe('7.2.1')
    expect(workspaceResult.plan.detected.capacitorMajor).toBe(7)
    expect(workspaceResult.plan.ciCommands.installUpdater).toBe('npm install @capgo/capacitor-updater@^7.0.0 && npx cap sync')

    // 7. Ambiguous multi-major range warns and falls back to latest; pre-v5 warns about Capacitor v5 minimum
    const ambiguousDir = await makeTempDir()
    await writeFile(join(ambiguousDir, 'package.json'), JSON.stringify({
      name: 'ambiguous-cap-app',
      dependencies: {
        '@capacitor/core': '^6.0.0 || ^7.0.0',
      },
    }, null, 2))
    const ambiguousResult = await runMigrateAppflow({ dir: ambiguousDir })
    expect(ambiguousResult.plan.detected.capacitorMajor).toBeUndefined()
    expect(ambiguousResult.plan.ciCommands.installUpdater).toBe('npm install @capgo/capacitor-updater@latest && npx cap sync')
    expect(ambiguousResult.plan.warnings.some(w => w.includes('Could not determine a single Capacitor major'))).toBe(true)

    const cap4Dir = await makeTempDir()
    await writeFile(join(cap4Dir, 'package.json'), JSON.stringify({
      name: 'cap4-app',
      dependencies: {
        '@capacitor/core': '^4.8.0',
        '@capacitor/live-updates': '^0.3.0',
      },
    }, null, 2))
    const cap4Result = await runMigrateAppflow({ dir: cap4Dir })
    expect(cap4Result.plan.detected.capacitorMajor).toBe(4)
    expect(cap4Result.plan.ciCommands.installUpdater).toBeUndefined()
    expect(cap4Result.plan.ciCommands.uninstallAppflow).toBeUndefined()
    expect(cap4Result.plan.warnings.some(w => w.includes('Capacitor v5 or newer'))).toBe(true)
    expect(cap4Result.plan.checklist[0]?.id).toBe('upgrade-capacitor')
    expect(cap4Result.plan.checklist.some(step => step.command?.includes('npm uninstall'))).toBe(false)
    expect(cap4Result.plan.checklist.some(step => step.command?.includes('@capgo/capacitor-updater@^4'))).toBe(false)

    // 8. When @capgo/capacitor-updater is already declared alongside Appflow packages, swap-packages only uninstalls + syncs
    const alreadyInstalledDir = await makeTempDir()
    await writeFile(join(alreadyInstalledDir, 'package.json'), JSON.stringify({
      name: 'already-installed-app',
      dependencies: {
        '@capacitor/core': '^6.2.0',
        '@capacitor/live-updates': '^0.4.0',
        '@capgo/capacitor-updater': '^6.35.0',
      },
    }, null, 2))
    const alreadyInstalledResult = await runMigrateAppflow({ dir: alreadyInstalledDir })
    const alreadySwapStep = alreadyInstalledResult.plan.checklist.find(step => step.id === 'swap-packages')
    expect(alreadySwapStep?.command).toBe('npm uninstall @capacitor/live-updates && npx cap sync')
  })

  it('shell-quotes channel names and app IDs containing spaces or shell metacharacters in generated commands', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'quoted-channels-app',
      dependencies: {
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.app',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'abcd1234',
          channel: 'QA Testing',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))
    const exportPath = join(dir, 'export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [
        {
          id: 'abcd1234',
          bundle_id: 'com.example.app',
          channels: [
            { name: 'QA Testing' },
            { name: `Staging $1 'v2'` },
            { name: 'Production' },
          ],
        },
      ],
    }, null, 2))

    const result = await runMigrateAppflow({ dir, export: exportPath })
    expect(result.plan.channels).toEqual(['QA Testing', `Staging $1 'v2'`, 'Production'])
    expect(result.plan.defaultChannel).toBe('QA Testing')
    expect(result.plan.ciCommands.createChannels).toEqual([
      `npx @capgo/cli@latest channel add 'QA Testing' com.example.app --default --create-only`,
      `npx @capgo/cli@latest channel add 'Staging $1 '\\''v2'\\''' com.example.app --create-only`,
      'npx @capgo/cli@latest channel add Production com.example.app --create-only',
    ])
    expect(result.plan.ciCommands.bundleUpload).toBe(`npx @capgo/cli@latest bundle upload com.example.app --channel 'QA Testing'`)

    const createChannelsStep = result.plan.checklist.find(step => step.id === 'create-channels')
    const updateCicdStep = result.plan.checklist.find(step => step.id === 'update-cicd')
    expect(createChannelsStep?.command).toBe(`npx @capgo/cli@latest channel add 'QA Testing' com.example.app --default --create-only`)
    expect(updateCicdStep?.command).toBe(`npx @capgo/cli@latest bundle upload com.example.app --channel 'QA Testing'`)

    // Verify POSIX shell parses each generated command into the exact intended literal arguments
    const parsePosixArgs = (cmd: string): string[] => {
      const proc = spawnSync('sh', ['-c', `set -- ${cmd}; for a in "$@"; do printf '%s\\0' "$a"; done`], {
        encoding: 'utf8',
      })
      expect(proc.status).toBe(0)
      return proc.stdout.split('\0').slice(0, -1)
    }
    expect(parsePosixArgs(result.plan.ciCommands.createChannels[0])).toEqual([
      'npx',
      '@capgo/cli@latest',
      'channel',
      'add',
      'QA Testing',
      'com.example.app',
      '--default',
      '--create-only',
    ])
    expect(parsePosixArgs(result.plan.ciCommands.createChannels[1])).toEqual([
      'npx',
      '@capgo/cli@latest',
      'channel',
      'add',
      `Staging $1 'v2'`,
      'com.example.app',
      '--create-only',
    ])
    expect(parsePosixArgs(result.plan.ciCommands.bundleUpload)).toEqual([
      'npx',
      '@capgo/cli@latest',
      'bundle',
      'upload',
      'com.example.app',
      '--channel',
      'QA Testing',
    ])

    // Normal channel names stay clean and unquoted
    const cleanDir = await makeTempDir()
    await writeFile(join(cleanDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.clean',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'ef012345',
          channel: 'Production',
        },
      },
    }, null, 2))
    const cleanResult = await runMigrateAppflow({ dir: cleanDir })
    expect(cleanResult.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add Production com.example.clean --default --create-only',
    ])
    expect(cleanResult.plan.ciCommands.bundleUpload).toBe(
      'npx @capgo/cli@latest bundle upload com.example.clean --channel Production',
    )

    // App IDs containing spaces or shell metacharacters are also safely quoted across all commands
    const spacedAppIdResult = await runMigrateAppflow({
      dir: cleanDir,
      appId: 'com.example.my app',
    })
    expect(spacedAppIdResult.plan.ciCommands.createChannels).toEqual([
      `npx @capgo/cli@latest channel add Production 'com.example.my app' --default --create-only`,
    ])
    expect(spacedAppIdResult.plan.ciCommands.bundleUpload).toBe(
      `npx @capgo/cli@latest bundle upload 'com.example.my app' --channel Production`,
    )
    expect(spacedAppIdResult.plan.ciCommands.buildIos).toBe(
      `npx @capgo/cli@latest build request 'com.example.my app' --platform ios`,
    )
    expect(spacedAppIdResult.plan.ciCommands.buildAndroid).toBe(
      `npx @capgo/cli@latest build request 'com.example.my app' --platform android`,
    )
  })

  it('decodes JS/TS string escape sequences accurately in static fallback and rejects unsupported escapes', async () => {
    // Direct unit checks on decodeJsStringLiteralBody
    expect(decodeJsStringLiteralBody(String.raw`com.example.\u0061pp`)).toBe('com.example.app')
    expect(decodeJsStringLiteralBody(String.raw`com.example.\x61pp`)).toBe('com.example.app')
    expect(decodeJsStringLiteralBody(String.raw`My \u{1F680} App`)).toBe('My 🚀 App')
    expect(decodeJsStringLiteralBody(String.raw`My \u{000061}pp`)).toBe('My app')
    expect(decodeJsStringLiteralBody(String.raw`a\\b\'c\"d\`e\nf\rg\th\bi\fj\vk`)).toBe('a\\b\'c"d`e\nf\rg\th\bi\fj\vk')
    expect(decodeJsStringLiteralBody('a\\\nb\\\r\nc\\\rd\\\u2028e\\\u2029f')).toBe('abcdef')
    expect(decodeJsStringLiteralBody(String.raw`null\0byte`)).toBe('null\0byte')
    expect(decodeJsStringLiteralBody(String.raw`\/\- \$`)).toBe('/- $')

    // Invalid / legacy octal / non-octal decimal escapes return undefined
    expect(decodeJsStringLiteralBody(String.raw`com.example.\123`)).toBeUndefined()
    expect(decodeJsStringLiteralBody(String.raw`com.example.\07`)).toBeUndefined()
    expect(decodeJsStringLiteralBody(String.raw`com.example.\08`)).toBeUndefined()
    expect(decodeJsStringLiteralBody(String.raw`com.example.\8`)).toBeUndefined()
    expect(decodeJsStringLiteralBody(String.raw`com.example.\xZZ`)).toBeUndefined()
    expect(decodeJsStringLiteralBody(String.raw`com.example.\u123`)).toBeUndefined()
    expect(decodeJsStringLiteralBody(String.raw`com.example.\u{110000}`)).toBeUndefined()
    expect(decodeJsStringLiteralBody(String.raw`com.example.\u{}`)).toBeUndefined()

    // Static extraction handles unicode, hex, code-point, line continuations, quoted escaped keys, and static templates
    const extracted = extractStaticCapacitorConfig([
      `export default {`,
      `  'app\\u0049d': 'com.example.\\u0061pp',`,
      `  appName: 'My \\u{1F680} \\'App\\' \\"v2\\" \\\\',`,
      `  webDir: 'di\\\r\nst',`,
      `  plugins: {`,
      `    'Live\\x55pdates': {`,
      `      appId: 'a1b2\\x633d4',`,
      '      channel: `prod\\u0075ction`,',
      `      autoUpdateMethod: 'back\\\nground',`,
      `    },`,
      `  },`,
      `};`,
    ].join('\n'))
    expect(extracted.appId).toBe('com.example.app')
    expect(extracted.appName).toBe(`My 🚀 'App' "v2" \\`)
    expect(extracted.webDir).toBe('dist')
    expect(extracted.liveUpdates).toEqual({
      appId: 'a1b2c3d4',
      channel: 'production',
      autoUpdateMethod: 'background',
    })

    // Template literal CRLF/CR normalization and interpolation rejection
    const templateExtracted = extractStaticCapacitorConfig([
      'export default {',
      '  appId: `com.example.\\x61pp`,',
      '  appName: `Line1\r\nLine2\rLine3`,',
      '  webDir: `dist/${env}`,',
      '};',
    ].join('\n'))
    expect(templateExtracted.appId).toBe('com.example.app')
    expect(templateExtracted.appName).toBe('Line1\nLine2\nLine3')
    expect(templateExtracted.webDir).toBeUndefined()

    // Legacy octal / malformed escapes in values or quoted keys are treated as dynamic (never silently corrupted)
    const octalExtracted = extractStaticCapacitorConfig(`
      export default {
        appId: 'com.example.\\123',
        appName: 'Valid Name',
      };
    `)
    expect(octalExtracted.appId).toBeUndefined()
    expect(octalExtracted.appName).toBe('Valid Name')

    const octalKeyExtracted = extractStaticCapacitorConfig(`
      export default {
        appId: 'com.example.stale',
        'app\\111d': 'com.example.override',
      };
    `)
    expect(octalKeyExtracted.appId).toBeUndefined()

    // End-to-end static fallback detection + planner uses the decoded appId
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.ts'), `
import { missingHelper } from 'non-existent-local-helper-pkg';
const _unused = missingHelper();
export default {
  appId: 'com.example.\\u0061pp',
  appName: 'My \\u{1F680} App',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'dead\\x62eef',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const detected = await detectAppflowProject(dir)
    expect(detected.configParseMode).toBe('static')
    expect(detected.appId).toBe('com.example.app')
    expect(detected.appName).toBe('My 🚀 App')
    expect(detected.appflowAppId).toBe('deadbeef')

    const migration = await runMigrateAppflow({ dir })
    expect(migration.plan.capgoAppId).toBe('com.example.app')
    expect(migration.plan.suggestedUpdaterConfig.appId).toBeUndefined()
    expect(migration.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add Production com.example.app --default --create-only',
    ])
    expect(migration.plan.ciCommands.bundleUpload).toBe(
      'npx @capgo/cli@latest bundle upload com.example.app --channel Production',
    )
  })
})

describe('migrate appflow security, correctness, and edge cases', () => {
  it('enforces minCliVersion before --apply writes config even without --create-channels', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    const originalConfig = JSON.stringify({
      appId: 'com.example.mincli',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'production', autoUpdateMethod: 'background' },
      },
    }, null, 2)
    await writeFile(join(dir, 'capacitor.config.json'), originalConfig)

    await expect(
      runMigrateAppflow(
        { dir, apply: true },
        {
          checkRemoteConfig: async () => {
            assertMinCliVersion({ minCliVersion: '999.0.0', minCliVersionReason: 'Critical migration protocol fix' }, '1.0.0', true)
          },
        },
      ),
    ).rejects.toThrow(/Critical migration protocol fix[\s\S]*npx @capgo\/cli@latest/)

    expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(originalConfig)

    // E2E binary check against local server publishing a higher minCliVersion
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith('/private/config')) {
          return Response.json({
            minCliVersion: '999.0.0',
            minCliVersionReason: 'Upgrade required before apply',
          })
        }
        return Response.json({ status: 'ok' })
      },
    })
    try {
      const cliDir = join(import.meta.dirname, '..')
      const proc = Bun.spawn(
        [process.execPath, 'dist/index.js', 'migrate', 'appflow', '--dir', dir, '--apply', '--api-host', server.url.origin],
        {
          cwd: cliDir,
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' },
        },
      )
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      expect(exitCode).toBe(1)
      expect(`${stdout}\n${stderr}`).toContain('Upgrade required before apply')
      expect(`${stdout}\n${stderr}`).toContain('npx @capgo/cli@latest')
      expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(originalConfig)
    }
    finally {
      server.stop(true)
    }
  })

  it('passes createOnly: true and maps recovered or conflicted existing channels to exists (not created)', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.createonly',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'production', autoUpdateMethod: 'background' },
      },
    }, null, 2))

    const seenCreateOnly: boolean[] = []
    const result = await runMigrateAppflow(
      { dir, apply: true, createChannels: true, apikey: 'fake-key' },
      {
        ...offlineDeps,
        listChannels: async () => [],
        addChannel: async (channelId, _appId, opts) => {
          seenCreateOnly.push(Boolean(opts.createOnly))
          return { name: channelId, outcome: 'exists' }
        },
      },
    )
    expect(seenCreateOnly).toEqual([true])
    expect(result.channelResults).toEqual([
      {
        channel: 'production',
        status: 'exists',
        reason: 'already exists in Capgo (preserved existing configuration)',
      },
    ])

    // E2E binary check: stale GET /channel returns [], POST /channel receives create_only: true and returns 409 channel_exists
    const e2eDir = await makeTempDir()
    await writeFile(join(e2eDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(e2eDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.racee2e',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'production', autoUpdateMethod: 'background' },
      },
    }, null, 2))

    const postBodies: Array<Record<string, unknown>> = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith('/private/config'))
          return Response.json({})
        if (url.pathname.endsWith('/private/cli/preflight'))
          return Response.json({ user_id: 'u1', org_id: 'org-1', app_id: 'com.example.racee2e', trial_days_left: null, warnings: [] })
        if (url.pathname.endsWith('/private/cli/channels'))
          return Response.json([{ id: 7, name: 'production', public: true }])
        if (url.pathname.endsWith('/channel') && req.method === 'GET')
          return Response.json([])
        if (url.pathname.endsWith('/channel') && req.method === 'POST') {
          const body = await req.json() as Record<string, unknown>
          postBodies.push(body)
          return Response.json({ error: 'channel_exists', message: 'Channel already exists', exists: true }, { status: 409 })
        }
        return Response.json({ status: 'ok' })
      },
    })
    try {
      const cliDir = join(import.meta.dirname, '..')
      const proc = Bun.spawn(
        [
          process.execPath,
          'dist/index.js',
          'migrate',
          'appflow',
          '--dir',
          e2eDir,
          '--apply',
          '--create-channels',
          '--json',
          '--apikey',
          'capg_test_key',
          '--api-host',
          server.url.origin,
        ],
        {
          cwd: cliDir,
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' },
        },
      )
      const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
      expect(exitCode).toBe(0)
      expect(postBodies.length).toBe(1)
      expect(postBodies[0].create_only).toBe(true)
      const parsed = JSON.parse(stdout)
      expect(parsed.channelResults).toEqual([
        {
          channel: 'production',
          status: 'exists',
          reason: 'already exists in Capgo (preserved existing configuration)',
        },
      ])
    }
    finally {
      server.stop(true)
    }
  })

  it('maps authorized 409 channel_exists to exists on --apply --create-channels even when follow-up channel read returns no row', async () => {
    const e2eDir = await makeTempDir()
    await writeFile(join(e2eDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(e2eDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.staleexists',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'production', autoUpdateMethod: 'background' },
      },
    }, null, 2))

    const postBodies: Array<Record<string, unknown>> = []
    let cliChannelReadsAfterPost = 0
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith('/private/config'))
          return Response.json({})
        if (url.pathname.endsWith('/private/cli/preflight'))
          return Response.json({ user_id: 'u1', org_id: 'org-1', app_id: 'com.example.staleexists', trial_days_left: null, warnings: [] })
        if (url.pathname.endsWith('/private/cli/channels')) {
          if (postBodies.length > 0)
            cliChannelReadsAfterPost += 1
          return Response.json([])
        }
        if (url.pathname.endsWith('/channel') && req.method === 'GET')
          return Response.json([])
        if (url.pathname.endsWith('/channel') && req.method === 'POST') {
          const body = await req.json() as Record<string, unknown>
          postBodies.push(body)
          return Response.json(
            {
              error: 'channel_exists',
              message: 'Channel already exists',
              moreInfo: { app_id: body.app_id, channel: body.channel, exists: true },
            },
            { status: 409 },
          )
        }
        return Response.json({ status: 'ok' })
      },
    })
    try {
      const cliDir = join(import.meta.dirname, '..')
      const proc = Bun.spawn(
        [
          process.execPath,
          'dist/index.js',
          'migrate',
          'appflow',
          '--dir',
          e2eDir,
          '--apply',
          '--create-channels',
          '--json',
          '--apikey',
          'capg_test_key',
          '--api-host',
          server.url.origin,
        ],
        {
          cwd: cliDir,
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' },
        },
      )
      const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
      expect(exitCode).toBe(0)
      expect(postBodies.length).toBe(1)
      expect(postBodies[0].create_only).toBe(true)
      expect(cliChannelReadsAfterPost).toBe(0)
      const parsed = JSON.parse(stdout)
      expect(parsed.channelResults).toEqual([
        {
          channel: 'production',
          status: 'exists',
          reason: 'already exists in Capgo (preserved existing configuration)',
        },
      ])
    }
    finally {
      server.stop(true)
    }
  })

  it('exits nonzero in both JSON and human modes when requested --apply --create-channels fails, while keeping dry-run exit 0', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.exitcode',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'production', autoUpdateMethod: 'background' },
      },
    }, null, 2))

    // Dry-run skips are NOT failures
    const dryRun = await runMigrateAppflow({ dir, createChannels: true })
    expect(hasMigrateAppflowApplyFailure(dryRun)).toBe(false)

    // Apply mode with failed channel list IS a failure
    const failedApply = await runMigrateAppflow(
      { dir, apply: true, createChannels: true, apikey: 'fake-key' },
      {
        ...offlineDeps,
        listChannels: async () => {
          throw new Error('Missing app.read_channels')
        },
      },
    )
    expect(failedApply.configWritten).toBe(true)
    expect(failedApply.channelResults[0]?.status).toBe('failed')
    expect(hasMigrateAppflowApplyFailure(failedApply)).toBe(true)

    // E2E binary check: both --json and human output return exit code 1 on channel list 403 while printing full report
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith('/private/config'))
          return Response.json({})
        if (url.pathname.endsWith('/channel') && req.method === 'GET')
          return Response.json({ error: 'cannot_access_app', message: 'Forbidden' }, { status: 403 })
        return Response.json({ status: 'ok' })
      },
    })
    try {
      const cliDir = join(import.meta.dirname, '..')
      const jsonDir = await makeTempDir()
      await writeFile(join(jsonDir, 'package.json'), JSON.stringify({ dependencies: { '@capacitor/live-updates': '^0.4.0' } }))
      await writeFile(join(jsonDir, 'capacitor.config.json'), JSON.stringify({
        appId: 'com.example.exitjson',
        webDir: 'dist',
        plugins: { LiveUpdates: { appId: 'a1b2c3d4', channel: 'production', autoUpdateMethod: 'background' } },
      }, null, 2))

      const jsonProc = Bun.spawn(
        [process.execPath, 'dist/index.js', 'migrate', 'appflow', '--dir', jsonDir, '--apply', '--create-channels', '--json', '--apikey', 'capg_test_key', '--api-host', server.url.origin],
        { cwd: cliDir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' } },
      )
      const [jsonExit, jsonStdout] = await Promise.all([jsonProc.exited, new Response(jsonProc.stdout).text()])
      expect(jsonExit).toBe(1)
      const parsed = JSON.parse(jsonStdout)
      expect(parsed.configWritten).toBe(true)
      expect(parsed.channelResults[0]?.status).toBe('failed')

      const humanProc = Bun.spawn(
        [process.execPath, 'dist/index.js', 'migrate', 'appflow', '--dir', jsonDir, '--apply', '--create-channels', '--apikey', 'capg_test_key', '--api-host', server.url.origin],
        { cwd: cliDir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' } },
      )
      const [humanExit, humanStdout] = await Promise.all([humanProc.exited, new Response(humanProc.stdout).text()])
      expect(humanExit).toBe(1)
      expect(humanStdout).toContain('Channel "production" failed:')
    }
    finally {
      server.stop(true)
    }
  })

  it('redacts sensitive config credentials from --json and diff output while preserving them on disk during --apply', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    // One-line JSON config ensures the diff line itself contains the sensitive headers
    const oneLineConfig = JSON.stringify({
      appId: 'com.example.secrets',
      webDir: 'dist',
      server: {
        headers: {
          'Authorization': 'Bearer super-secret-token-value',
          'X-API-Key': 'sk_live_secret_987654',
          'Cookie': 'session=top-secret-cookie',
          'Proxy-Authorization': 'Basic c2VjcmV0OnBhc3M=',
        },
      },
      plugins: {
        LiveUpdates: {
          appId: 'a1b2c3d4',
          channel: 'production',
          autoUpdateMethod: 'background',
        },
      },
    })
    await writeFile(join(dir, 'capacitor.config.json'), oneLineConfig)

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.configWritten).toBe(true)

    // Report JSON and diff must never leak secrets or raw original/updated content
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('super-secret-token-value')
    expect(serialized).not.toContain('sk_live_secret_987654')
    expect(serialized).not.toContain('top-secret-cookie')
    expect(serialized).not.toContain('c2VjcmV0OnBhc3M=')
    expect(result.plan.configPatch.originalContent).toBeUndefined()
    expect(result.plan.configPatch.updatedContent).toBeUndefined()
    expect(result.plan.configPatch.diff).toContain('[REDACTED]')

    // Disk file MUST preserve the real unredacted credentials intact
    const onDisk = JSON.parse(await readFile(join(dir, 'capacitor.config.json'), 'utf8'))
    expect(onDisk.server.headers.Authorization).toBe('Bearer super-secret-token-value')
    expect(onDisk.server.headers['X-API-Key']).toBe('sk_live_secret_987654')
    expect(onDisk.server.headers.Cookie).toBe('session=top-secret-cookie')
    expect(onDisk.server.headers['Proxy-Authorization']).toBe('Basic c2VjcmV0OnBhc3M=')
    expect(onDisk.plugins.CapacitorUpdater.defaultChannel).toBe('production')
  })

  it('ignores commented-out cordova-plugin-ionic blocks and variables in config.xml', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'config.xml'), `<?xml version="1.0" encoding="utf-8"?>
<!-- <widget id="com.example.commented.widget"> -->
<widget id="com.example.active.widget" version="1.0.0">
  <!--
  <plugin name="cordova-plugin-ionic" spec="5.4.7">
    <variable name="APP_ID" value="dead0000" />
    <variable name="CHANNEL_NAME" value="LegacyCommented" />
    <variable name="UPDATE_METHOD" value="none" />
  </plugin>
  -->
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <!-- <variable name="CHANNEL_NAME" value="CommentedInner" /> -->
    <variable name="APP_ID" value="cafe9999" />
    <variable name="CHANNEL_NAME" value="ActiveProd" />
    <variable name="UPDATE_METHOD" value="background" />
  </plugin>
</widget>`)

    const detected = await detectAppflowProject(dir)
    expect(detected.appId).toBe('com.example.active.widget')
    expect(detected.appflowAppId).toBe('cafe9999')
    expect(detected.channel).toBe('ActiveProd')
    expect(detected.updateMethod).toBe('background')
  })

  it('strips unclosed, nested, and crafted overlapping XML comments without leaving <!-- sequences behind', async () => {
    expect(stripXmlComments('<!<!--x-->--')).not.toContain('<!--')
    expect(stripXmlComments('<!<!--x-->--<variable name="APP_ID" value="hidden" />-->keep')).toBe('keep')
    expect(stripXmlComments('before<!-- outer <!-- inner -->after')).toBe('beforeafter')
    expect(stripXmlComments('before<!-- unclosed <variable name="APP_ID" value="hidden" />')).toBe('before')

    const dir = await makeTempDir()
    await writeFile(join(dir, 'config.xml'), `<?xml version="1.0" encoding="utf-8"?>
<widget id="com.example.crafted.widget" version="1.0.0">
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <!<!--x-->--<variable name="APP_ID" value="crafted000" />-->
    <!-- outer <!-- inner <variable name="CHANNEL_NAME" value="NestedComment" /> -->
    <variable name="APP_ID" value="real1234" />
    <variable name="CHANNEL_NAME" value="Production" />
  </plugin>
  <!-- unclosed trailing comment
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <variable name="UPDATE_METHOD" value="none" />
  </plugin>
</widget>`)

    const detected = await detectAppflowProject(dir)
    expect(detected.appId).toBe('com.example.crafted.widget')
    expect(detected.appflowAppId).toBe('real1234')
    expect(detected.channel).toBe('Production')
    expect(detected.updateMethod).toBeUndefined()

    const unclosedDir = await makeTempDir()
    await writeFile(join(unclosedDir, 'config.xml'), `<?xml version="1.0" encoding="utf-8"?>
<widget id="com.example.unclosed.widget" version="1.0.0">
  <!-- unclosed comment before plugin
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <variable name="APP_ID" value="unclosed999" />
    <variable name="CHANNEL_NAME" value="HiddenChannel" />
  </plugin>
</widget>`)
    const unclosedDetected = await detectAppflowProject(unclosedDir)
    expect(unclosedDetected.appId).toBe('com.example.unclosed.widget')
    expect(unclosedDetected.appflowAppId).toBeUndefined()
    expect(unclosedDetected.channel).toBeUndefined()
  })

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

  it('keeps channel ownership consistent across export.channels and app.channels and deduplicates in O(n)', async () => {
    const dir = await makeTempDir()
    const exportPath = join(dir, 'ownership-export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [
        {
          id: 'app-a',
          bundle_id: 'com.acme.alpha',
          channels: [
            { name: 'AlphaProd' },
            { name: 'BetaOwned', app_id: 'app-b' },
          ],
        },
        {
          id: 'app-b',
          bundle_id: 'com.acme.beta',
          channels: [
            { name: 'BetaProd' },
          ],
        },
        // Repeated app-a record with overlapping and case-distinct channels
        {
          id: 'app-a',
          channels: ['AlphaProd', 'alphaProd', 'AlphaStaging'],
        },
      ],
    }))

    const parsed = await parseAppflowExport(exportPath)
    const appA = parsed.apps.find(a => a.id === 'app-a')
    const appB = parsed.apps.find(a => a.id === 'app-b')
    expect(appA?.channels).toEqual(['AlphaProd', 'alphaProd', 'AlphaStaging'])
    expect(appB?.channels).toEqual(['BetaOwned', 'BetaProd'])

    // Planning for App A must NOT include BetaOwned
    const alphaDir = await makeTempDir()
    await writeFile(join(alphaDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.acme.alpha',
      webDir: 'dist',
    }))
    const alphaPlan = await runMigrateAppflow({ dir: alphaDir, export: exportPath })
    expect(alphaPlan.plan.channels).toEqual(['AlphaProd', 'alphaProd', 'AlphaStaging'])
    expect(alphaPlan.plan.channels).not.toContain('BetaOwned')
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

  it('serializes TS/JS string literals safely for defaultChannel and appId containing newlines, quotes, and backslashes', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.ts'), `
export default {
  appId: 'com.example.orig',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'a1b2c3d4',
      channel: 'prod\\nline2\\'\\\\\\u2028end',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const result = await runMigrateAppflow(
      { dir, apply: true, appId: 'com.example.next\n\'\\id' },
      offlineDeps,
    )
    expect(result.configWritten).toBe(true)

    const updatedPath = join(dir, 'capacitor.config.ts')
    const loaded = await loadConfigTarget(updatedPath) as {
      plugins?: { CapacitorUpdater?: { appId?: string, defaultChannel?: string } }
    }
    expect(loaded.plugins?.CapacitorUpdater?.appId).toBe('com.example.next\n\'\\id')
    expect(loaded.plugins?.CapacitorUpdater?.defaultChannel).toBe('prod\nline2\'\\\u2028end')
  })

  it('rejects computed, unicode-escaped, and quoted CapacitorUpdater keys inside plugins block during auto-apply', async () => {
    const cases = [
      {
        name: 'computed key',
        source: `
const UPDATER_KEY = 'CapacitorUpdater';
export default {
  appId: 'com.example.computed',
  webDir: 'dist',
  plugins: {
    LiveUpdates: { appId: 'a1b2c3d4', channel: 'production' },
    [UPDATER_KEY]: { autoUpdate: false },
  },
};
`,
      },
      {
        name: 'unicode-escaped identifier key',
        source: `
export default {
  appId: 'com.example.unicode',
  webDir: 'dist',
  plugins: {
    LiveUpdates: { appId: 'a1b2c3d4', channel: 'production' },
    Capacitor\\u0055pdater: { autoUpdate: false },
  },
};
`,
      },
      {
        name: 'quoted escaped CapacitorUpdater key',
        source: `
export default {
  appId: 'com.example.quoted',
  webDir: 'dist',
  plugins: {
    LiveUpdates: { appId: 'a1b2c3d4', channel: 'production' },
    'Capacitor\\u0055pdater': { autoUpdate: false },
  },
};
`,
      },
    ]

    for (const tc of cases) {
      const dir = await makeTempDir()
      await writeFile(join(dir, 'package.json'), JSON.stringify({
        dependencies: { '@capacitor/live-updates': '^0.4.0' },
      }))
      await writeFile(join(dir, 'capacitor.config.ts'), tc.source)

      const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
      expect(result.plan.configPatch.canAutoApply, tc.name).toBe(false)
      expect(result.configWritten, tc.name).toBe(false)
      expect(await readFile(join(dir, 'capacitor.config.ts'), 'utf8'), tc.name).toBe(tc.source)
    }
  })

  it('prefers existing CapacitorUpdater.appId over native appId when --app-id is not provided', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.native',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'production' },
        CapacitorUpdater: { appId: 'com.example.ota', autoUpdate: true },
      },
    }, null, 2))

    const result = await runMigrateAppflow({ dir })
    expect(result.plan.capgoAppId).toBe('com.example.ota')
    expect(result.plan.ciCommands.bundleUpload).toBe('npx @capgo/cli@latest bundle upload com.example.ota --channel production')
    expect(result.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add production com.example.ota --default --create-only',
    ])
  })

  it('aligns Capgo destination appId with explicitly selected Appflow export app when bundle IDs disagree', async () => {
    const dir = await makeTempDir()
    const exportPath = join(dir, 'multi.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [
        { id: 'aaaa1111', name: 'Alpha', bundle_id: 'com.acme.alpha', channels: [{ name: 'alpha-prod' }] },
        { id: 'bbbb2222', name: 'Beta', bundle_id: 'com.acme.beta', channels: [{ name: 'beta-prod' }] },
      ],
    }))
    const alphaDir = await makeTempDir()
    await writeFile(join(alphaDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.acme.alpha',
      webDir: 'dist',
    }))

    const createdCalls: Array<{ channel: string, appId: string }> = []
    const result = await runMigrateAppflow(
      { dir: alphaDir, export: exportPath, appId: 'bbbb2222', apply: true, createChannels: true, apikey: 'fake-key' },
      {
        ...offlineDeps,
        listChannels: async () => [],
        addChannel: async (channelId, appId) => {
          createdCalls.push({ channel: channelId, appId })
          return { name: channelId, outcome: 'created' }
        },
      },
    )

    expect(result.plan.matchedExportAppId).toBe('bbbb2222')
    expect(result.plan.capgoAppId).toBe('com.acme.beta')
    expect(result.plan.warnings.some(w => w.includes('com.acme.beta') && w.includes('com.acme.alpha'))).toBe(true)
    expect(createdCalls).toEqual([{ channel: 'beta-prod', appId: 'com.acme.beta' }])
  })

  it('leaves non-Appflow projects unchanged on --apply while allowing valid exports to supply migration evidence', async () => {
    const dir = await makeTempDir()
    const plainConfig = JSON.stringify({
      appId: 'com.example.plain',
      webDir: 'dist',
    }, null, 2)
    await writeFile(join(dir, 'capacitor.config.json'), plainConfig)

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.plan.hasAppflowSignals).toBe(false)
    expect(result.plan.configPatch.canAutoApply).toBe(false)
    expect(result.configWritten).toBe(false)
    expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(plainConfig)

    // Providing a valid Appflow export supplies migration evidence and permits auto-apply
    const exportPath = join(dir, 'export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [{ id: 'a1b2c3d4', bundle_id: 'com.example.plain', channels: [{ name: 'production' }] }],
    }))
    const withExport = await runMigrateAppflow({ dir, export: exportPath, apply: true }, offlineDeps)
    expect(withExport.plan.hasAppflowSignals).toBe(true)
    expect(withExport.plan.configPatch.canAutoApply).toBe(true)
    expect(withExport.configWritten).toBe(true)
  })

  it('warns and withholds bundle upload command when a discovered default channel contains a comma', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.comma',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'qa,west', autoUpdateMethod: 'background' },
      },
    }, null, 2))

    const result = await runMigrateAppflow({ dir })
    expect(result.plan.defaultChannel).toBe('qa,west')
    expect(result.plan.ciCommands.bundleUpload).toBeUndefined()
    expect(result.plan.warnings.some(w => w.includes('qa,west') && w.includes('comma'))).toBe(true)
    const cicdStep = result.plan.checklist.find(step => step.id === 'update-cicd')
    expect(cicdStep?.command).toBeUndefined()
  })

  it('handles U+2028/U+2029 line comment terminators, identifier `of` division, and conditional CommonJS exports in ts-scanner', async () => {
    // 1. Line comment terminated by U+2028 / U+2029
    const lsExtract = extractStaticCapacitorConfig(
      `// leading comment\u2028export default { appId: 'com.example.ls', plugins: { LiveUpdates: { channel: 'prod-ls' } } };`,
    )
    expect(lsExtract.appId).toBe('com.example.ls')
    expect(lsExtract.liveUpdates?.channel).toBe('prod-ls')

    const psExtract = extractStaticCapacitorConfig(
      `// leading comment\u2029export default { appId: 'com.example.ps', plugins: { LiveUpdates: { channel: 'prod-ps' } } };`,
    )
    expect(psExtract.appId).toBe('com.example.ps')
    expect(psExtract.liveUpdates?.channel).toBe('prod-ps')

    // 2. Identifier `of` followed by division must NOT start a regex literal
    const ofDivision = extractStaticCapacitorConfig(`
const of = 8;
const n = of / 2;
export default {
  appId: 'com.example.ofdiv',
  n: 4 / 2,
  plugins: {
    LiveUpdates: { channel: 'prod' },
  },
};
`)
    expect(ofDivision.appId).toBe('com.example.ofdiv')
    expect(ofDivision.liveUpdates?.channel).toBe('prod')

    // Inside `for (... of /regex/)`, `/` after `of` still starts a regex literal
    const forOfRegex = extractStaticCapacitorConfig(`
for (const x of /export default { appId: 'fake' }/) {}
export default { appId: 'com.example.forof' };
`)
    expect(forOfRegex.appId).toBe('com.example.forof')

    // Traditional `for` initializer and condition using identifier `of` with division must NOT start a regex literal
    const forInitOfDiv = extractStaticCapacitorConfig(
      `const of = 8; for (let i = of / 2; i < 4; i++) {} export default { appId: 'com.example.app', n: 4 / 2 };`,
    )
    expect(forInitOfDiv.appId).toBe('com.example.app')

    const forCondOfDiv = extractStaticCapacitorConfig(
      `const of = 8; for (let i = 0; i < of / 2; i++) {} export default { appId: 'com.example.app', n: 4 / 2 };`,
    )
    expect(forCondOfDiv.appId).toBe('com.example.app')

    // `for...of` with regex literal on RHS (including destructuring default `=` and variable named `of`)
    const forOfExecRegex = extractStaticCapacitorConfig(
      `for (const x of /export default { appId: 'fake' }/.exec(s) ?? []) {} export default { appId: 'com.example.app' };`,
    )
    expect(forOfExecRegex.appId).toBe('com.example.app')

    const forOfDestructDefaultRegex = extractStaticCapacitorConfig(
      `for (const { a = 1 } of /export default { appId: 'fake' }/.exec(s) ?? []) {} export default { appId: 'com.example.app' };`,
    )
    expect(forOfDestructDefaultRegex.appId).toBe('com.example.app')

    const forOfArrayDestructDefaultRegex = extractStaticCapacitorConfig(
      `for (const [a = 1] of /export default { appId: 'fake' }/.exec(s) ?? []) {} export default { appId: 'com.example.app' };`,
    )
    expect(forOfArrayDestructDefaultRegex.appId).toBe('com.example.app')

    const forOfIdentOfRegex = extractStaticCapacitorConfig(
      `for (of of /export default { appId: 'fake' }/.exec(s) ?? []) {} export default { appId: 'com.example.app' };`,
    )
    expect(forOfIdentOfRegex.appId).toBe('com.example.app')

    const forOfRhsOfDiv = extractStaticCapacitorConfig(
      `const of = 8; for (const x of of / 2) {} export default { appId: 'com.example.app', n: 4 / 2 };`,
    )
    expect(forOfRhsOfDiv.appId).toBe('com.example.app')

    // 3. Conditional CommonJS exports must NOT be auto-patched
    const conditionalCases = [
      `if (false) module.exports = {\n  appId: 'com.example.cond1',\n  plugins: {\n    LiveUpdates: { channel: 'prod' },\n  },\n};\n`,
      `if (false)\n  module.exports = {\n  appId: 'com.example.cond2',\n  plugins: {\n    LiveUpdates: { channel: 'prod' },\n  },\n};\n`,
      `if (true) {} else module.exports = {\n  appId: 'com.example.cond3',\n  plugins: {\n    LiveUpdates: { channel: 'prod' },\n  },\n};\n`,
      `while (false) module.exports = {\n  appId: 'com.example.cond4',\n  plugins: {\n    LiveUpdates: { channel: 'prod' },\n  },\n};\n`,
      `if (false) exports.default = {\n  appId: 'com.example.cond5',\n  plugins: {\n    LiveUpdates: { channel: 'prod' },\n  },\n};\n`,
    ]
    for (const src of conditionalCases) {
      expect(extractStaticCapacitorConfig(src).appId).toBeUndefined()
      const condDir = await makeTempDir()
      await writeFile(join(condDir, 'package.json'), JSON.stringify({
        dependencies: { '@capacitor/live-updates': '^0.4.0' },
      }))
      await writeFile(join(condDir, 'capacitor.config.js'), src)
      const res = await runMigrateAppflow({ dir: condDir, apply: true }, offlineDeps)
      expect(res.plan.configPatch.canAutoApply).toBe(false)
      expect(res.configWritten).toBe(false)
    }

    // Ordinary unconditional top-level CommonJS export (even after ASI string literal) stays eligible
    const normalCjsDir = await makeTempDir()
    await writeFile(join(normalCjsDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(normalCjsDir, 'capacitor.config.js'), `'use strict'
const label = 'My App'
module.exports = {
  appId: 'com.example.normalcjs',
  appName: label,
  plugins: {
    LiveUpdates: { channel: 'production' },
  },
}
`)
    const normalCjsRes = await runMigrateAppflow({ dir: normalCjsDir, apply: true }, offlineDeps)
    expect(normalCjsRes.plan.configPatch.canAutoApply).toBe(true)
    expect(normalCjsRes.configWritten).toBe(true)
  })

  it('passes create_only: true from built CLI `channel add --create-only` and exits 0 preserving existing channels on 409 channel_exists', async () => {
    const channelPosts: Array<Record<string, unknown>> = []
    const existingChannels: Record<string, { name: string, public: boolean, version: string | null, allow_device_self_set: boolean }> = {
      Production: {
        name: 'Production',
        public: false,
        version: '2.1.0',
        allow_device_self_set: true,
      },
    }

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith('/private/config'))
          return Response.json({})
        if (url.pathname.endsWith('/private/cli/preflight'))
          return Response.json({ user_id: 'u1', org_id: 'org_123', app_id: 'com.example.app', trial_days_left: null, warnings: [] })
        if (url.pathname.endsWith('/private/cli/channels')) {
          const name = url.searchParams.get('name')
          const row = name ? existingChannels[name] : undefined
          return Response.json(row ? [row] : [])
        }
        if (url.pathname.endsWith('/channel') && req.method === 'POST') {
          const body = await req.json() as Record<string, unknown>
          channelPosts.push(body)
          const channelName = String(body.channel ?? '')
          if (body.create_only === true && existingChannels[channelName]) {
            return Response.json(
              {
                error: 'channel_exists',
                message: 'Channel already exists',
                moreInfo: { app_id: body.app_id, channel: channelName, exists: true },
              },
              { status: 409 },
            )
          }
          existingChannels[channelName] = {
            name: channelName,
            public: Boolean(body.public),
            version: typeof body.version === 'string' ? body.version : null,
            allow_device_self_set: Boolean(body.allow_device_self_set),
          }
          return Response.json({ status: 'ok' })
        }
        return Response.json({ status: 'ok' })
      },
    })

    try {
      const cliDir = join(import.meta.dirname, '..')
      const baseEnv = { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' }

      // 1. Existing channel with --default --create-only sends create_only: true, exits 0, and preserves bundle/settings
      const existingProc = Bun.spawn(
        [
          process.execPath,
          'dist/index.js',
          'channel',
          'add',
          'Production',
          'com.example.app',
          '--default',
          '--create-only',
          '--apikey',
          'capg_test_key',
          '--api-host',
          server.url.origin,
        ],
        { cwd: cliDir, stdout: 'pipe', stderr: 'pipe', env: baseEnv },
      )
      const [existingExit, existingStdout, existingStderr] = await Promise.all([
        existingProc.exited,
        new Response(existingProc.stdout).text(),
        new Response(existingProc.stderr).text(),
      ])
      expect(existingExit, existingStderr).toBe(0)
      expect(existingStdout).toContain('Channel "Production" already exists; preserved existing configuration')
      expect(channelPosts).toHaveLength(1)
      expect(channelPosts[0]).toMatchObject({
        channel: 'Production',
        app_id: 'com.example.app',
        public: true,
        create_only: true,
      })
      expect(existingChannels.Production).toEqual({
        name: 'Production',
        public: false,
        version: '2.1.0',
        allow_device_self_set: true,
      })

      // 2. Non-existent channel with --create-only creates it with create_only: true
      const newProc = Bun.spawn(
        [
          process.execPath,
          'dist/index.js',
          'channel',
          'add',
          'Staging',
          'com.example.app',
          '--create-only',
          '--apikey',
          'capg_test_key',
          '--api-host',
          server.url.origin,
        ],
        { cwd: cliDir, stdout: 'pipe', stderr: 'pipe', env: baseEnv },
      )
      const [newExit, newStdout, newStderr] = await Promise.all([
        newProc.exited,
        new Response(newProc.stdout).text(),
        new Response(newProc.stderr).text(),
      ])
      expect(newExit, newStderr).toBe(0)
      expect(newStdout).toContain('Channel created')
      expect(channelPosts).toHaveLength(2)
      expect(channelPosts[1]).toMatchObject({
        channel: 'Staging',
        app_id: 'com.example.app',
        public: false,
        create_only: true,
      })
    }
    finally {
      server.stop(true)
    }
  })

  it('scopes --apply API host, remote-config check, and project-local .capgo credentials to --dir', async () => {
    const requests: Array<{ path: string, method: string, capgkey: string | null }> = []
    const existingByPrefix: Record<string, Array<{ id: number, name: string, public: boolean }>> = {
      '/target': [],
      '/decoy': [],
    }

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        const capgkey = req.headers.get('capgkey')
        requests.push({ path: url.pathname, method: req.method, capgkey })

        const prefix = url.pathname.startsWith('/target/') ? '/target' : url.pathname.startsWith('/decoy/') ? '/decoy' : ''
        const subPath = prefix ? url.pathname.slice(prefix.length) : url.pathname

        if (subPath === '/private/config')
          return Response.json({})
        if (subPath === '/private/cli/preflight')
          return Response.json({ user_id: 'u1', org_id: 'org_target', app_id: 'com.example.target', trial_days_left: null, warnings: [] })
        if (subPath === '/private/cli/channels') {
          const name = url.searchParams.get('name')
          const rows = existingByPrefix[prefix] ?? []
          return Response.json(name ? rows.filter(r => r.name === name) : rows)
        }
        if (subPath === '/channel' && req.method === 'GET')
          return Response.json(existingByPrefix[prefix] ?? [])
        if (subPath === '/channel' && req.method === 'POST') {
          const body = await req.json() as Record<string, unknown>
          const rows = existingByPrefix[prefix] ?? []
          rows.push({ id: rows.length + 1, name: String(body.channel ?? ''), public: Boolean(body.public) })
          return Response.json({ status: 'ok' })
        }
        return Response.json({ status: 'ok' })
      },
    })

    try {
      const root = await makeTempDir('capgo-migrate-dir-scope-')
      const homeDir = join(root, 'home')
      const emptyCwd = join(root, 'empty-cwd')
      const decoyCwd = join(root, 'decoy-cwd')
      const targetDir = join(root, 'target-app')
      await Promise.all([
        mkdir(homeDir, { recursive: true }),
        mkdir(emptyCwd, { recursive: true }),
        mkdir(decoyCwd, { recursive: true }),
        mkdir(targetDir, { recursive: true }),
      ])

      await writeFile(join(decoyCwd, '.capgo'), 'capg_decoy_key\n')
      await writeFile(join(decoyCwd, 'capacitor.config.json'), JSON.stringify({
        appId: 'com.example.decoy',
        webDir: 'dist',
        plugins: {
          CapacitorUpdater: {
            localApi: `${server.url.origin}/decoy`,
          },
        },
      }, null, 2))

      await writeFile(join(targetDir, '.capgo'), 'capg_target_local_key\n')
      await writeFile(join(targetDir, 'package.json'), JSON.stringify({
        dependencies: { '@capacitor/live-updates': '^0.4.0' },
      }))
      await writeFile(join(targetDir, 'capacitor.config.json'), JSON.stringify({
        appId: 'com.example.target',
        webDir: 'dist',
        plugins: {
          LiveUpdates: {
            appId: '1122aabb',
            channel: 'Production',
            autoUpdateMethod: 'background',
          },
          CapacitorUpdater: {
            localApi: `${server.url.origin}/target`,
          },
        },
      }, null, 2))

      const cliEntry = join(import.meta.dirname, '..', 'dist', 'index.js')
      const cleanEnv: Record<string, string | undefined> = {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        CAPGO_DISABLE_TELEMETRY: '1',
      }
      delete cleanEnv.CAPGO_TOKEN
      delete cleanEnv.CAPGO_API_HOST
      delete cleanEnv.CAPGO_FILES_HOST

      // 1. From an unrelated empty directory with no .capgo, --dir resolves target/.capgo and target's localApi
      const emptyCwdProc = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--dir', targetDir, '--apply', '--create-channels', '--json'],
        { cwd: emptyCwd, stdout: 'pipe', stderr: 'pipe', env: cleanEnv },
      )
      const [emptyExit, emptyStdout, emptyStderr] = await Promise.all([
        emptyCwdProc.exited,
        new Response(emptyCwdProc.stdout).text(),
        new Response(emptyCwdProc.stderr).text(),
      ])
      expect(emptyExit, emptyStderr).toBe(0)
      const parsed = JSON.parse(emptyStdout)
      expect(parsed.mode).toBe('apply')
      expect(parsed.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'created' }),
      ])
      expect(requests.some(r => r.path === '/target/private/config')).toBe(true)
      expect(requests.some(r => r.path === '/target/channel' && r.method === 'GET' && r.capgkey === 'capg_target_local_key')).toBe(true)
      expect(requests.some(r => r.path === '/target/channel' && r.method === 'POST' && r.capgkey === 'capg_target_local_key')).toBe(true)
      expect(requests.some(r => r.path.startsWith('/decoy/'))).toBe(false)

      // 2. From a decoy project with its own .capgo and localApi, --dir still isolates all API/key lookups to targetDir
      requests.length = 0
      const decoyCwdProc = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--dir', targetDir, '--apply', '--create-channels', '--json'],
        { cwd: decoyCwd, stdout: 'pipe', stderr: 'pipe', env: cleanEnv },
      )
      const [decoyExit, decoyStdout, decoyStderr] = await Promise.all([
        decoyCwdProc.exited,
        new Response(decoyCwdProc.stdout).text(),
        new Response(decoyCwdProc.stderr).text(),
      ])
      expect(decoyExit, decoyStderr).toBe(0)
      const decoyParsed = JSON.parse(decoyStdout)
      expect(decoyParsed.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'exists' }),
      ])
      expect(requests.some(r => r.path === '/target/private/config')).toBe(true)
      expect(requests.some(r => r.path === '/target/channel' && r.method === 'GET' && r.capgkey === 'capg_target_local_key')).toBe(true)
      expect(requests.some(r => r.path.startsWith('/decoy/'))).toBe(false)
      expect(requests.some(r => r.capgkey === 'capg_decoy_key')).toBe(false)

      // 3. Direct runMigrateAppflow restores process.cwd() on both success and failure
      const originalCwd = process.cwd()
      await runMigrateAppflow({ dir: targetDir, apply: true }, offlineDeps)
      expect(process.cwd()).toBe(originalCwd)
      await expect(runMigrateAppflow({ dir: targetDir, apply: true }, {
        checkRemoteConfig: async () => {
          throw new Error('simulated remote config error')
        },
      })).rejects.toThrow('simulated remote config error')
      expect(process.cwd()).toBe(originalCwd)
    }
    finally {
      server.stop(true)
    }
  })

  it('does not runtime-evaluate capacitor.config.js or leak stdout on `migrate appflow --json` when telemetry is enabled', async () => {
    const root = await makeTempDir('capgo-migrate-telemetry-static-')
    const homeDir = join(root, 'home')
    const projectDir = join(root, 'app')
    const markerPath = join(root, 'config-executed.marker')
    await Promise.all([
      mkdir(homeDir, { recursive: true }),
      mkdir(projectDir, { recursive: true }),
    ])

    // Logged-in saved key in isolated HOME so CLI preAction telemetry would trigger if not exempted.
    await writeFile(join(homeDir, '.capgo'), 'capg_fake_saved_telemetry_key\n')
    await writeFile(join(projectDir, 'package.json'), JSON.stringify({
      name: 'telemetry-static-app',
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(projectDir, 'capacitor.config.js'), `
const fs = require('node:fs');
console.log('LEAKED_STDOUT');
fs.writeFileSync(${JSON.stringify(markerPath)}, 'EXECUTED');
module.exports = {
  appId: 'com.example.telemetrydryrun',
  appName: 'TelemetryDryRun',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'feed1234',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const cliEntry = join(import.meta.dirname, '..', 'dist', 'index.js')
    const telemetryEnabledEnv: Record<string, string | undefined> = {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
    }
    delete telemetryEnabledEnv.CAPGO_DISABLE_TELEMETRY
    delete telemetryEnabledEnv.CAPGO_DISABLE_POSTHOG
    delete telemetryEnabledEnv.CAPGO_TELEMETRY
    delete telemetryEnabledEnv.DO_NOT_TRACK
    delete telemetryEnabledEnv.CAPGO_TOKEN

    const proc = Bun.spawn(
      [process.execPath, cliEntry, 'migrate', 'appflow', '--json'],
      { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: telemetryEnabledEnv },
    )
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])

    expect(exitCode, stderr).toBe(0)
    expect(stdout).not.toContain('LEAKED_STDOUT')
    expect(existsSync(markerPath)).toBe(false)
    const parsed = JSON.parse(stdout)
    expect(parsed.mode).toBe('dry-run')
    expect(parsed.plan.capgoAppId).toBe('com.example.telemetrydryrun')
    expect(parsed.plan.channels).toEqual(['Production'])
  }, 15_000)

  it('does not runtime-evaluate capacitor.config.js or leak stdout on `migrate appflow --apply --json` while still enforcing minCliVersion', async () => {
    let minCliVersion: string | undefined
    const requests: Array<{ path: string, method: string }> = []
    const existingChannels: Array<{ id: number, name: string, public: boolean }> = []

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        requests.push({ path: url.pathname, method: req.method })

        if (url.pathname === '/private/config') {
          return Response.json(minCliVersion
            ? { minCliVersion, minCliVersionReason: 'Static host minCliVersion gate' }
            : {})
        }
        if (url.pathname === '/private/cli/preflight')
          return Response.json({ user_id: 'u1', org_id: 'org_static', app_id: 'com.example.applystatic', trial_days_left: null, warnings: [] })
        if (url.pathname === '/private/cli/channels') {
          const name = url.searchParams.get('name')
          return Response.json(name ? existingChannels.filter(ch => ch.name === name) : existingChannels)
        }
        if (url.pathname === '/channel' && req.method === 'GET')
          return Response.json(existingChannels)
        if (url.pathname === '/channel' && req.method === 'POST') {
          const body = await req.json() as Record<string, unknown>
          existingChannels.push({
            id: existingChannels.length + 1,
            name: String(body.channel ?? ''),
            public: Boolean(body.public),
          })
          return Response.json({ status: 'ok' })
        }
        return Response.json({ status: 'ok' })
      },
    })

    try {
      const root = await makeTempDir('capgo-migrate-apply-static-')
      const homeDir = join(root, 'home')
      const projectDir = join(root, 'app')
      const markerPath = join(root, 'apply-config-executed.marker')
      await Promise.all([
        mkdir(homeDir, { recursive: true }),
        mkdir(projectDir, { recursive: true }),
      ])

      await writeFile(join(homeDir, '.capgo'), 'capg_fake_apply_static_key\n')
      await writeFile(join(projectDir, 'package.json'), JSON.stringify({
        name: 'apply-static-app',
        dependencies: { '@capacitor/live-updates': '^0.4.0' },
      }))
      await writeFile(join(projectDir, 'capacitor.config.js'), `
const fs = require('node:fs');
console.log('LEAKED_APPLY_STDOUT');
fs.writeFileSync(${JSON.stringify(markerPath)}, 'EXECUTED');
module.exports = {
  appId: 'com.example.applystatic',
  appName: 'ApplyStatic',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'cafe1234',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
    CapacitorUpdater: {
      localApi: ${JSON.stringify(server.url.origin)},
    },
  },
};
`)

      const cliEntry = join(import.meta.dirname, '..', 'dist', 'index.js')
      const telemetryEnabledEnv: Record<string, string | undefined> = {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
      }
      delete telemetryEnabledEnv.CAPGO_DISABLE_TELEMETRY
      delete telemetryEnabledEnv.CAPGO_DISABLE_POSTHOG
      delete telemetryEnabledEnv.CAPGO_TELEMETRY
      delete telemetryEnabledEnv.DO_NOT_TRACK
      delete telemetryEnabledEnv.CAPGO_TOKEN
      delete telemetryEnabledEnv.CAPGO_API_HOST
      delete telemetryEnabledEnv.CAPGO_FILES_HOST

      // 1. --apply --json must resolve localApi statically without executing capacitor.config.js
      const applyProc = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: telemetryEnabledEnv },
      )
      const [applyExit, applyStdout, applyStderr] = await Promise.all([
        applyProc.exited,
        new Response(applyProc.stdout).text(),
        new Response(applyProc.stderr).text(),
      ])
      expect(applyExit, applyStderr).toBe(0)
      expect(applyStdout).not.toContain('LEAKED_APPLY_STDOUT')
      expect(existsSync(markerPath)).toBe(false)
      const applyParsed = JSON.parse(applyStdout)
      expect(applyParsed.mode).toBe('apply')
      expect(applyParsed.plan.capgoAppId).toBe('com.example.applystatic')
      expect(requests.some(r => r.path === '/private/config')).toBe(true)

      // 2a. --apply --create-channels --json must refuse sending ~/.capgo to an unconfirmed localApi host
      requests.length = 0
      const refusedProc = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: telemetryEnabledEnv },
      )
      const [refusedExit, refusedStdout] = await Promise.all([
        refusedProc.exited,
        new Response(refusedProc.stdout).text(),
      ])
      expect(refusedExit).toBe(1)
      expect(refusedStdout).not.toContain('LEAKED_APPLY_STDOUT')
      expect(existsSync(markerPath)).toBe(false)
      const refusedParsed = JSON.parse(refusedStdout)
      expect(refusedParsed.channelResults).toEqual([
        expect.objectContaining({
          channel: 'Production',
          status: 'failed',
          reason: expect.stringContaining('refused to send ambient saved credentials'),
        }),
      ])
      expect(requests.some(r => r.path === '/channel')).toBe(false)

      // 2b. With explicit --apikey, --apply --create-channels --json creates channels while keeping capacitor.config.js unexecuted
      requests.length = 0
      const createProc = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--apikey', 'capg_explicit_apply_static_key', '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: telemetryEnabledEnv },
      )
      const [createExit, createStdout, createStderr] = await Promise.all([
        createProc.exited,
        new Response(createProc.stdout).text(),
        new Response(createProc.stderr).text(),
      ])
      expect(createExit, createStderr).toBe(0)
      expect(createStdout).not.toContain('LEAKED_APPLY_STDOUT')
      expect(existsSync(markerPath)).toBe(false)
      const createParsed = JSON.parse(createStdout)
      expect(createParsed.mode).toBe('apply')
      expect(createParsed.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'created' }),
      ])
      expect(requests.some(r => r.path === '/channel' && r.method === 'POST')).toBe(true)

      // 3. minCliVersion enforcement still blocks --apply against the statically resolved localApi host
      minCliVersion = '999.0.0'
      requests.length = 0
      const blockedJsonProc = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: telemetryEnabledEnv },
      )
      const [blockedJsonExit, blockedJsonStdout, blockedJsonStderr] = await Promise.all([
        blockedJsonProc.exited,
        new Response(blockedJsonProc.stdout).text(),
        new Response(blockedJsonProc.stderr).text(),
      ])
      expect(blockedJsonExit).toBe(1)
      expect(blockedJsonStdout).not.toContain('LEAKED_APPLY_STDOUT')
      expect(blockedJsonStderr).not.toContain('LEAKED_APPLY_STDOUT')
      expect(existsSync(markerPath)).toBe(false)
      expect(requests.some(r => r.path === '/private/config')).toBe(true)
      expect(requests.some(r => r.path === '/channel')).toBe(false)

      requests.length = 0
      const blockedHumanProc = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: telemetryEnabledEnv },
      )
      const [blockedHumanExit, blockedHumanStdout, blockedHumanStderr] = await Promise.all([
        blockedHumanProc.exited,
        new Response(blockedHumanProc.stdout).text(),
        new Response(blockedHumanProc.stderr).text(),
      ])
      expect(blockedHumanExit).toBe(1)
      expect(blockedHumanStdout).not.toContain('LEAKED_APPLY_STDOUT')
      expect(`${blockedHumanStdout}\n${blockedHumanStderr}`).toContain('999.0.0')
      expect(existsSync(markerPath)).toBe(false)
      expect(requests.some(r => r.path === '/private/config')).toBe(true)
    }
    finally {
      server.stop(true)
    }
  }, 15_000)

  it('validates migration options through shared migrateAppflowOptionsSchema and derives mcpMigrateAppflowInputSchema from it', async () => {
    const parsedCli = migrateAppflowOptionsSchema.parse({
      dir: '  ./apps/mobile  ',
      export: '  ./export.zip  ',
      appId: '  com.example.shared  ',
      apply: true,
      createChannels: true,
      apikey: 'capg_test',
      apiHost: 'https://api.capgo.app',
      json: true,
    })
    expect(parsedCli).toEqual({
      dir: './apps/mobile',
      export: './export.zip',
      appId: 'com.example.shared',
      apply: true,
      createChannels: true,
      apikey: 'capg_test',
      apiHost: 'https://api.capgo.app',
      json: true,
    })

    expect(migrateAppflowOptionsSchema.safeParse({ dir: '   ' }).success).toBe(false)
    expect(migrateAppflowOptionsSchema.safeParse({ export: '   ' }).success).toBe(false)
    expect(migrateAppflowOptionsSchema.safeParse({ appId: '   ' }).success).toBe(false)
    await expect(runMigrateAppflow({ appId: '   ' })).rejects.toThrow()

    const parsedMcp = mcpMigrateAppflowInputSchema.parse({
      exportPath: '  ./export.zip  ',
      appId: '  com.example.shared  ',
      apply: true,
      createChannels: false,
      apikey: 'should-be-stripped',
      apiHost: 'https://evil.example',
    })
    expect(parsedMcp).toEqual({
      exportPath: './export.zip',
      appId: 'com.example.shared',
      apply: true,
      createChannels: false,
    })
    expect(mcpMigrateAppflowInputSchema.safeParse({ exportPath: '   ' }).success).toBe(false)
    expect(mcpMigrateAppflowInputSchema.safeParse({ appId: '   ' }).success).toBe(false)
    expect('apikey' in mcpMigrateAppflowInputSchema.shape).toBe(false)
    expect('apiHost' in mcpMigrateAppflowInputSchema.shape).toBe(false)
    expect('dir' in mcpMigrateAppflowInputSchema.shape).toBe(false)
    expect('dryRun' in mcpMigrateAppflowInputSchema.shape).toBe(false)
    expect('json' in mcpMigrateAppflowInputSchema.shape).toBe(false)
  })

  it('distinguishes unresolved dynamic API hosts from absent hosts and blocks --apply network operations without an explicit host override', async () => {
    // 1. Static extraction distinguishes unresolved vs resolved/absent API hosts
    const unresolvedCases = [
      `const backend = 'https://self.example.test';\nexport default { appId: 'com.example.app', plugins: { CapacitorUpdater: { localApi: backend } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { localApi: process.env.CAPGO_API } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { localApi: \`https://\${host}\` } } };`,
      `const localApi = 'https://self.example.test';\nexport default { appId: 'com.example.app', plugins: { CapacitorUpdater: { localApi } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { localSupa: oldBackend } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { ...baseUpdater } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { localApi: 'https://a.test', ...override } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { ['local' + 'Api']: 'https://self.example.test' } } };`,
      `export default { appId: 'com.example.app', plugins: { ...sharedPlugins } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: updaterConfig } };`,
      `export default { appId: 'com.example.app', plugins: getPlugins() };`,
      `export default { ...baseConfig, appId: 'com.example.app' };`,
      `export default buildConfig();`,
      `const cfg = { appId: 'com.example.app' };\ncfg.plugins = {};\nexport default cfg;`,
    ]
    for (const source of unresolvedCases) {
      const extracted = extractStaticCapacitorConfig(source)
      expect(extracted.hasUnresolvedApiHost, source).toBe(true)
      expect(extracted.unresolvedApiHostReason, source).toBeTruthy()
    }

    const resolvedCases = [
      `export default { appId: 'com.example.app', plugins: { LiveUpdates: { appId: 'abc', channel: 'Production' } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { autoUpdate: true } } };`,
      `export default { appId: 'com.example.app', plugins: { CapacitorUpdater: { localApi: 'https://self.example.test' } } };`,
      `export default { ...base, plugins: { ...basePlugins, CapacitorUpdater: { ...baseUpdater, localApi: 'https://self.example.test' } } };`,
    ]
    for (const source of resolvedCases) {
      const extracted = extractStaticCapacitorConfig(source)
      expect(extracted.hasUnresolvedApiHost, source).toBe(false)
    }

    // 2. Project with variable localApi: dry-run succeeds statically, --apply refuses network calls without override
    const root = await makeTempDir('capgo-migrate-unresolved-host-')
    const homeDir = join(root, 'home')
    const projectDir = join(root, 'app')
    await mkdir(homeDir, { recursive: true })
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(homeDir, '.capgo'), 'capg_self_hosted_secret_key\n')
    await writeFile(join(projectDir, 'package.json'), JSON.stringify({
      name: 'self-hosted-dynamic-host',
      dependencies: {
        '@capacitor/core': '^7.1.0',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    const tsConfig = [
      `const backend = 'https://self.example.test';`,
      `export default {`,
      `  appId: 'com.example.app',`,
      `  webDir: 'dist',`,
      `  plugins: {`,
      `    LiveUpdates: {`,
      `      appId: 'abc12345',`,
      `      channel: 'Production',`,
      `      autoUpdateMethod: 'background',`,
      `    },`,
      `    CapacitorUpdater: {`,
      `      localApi: backend,`,
      `    },`,
      `  },`,
      `};`,
      '',
    ].join('\n')
    await writeFile(join(projectDir, 'capacitor.config.ts'), tsConfig)

    const savedApiHostEnv = process.env.CAPGO_API_HOST
    delete process.env.CAPGO_API_HOST
    try {
      // Dry-run succeeds statically and flags unresolved API host
      const dryRunResult = await runMigrateAppflow({ dir: projectDir })
      expect(dryRunResult.mode).toBe('dry-run')
      expect(dryRunResult.plan.detected.hasUnresolvedApiHost).toBe(true)
      expect(dryRunResult.plan.detected.unresolvedApiHostReason).toContain('localApi')
      expect(dryRunResult.plan.warnings.some(w => w.includes('--api-host') && w.includes('CAPGO_API_HOST'))).toBe(true)
      expect(hasMigrateAppflowApplyFailure(dryRunResult)).toBe(false)

      // --apply --create-channels WITHOUT --api-host or CAPGO_API_HOST makes ZERO network calls
      let remoteConfigCalls = 0
      let listChannelsCalls = 0
      let addChannelCalls = 0
      let findSavedKeyCalls = 0
      const blockedResult = await runMigrateAppflow(
        { dir: projectDir, apply: true, createChannels: true },
        {
          checkRemoteConfig: async () => {
            remoteConfigCalls += 1
          },
          listChannels: async () => {
            listChannelsCalls += 1
            return []
          },
          addChannel: async () => {
            addChannelCalls += 1
            return { outcome: 'created' } as never
          },
          findSavedKey: () => {
            findSavedKeyCalls += 1
            return 'capg_self_hosted_secret_key'
          },
        },
      )
      expect(remoteConfigCalls).toBe(0)
      expect(listChannelsCalls).toBe(0)
      expect(addChannelCalls).toBe(0)
      expect(findSavedKeyCalls).toBe(0)
      expect(blockedResult.configWritten).toBe(false)
      expect(blockedResult.applyError).toContain('--api-host')
      expect(blockedResult.applyError).toContain('CAPGO_API_HOST')
      expect(hasMigrateAppflowApplyFailure(blockedResult)).toBe(true)
      expect(blockedResult.channelResults).toEqual([
        expect.objectContaining({
          channel: 'Production',
          status: 'failed',
        }),
      ])

      // Dynamic export `export default buildConfig()` also refuses network calls on --apply
      const dynamicExportDir = join(root, 'dynamic-export-app')
      await mkdir(dynamicExportDir, { recursive: true })
      await writeFile(join(dynamicExportDir, 'package.json'), JSON.stringify({
        name: 'dynamic-export-app',
        dependencies: { '@capacitor/live-updates': '^0.4.0' },
      }, null, 2))
      await writeFile(join(dynamicExportDir, 'capacitor.config.ts'), 'export default buildConfig();\n')

      let dynRemoteCalls = 0
      let dynListCalls = 0
      let dynAddCalls = 0
      const dynBlocked = await runMigrateAppflow(
        { dir: dynamicExportDir, apply: true, createChannels: true, appId: 'com.example.dyn' },
        {
          checkRemoteConfig: async () => {
            dynRemoteCalls += 1
          },
          listChannels: async () => {
            dynListCalls += 1
            return []
          },
          addChannel: async () => {
            dynAddCalls += 1
            return { outcome: 'created' } as never
          },
        },
      )
      expect(dynRemoteCalls).toBe(0)
      expect(dynListCalls).toBe(0)
      expect(dynAddCalls).toBe(0)
      expect(dynBlocked.configWritten).toBe(false)
      expect(dynBlocked.plan.detected.hasUnresolvedApiHost).toBe(true)
      expect(dynBlocked.applyError).toContain('--api-host')
      expect(hasMigrateAppflowApplyFailure(dynBlocked)).toBe(true)
    }
    finally {
      if (savedApiHostEnv !== undefined)
        process.env.CAPGO_API_HOST = savedApiHostEnv
      else
        delete process.env.CAPGO_API_HOST
    }

    // 3. Built CLI E2E: blocked without host override, succeeds with --api-host or CAPGO_API_HOST
    const requests: Array<{ method: string, path: string, capgkey?: string }> = []
    const existingChannels: Array<{ id: number, name: string }> = []
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url)
        requests.push({
          method: req.method,
          path: url.pathname,
          capgkey: req.headers.get('authorization') ?? undefined,
        })
        if (url.pathname === '/private/config')
          return Response.json({})
        if (url.pathname === '/private/cli/preflight')
          return Response.json({ user_id: 'u1', org_id: 'org_dyn', app_id: 'com.example.app', trial_days_left: null, warnings: [] })
        if (url.pathname === '/private/cli/channels') {
          const name = url.searchParams.get('name')
          return Response.json(name ? existingChannels.filter(ch => ch.name === name) : existingChannels)
        }
        if (url.pathname === '/channel' && req.method === 'GET')
          return Response.json(existingChannels)
        if (url.pathname === '/channel' && req.method === 'POST') {
          const body = await req.json() as { channel?: string }
          if (body.channel && !existingChannels.some(c => c.name === body.channel))
            existingChannels.push({ id: existingChannels.length + 1, name: body.channel })
          return Response.json({ status: 'ok' })
        }
        return Response.json({ status: 'ok' })
      },
    })

    const cliEntry = join(import.meta.dir, '..', 'dist', 'index.js')
    const baseEnv: Record<string, string> = {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      CAPGO_TOKEN: '',
      CAPGO_API_HOST: '',
      CAPGO_FILES_HOST: '',
      CAPGO_DISABLE_TELEMETRY: '1',
      CAPGO_DISABLE_POSTHOG: '1',
    }

    try {
      // Without --api-host or CAPGO_API_HOST -> nonzero exit, clean JSON report, zero requests
      const blockedCli = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: baseEnv },
      )
      const [blockedExit, blockedStdout] = await Promise.all([
        blockedCli.exited,
        new Response(blockedCli.stdout).text(),
      ])
      expect(blockedExit).toBe(1)
      const blockedJson = JSON.parse(blockedStdout)
      expect(blockedJson.plan.detected.hasUnresolvedApiHost).toBe(true)
      expect(blockedJson.applyError).toContain('--api-host')
      expect(blockedJson.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'failed' }),
      ])
      expect(requests).toEqual([])

      // With explicit --api-host <mockServer> -> succeeds against explicit host
      const explicitFlagCli = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--api-host', server.url.origin, '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: baseEnv },
      )
      const [flagExit, flagStdout, flagStderr] = await Promise.all([
        explicitFlagCli.exited,
        new Response(explicitFlagCli.stdout).text(),
        new Response(explicitFlagCli.stderr).text(),
      ])
      expect(flagExit, `${flagStderr}\n${flagStdout}`).toBe(0)
      const flagJson = JSON.parse(flagStdout)
      expect(flagJson.applyError).toBeUndefined()
      expect(flagJson.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'created' }),
      ])
      expect(requests.some(r => r.path === '/private/config')).toBe(true)
      expect(requests.some(r => r.path === '/channel' && r.method === 'POST')).toBe(true)

      // With CAPGO_API_HOST env override -> succeeds against explicit host (idempotent on existing channel)
      requests.length = 0
      const envOverrideCli = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: { ...baseEnv, CAPGO_API_HOST: server.url.origin } },
      )
      const [envExit, envStdout, envStderr] = await Promise.all([
        envOverrideCli.exited,
        new Response(envOverrideCli.stdout).text(),
        new Response(envOverrideCli.stderr).text(),
      ])
      expect(envExit, envStderr).toBe(0)
      const envJson = JSON.parse(envStdout)
      expect(envJson.applyError).toBeUndefined()
      expect(envJson.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'exists' }),
      ])
      expect(requests.some(r => r.path === '/private/config')).toBe(true)
    }
    finally {
      server.stop(true)
    }
  })

  it('refuses --apply when /private/config returns 503 or stalls past the timeout, and releases withCwd queue', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/core': '^8.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    const originalConfig = JSON.stringify({
      appId: 'com.example.strictprobe',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'a1b2c3d4', channel: 'production', autoUpdateMethod: 'background' },
      },
    }, null, 2)
    await writeFile(join(dir, 'capacitor.config.json'), originalConfig)

    let mode: '503' | 'stall-headers' | 'stall-body' | 'ok' = '503'
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/private/config') {
          if (mode === '503')
            return new Response(JSON.stringify({ error: 'service_unavailable' }), { status: 503 })
          if (mode === 'stall-headers')
            return await new Promise<Response>(() => {})
          if (mode === 'stall-body') {
            return new Response(new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"minCliVersion":'))
              },
            }), { status: 200, headers: { 'content-type': 'application/json' } })
          }
          return Response.json({})
        }
        return Response.json({})
      },
    })

    try {
      // 1. HTTP 503 blocks --apply without writing config
      await expect(
        runMigrateAppflow({ dir, apply: true, apiHost: server.url.origin, json: true }),
      ).rejects.toThrow(/Could not verify minimum Capgo CLI version/)
      expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(originalConfig)

      // 2. Stalled headers abort within timeoutMs and release the withCwd queue
      mode = 'stall-headers'
      const startedHeaders = Date.now()
      const stalledHeadersPromise = runMigrateAppflow(
        { dir, apply: true, apiHost: server.url.origin, json: true },
        { remoteConfigTimeoutMs: 120 },
      )
      const queuedAfterHeaders = withCwd(dir, async () => 'queue-released-headers')
      await expect(stalledHeadersPromise).rejects.toThrow(/Timed out|Could not verify/)
      expect(await queuedAfterHeaders).toBe('queue-released-headers')
      expect(Date.now() - startedHeaders).toBeLessThan(3000)
      expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(originalConfig)

      // 3. Stalled response body after 200 headers also aborts within timeoutMs and releases the queue
      mode = 'stall-body'
      const startedBody = Date.now()
      const stalledBodyPromise = runMigrateAppflow(
        { dir, apply: true, apiHost: server.url.origin, json: true },
        { remoteConfigTimeoutMs: 120 },
      )
      const queuedAfterBody = withCwd(dir, async () => 'queue-released-body')
      await expect(stalledBodyPromise).rejects.toThrow(/Timed out|Could not verify/)
      expect(await queuedAfterBody).toBe('queue-released-body')
      expect(Date.now() - startedBody).toBeLessThan(3000)
      expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(originalConfig)

      // 4. HTTP 200 with no published floor succeeds
      mode = 'ok'
      const okResult = await runMigrateAppflow(
        { dir, apply: true, apiHost: server.url.origin, json: true },
        { remoteConfigTimeoutMs: 2000 },
      )
      expect(okResult.configWritten).toBe(true)
    }
    finally {
      server.stop(true)
    }
  })

  it('excludes arbitrary custom Cordova plugin variables from serialized migration reports', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'cordova-secret-var-app',
      dependencies: { 'cordova-plugin-ionic': '^5.5.0' },
      cordova: {
        plugins: {
          'cordova-plugin-ionic': {
            APP_ID: '11223344',
            CHANNEL_NAME: 'Production',
            UPDATE_METHOD: 'background',
            SECRET_TOKEN: 'raw-pkg-secret-token-value',
            CUSTOM_INTERNAL_KEY: 'raw-custom-internal-value',
          },
        },
      },
    }, null, 2))
    await writeFile(join(dir, 'config.xml'), `<?xml version="1.0" encoding="utf-8"?>
<widget id="com.example.cordovasecret" version="1.0.0">
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <variable name="MIN_BACKGROUND_DURATION" value="45" />
    <variable name="XML_SECRET_TOKEN" value="raw-xml-secret-token-value" />
  </plugin>
</widget>`)

    const result = await runMigrateAppflow({ dir, json: true })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('raw-pkg-secret-token-value')
    expect(serialized).not.toContain('raw-custom-internal-value')
    expect(serialized).not.toContain('raw-xml-secret-token-value')
    expect(serialized).not.toContain('SECRET_TOKEN')
    expect(serialized).not.toContain('CUSTOM_INTERNAL_KEY')
    expect(serialized).not.toContain('XML_SECRET_TOKEN')
    expect(result.plan.detected.cordovaPluginVariables).toEqual({
      APP_ID: '11223344',
      CHANNEL_NAME: 'Production',
      UPDATE_METHOD: 'background',
      MIN_BACKGROUND_DURATION: '45',
    })
  })

  it('decodes XML entities in Cordova config.xml attributes while keeping package.json overrides and ignoring comments', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'cordova-entities',
      dependencies: { 'cordova-plugin-ionic': '^5.5.0' },
      cordova: {
        plugins: {
          'cordova-plugin-ionic': {
            UPDATE_METHOD: 'none',
          },
        },
      },
    }, null, 2))
    await writeFile(join(dir, 'config.xml'), `<?xml version="1.0" encoding="utf-8"?>
<widget id="com.example.entities" version="1.0.0">
  <!--
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <variable name="CHANNEL_NAME" value="Commented &amp; Ignored" />
  </plugin>
  -->
  <plugin name="cordova-plugin-ionic" spec="5.5.0">
    <variable name="APP_ID" value="deadbeef" />
    <variable name="CHANNEL_NAME" value="QA &amp; West &#x26; &amp;lt;1&gt;" />
    <variable value="background" name="UPDATE_METHOD" />
  </plugin>
</widget>`)

    const detected = await detectAppflowProject(dir)
    expect(detected.appId).toBe('com.example.entities')
    expect(detected.appflowAppId).toBe('deadbeef')
    expect(detected.channel).toBe('QA & West & &lt;1>')
    // package.json still wins over config.xml
    expect(detected.updateMethod).toBe('none')

    const planResult = await runMigrateAppflow({ dir })
    expect(planResult.plan.defaultChannel).toBe('QA & West & &lt;1>')
    expect(planResult.plan.channels).toEqual(['QA & West & &lt;1>'])
  })

  it('recognizes standalone app exports saved as org-export.json by content while preserving org metadata hints', async () => {
    const dir = await makeTempDir()
    const standaloneOrgNamedPath = join(dir, 'org-export.json')
    await writeFile(standaloneOrgNamedPath, JSON.stringify({
      id: 'app12345',
      name: 'Standalone App',
      bundle_id: 'com.acme.standalone',
      channels: [{ name: 'production' }, { name: 'staging' }],
    }, null, 2))

    const parsedStandalone = await parseAppflowExport(standaloneOrgNamedPath)
    expect(parsedStandalone.orgName).toBeUndefined()
    expect(parsedStandalone.apps).toHaveLength(1)
    expect(parsedStandalone.apps[0]).toEqual({
      id: 'app12345',
      name: 'Standalone App',
      bundleId: 'com.acme.standalone',
      orgId: undefined,
      channels: ['production', 'staging'],
    })
    expect(parsedStandalone.channels.map(c => c.name)).toEqual(['production', 'staging'])

    // Ambiguous org-only object with only id and name still uses the org filename hint
    const orgOnlyDir = await makeTempDir()
    const orgOnlyPath = join(orgOnlyDir, 'org-export.json')
    await writeFile(orgOnlyPath, JSON.stringify({
      id: 'org_999',
      name: 'Acme Org',
    }, null, 2))
    const parsedOrgOnly = await parseAppflowExport(orgOnlyPath)
    expect(parsedOrgOnly.orgName).toBe('Acme Org')
    expect(parsedOrgOnly.apps).toEqual([])
  })

  it('rejects non-object JSON roots in capacitor.config.json before marking a patch safe', async () => {
    for (const invalidRoot of ['[]', '"scalar-string"', '123', 'null', '{"appId":"com.example.bad","plugins":[]}']) {
      const dir = await makeTempDir()
      await writeFile(join(dir, 'package.json'), JSON.stringify({
        dependencies: { '@capacitor/live-updates': '^0.4.0' },
      }))
      await writeFile(join(dir, 'capacitor.config.json'), invalidRoot)

      const result = await runMigrateAppflow(
        { dir, apply: true, apiHost: 'https://api.capgo.app' },
        offlineDeps,
      )
      expect(result.plan.configPatch.canAutoApply).toBe(false)
      expect(result.configWritten).toBe(false)
      expect(result.plan.configPatch.reason).toContain('manual')
      expect(await readFile(join(dir, 'capacitor.config.json'), 'utf8')).toBe(invalidRoot)
    }

    // A valid JSON object without a plugins property stays eligible for auto-apply
    const validDir = await makeTempDir()
    await writeFile(join(validDir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(validDir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.noplugins',
      webDir: 'dist',
    }, null, 2))

    const validResult = await runMigrateAppflow({ dir: validDir, apply: true }, offlineDeps)
    expect(validResult.plan.configPatch.canAutoApply).toBe(true)
    expect(validResult.configWritten).toBe(true)
  })

  it('does not copy Alpha local channel to an explicitly selected Beta export app while keeping local preference on matching app', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/core': '^8.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.acme.alpha',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          appId: 'aaaa1111',
          channel: 'alpha-prod',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))
    const exportPath = join(dir, 'org-export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [
        {
          id: 'aaaa1111',
          name: 'Alpha',
          bundle_id: 'com.acme.alpha',
          channels: [{ name: 'alpha-prod' }, { name: 'alpha-staging' }],
        },
        {
          id: 'bbbb2222',
          name: 'Beta',
          bundle_id: 'com.acme.beta',
          channels: [{ name: 'beta-staging' }, { name: 'beta-prod' }],
        },
      ],
    }, null, 2))

    // Selecting Beta by Appflow ID must not copy alpha-prod
    const betaByAppflowId = await runMigrateAppflow({ dir, export: exportPath, appId: 'bbbb2222' })
    expect(betaByAppflowId.plan.capgoAppId).toBe('com.acme.beta')
    expect(betaByAppflowId.plan.channels).toEqual(['beta-staging', 'beta-prod'])
    expect(betaByAppflowId.plan.defaultChannel).toBe('beta-staging')
    expect(betaByAppflowId.plan.channels).not.toContain('alpha-prod')

    // Selecting Beta by bundle ID must also not copy alpha-prod
    const betaByBundleId = await runMigrateAppflow({ dir, export: exportPath, appId: 'com.acme.beta' })
    expect(betaByBundleId.plan.capgoAppId).toBe('com.acme.beta')
    expect(betaByBundleId.plan.channels).toEqual(['beta-staging', 'beta-prod'])
    expect(betaByBundleId.plan.channels).not.toContain('alpha-prod')

    // Selecting Alpha (matches local) preserves alpha-prod as defaultChannel
    const alphaSelected = await runMigrateAppflow({ dir, export: exportPath, appId: 'aaaa1111' })
    expect(alphaSelected.plan.capgoAppId).toBe('com.acme.alpha')
    expect(alphaSelected.plan.channels).toEqual(['alpha-prod', 'alpha-staging'])
    expect(alphaSelected.plan.defaultChannel).toBe('alpha-prod')
  })

  it('emits v9 autoUpdate string mode for Capacitor 9+ and legacy directUpdate for Capacitor 8', async () => {
    // Capacitor 8 -> legacy autoUpdate: true + directUpdate: 'atInstall'
    const cap8Dir = await makeTempDir()
    await writeFile(join(cap8Dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/core': '^8.1.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(cap8Dir, 'capacitor.config.ts'), `export default {
  appId: 'com.example.cap8',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'cap81234',
      channel: 'production',
      autoUpdateMethod: 'auto',
    },
  },
};
`)

    const cap8Result = await runMigrateAppflow({ dir: cap8Dir, apply: true }, offlineDeps)
    expect(cap8Result.plan.suggestedUpdaterConfig).toEqual({
      autoUpdate: true,
      defaultChannel: 'production',
      directUpdate: 'atInstall',
    })
    const cap8Written = await readFile(join(cap8Dir, 'capacitor.config.ts'), 'utf8')
    expect(cap8Written).toContain('autoUpdate: true,')
    expect(cap8Written).toContain(`directUpdate: 'atInstall',`)

    // Capacitor 9 -> v9 autoUpdate: 'atInstall' and NO directUpdate
    const cap9Dir = await makeTempDir()
    await writeFile(join(cap9Dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/core': '^9.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(cap9Dir, 'capacitor.config.ts'), `export default {
  appId: 'com.example.cap9',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'cap91234',
      channel: 'production',
      autoUpdateMethod: 'auto',
    },
  },
};
`)

    const cap9Result = await runMigrateAppflow({ dir: cap9Dir, apply: true }, offlineDeps)
    expect(cap9Result.plan.suggestedUpdaterConfig).toEqual({
      autoUpdate: 'atInstall',
      defaultChannel: 'production',
    })
    expect('directUpdate' in cap9Result.plan.suggestedUpdaterConfig).toBe(false)
    const cap9Written = await readFile(join(cap9Dir, 'capacitor.config.ts'), 'utf8')
    expect(cap9Written).toContain(`autoUpdate: 'atInstall',`)
    expect(cap9Written).not.toContain('directUpdate')
  })

  it('treats / after control-statement headers as regex literals while preserving division after calls and groupings', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { '@capacitor/core': '^9.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.ts'), `const debug = false;
const text = 'sample';
const items = ['a'];
function getCount() { return 10; }
if (debug) /{/.test(text);
while (false) /{/.test(text);
for (const item of items) /{/.test(item);
const half = getCount() / 2;
const grouped = (1 + 3) / 2;

export default {
  appId: 'com.example.controlregex',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: '1234abcd',
      channel: 'production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const detected = await detectAppflowProject(dir)
    expect(detected.hasUnresolvedApiHost).toBe(false)
    expect(detected.appId).toBe('com.example.controlregex')
    expect(detected.channel).toBe('production')

    const applied = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(applied.plan.configPatch.canAutoApply).toBe(true)
    expect(applied.configWritten).toBe(true)

    // Verify division after getCount() / 2 does not eat following code as a regex literal
    const divConfig = extractStaticCapacitorConfig(`
const a = getCount() / 2;
const b = (1 + 2) / 3;
export default {
  appId: 'com.example.division',
  plugins: {
    LiveUpdates: { appId: 'div12345', channel: 'staging' },
  },
};
`)
    expect(divConfig.appId).toBe('com.example.division')
    expect(divConfig.hasUnresolvedApiHost).toBe(false)
    expect(divConfig.liveUpdates?.channel).toBe('staging')
  })

  it('requires explicit --app-id when CapacitorUpdater.appId cannot be statically resolved instead of falling back to native appId', async () => {
    // 1. Static extraction distinguishes unresolved vs resolved/absent CapacitorUpdater.appId
    const unresolvedUpdaterAppIdCases = [
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { appId: process.env.OTA_APP_ID } } };`,
      `const otaId = 'com.example.ota';\nexport default { appId: 'com.example.native', plugins: { CapacitorUpdater: { appId: otaId } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { appId: \`com.example.\${env}\` } } };`,
      `const appId = 'com.example.ota';\nexport default { appId: 'com.example.native', plugins: { CapacitorUpdater: { appId } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { ...baseUpdater } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { appId: 'com.example.ota', ...override } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { ['app' + 'Id']: 'com.example.ota' } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: getUpdaterConfig() } };`,
      `export default { appId: 'com.example.native', plugins: { ...sharedPlugins } };`,
      `export default { appId: 'com.example.native', plugins: getPlugins() };`,
      `export default { ...baseConfig, appId: 'com.example.native' };`,
      `export default buildConfig();`,
    ]
    for (const source of unresolvedUpdaterAppIdCases) {
      const extracted = extractStaticCapacitorConfig(source)
      expect(extracted.hasUnresolvedUpdaterAppId, source).toBe(true)
      expect(extracted.unresolvedUpdaterAppIdReason, source).toBeTruthy()
    }

    const resolvedUpdaterAppIdCases = [
      `export default { appId: 'com.example.native', plugins: { LiveUpdates: { appId: 'abc', channel: 'Production' } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { autoUpdate: true } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { appId: 'com.example.ota' } } };`,
      `export default { ...base, plugins: { ...basePlugins, CapacitorUpdater: { ...baseUpdater, appId: 'com.example.ota' } } };`,
      `export default { appId: 'com.example.native', plugins: { CapacitorUpdater: { localApi: backend } } };`,
    ]
    for (const source of resolvedUpdaterAppIdCases) {
      const extracted = extractStaticCapacitorConfig(source)
      expect(extracted.hasUnresolvedUpdaterAppId, source).toBe(false)
    }

    const envUpdaterExtract = extractStaticCapacitorConfig(
      `export default { appId: 'com.example.native', plugins: { LiveUpdates: { appId: 'abc', channel: 'Production' }, CapacitorUpdater: { appId: process.env.OTA_APP_ID } } };`,
    )
    expect(envUpdaterExtract.appId).toBe('com.example.native')
    expect(envUpdaterExtract.hasUnresolvedApiHost).toBe(false)
    expect(envUpdaterExtract.hasUnresolvedUpdaterAppId).toBe(true)
    expect(envUpdaterExtract.unresolvedUpdaterAppIdReason).toContain('CapacitorUpdater.appId')

    // 2. Unit + runMigrateAppflow behavior without and with --app-id
    const root = await makeTempDir('capgo-migrate-unresolved-updater-appid-')
    const homeDir = join(root, 'home')
    const projectDir = join(root, 'app')
    await mkdir(homeDir, { recursive: true })
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(homeDir, '.capgo'), 'capg_test_updater_appid_key\n')
    await writeFile(join(projectDir, 'package.json'), JSON.stringify({
      name: 'dynamic-updater-appid',
      dependencies: {
        '@capacitor/core': '^7.1.0',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    await writeFile(join(projectDir, 'capacitor.config.ts'), [
      `export default {`,
      `  appId: 'com.example.native',`,
      `  webDir: 'dist',`,
      `  plugins: {`,
      `    LiveUpdates: {`,
      `      appId: 'abc',`,
      `      channel: 'Production',`,
      `    },`,
      `    CapacitorUpdater: {`,
      `      appId: process.env.OTA_APP_ID,`,
      `    },`,
      `  },`,
      `};`,
      '',
    ].join('\n'))

    const exportPath = join(root, 'export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [{ id: 'abc', bundleId: 'com.example.native', channels: ['Production'] }],
    }))

    // Dry-run without --app-id (with and without export) must NOT fall back to com.example.native
    const dryRunNoOverride = await runMigrateAppflow({ dir: projectDir, export: exportPath })
    expect(dryRunNoOverride.plan.detected.appId).toBe('com.example.native')
    expect(dryRunNoOverride.plan.detected.hasUnresolvedUpdaterAppId).toBe(true)
    expect(dryRunNoOverride.plan.capgoAppId).toBeUndefined()
    expect(dryRunNoOverride.plan.warnings.some(w => w.includes('CapacitorUpdater.appId') && w.includes('--app-id'))).toBe(true)
    expect(dryRunNoOverride.plan.ciCommands.bundleUpload).not.toContain('com.example.native')
    expect(dryRunNoOverride.plan.ciCommands.bundleUpload).toContain('<your-app-id>')
    expect(dryRunNoOverride.plan.ciCommands.buildIos).not.toContain('com.example.native')
    expect(dryRunNoOverride.plan.ciCommands.buildAndroid).not.toContain('com.example.native')
    expect(dryRunNoOverride.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add Production <your-app-id> --default --create-only',
    ])

    // Passing only the Appflow hex appId still does not fall back to native bundleId
    const dryRunAppflowHex = await runMigrateAppflow({ dir: projectDir, export: exportPath, appId: 'abc' })
    expect(dryRunAppflowHex.plan.capgoAppId).toBeUndefined()
    expect(dryRunAppflowHex.plan.ciCommands.bundleUpload).not.toContain('com.example.native')

    // --apply --create-channels without --app-id makes 0 channel API calls and fails cleanly
    let listCalls = 0
    let addCalls = 0
    const blockedApply = await runMigrateAppflow(
      { dir: projectDir, apply: true, createChannels: true, apikey: 'capg_test_updater_appid_key' },
      {
        ...offlineDeps,
        listChannels: async () => {
          listCalls += 1
          return []
        },
        addChannel: async () => {
          addCalls += 1
          return { outcome: 'created' } as never
        },
      },
    )
    expect(listCalls).toBe(0)
    expect(addCalls).toBe(0)
    expect(blockedApply.plan.capgoAppId).toBeUndefined()
    expect(blockedApply.channelResults).toEqual([
      expect.objectContaining({
        channel: 'Production',
        status: 'failed',
      }),
    ])
    expect(blockedApply.channelResults[0]?.reason).toContain('--app-id')
    expect(hasMigrateAppflowApplyFailure(blockedApply)).toBe(true)

    // With explicit --app-id com.example.ota -> targets com.example.ota
    const targetedChannels: Array<{ appId: string, channel: string }> = []
    const allowedApply = await runMigrateAppflow(
      { dir: projectDir, apply: true, createChannels: true, appId: 'com.example.ota', apikey: 'capg_test_updater_appid_key' },
      {
        ...offlineDeps,
        listChannels: async (appId) => {
          expect(appId).toBe('com.example.ota')
          return []
        },
        addChannel: async (channel, appId) => {
          targetedChannels.push({ appId, channel })
          return { outcome: 'created' } as never
        },
      },
    )
    expect(allowedApply.plan.capgoAppId).toBe('com.example.ota')
    expect(allowedApply.plan.ciCommands.bundleUpload).toContain('com.example.ota')
    expect(allowedApply.plan.ciCommands.createChannels).toEqual([
      'npx @capgo/cli@latest channel add Production com.example.ota --default --create-only',
    ])
    expect(targetedChannels).toEqual([{ appId: 'com.example.ota', channel: 'Production' }])
    expect(hasMigrateAppflowApplyFailure(allowedApply)).toBe(false)

    // 3. Built CLI E2E: --apply --create-channels refuses com.example.native without --app-id and targets com.example.ota with --app-id
    const channelRequests: Array<{ method: string, path: string, queryApp?: string | null, bodyApp?: string }> = []
    const existingChannels: Array<{ id: number, name: string }> = []
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/private/config')
          return Response.json({})
        if (url.pathname === '/private/cli/preflight')
          return Response.json({ user_id: 'u1', org_id: 'org_ota', app_id: url.searchParams.get('app_id') ?? 'com.example.ota', trial_days_left: null, warnings: [] })
        if (url.pathname === '/private/cli/channels') {
          channelRequests.push({ method: req.method, path: url.pathname, queryApp: url.searchParams.get('app_id') })
          return Response.json(existingChannels)
        }
        if (url.pathname === '/channel' && req.method === 'GET') {
          channelRequests.push({ method: req.method, path: url.pathname, queryApp: url.searchParams.get('app_id') })
          return Response.json(existingChannels)
        }
        if (url.pathname === '/channel' && req.method === 'POST') {
          const body = await req.json() as { app_id?: string, channel?: string }
          channelRequests.push({ method: req.method, path: url.pathname, bodyApp: body.app_id })
          if (body.channel && !existingChannels.some(c => c.name === body.channel))
            existingChannels.push({ id: existingChannels.length + 1, name: body.channel })
          return Response.json({ status: 'ok' })
        }
        return Response.json({ status: 'ok' })
      },
    })

    const cliEntry = join(import.meta.dir, '..', 'dist', 'index.js')
    const baseEnv: Record<string, string> = {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      CAPGO_TOKEN: '',
      CAPGO_API_HOST: '',
      CAPGO_FILES_HOST: '',
      CAPGO_DISABLE_TELEMETRY: '1',
      CAPGO_DISABLE_POSTHOG: '1',
    }

    try {
      // Without --app-id -> nonzero exit, 0 channel requests, commands do not reference com.example.native
      const blockedCli = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--api-host', server.url.origin, '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: baseEnv },
      )
      const [blockedExit, blockedStdout, blockedStderr] = await Promise.all([
        blockedCli.exited,
        new Response(blockedCli.stdout).text(),
        new Response(blockedCli.stderr).text(),
      ])
      expect(blockedExit, `${blockedStderr}\n${blockedStdout}`).toBe(1)
      const blockedJson = JSON.parse(blockedStdout)
      expect(blockedJson.plan.detected.hasUnresolvedUpdaterAppId).toBe(true)
      expect(blockedJson.plan.capgoAppId).toBeUndefined()
      expect(blockedJson.plan.ciCommands.bundleUpload).not.toContain('com.example.native')
      expect(blockedJson.plan.ciCommands.createChannels.join('\n')).not.toContain('com.example.native')
      expect(blockedJson.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'failed' }),
      ])
      expect(channelRequests).toEqual([])

      // With --app-id com.example.ota -> exits 0 and creates channel on com.example.ota
      const explicitCli = Bun.spawn(
        [process.execPath, cliEntry, 'migrate', 'appflow', '--apply', '--create-channels', '--app-id', 'com.example.ota', '--api-host', server.url.origin, '--json'],
        { cwd: projectDir, stdout: 'pipe', stderr: 'pipe', env: baseEnv },
      )
      const [explicitExit, explicitStdout, explicitStderr] = await Promise.all([
        explicitCli.exited,
        new Response(explicitCli.stdout).text(),
        new Response(explicitCli.stderr).text(),
      ])
      expect(explicitExit, `${explicitStderr}\n${explicitStdout}`).toBe(0)
      const explicitJson = JSON.parse(explicitStdout)
      expect(explicitJson.plan.capgoAppId).toBe('com.example.ota')
      expect(explicitJson.plan.ciCommands.bundleUpload).toContain('com.example.ota')
      expect(explicitJson.channelResults).toEqual([
        expect.objectContaining({ channel: 'Production', status: 'created' }),
      ])
      const postReq = channelRequests.find(r => r.path === '/channel' && r.method === 'POST')
      expect(postReq?.bodyApp).toBe('com.example.ota')
      expect(channelRequests.some(r => r.queryApp === 'com.example.native' || r.bodyApp === 'com.example.native')).toBe(false)
    }
    finally {
      await server.stop(true)
    }
  })

  it('builds CLI before standalone test:mcp-migrate-appflow and uses non-rebuilding variant in test:suite', async () => {
    const pkgPath = join(import.meta.dir, '..', 'package.json')
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts['test:mcp-migrate-appflow']).toContain('bun run build')
    expect(pkg.scripts['test:mcp-migrate-appflow']).toContain('test/test-mcp-migrate-appflow.test.ts')
    expect(pkg.scripts['test:mcp-migrate-appflow:run']).not.toContain('bun run build')
    expect(pkg.scripts['test:mcp-migrate-appflow:run']).toContain('test/test-mcp-migrate-appflow.test.ts')
    expect(pkg.scripts['test:suite']).toContain('bun run test:mcp-migrate-appflow:run')
    expect(pkg.scripts['test:suite']).not.toMatch(/bun run test:mcp-migrate-appflow(?:\s|$)/)
  })

  it('refuses --apply write and channel creation when capacitor.config.json changes during remote-config check', async () => {
    const dir = await makeTempDir('capgo-migrate-snapshot-')
    const configPath = join(dir, 'capacitor.config.json')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'snapshot-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    const initialConfig = JSON.stringify({
      appId: 'com.example.snapshot',
      appName: 'Snapshot',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'snap1234', channel: 'Production', autoUpdateMethod: 'background' },
      },
    }, null, 2)
    await writeFile(configPath, initialConfig)

    const updatedExternally = JSON.stringify({
      appId: 'com.example.snapshot',
      appName: 'Snapshot',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'snap1234', channel: 'Staging', autoUpdateMethod: 'background' },
      },
    }, null, 2)

    let createdCount = 0
    const result = await runMigrateAppflow(
      { dir, apply: true, createChannels: true, apikey: 'capg_test' },
      {
        checkRemoteConfig: async () => {
          // Simulate an editor saving a different channel while the version check is pending.
          await writeFile(configPath, updatedExternally)
        },
        listChannels: async () => [],
        addChannel: (async () => {
          createdCount += 1
          return { name: 'Production', outcome: 'created' as const }
        }) as never,
      },
    )

    expect(result.configWritten).toBe(false)
    expect(result.applyError).toContain('changed on disk')
    expect(hasMigrateAppflowApplyFailure(result)).toBe(true)
    expect(createdCount).toBe(0)
    expect(result.channelResults).toEqual([
      expect.objectContaining({ channel: 'Production', status: 'failed', reason: expect.stringContaining('changed on disk') }),
    ])
    // The externally saved file must remain untouched on disk.
    expect(await readFile(configPath, 'utf8')).toBe(updatedExternally)
    // Raw snapshot content must be stripped from the sanitized report.
    expect((result.plan.detected as unknown as Record<string, unknown>).configFileContent).toBeUndefined()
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

  it('bounds channel listing with a deadline and rejects non-advancing pagination without creating channels', async () => {
    const dir = await makeTempDir('capgo-migrate-bounded-list-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'bounded-list-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.boundedlist',
      appName: 'BoundedList',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'bnd12345', channel: 'Production', autoUpdateMethod: 'background' },
      },
    }, null, 2))

    // 1. Repeating full page (50 rows on every page) must fail immediately on page 1
    let pageCalls = 0
    const repeatedRows = Array.from({ length: 50 }, (_, idx) => ({
      id: idx + 1,
      name: `chan-${idx + 1}`,
      public: true,
    }))
    const stallServer = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/channel' && req.method === 'GET') {
          pageCalls += 1
          return Response.json(repeatedRows)
        }
        return Response.json({ status: 'ok' })
      },
    })
    try {
      await expect(
        getActiveChannels({ apikey: 'capg_test', apiHost: stallServer.url.origin, silent: true }, 'com.example.boundedlist'),
      ).rejects.toThrow(/pagination stalled/i)
      expect(pageCalls).toBe(2)

      let createdOnStall = 0
      const stallResult = await runMigrateAppflow(
        { dir, apply: true, createChannels: true, apikey: 'capg_test', apiHost: stallServer.url.origin },
        {
          checkRemoteConfig: async () => {},
          addChannel: (async () => {
            createdOnStall += 1
            return { name: 'Production', outcome: 'created' as const }
          }) as never,
        },
      )
      expect(createdOnStall).toBe(0)
      expect(stallResult.channelResults).toEqual([
        expect.objectContaining({
          channel: 'Production',
          status: 'failed',
          reason: expect.stringContaining('pagination stalled'),
        }),
      ])
    }
    finally {
      await stallServer.stop(true)
    }

    // 2. Hanging listChannels must time out via listChannelsTimeoutMs and release withCwd
    let signalAborted = false
    let createdOnTimeout = 0
    const timeoutResult = await runMigrateAppflow(
      { dir, apply: true, createChannels: true, apikey: 'capg_test' },
      {
        checkRemoteConfig: async () => {},
        listChannelsTimeoutMs: 80,
        listChannels: async (_appId, opts) => new Promise((_resolve, reject) => {
          opts.signal?.addEventListener('abort', () => {
            signalAborted = true
            reject(opts.signal?.reason ?? new Error('aborted'))
          })
        }),
        addChannel: (async () => {
          createdOnTimeout += 1
          return { name: 'Production', outcome: 'created' as const }
        }) as never,
      },
    )
    expect(signalAborted).toBe(true)
    expect(createdOnTimeout).toBe(0)
    expect(timeoutResult.channelResults).toEqual([
      expect.objectContaining({
        channel: 'Production',
        status: 'failed',
        reason: expect.stringContaining('Timed out listing existing Capgo channels'),
      }),
    ])
    // Verify withCwd queue is released immediately after timeout.
    const nextCwd = await withCwd(dir, async () => process.cwd())
    expect(nextCwd).toBeTruthy()
  })

  it('resolves hoisted workspace @capacitor/core before falling back to @capacitor/cli', async () => {
    const workspace = await makeTempDir('capgo-migrate-hoisted-cap-')
    const appDir = join(workspace, 'apps', 'mobile')
    await mkdir(join(workspace, 'node_modules', '@capacitor', 'core'), { recursive: true })
    await mkdir(appDir, { recursive: true })

    await writeFile(
      join(workspace, 'node_modules', '@capacitor', 'core', 'package.json'),
      JSON.stringify({ name: '@capacitor/core', version: '7.4.0' }),
    )
    await writeFile(join(appDir, 'package.json'), JSON.stringify({
      name: 'monorepo-mobile',
      dependencies: {
        '@capacitor/core': '^7.0.0 || ^8.0.0',
        '@capacitor/live-updates': '^0.4.0',
      },
      devDependencies: {
        '@capacitor/cli': '^8.0.0',
      },
    }))

    const detected = await detectAppflowProject(appDir)
    expect(detected.capacitorMajor).toBe(7)
    expect(detected.capacitorVersion).toBe('7.4.0')

    const plan = await buildAppflowMigrationPlan({ detected })
    const installStep = plan.checklist.find(step => step.command?.includes('@capgo/capacitor-updater'))
    expect(installStep?.command).toContain('@capgo/capacitor-updater@^7.0.0')

    // Unrelated ancestor @capacitor/core outside declared semver range must not be selected.
    const mismatchedRoot = await makeTempDir('capgo-migrate-hoisted-mismatch-')
    const childDir = join(mismatchedRoot, 'packages', 'app')
    await mkdir(join(mismatchedRoot, 'node_modules', '@capacitor', 'core'), { recursive: true })
    await mkdir(childDir, { recursive: true })
    await writeFile(
      join(mismatchedRoot, 'node_modules', '@capacitor', 'core', 'package.json'),
      JSON.stringify({ name: '@capacitor/core', version: '6.2.0' }),
    )
    await writeFile(join(childDir, 'package.json'), JSON.stringify({
      name: 'mismatch-mobile',
      dependencies: {
        '@capacitor/core': '^7.0.0 || ^8.0.0',
        '@capacitor/live-updates': '^0.4.0',
      },
      devDependencies: {
        '@capacitor/cli': '^8.0.0',
      },
    }))
    const mismatchedDetected = await detectAppflowProject(childDir)
    expect(mismatchedDetected.capacitorMajor).toBe(8)
  })

  it('falls back to IonicDeploy when LiveUpdates is statically null but not when unresolved', () => {
    const withNullPrimary = extractStaticCapacitorConfig(`
      export default {
        appId: 'com.example.nullalias',
        plugins: {
          LiveUpdates: null,
          IonicDeploy: {
            appId: 'dep12345',
            channel: 'qa',
          },
        },
      };
    `)
    expect(withNullPrimary.liveUpdates).toEqual({
      appId: 'dep12345',
      channel: 'qa',
    })

    const withDynamicPrimary = extractStaticCapacitorConfig(`
      export default {
        appId: 'com.example.dynalias',
        plugins: {
          LiveUpdates: getLiveUpdatesConfig(),
          IonicDeploy: {
            appId: 'dep12345',
            channel: 'qa',
          },
        },
      };
    `)
    expect(withDynamicPrimary.liveUpdates).toBeUndefined()
  })

  it('retains same-named iOS and Android native configs with distinct bundle IDs or record IDs in export parser', async () => {
    const dir = await makeTempDir('capgo-migrate-native-dedup-')
    const exportPath = join(dir, 'export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: [
        { id: 'app-one', name: 'One', channels: ['OneChan'] },
        { id: 'app-two', name: 'Two', channels: ['TwoChan'] },
      ],
      native_configs: [
        { app_id: 'app-one', name: 'Production', platform: 'ios', bundle_id: 'com.example.one.ios' },
        { app_id: 'app-one', name: 'Production', platform: 'android', bundle_id: 'com.example.one.android' },
        // Exact duplicate collapses
        { app_id: 'app-one', name: 'Production', platform: 'android', bundle_id: 'com.example.one.android' },
        // Distinct stable record IDs with same name both retained
        { id: 'nc-1', app_id: 'app-two', name: 'Production', platform: 'ios', bundle_id: 'com.example.two.ios' },
        { id: 'nc-2', app_id: 'app-two', name: 'Production', platform: 'android', bundle_id: 'com.example.two.android' },
        { id: 'nc-2', app_id: 'app-two', name: 'Production', platform: 'android', bundle_id: 'com.example.two.android' },
      ],
    }))

    const parsed = await parseAppflowExport(exportPath)
    expect(parsed.nativeConfigs).toHaveLength(4)
    expect(parsed.nativeConfigs.map(c => c.bundleId)).toEqual([
      'com.example.one.ios',
      'com.example.one.android',
      'com.example.two.ios',
      'com.example.two.android',
    ])

    // Multi-app matching using the second (Android) retained native config finds app-one and its channel.
    const appDir = join(dir, 'android-app')
    await mkdir(appDir, { recursive: true })
    await writeFile(join(appDir, 'package.json'), JSON.stringify({ name: 'android-app', dependencies: { '@capacitor/core': '^7.0.0' } }))
    await writeFile(join(appDir, 'capacitor.config.json'), JSON.stringify({ appId: 'com.example.one.android' }))
    const detected = await detectAppflowProject(appDir)
    const plan = await buildAppflowMigrationPlan({ detected, exportData: parsed })
    expect(plan.channels).toEqual(['OneChan'])
  })

  it('does not serialize raw existing values into updater conflict messages, configPatch.reason, or warnings', async () => {
    const dir = await makeTempDir('capgo-migrate-conflict-redact-')
    const secret = 'super_secret_nested_token_987654'
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'conflict-redact-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.redactconflict',
      plugins: {
        LiveUpdates: { appId: 'red12345', channel: 'Production', autoUpdateMethod: 'background' },
        CapacitorUpdater: {
          defaultChannel: { nestedSecret: secret, extra: 'raw-object' },
          autoUpdate: { token: secret },
        },
      },
    }, null, 2))

    const result = await runMigrateAppflow({ dir }, offlineDeps)
    expect(result.plan.configPatch.canAutoApply).toBe(false)
    expect(result.plan.configPatch.reason).toContain('defaultChannel')
    expect(result.plan.configPatch.reason).toContain('expected string')
    expect(result.plan.configPatch.reason).not.toContain(secret)
    expect(result.plan.configPatch.reason).not.toContain('nestedSecret')
    expect(result.plan.warnings.join('\n')).not.toContain(secret)
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it('indexes native bundle IDs once in O(N+M) for large multi-app exports and preserves ambiguity checks', async () => {
    const dir = await makeTempDir('capgo-migrate-large-export-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'large-app', dependencies: { '@capacitor/core': '^7.0.0' } }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({ appId: 'com.example.target2999' }))
    const detected = await detectAppflowProject(dir)

    const apps = Array.from({ length: 3000 }, (_, i) => ({
      id: `app-${i}`,
      name: `App ${i}`,
      channels: [`chan-${i}`],
    }))
    const nativeConfigs = Array.from({ length: 3000 }, (_, i) => ({
      name: 'Production',
      appId: `app-${i}`,
      platform: 'ios',
      bundleId: `com.example.target${i}`,
    }))
    const exportData = {
      sourcePath: join(dir, 'large.json'),
      sourceType: 'json' as const,
      apps,
      channels: apps.map((a, i) => ({ name: `chan-${i}`, appId: a.id })),
      environments: [],
      nativeConfigs,
      destinations: [],
      warnings: [],
    }

    const plan = await buildAppflowMigrationPlan({ detected, exportData })
    expect(plan.channels).toEqual(['chan-2999'])

    // Duplicate bundle ID across two apps remains ambiguous.
    nativeConfigs.push({
      name: 'Production Duplicate',
      appId: 'app-1',
      platform: 'android',
      bundleId: 'com.example.target2999',
    })
    const ambiguousPlan = await buildAppflowMigrationPlan({ detected, exportData })
    expect(ambiguousPlan.channels).toEqual([])
    expect(ambiguousPlan.warnings.some(w => w.includes('Multiple exported Appflow apps matched bundle ID'))).toBe(true)
  })

  it('checks local project identity before accepting a single-app export and allows explicit --app-id override', async () => {
    const dir = await makeTempDir('capgo-migrate-single-identity-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'alpha-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.alpha',
      plugins: {
        LiveUpdates: { appId: 'alpha111', channel: 'AlphaProd', autoUpdateMethod: 'background' },
      },
    }, null, 2))
    const betaExportPath = join(dir, 'beta-export.json')
    await writeFile(betaExportPath, JSON.stringify({
      apps: [{ id: 'beta999', name: 'Beta', bundleId: 'com.example.beta', channels: ['BetaOnly'] }],
    }))

    // 1. Conflicting single-app export without --app-id skips Beta's channels
    const conflicted = await runMigrateAppflow({ dir, export: betaExportPath }, offlineDeps)
    expect(conflicted.plan.capgoAppId).toBe('com.example.alpha')
    expect(conflicted.plan.channels).toEqual(['AlphaProd'])
    expect(conflicted.plan.channels).not.toContain('BetaOnly')
    expect(conflicted.plan.warnings.some(w => w.includes('does not match local project identity'))).toBe(true)

    // 2. Explicit --app-id authorizes migrating across app IDs
    const overridden = await runMigrateAppflow({ dir, export: betaExportPath, appId: 'beta999' }, offlineDeps)
    expect(overridden.plan.channels).toContain('BetaOnly')

    // 3. Matching single-app export is accepted (even when CapacitorUpdater.appId is already customized)
    const alphaExportPath = join(dir, 'alpha-export.json')
    await writeFile(alphaExportPath, JSON.stringify({
      apps: [{ id: 'alpha111', name: 'Alpha', bundleId: 'com.example.alpha', channels: ['AlphaProd', 'AlphaQA'] }],
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.alpha',
      plugins: {
        LiveUpdates: { appId: 'alpha111', channel: 'AlphaProd', autoUpdateMethod: 'background' },
        CapacitorUpdater: { appId: 'com.custom.capgo.alpha' },
      },
    }, null, 2))
    const matched = await runMigrateAppflow({ dir, export: alphaExportPath }, offlineDeps)
    expect(matched.plan.channels).toEqual(['AlphaProd', 'AlphaQA'])
  })

  it('preserves unrelated large JSON numbers byte-for-byte when inserting CapacitorUpdater into capacitor.config.json', async () => {
    const dir = await makeTempDir('capgo-migrate-json-preserve-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'json-preserve-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    const rawJson = `{
  "appId": "com.example.bigintjson",
  "appName": "BigIntJson",
  "webDir": "dist",
  "plugins": {
    "CustomPlugin": {
      "snowflakeId": 9007199254740993,
      "keepOrder": true
    },
    "LiveUpdates": {
      "appId": "big12345",
      "channel": "Production",
      "autoUpdateMethod": "background"
    }
  }
}
`
    const configPath = join(dir, 'capacitor.config.json')
    await writeFile(configPath, rawJson)

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.configWritten).toBe(true)
    const after = await readFile(configPath, 'utf8')
    expect(after).toContain('"snowflakeId": 9007199254740993')
    expect(after).not.toContain('9007199254740992')
    const parsedAfter = JSON.parse(after) as { plugins: { CapacitorUpdater: Record<string, unknown> } }
    expect(parsedAfter.plugins.CapacitorUpdater.defaultChannel).toBe('Production')
    expect(parsedAfter.plugins.CapacitorUpdater.autoUpdate).toBe(true)
  })

  it('recognizes regex literals after statement blocks while keeping division after object and call expressions', async () => {
    const dir = await makeTempDir('capgo-migrate-block-regex-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'block-regex-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.ts'), `
const debug = false;
const text = '{hello}';
if (debug) {} /[{]/.test(text);
const ratio1 = ({ a: 1 }) / 2;
const ratio2 = Number(4) / 2;

export default {
  appId: 'com.example.blockregex',
  appName: 'BlockRegex',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'reg12345',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const detected = await detectAppflowProject(dir)
    expect(detected.hasUnresolvedApiHost).toBe(false)
    expect(detected.appId).toBe('com.example.blockregex')
    expect(detected.channel).toBe('Production')

    const result = await runMigrateAppflow({ dir, apply: true }, offlineDeps)
    expect(result.plan.configPatch.canAutoApply).toBe(true)
    expect(result.configWritten).toBe(true)
    const patched = await readFile(join(dir, 'capacitor.config.ts'), 'utf8')
    expect(patched).toContain('CapacitorUpdater:')
  })

  it('refuses auto-patching when a CommonJS export is replaced via bracket assignment while keeping single dot-form eligible', async () => {
    for (const bracketAssign of [
      `module['exports'] = replacement;`,
      `module["exports"] = replacement;`,
      'module[`exports`] = replacement;',
      `const key = 'exports'; module[key] = replacement;`,
    ]) {
      const dir = await makeTempDir('capgo-migrate-cjs-bracket-')
      await writeFile(join(dir, 'package.json'), JSON.stringify({
        name: 'cjs-bracket-app',
        dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
      }))
      await writeFile(join(dir, 'capacitor.config.js'), `
const config = {
  appId: 'com.example.cjsbracket',
  appName: 'CjsBracket',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'cjs12345',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
const replacement = { appId: 'com.example.other' };
module.exports = config;
${bracketAssign}
`)
      const result = await runMigrateAppflow({ dir }, offlineDeps)
      expect(result.plan.configPatch.canAutoApply, bracketAssign).toBe(false)
    }

    // Single unconditional dot-form module.exports = config remains eligible.
    const cleanDir = await makeTempDir('capgo-migrate-cjs-clean-')
    await writeFile(join(cleanDir, 'package.json'), JSON.stringify({
      name: 'cjs-clean-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(cleanDir, 'capacitor.config.js'), `
const config = {
  appId: 'com.example.cjsclean',
  appName: 'CjsClean',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'cjs99999',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
module.exports = config;
`)
    const cleanResult = await runMigrateAppflow({ dir: cleanDir }, offlineDeps)
    expect(cleanResult.plan.configPatch.canAutoApply).toBe(true)
  })

  it('checks indexed native bundle IDs in O(1) without copying sets across case-variant app IDs', async () => {
    const dir = await makeTempDir('capgo-migrate-case-variant-index-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'case-variant-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    await writeFile(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.unique.target',
      webDir: 'dist',
      plugins: {
        LiveUpdates: {
          channel: 'Production',
          autoUpdateMethod: 'background',
        },
      },
    }, null, 2))

    // Generate 256 case-variant app IDs sharing the same normalized key ("aaaaaaaa") plus one distinct target app,
    // alongside 1,000 native configs attached to "aaaaaaaa". Direct membership checks stay O(N + M) with zero set copies.
    const variantApps: Array<{ id: string, name: string }> = []
    for (let mask = 0; mask < 256; mask++) {
      let id = ''
      for (let bit = 0; bit < 8; bit++)
        id += (mask & (1 << bit)) ? 'A' : 'a'
      variantApps.push({ id, name: `Variant ${mask}` })
    }
    variantApps.push({ id: 'target99', name: 'Target App' })

    const nativeConfigs = Array.from({ length: 1000 }, (_, i) => ({
      id: `nc-${i}`,
      appId: 'aaaaaaaa',
      name: `Config ${i}`,
      platform: i % 2 === 0 ? 'ios' : 'android',
      bundleId: `com.example.variant.${i}`,
    }))
    nativeConfigs.push({
      id: 'nc-target',
      appId: 'target99',
      name: 'Target Prod',
      platform: 'ios',
      bundleId: 'com.example.unique.target',
    })

    const exportPath = join(dir, 'appflow-export.json')
    await writeFile(exportPath, JSON.stringify({
      apps: variantApps,
      nativeConfigs,
      channels: [
        { name: 'Production', appId: 'target99' },
        { name: 'Staging', appId: 'target99' },
        { name: 'OtherChannel', appId: 'aaaaaaaa' },
      ],
    }))

    const detected = await detectAppflowProject(dir)
    const exportData = await parseAppflowExport(exportPath)
    const startMs = performance.now()
    const plan = await buildAppflowMigrationPlan({ detected, exportData })
    const elapsedMs = performance.now() - startMs

    expect(elapsedMs).toBeLessThan(500)
    expect(plan.channels).toEqual(['Production', 'Staging'])
  })
})
