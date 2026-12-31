import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { findLegacyPluginVersionsForApps } from '../backend/functions/_backend/private/queries.generated.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

it('returns the first production version per legacy minor in major and minor order', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      CREATE TABLE public.devices (app_id varchar(50), plugin_version varchar(20), is_prod boolean, is_emulator boolean);
      INSERT INTO public.devices VALUES
        ('current', '8.0.0', true, false),
        ('current', '5.34.0', true, false),
        ('current', '6.40.0', true, false),
        ('current', '7.34.0', true, false),
        ('mixed', '5.0.0', true, null),
        ('mixed', '6.10.0', true, false),
        ('mixed', '6.2.9', true, false),
        ('mixed', '6.2.1', true, false),
        ('mixed', '6.2.0', true, true),
        ('mixed', '6.1.0', false, false),
        ('mixed', '7.33.9', true, false),
        ('mixed', '7.33.0', null, false),
        ('mixed', '7.33/', true, false),
        ('mixed', '7.40.0', true, false),
        ('mixed', 'invalid', true, false),
        ('mixed', NULL, true, false),
        ('unrequested', '5.1.0', true, false),
        ('last', '7.9.4', true, false);
    `)
    const client = mockPgClient(async (sql, params) =>
      db.query<Record<string, unknown>>(sql, params ? [...params] : []),
    ) as unknown as Parameters<typeof findLegacyPluginVersionsForApps.run>[0]
    const rows = await findLegacyPluginVersionsForApps.run(client, {
      appIds: ['current', 'empty', 'mixed', 'last'],
    })
    expect(rows.filter(row => row.app_id === 'mixed').map(row => row.plugin_version))
      .toEqual(['5.0.0', '6.2.1', '6.10.0', '7.33.9'])
    // The highest text range under C collation belongs to 7.9, not 7.33.
    expect(rows.filter(row => row.app_id !== 'mixed')).toEqual([{ app_id: 'last', plugin_version: '7.9.4' }])
  }
  finally {
    await db.close()
  }
}, 30000)
