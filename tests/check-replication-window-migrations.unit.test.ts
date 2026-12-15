import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkMigrationSql, runReplicationWindowCheck } from '../scripts/check-replication-window-migrations.ts'

const SCHEMAS = ['public', 'private', 'auth_cf', 'rbac_internal', 'pgmq']

async function messages(sql: string) {
  return (await checkMigrationSql(sql, SCHEMAS)).map(finding => finding.message)
}

describe('replication window migration rules', () => {
  it.each([
    ['ALTER TABLE public.apps ADD COLUMN IF NOT EXISTS note text'],
    ['CREATE TABLE public.new_table (id bigint PRIMARY KEY, name text NOT NULL)'],
    ['CREATE INDEX CONCURRENTLY IF NOT EXISTS apps_note_idx ON public.apps (note)'],
    ['ALTER TABLE public.apps DROP CONSTRAINT apps_note_check, ALTER COLUMN note DROP DEFAULT, ALTER COLUMN note DROP NOT NULL'],
    ['ALTER TABLE public.apps RENAME CONSTRAINT a TO b'],
    ['ALTER TYPE public.platform ADD VALUE IF NOT EXISTS \'web\''],
    ['ALTER TYPE public.platform ADD VALUE \'web\' BEFORE \'ios\'; ALTER TYPE public.platform ADD VALUE \'tv\' AFTER \'web\''],
    ['ALTER TYPE public.platform ADD VALUE \'web\' BEFORE \'\'; ALTER TYPE public.platform ADD VALUE \'RENAME VALUE\''],
    ['DO $$ BEGIN ALTER TYPE public.platform ADD VALUE \'web\' BEFORE \'\'; END $$'],
    ['DROP INDEX IF EXISTS public.apps_note_idx; DROP FUNCTION IF EXISTS public.old_fn(); DROP VIEW IF EXISTS public.v; DROP POLICY p ON public.apps'],
    ['CREATE OR REPLACE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN DELETE FROM public.apps; UPDATE public.orgs SET name = \'x\'; END $$'],
    ['CREATE FUNCTION public.g() RETURNS void LANGUAGE sql BEGIN ATOMIC INSERT INTO public.apps DEFAULT VALUES; END'],
    ['GRANT SELECT ON public.apps TO authenticated; COMMENT ON TABLE public.apps IS \'we drop and rename nothing here\''],
    ['SELECT cron.schedule(\'job\', \'* * * * *\', $$DELETE FROM public.apps$$)'],
    ['INSERT INTO cron.job_settings VALUES (1); UPDATE storage.buckets SET public = true; DELETE FROM extensions.x'],
    ['DROP TABLE IF EXISTS storage.old_objects; ALTER TABLE storage.objects DROP COLUMN legacy'],
    ['CREATE TEMP TABLE tmp AS SELECT 1; CREATE UNLOGGED TABLE public.outbox_copy AS SELECT 1; CREATE TABLE public.empty_copy AS SELECT * FROM public.apps WITH NO DATA'],
    ['CREATE MATERIALIZED VIEW public.mv AS SELECT 1'],
    ['DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = \'r\') THEN CREATE ROLE r; END IF; END $$'],
    ['ALTER VIEW public.v RENAME COLUMN a TO b; ALTER VIEW public.v RENAME TO v2'],
    ['DROP TYPE public.unused_enum; DROP SCHEMA IF EXISTS scratch CASCADE; ALTER SCHEMA scratch RENAME TO scratch2'],
    ['DO $$ DECLARE n int := 1; BEGIN IF n > 0 THEN n := n + 1; END IF; END $$'],
    ['DO $$ DECLARE t text; BEGIN t := \'pgmq.create(\'\'x\'\')\'; IF t = \'pgmq.create\' THEN NULL; END IF; END $$'],
    ['DO $$ DECLARE pgmq record; BEGIN SELECT now() AS created_at INTO pgmq; IF pgmq.created_at IS NULL THEN RAISE NOTICE \'%\', pgmq.created_at; END IF; END $$'],
  ])('allows additive or unreplicated SQL: %s', async (sql) => {
    expect(await messages(sql)).toEqual([])
  })

  it.each([
    ['DROP TABLE public.apps', 'DROP TABLE public.apps'],
    ['DROP TABLE IF EXISTS old_stuff CASCADE', 'DROP TABLE public.old_stuff'],
    ['DROP TABLE private.secrets', 'DROP TABLE private.secrets'],
    ['ALTER TABLE ONLY public.apps DROP COLUMN legacy', 'DROP COLUMN public.apps.legacy'],
    ['ALTER TABLE IF EXISTS "public"."apps" DROP legacy', 'DROP COLUMN public.apps.legacy'],
    ['ALTER TABLE public.apps RENAME COLUMN name TO title', 'RENAME COLUMN public.apps.name TO title'],
    ['ALTER TABLE apps RENAME TO applications', 'RENAME TABLE public.apps TO applications'],
    ['ALTER TABLE public.apps ALTER COLUMN size TYPE bigint', 'ALTER COLUMN public.apps.size TYPE'],
    ['ALTER TABLE public.apps ALTER size SET DATA TYPE bigint USING size::bigint', 'ALTER COLUMN public.apps.size TYPE'],
    ['ALTER TABLE public.apps SET SCHEMA archive', 'ALTER TABLE public.apps SET SCHEMA archive'],
    ['ALTER TABLE storage.things SET SCHEMA public', 'ALTER TABLE storage.things SET SCHEMA public'],
    ['ALTER TYPE public.platform RENAME VALUE \'ios\' TO \'iphone\'', 'ALTER TYPE public.platform RENAME VALUE \'ios\''],
    ['ALTER TYPE public.platform RENAME VALUE \'\' TO \'unset\'', 'ALTER TYPE public.platform RENAME VALUE \'\''],
    ['DO $$ BEGIN ALTER TYPE public.platform RENAME VALUE \'\' TO \'unset\'; END $$', 'ALTER TYPE public.platform RENAME VALUE \'\''],
    ['ALTER TYPE public.platform RENAME /* why */ VALUE \'ios\' TO \'iphone\'', 'ALTER TYPE public.platform RENAME VALUE \'ios\''],
    ['ALTER TYPE public.platform RENAME -- why\nVALUE \'\' TO \'unset\'', 'ALTER TYPE public.platform RENAME VALUE \'\''],
    ['DO $$ BEGIN ALTER TYPE public.platform RENAME /* why */ VALUE \'\' TO \'unset\'; END $$', 'ALTER TYPE public.platform RENAME VALUE \'\''],
    ['EXPLAIN ANALYZE CREATE TABLE public.snapshot AS SELECT 1 AS id', 'CREATE TABLE AS public.snapshot'],
    ['SELECT pgmq.create(\'on_app_create\')', 'pgmq.create() inserts into pgmq.meta'],
    ['DO $$ BEGIN IF pgmq.create_non_partitioned(\'new_queue\') IS NULL THEN NULL; END IF; END $$', 'pgmq.create_non_partitioned() inserts into pgmq.meta'],
    ['SELECT 1 AS id INTO public.snapshot UNION ALL SELECT 2', 'SELECT INTO public.snapshot'],
    ['SELECT INTO public.review_snapshot FROM public.review_source', 'SELECT INTO public.review_snapshot'],
    ['DO $$ DECLARE n boolean; BEGIN n := pgmq.create_non_partitioned(\'review_queue\') IS NULL; END $$', 'pgmq.create_non_partitioned() inserts into pgmq.meta'],
    ['DO $$ DECLARE "queue name" boolean; BEGIN "queue name" := pgmq.create_non_partitioned(\'new_queue\') IS NULL; END $$', 'pgmq.create_non_partitioned() inserts into pgmq.meta'],
    ['DO $$ DECLARE "queue name" boolean; BEGIN IF "queue name" = ANY (ARRAY[pgmq.create_non_partitioned(\'new_queue\') IS NULL]) THEN NULL; END IF; END $$', 'pgmq.create_non_partitioned() inserts into pgmq.meta'],
    ['DO $$ DECLARE ok boolean; BEGIN ok := "pgmq" . "create"(\'q\') IS NULL; END $$', 'pgmq.create() inserts into pgmq.meta'],
    ['DROP SCHEMA auth_cf CASCADE', 'DROP SCHEMA auth_cf'],
    ['DROP TYPE public.platform CASCADE', 'DROP TYPE public.platform CASCADE'],
    ['ALTER SCHEMA private RENAME TO archived', 'ALTER SCHEMA private RENAME TO archived'],
    ['ALTER TABLE public.http_dispatch_outbox SET LOGGED', 'ALTER TABLE public.http_dispatch_outbox SET LOGGED'],
    ['DO $$ BEGIN PERFORM pgmq.create_non_partitioned(\'on_app_create\'); END $$', 'pgmq.create_non_partitioned() inserts into pgmq.meta'],
    ['INSERT INTO public.plans (name) VALUES (\'pro\')', 'INSERT into public.plans'],
    ['INSERT INTO plans (name) VALUES (\'pro\') ON CONFLICT DO NOTHING', 'INSERT into public.plans'],
    ['UPDATE public.apps SET note = \'x\'', 'UPDATE of public.apps'],
    ['DELETE FROM pgmq.q_on_app_create', 'DELETE from pgmq.q_on_app_create'],
    ['MERGE INTO public.apps a USING public.orgs o ON a.owner_org = o.id WHEN MATCHED THEN DELETE', 'MERGE into public.apps'],
    ['TRUNCATE public.stats', 'TRUNCATE of public.stats'],
    ['COPY public.plans FROM STDIN', 'COPY into public.plans'],
    ['CREATE TABLE public.apps_copy AS SELECT * FROM public.apps', 'CREATE TABLE AS public.apps_copy'],
    ['SELECT * INTO private.snapshot FROM public.apps', 'SELECT INTO private.snapshot'],
    ['WITH gone AS (DELETE FROM public.apps RETURNING id) SELECT count(*) FROM gone', 'DELETE from public.apps'],
    ['SELECT 1 FROM (VALUES (1)) v; WITH x AS (UPDATE auth_cf.users SET email = lower(email) RETURNING 1) SELECT 1', 'UPDATE of auth_cf.users'],
  ])('rejects %s', async (sql, expected) => {
    const found = await messages(sql)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain(expected)
  })

  it('explains why contract changes and data changes are rejected', async () => {
    const [drop] = await messages('ALTER TABLE public.apps DROP COLUMN legacy')
    expect(drop).toContain('PlanetScale gets each migration before Supabase')
    expect(drop).toContain('wait for the switch')
    const [insert] = await messages('INSERT INTO public.plans DEFAULT VALUES')
    expect(insert).toContain('duplicate keys')
    expect(insert).toContain('once on Supabase')
  })

  it('looks inside DO blocks, including nested blocks and loops', async () => {
    const found = await messages(`
DO $do$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.apps LOOP
    IF r.id > 0 THEN
      BEGIN
        UPDATE public.apps SET note = 'x' WHERE id = r.id;
      END;
    END IF;
  END LOOP;
  ALTER TABLE public.apps DROP COLUMN legacy;
END
$do$;`)
    expect(found).toHaveLength(2)
    expect(found[0]).toContain('UPDATE of public.apps')
    expect(found[1]).toContain('DROP COLUMN public.apps.legacy')
  })

  it('allows PL/pgSQL SELECT INTO a variable inside DO blocks', async () => {
    expect(await messages('DO $$ DECLARE n int; BEGIN SELECT count(*) INTO n FROM public.apps; RAISE NOTICE \'%\', n; END $$')).toEqual([])
  })

  it('rejects dynamic SQL in DO blocks because it cannot be checked', async () => {
    const found = await messages('DO $$ BEGIN EXECUTE format(\'DROP TABLE %I\', \'apps\'); END $$')
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('dynamic SQL')
  })

  it('reports the line of the offending statement', async () => {
    const findings = await checkMigrationSql('-- header\nALTER TABLE public.apps ADD COLUMN a int;\n\n-- drop it\nALTER TABLE public.apps DROP COLUMN b;\n', SCHEMAS)
    expect(findings).toEqual([expect.objectContaining({ line: 5 })])
    const afterBlockComment = await checkMigrationSql('ALTER TABLE public.apps ADD COLUMN a int;\n/* header\n   more */\nDROP TABLE public.apps;\n', SCHEMAS)
    expect(afterBlockComment).toEqual([expect.objectContaining({ line: 4 })])
  })
})

describe('replication window check runner', () => {
  let dir = ''

  function setup(config: object, migrations: Record<string, string>) {
    dir = mkdtempSync(join(tmpdir(), 'capgo-replication-window-'))
    const migrationsDir = join(dir, 'migrations')
    mkdirSync(migrationsDir)
    const configPath = join(dir, 'replication-window.json')
    writeFileSync(configPath, JSON.stringify(config))
    for (const [name, sql] of Object.entries(migrations))
      writeFileSync(join(migrationsDir, name), sql)
    return { configPath, migrationsDir }
  }

  afterEach(() => {
    if (dir)
      rmSync(dir, { recursive: true, force: true })
  })

  const destructive = 'ALTER TABLE public.apps DROP COLUMN legacy;\n'
  const config = { active: true, checkAfter: '20261215170000', replicatedSchemas: SCHEMAS }

  it('does nothing while the window is not active', async () => {
    const { configPath, migrationsDir } = setup({ ...config, active: false }, { '20261216000000_drop.sql': destructive })
    const result = await runReplicationWindowCheck(configPath, migrationsDir)
    expect(result.ok).toBe(true)
    expect(result.output.join('\n')).toContain('not active')
  })

  it('fails new destructive migrations and names the file and line', async () => {
    const { configPath, migrationsDir } = setup(config, {
      '20261216000000_add.sql': 'ALTER TABLE public.apps ADD COLUMN note text;\n',
      '20261216000001_drop.sql': `-- remove legacy\n${destructive}`,
    })
    const result = await runReplicationWindowCheck(configPath, migrationsDir)
    expect(result.ok).toBe(false)
    const output = result.output.join('\n')
    expect(output).toContain('checking 2 migration(s)')
    expect(output).toMatch(/20261216000001_drop\.sql:2: DROP COLUMN public\.apps\.legacy/)
    expect(output).toContain('migrations must be additive only')
  })

  it('rejects the real cron scheduler singleton seed during the window', async () => {
    const file = '20261215180000_fix_cron_scheduler_and_stat_app_queue.sql'
    const sql = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8')
    const { configPath, migrationsDir } = setup(config, { [file]: sql })
    const result = await runReplicationWindowCheck(configPath, migrationsDir)
    expect(result.ok).toBe(false)
    expect(result.output.join('\n')).toMatch(/20261215180000_fix_cron_scheduler_and_stat_app_queue\.sql:\d+: INSERT into public\.cron_scheduler_state/)
    expect(result.output.join('\n')).toContain('duplicate keys stop the subscription')
  })

  it('ignores migrations at or before checkAfter', async () => {
    const { configPath, migrationsDir } = setup(config, {
      '20261215120000_baseline.sql': destructive,
      '20261215170000_last_before_window.sql': destructive,
      '20261216000000_add.sql': 'CREATE TABLE public.t (id int PRIMARY KEY);\n',
    })
    const result = await runReplicationWindowCheck(configPath, migrationsDir)
    expect(result.ok).toBe(true)
    expect(result.output.join('\n')).toContain('checking 1 migration(s)')
  })

  it('skips a file with an allow annotation and a reason, and fails one without a reason', async () => {
    const ok = setup(config, { '20261216000000_outbox.sql': '-- replication-window: allow http_dispatch_outbox is UNLOGGED, not published\nDELETE FROM public.http_dispatch_outbox;\n' })
    const allowed = await runReplicationWindowCheck(ok.configPath, ok.migrationsDir)
    expect(allowed.ok).toBe(true)
    expect(allowed.output.join('\n')).toContain('skipped by annotation (http_dispatch_outbox is UNLOGGED, not published)')
    rmSync(dir, { recursive: true, force: true })

    const bad = setup(config, { '20261216000000_outbox.sql': '-- replication-window: allow\nDELETE FROM public.http_dispatch_outbox;\n' })
    const missingReason = await runReplicationWindowCheck(bad.configPath, bad.migrationsDir)
    expect(missingReason.ok).toBe(false)
    expect(missingReason.output.join('\n')).toContain('needs a reason')
  })

  it('ignores an allow annotation that is not in the header comments', async () => {
    const { configPath, migrationsDir } = setup(config, { '20261216000000_text.sql': `SELECT $txt$\n-- replication-window: allow example\n$txt$;\n${destructive}` })
    const result = await runReplicationWindowCheck(configPath, migrationsDir)
    expect(result.ok).toBe(false)
    expect(result.output.join('\n')).toContain('DROP COLUMN public.apps.legacy')
  })

  it('fails on SQL that does not parse', async () => {
    const { configPath, migrationsDir } = setup(config, { '20261216000000_broken.sql': 'ALTER TABLE public.apps ADD COLUMN;\n' })
    const result = await runReplicationWindowCheck(configPath, migrationsDir)
    expect(result.ok).toBe(false)
    expect(result.output.join('\n')).toContain('could not parse the SQL')
  })

  it.each([
    [{ ...config, active: 'yes' }, '"active"'],
    [{ ...config, checkAfter: '2026' }, '"checkAfter"'],
    [{ ...config, replicatedSchemas: [] }, '"replicatedSchemas"'],
  ])('rejects an invalid config %#', async (bad, field) => {
    const { configPath, migrationsDir } = setup(bad, {})
    const result = await runReplicationWindowCheck(configPath, migrationsDir)
    expect(result.ok).toBe(false)
    expect(result.output.join('\n')).toContain(field)
  })

  it('keeps the committed config valid', async () => {
    const result = await runReplicationWindowCheck(join(process.cwd(), 'supabase', 'replication-window.json'), join(process.cwd(), 'supabase', 'migrations'))
    expect(result.ok).toBe(true)
  })
})
