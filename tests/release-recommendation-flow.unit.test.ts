import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const state = vi.hoisted(() => ({ db: null as PGlite | null }))
const wrapPglite = () => mockPgClient(async (text, values) => state.db!.query(text, values ? [...values] : []))
vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({ checkPermission: async () => true }))
vi.mock('../supabase/functions/_backend/utils/plan-gating.ts', () => ({ requirePaidPlan: async () => {} }))
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({ getPgClient: async () => wrapPglite(), closeClient: () => {} }))
vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  apikeyPrincipal: () => ({}),
  withRlsContext: async (_c: unknown, _p: unknown, fn: (db: unknown) => unknown) => fn(wrapPglite()),
}))
vi.mock('../supabase/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>()
  const validAppId = (s: string) => s.includes('.')
  return {
    ...actual,
    getEnv: () => '',
    isValidAppId: validAppId,
  }
})
const { recommendRelease } = await import('../supabase/functions/_backend/public/bundle/recommend.ts')

it('runs a recommendation HTTP flow against PostgreSQL and accounts for valid and invalid AI responses', async () => {
  const db = new PGlite()
  state.db = db
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.orgs (id uuid PRIMARY KEY);
      -- The columns of the shared appsRef / appVersionsRef bases the handler reads through.
      CREATE TABLE public.apps (app_id text, owner_org uuid, id uuid, user_id uuid, name text, icon_url text, last_version text,
        created_at timestamptz, updated_at timestamptz, retention bigint, default_upload_channel text, channel_device_count bigint,
        manifest_bundle_count bigint, rollout_channel_count bigint, expose_metadata boolean, allow_preview boolean,
        allow_device_custom_id boolean, need_onboarding boolean, existing_app boolean, created_from_onboarding boolean,
        onboarding_completed_at timestamptz, ios_store_url text, android_store_url text, build_timeout_seconds bigint,
        build_timeout_updated_at timestamptz, block_provider_infra_requests boolean, bundle_incompatible_alert text,
        serving_regions text[], serving_region_mode text);
      CREATE TABLE public.app_versions (id bigint, app_id text, name text, comment text, min_update_version text, owner_org uuid,
        user_id uuid, created_at timestamptz, updated_at timestamptz, deleted boolean, deleted_at timestamptz, external_url text,
        checksum text, session_key text, storage_provider text, native_packages jsonb[], r2_path text, link text,
        manifest_count integer, key_id text, cli_version text, created_by_apikey_rbac_id uuid);
      INSERT INTO public.orgs VALUES ('00000000-0000-4000-8000-000000000001');
      INSERT INTO public.apps (app_id, owner_org) VALUES ('com.example.release', '00000000-0000-4000-8000-000000000001');
      INSERT INTO public.app_versions (id, app_id, name, comment, min_update_version) VALUES (1, 'com.example.release', '1.2.3', 'Previous release', '1.0.0');`)
    await db.exec(await readFile(new URL('./fixtures/migrations/20261114013028_ai_release_usage.sql', import.meta.url), 'utf8'))
    const run = vi.fn().mockResolvedValue({ response: JSON.stringify({ nextVersion: '1.2.4', level: 'patch', reason: 'Fix', changelog: '- Fixed rendering' }) })
    // The router parses JSON before handing it to the command handler.
    const router = new Hono()
    router.post('/', async c => recommendRelease(c as never, await c.req.json(), { key: 'fake' } as never))
    const request = () => router.request('/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.release', changelog: true, context: { source: 'local', commits: 'fix: rendering', changes: 'index.ts', tags: '1.2.3', truncated: false } }),
    }, { AI: { run } })
    const first = await request()
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ nextVersion: '1.2.4', changelog: '- Fixed rendering' })
    expect(JSON.parse(run.mock.calls[0][1].messages[1].content).history).toEqual([{ name: '1.2.3', comment: 'Previous release', min_update_version: '1.0.0' }])
    await db.exec("INSERT INTO public.app_versions (id, app_id, name, comment, min_update_version) VALUES (2, 'com.example.release', '1.2.4', '', '1.0.0')")
    expect((await request()).status).toBe(502)
    const counts = await db.query('SELECT requests::int, successes::int, failures::int, changelog_requests::int FROM public.ai_release_usage_daily')
    expect(counts.rows).toEqual([{ requests: 2, successes: 1, failures: 1, changelog_requests: 2 }])
  }
  finally {
    await db.close()
    state.db = null
  }
}, 30000)
