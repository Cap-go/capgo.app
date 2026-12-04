import { describe, expect, it } from 'vitest'
import { pickLegacyChannelSelfApps, readableLegacyChannels } from '../supabase/functions/_backend/private/legacy_channel_self.ts'

describe('legacy channel self notice', () => {
  it('keeps apps that still have a self-set channel and an old plugin', () => {
    const apps = pickLegacyChannelSelfApps([
      {
        app_id: 'com.example.legacy',
        name: 'Legacy App',
        channels: ['production', 'canary'],
        plugin_versions: ['5.9.5', '8.40.0', '0.0.0'],
      },
      {
        app_id: 'com.example.current',
        name: 'Current',
        channels: ['production'],
        plugin_versions: ['5.34.0', '6.34.0'],
      },
    ])

    expect(apps).toEqual([
      {
        app_id: 'com.example.legacy',
        name: 'Legacy App',
        channels: ['production', 'canary'],
        plugin_versions: ['5.9.5'],
      },
    ])
  })

  it('treats 6 and 7 the same way and ignores a placeholder version', () => {
    const apps = pickLegacyChannelSelfApps([
      {
        app_id: 'com.example.six',
        name: null,
        channels: ['prod'],
        plugin_versions: ['6.10.0'],
      },
      {
        app_id: 'com.example.unknown',
        name: null,
        channels: ['prod'],
        plugin_versions: ['0.0.0', ''],
      },
    ])

    expect(apps.map(app => app.app_id)).toEqual(['com.example.six'])
    expect(apps[0]?.plugin_versions).toEqual(['6.10.0'])
  })

  it('drops a self-set channel the caller cannot read', () => {
    const rows = readableLegacyChannels([
      { app_id: 'com.example.legacy', channel_id: 1, channel_name: 'production' },
      { app_id: 'com.example.legacy', channel_id: 2, channel_name: 'hidden' },
      { app_id: 'com.example.other', channel_id: 3, channel_name: 'production' },
    ], new Set(['com.example.legacy']), new Set([1]))

    expect(rows.map(row => row.channel_name)).toEqual(['production'])
  })
})
