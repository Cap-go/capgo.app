import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { getPgExecutor } from '../supabase/functions/_backend/utils/pg.ts'
import { upsertDeltaFiles } from '../supabase/functions/_backend/utils/queries.generated.ts'
import { getPostgresClient } from './test-utils.ts'

afterAll(async () => (await getPostgresClient()).end())

describe('upsertDeltaFiles batch compaction parity', () => {
  it.each([
    { name: 'with insert trigger enabled', disableTrigger: false },
    { name: 'with delta_files_compact_on_insert trigger disabled', disableTrigger: true },
  ])('matches expected path/hash compaction across all shapes ($name)', async ({ disableTrigger }) => {
    const client = await (await getPostgresClient()).connect()
    try {
      await client.query('BEGIN')
      if (disableTrigger)
        await client.query('ALTER TABLE public.delta_files DISABLE TRIGGER delta_files_compact_on_insert')
      const app = (await client.query<{ app_id: string, owner_org: string }>(
        'SELECT app_id, owner_org FROM public.apps ORDER BY app_id LIMIT 1',
      )).rows[0]
      const org = app.owner_org
      const appId = app.app_id
      const session = '54764a39523d3d3a4e72'
      const tag = randomUUID().slice(0, 8)
      const shapes = [
        { label: 'session', s3_path: `orgs/${org}/apps/${appId}/delta/${session}/${'9c'.repeat(32)}_suite/${tag}.js`, file_name: `suite/${tag}.js`, file_hash: '34fc'.repeat(16), file_size: 100, pathCompacts: true, hashCompacts: true },
        { label: 'no_session', s3_path: `orgs/${org}/apps/${appId}/delta/${'e7'.repeat(32)}_assets/${tag}.js`, file_name: `assets/${tag}.js`, file_hash: '9e'.repeat(32), file_size: 200, pathCompacts: true, hashCompacts: true },
        { label: 'former_org', s3_path: `orgs/11111111-2222-4333-8444-555555555555/apps/${appId}/delta/${'ab'.repeat(32)}_${tag}.html`, file_name: `${tag}.html`, file_hash: '01'.repeat(32), file_size: 300, pathCompacts: true, hashCompacts: true },
        { label: 'legacy_path', s3_path: `orgs/${org}/apps/${appId}/1.7.1/${tag}.svg`, file_name: `${tag}.svg`, file_hash: 'cd'.repeat(32), file_size: 400, pathCompacts: false, hashCompacts: true },
        { label: 'base64_hash', s3_path: `orgs/${org}/apps/${appId}/delta/${'ef'.repeat(32)}_b64-${tag}.js`, file_name: `b64-${tag}.js`, file_hash: 'uhAeBLCA==', file_size: 500, pathCompacts: true, hashCompacts: false },
        { label: 'upper_hex', s3_path: `orgs/${org}/apps/${appId}/delta/${'EF'.repeat(32)}_up-${tag}.js`, file_name: `up-${tag}.js`, file_hash: 'AB'.repeat(32), file_size: 0, pathCompacts: false, hashCompacts: false },
        { label: 'odd_session', s3_path: `orgs/${org}/apps/${appId}/delta/abc/${'12'.repeat(32)}_odd-${tag}.js`, file_name: `odd-${tag}.js`, file_hash: '12'.repeat(32), file_size: 600, pathCompacts: false, hashCompacts: true },
        { label: 'other_app', s3_path: `orgs/${org}/apps/other.app/delta/${'34'.repeat(32)}_oth-${tag}.js`, file_name: `oth-${tag}.js`, file_hash: '34'.repeat(32), file_size: 700, pathCompacts: false, hashCompacts: true },
        { label: 'name_mismatch', s3_path: `orgs/${org}/apps/${appId}/delta/${'56'.repeat(32)}_a-${tag}.js`, file_name: `b-${tag}.js`, file_hash: '56'.repeat(32), file_size: 800, pathCompacts: false, hashCompacts: true },
        { label: 'demo', s3_path: `demo/${appId}/1.0.0/${tag}.js`, file_name: `${tag}.js`, file_hash: 'demo-hash', file_size: 900, pathCompacts: false, hashCompacts: false },
        { label: 'upper_org', s3_path: `orgs/11111111-2222-4333-8444-55555555555A/apps/${appId}/delta/${'78'.repeat(32)}_uo-${tag}.js`, file_name: `uo-${tag}.js`, file_hash: '78'.repeat(32), file_size: 1000, pathCompacts: false, hashCompacts: true },
      ]

      // Enabled: batch compacts eligible rows and upgrades file_size from 0 -> 777 on conflict.
      await client.query(`
        INSERT INTO private.settings (name, value)
        VALUES ('CAPGO_DELTA_FILES_COMPACT_ENABLED', 'true'),
               ('CAPGO_DELTA_SESSIONS_ENABLED', 'true')
        ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value
      `)
      const db = getPgExecutor(client)
      await upsertDeltaFiles.run(db, {
        appId,
        rows: shapes.map(({ file_name, s3_path, file_hash, file_size }) => ({ file_name, s3_path, file_hash, file_size })),
      })

      for (const s of shapes) {
        const { rows } = await client.query<{
          s3_path: string
          file_hash: string
          file_size: string
          path_sha: Buffer | null
          file_hash_bin: Buffer | null
          path_session_id: number | null
          rebuilt_path: string
          rebuilt_hash: string
        }>(`
          SELECT
            df.s3_path,
            df.file_hash,
            df.file_size::text,
            df.path_sha,
            df.file_hash_bin,
            df.path_session_id,
            public.delta_file_s3_path(df.s3_path, df.app_id, df.file_name, df.path_org, COALESCE(df.path_session, ds.session), df.path_sha) AS rebuilt_path,
            public.delta_file_hash(df.file_hash, df.file_hash_bin) AS rebuilt_hash
          FROM public.delta_files df
          LEFT JOIN public.delta_sessions ds ON ds.id = df.path_session_id
          WHERE df.entry_key = public.delta_entry_key($1, $2, $3)
        `, [s.s3_path, s.file_name, s.file_hash])
        expect(rows, s.label).toHaveLength(1)
        const row = rows[0]
        expect(row.path_sha !== null, `${s.label} path_sha`).toBe(s.pathCompacts)
        expect(row.s3_path === '', `${s.label} s3_path cleared`).toBe(s.pathCompacts)
        expect(row.file_hash_bin !== null, `${s.label} file_hash_bin`).toBe(s.hashCompacts)
        expect(row.file_hash === '', `${s.label} file_hash cleared`).toBe(s.hashCompacts)
        expect(row.rebuilt_path, `${s.label} rebuilt_path`).toBe(s.s3_path)
        expect(row.rebuilt_hash, `${s.label} rebuilt_hash`).toBe(s.file_hash)
        if (s.label === 'session')
          expect(row.path_session_id).not.toBeNull()
        else
          expect(row.path_session_id).toBeNull()
      }

      // Re-uploading the previously unsized row with a positive size updates file_size.
      const unsized = shapes.find(s => s.label === 'upper_hex')!
      await upsertDeltaFiles.run(db, {
        appId,
        rows: [{ file_name: unsized.file_name, s3_path: unsized.s3_path, file_hash: unsized.file_hash, file_size: 777 }],
      })
      const upgraded = await client.query<{ file_size: string }>(
        'SELECT file_size::text FROM public.delta_files WHERE entry_key = public.delta_entry_key($1, $2, $3)',
        [unsized.s3_path, unsized.file_name, unsized.file_hash],
      )
      expect(upgraded.rows[0].file_size).toBe('777')

      // Disabled: keeps raw text columns intact.
      await client.query(`
        UPDATE private.settings SET value = 'false'
        WHERE name = 'CAPGO_DELTA_FILES_COMPACT_ENABLED'
      `)
      const rawEntry = {
        file_name: `raw-${tag}.js`,
        s3_path: `orgs/${org}/apps/${appId}/delta/${'99'.repeat(32)}_raw-${tag}.js`,
        file_hash: 'aa'.repeat(32),
        file_size: 123,
      }
      await upsertDeltaFiles.run(db, { appId, rows: [rawEntry] })
      const rawRow = (await client.query<{ s3_path: string, file_hash: string, path_sha: Buffer | null, file_hash_bin: Buffer | null }>(
        'SELECT s3_path, file_hash, path_sha, file_hash_bin FROM public.delta_files WHERE entry_key = public.delta_entry_key($1, $2, $3)',
        [rawEntry.s3_path, rawEntry.file_name, rawEntry.file_hash],
      )).rows[0]
      expect(rawRow.s3_path).toBe(rawEntry.s3_path)
      expect(rawRow.file_hash).toBe(rawEntry.file_hash)
      expect(rawRow.path_sha).toBeNull()
      expect(rawRow.file_hash_bin).toBeNull()
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })
})
