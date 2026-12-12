import type { QueryCatalog, QueryColumn, QueryForeignKey, QueryFunction } from '../supabase/functions/_backend/private/console_query_sql'
import type { LegacyRestInput } from '../supabase/functions/_backend/private/legacy_cli_rest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PostgrestClient } from '@supabase/postgrest-js'
import { escapeLiteral } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/legacy_cli_manifest_warning/index.js'
import { SNIPPETS } from '../scripts/snippet/catalog'
import { consoleRoleSetupSql } from '../supabase/functions/_backend/private/console_query_run'
import { compileConsoleQuery, shapeConsoleQueryResult } from '../supabase/functions/_backend/private/console_query_sql'
import { legacyRestHeaders, legacyRestPlan, legacyRestResponse } from '../supabase/functions/_backend/private/legacy_cli_rest'
import { LEGACY_CLI_REST_RPCS, LEGACY_CLI_REST_TABLES } from '../supabase/functions/_backend/utils/legacy_cli_rest_allowlist'

function column(name: string, udt: string): QueryColumn {
  return { name, udt }
}

function key(name: string, sourceTable: string, sourceColumn: string, targetTable: string, targetColumn: string): QueryForeignKey {
  return { name, sourceTable, sourceColumn, targetTable, targetColumn, unique: false }
}

function fn(name: string, argNames: string[], argTypes: string[], returnsSet = false): QueryFunction {
  return { name, argNames, argTypes, returnsSet, returnsComposite: false, defaultCount: 0 }
}

const catalog: QueryCatalog = {
  columns: new Map([
    ['apps', [column('app_id', 'varchar'), column('owner_org', 'uuid'), column('default_upload_channel', 'varchar')]],
    ['app_versions', [column('id', 'int8'), column('name', 'varchar'), column('app_id', 'varchar'), column('created_at', 'timestamptz'), column('deleted', 'bool'), column('r2_path', 'varchar'), column('min_update_version', 'varchar'), column('native_packages', '_jsonb'), column('owner_org', 'uuid'), column('checksum', 'varchar')]],
    ['channels', [column('id', 'int8'), column('name', 'varchar'), column('app_id', 'varchar'), column('version', 'int8'), column('rollout_version', 'int8'), column('rollout_enabled', 'bool'), column('rollout_percentage_bps', 'int4'), column('public', 'bool'), column('disable_auto_update', 'text')]],
  ]),
  foreignKeys: [
    key('channels_version_fkey', 'channels', 'version', 'app_versions', 'id'),
    key('channels_rollout_version_fkey', 'channels', 'rollout_version', 'app_versions', 'id'),
  ],
  functions: [
    fn('exist_app_versions', ['appid', 'name_version'], ['varchar', 'varchar']),
    fn('get_app_versions', ['appid', 'name_version', 'apikey'], ['varchar', 'varchar', 'text']),
    fn('is_paying_org', ['orgid'], ['uuid']),
    fn('request_actor_user_id', [], []),
  ],
}

// The real supabase-js PostgREST client (the version old CLIs ship), recording
// what it sends to sb.capgo.app instead of reaching the network.
function recorder(reply: () => Response = () => new Response('[]', { headers: { 'content-type': 'application/json' } })) {
  const sent: LegacyRestInput[] = []
  const client = new PostgrestClient('https://sb.capgo.app/rest/v1', {
    headers: { capgkey: 'key-123' },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined
      sent.push({
        method: init?.method ?? 'GET',
        path: url.pathname.replace('/rest/v1/', ''),
        search: url.searchParams,
        accept: headers.get('accept'),
        prefer: headers.get('prefer'),
        body,
      })
      return reply()
    },
  })
  return { client, sent }
}

function flat(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

function compiled(input: LegacyRestInput) {
  const plan = legacyRestPlan(input)
  const query = compileConsoleQuery(catalog, plan.query)
  return { plan, query: { ...query, text: flat(query.text) } }
}

describe('legacy CLI PostgREST translation', () => {
  it('reads a channel with an embedded version as maybeSingle', async () => {
    const { client, sent } = recorder()
    await client.from('channels')
      .select('disable_auto_update, version ( id, name, min_update_version, native_packages )')
      .eq('name', 'production')
      .eq('app_id', 'com.demo.app')
      .maybeSingle()

    const { plan, query } = compiled(sent[0])
    expect(plan.verb).toBe('read')
    expect(query.text).toContain('FROM "public"."channels" AS t WHERE t."name" = $1::varchar AND t."app_id" = $2::varchar')
    expect(query.text).toContain('"app_versions"')
    expect(query.values).toEqual(['production', 'com.demo.app'])
    expect(query.cardinality).toBe('many')
  })

  it('reads the latest version with order, limit and a named foreign key embed', async () => {
    const { client, sent } = recorder()
    await client.from('app_versions').select('name').eq('app_id', 'com.demo.app').order('created_at', { ascending: false }).limit(1).maybeSingle()
    await client.from('channels').select('version:app_versions!channels_version_fkey( id, name, deleted )').eq('app_id', 'com.demo.app').eq('name', 'beta')

    const latest = compiled(sent[0]).query
    expect(latest.text).toContain('ORDER BY t."created_at" DESC LIMIT 1')
    const linked = compiled(sent[1]).query
    expect(linked.text).toContain('t."version"')
  })

  it('keeps an or filter and neq for the linked-channel check', async () => {
    const { client, sent } = recorder()
    await client.from('channels').select('id').eq('app_id', 'com.demo.app').neq('name', 'beta').or('version.eq.42,rollout_version.eq.42').limit(1)

    const { query } = compiled(sent[0])
    expect(query.text).toContain('t."name" <> $2::varchar')
    expect(query.text).toContain('(t."version" = $3::bigint OR t."rollout_version" = $4::bigint)')
    expect(query.values).toEqual(['com.demo.app', 'beta', '42', '42'])
  })

  it('reads one app with single()', async () => {
    const { client, sent } = recorder()
    await client.from('apps').select('default_upload_channel').eq('app_id', 'com.demo.app').single()

    const { plan, query } = compiled(sent[0])
    expect(plan.object).toBe(true)
    expect(query.cardinality).toBe('one')
  })

  it('upserts a version on name,app_id without returning rows, ignoring the filters', async () => {
    const { client, sent } = recorder()
    await client.from('app_versions')
      .upsert({ app_id: 'com.demo.app', name: '1.0.0', checksum: 'abc', native_packages: [{ name: 'x', version: '1' }] }, { onConflict: 'name,app_id' })
      .eq('app_id', 'com.demo.app')
      .eq('name', '1.0.0')

    const { plan, query } = compiled(sent[0])
    expect(plan.verb).toBe('insert')
    expect(plan.representation).toBe(false)
    expect(query.minimal).toBe(true)
    expect(query.text).toMatch(/^INSERT INTO "public"\."app_versions" \("app_id", "name", "checksum", "native_packages"\) VALUES .* ON CONFLICT \("name", "app_id"\) DO UPDATE SET "checksum" = EXCLUDED\."checksum", "native_packages" = EXCLUDED\."native_packages"$/)
    expect(query.text).not.toContain('WHERE')
  })

  it('updates the uploaded r2_path with filters and no representation', async () => {
    const { client, sent } = recorder()
    await client.from('app_versions').update({ r2_path: 'orgs/o/apps/a/1.0.0.zip' }).eq('name', '1.0.0').eq('app_id', 'com.demo.app')

    const { plan, query } = compiled(sent[0])
    expect(plan.verb).toBe('update')
    expect(query.text).toBe('UPDATE "public"."app_versions" AS t SET "r2_path" = $3::varchar WHERE t."name" = $1::varchar AND t."app_id" = $2::varchar')
    expect(query.values).toEqual(['1.0.0', 'com.demo.app', 'orgs/o/apps/a/1.0.0.zip'])
  })

  it('calls scalar RPCs with named arguments', async () => {
    const { client, sent } = recorder()
    await client.rpc('exist_app_versions', { appid: 'com.demo.app', name_version: '1.0.0' }).single()
    await client.rpc('get_app_versions', { apikey: 'key-123', name_version: '1.0.0', appid: 'com.demo.app' }).single()
    await client.rpc('request_actor_user_id')

    const exists = compiled(sent[0])
    expect(exists.plan.verb).toBe('rpc')
    expect(exists.plan.object).toBe(true)
    expect(exists.query.text).toBe('SELECT to_jsonb(public."exist_app_versions"("appid" => $1::varchar, "name_version" => $2::varchar)) AS data')
    expect(compiled(sent[1]).query.text).toBe('SELECT to_jsonb(public."get_app_versions"("appid" => $1::varchar, "name_version" => $2::varchar, "apikey" => $3::text)) AS data')
    expect(compiled(sent[2]).query.text).toBe('SELECT to_jsonb(public."request_actor_user_id"()) AS data')
  })

  it('refuses tables and RPCs outside the old CLI allowlist', () => {
    const base = { search: new URLSearchParams(), accept: null, prefer: null, body: undefined }
    expect(() => legacyRestPlan({ ...base, method: 'GET', path: 'devices' })).toThrow('public.devices')
    expect(() => legacyRestPlan({ ...base, method: 'POST', path: 'rpc/is_allowed_capgkey' })).toThrow('public.is_allowed_capgkey')
  })
})

describe('legacy CLI PostgREST responses', () => {
  const read = legacyRestPlan({ method: 'GET', path: 'channels', search: new URLSearchParams('select=id'), accept: null, prefer: null, body: undefined })

  it('answers reads as a JSON array with a Content-Range', () => {
    const response = legacyRestResponse(read, { data: [{ id: 1 }, { id: 2 }], error: null, count: null, status: 200 })
    expect(response).toEqual({ status: 200, body: '[{"id":1},{"id":2}]', headers: { 'content-type': 'application/json; charset=utf-8', 'content-range': '0-1/*' } })
  })

  it('answers a write without representation as 201 or 204 with no body', () => {
    const insert = legacyRestPlan({ method: 'POST', path: 'app_versions', search: new URLSearchParams(), accept: null, prefer: null, body: { name: 'x' } })
    const update = legacyRestPlan({ method: 'PATCH', path: 'app_versions', search: new URLSearchParams('name=eq.x'), accept: null, prefer: null, body: { deleted: true } })
    const done = { data: null, error: null, count: null, status: 200 }
    expect(legacyRestResponse(insert, done)).toMatchObject({ status: 201, body: null })
    expect(legacyRestResponse(update, done)).toMatchObject({ status: 204, body: null })
  })

  it('keeps a scalar RPC answer and unwraps a one-row set for single()', () => {
    const rpc = legacyRestPlan({ method: 'POST', path: 'rpc/is_paying_org', search: new URLSearchParams(), accept: 'application/vnd.pgrst.object+json', prefer: null, body: { orgid: 'o' } })
    expect(legacyRestResponse(rpc, { data: true, error: null, count: null, status: 200 }).body).toBe('true')
    expect(legacyRestResponse(rpc, { data: null, error: null, count: null, status: 200 }).body).toBe('null')
    expect(legacyRestResponse(rpc, { data: [{ id: 1 }], error: null, count: null, status: 200 }).body).toBe('{"id":1}')
    expect(legacyRestResponse(rpc, { data: [], error: null, count: null, status: 200 })).toMatchObject({ status: 406 })
  })

  it('answers errors in the PostgREST error shape', () => {
    const response = legacyRestResponse(read, { data: null, error: { code: '42501', message: 'permission denied', details: null }, count: null, status: 401 })
    expect(response.status).toBe(401)
    expect(JSON.parse(response.body!)).toEqual({ code: '42501', details: null, hint: null, message: 'permission denied' })
  })

  it('decodes into what supabase-js returns', async () => {
    const shaped = shapeConsoleQueryResult(compileConsoleQuery(catalog, legacyRestPlan({ method: 'GET', path: 'apps', search: new URLSearchParams('select=default_upload_channel&app_id=eq.a'), accept: 'application/vnd.pgrst.object+json', prefer: null, body: undefined }).query), [{ row: { default_upload_channel: 'production' } }])
    const plan = legacyRestPlan({ method: 'GET', path: 'apps', search: new URLSearchParams('select=default_upload_channel&app_id=eq.a'), accept: 'application/vnd.pgrst.object+json', prefer: null, body: undefined })
    const answer = legacyRestResponse(plan, shaped)
    const { client } = recorder(() => new Response(answer.body, { status: answer.status, headers: answer.headers }))
    const { data, error } = await client.from('apps').select('default_upload_channel').eq('app_id', 'a').single()
    expect(error).toBeNull()
    expect(data).toEqual({ default_upload_channel: 'production' })
  })
})

describe('legacy CLI identity', () => {
  it('passes only the CLI API key to SQL as request.headers', () => {
    expect(legacyRestHeaders('key-123')).toEqual({ capgkey: 'key-123' })
    expect(legacyRestHeaders(undefined)).toEqual({})
    const evil = 'k\'); SET LOCAL ROLE postgres; --'
    const setup = consoleRoleSetupSql({ role: 'anon', headers: legacyRestHeaders(evil) })
    expect(setup).toContain(`pg_catalog.set_config('request.headers', ${escapeLiteral(JSON.stringify({ capgkey: evil }))}, true)`)
    expect(setup.split('\n').filter(line => line.startsWith('SET LOCAL ROLE'))).toEqual(['SET LOCAL ROLE anon;'])
  })
})

describe('legacy CLI PostgREST routing on sb.capgo.app', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const paths = [
    ...[...LEGACY_CLI_REST_TABLES].map(name => `/rest/v1/${name}`),
    ...[...LEGACY_CLI_REST_RPCS].map(name => `/rest/v1/rpc/${name}`),
  ]

  it.each(paths)('sends %s to the API with method, headers, query and body', async (path) => {
    const origin = vi.fn(async (_input: RequestInfo | URL) => new Response('[]'))
    vi.stubGlobal('fetch', origin)

    await snippet.fetch(new Request(`https://sb.capgo.app${path}?select=id&app_id=eq.a`, {
      method: 'POST',
      headers: { capgkey: 'key-123', authorization: 'Bearer anon', apikey: 'anon', prefer: 'return=representation', 'content-type': 'application/json' },
      body: '{"orgid":"o"}',
    }))

    const forwarded = origin.mock.calls[0][0] as Request
    expect(forwarded.url).toBe(`https://api.capgo.app/private/legacy_cli/rest/v1${path.slice('/rest/v1'.length)}?select=id&app_id=eq.a`)
    expect(forwarded.method).toBe('POST')
    expect(forwarded.headers.get('capgkey')).toBe('key-123')
    expect(forwarded.headers.get('prefer')).toBe('return=representation')
    expect(await forwarded.text()).toBe('{"orgid":"o"}')
  })

  it.each([
    ['a table outside the allowlist', 'https://sb.capgo.app/rest/v1/devices', { capgkey: 'key-123', apikey: 'sb_publishable_x', authorization: 'Bearer sb_publishable_x' }],
    ['an RPC outside the allowlist', 'https://sb.capgo.app/rest/v1/rpc/is_allowed_capgkey', { capgkey: 'key-123', apikey: 'sb_publishable_x' }],
    ['an allowlisted path without a Capgo API key', 'https://sb.capgo.app/rest/v1/apps', { apikey: 'sb_publishable_x' }],
    ['a user session', 'https://sb.capgo.app/rest/v1/apps', { capgkey: 'key-123', apikey: 'sb_publishable_x', authorization: 'Bearer user-session' }],
    ['the PostgREST root', 'https://sb.capgo.app/rest/v1/', {}],
  ])('answers %s with a PostgREST 403 and never reaches Supabase', async (_label, url, headers) => {
    const origin = vi.fn(async (_input: RequestInfo | URL) => Response.json([]))
    vi.stubGlobal('fetch', origin)
    const response = await snippet.fetch(new Request(url, { headers }))
    expect(origin).not.toHaveBeenCalled()
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: '42501', hint: null, details: null, message: expect.stringContaining('npx @capgo/cli@latest') })
  })

  it.each(['/rest/v1/devices', '/rest/v1/apps', '/rest/v1/rpc/get_orgs_v7'])('passes %s with the secret key to hosted PostgREST', async (path) => {
    const origin = vi.fn(async (_input: RequestInfo | URL) => Response.json([]))
    vi.stubGlobal('fetch', origin)
    const request = new Request(`https://sb.capgo.app${path}`, { headers: { apikey: 'sb_secret_x', authorization: 'Bearer sb_secret_x', capgkey: 'key-123' } })
    await snippet.fetch(request)
    expect(origin).toHaveBeenCalledWith(request)
  })

  it('answers the old CLI through the real PostgREST client when a path is closed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => snippet.fetch(new Request(input, init))))
    const client = new PostgrestClient('https://sb.capgo.app/rest/v1', { headers: { capgkey: 'key-123', apikey: 'sb_publishable_x', authorization: 'Bearer sb_publishable_x' } })
    const { error, status } = await client.from('devices').select('device_id')
    expect(status).toBe(403)
    expect(error).toMatchObject({ code: '42501', message: expect.stringContaining('npx @capgo/cli@latest') })
  })

  it('keeps the legacy manifest warning when the warnings RPC is answered by the API', async () => {
    const origin = vi.fn(async (_input: RequestInfo | URL) => Response.json([]))
    vi.stubGlobal('fetch', origin)

    const response = await snippet.fetch(new Request('https://sb.capgo.app/rest/v1/rpc/get_organization_cli_warnings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', capgkey: 'key-123' },
      body: JSON.stringify({ orgid: 'o', cli_version: '7.12.0' }),
    }))

    expect((origin.mock.calls[0][0] as Request).url).toBe('https://api.capgo.app/private/legacy_cli/rest/v1/rpc/get_organization_cli_warnings')
    expect((await response.json() as Array<{ code: string }>).map(warning => warning.code)).toEqual(['legacy_manifest_upload'])
  })

  it('sends every sb.capgo.app PostgREST path to the snippet, which lists the same paths as the API', () => {
    const rule = SNIPPETS.find(item => item.name === 'legacy_cli_manifest_warning')?.rule?.expression ?? ''
    expect(rule).toContain('(http.host eq "sb.capgo.app" and starts_with(http.request.uri.path, "/rest/v1/"))')
    const source = readFileSync(join(import.meta.dirname, '../cloudflare_workers/legacy_cli_manifest_warning/index.js'), 'utf8')
    const listed = (name: string) => [...(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`).exec(source)?.[1] ?? '').matchAll(/'([a-z0-9_]+)'/g)].map(match => match[1])
    expect(listed('LEGACY_REST_TABLES')).toEqual([...LEGACY_CLI_REST_TABLES])
    expect(listed('LEGACY_REST_RPCS')).toEqual([...LEGACY_CLI_REST_RPCS])
  })
})
