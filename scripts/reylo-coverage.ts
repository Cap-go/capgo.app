import type { TemplateExpression } from 'typescript'
import { BUNDLE_SUMMARY_COLUMNS } from '../supabase/functions/shared/bundle-columns.ts'
import { webhookPublicSelect } from '../supabase/functions/_backend/public/webhooks/response.ts'

export interface DynamicTemplate {
  location: string
  node: TemplateExpression
}

type Parts = Record<string, string | readonly string[]>

// Substitute only the declared syntax holes. The SQL around them comes from
// the production template, so a misspelled column is still sent to PostgreSQL.
export function expandTemplate(node: TemplateExpression, parts: Parts): string[] {
  let queries = [node.head.text]
  for (const { expression, literal } of node.templateSpans) {
    const key = expression.getText()
    if (!Object.hasOwn(parts, key))
      return []
    const values = parts[key]
    const choices = typeof values === 'string' ? [values] : values
    queries = queries.flatMap(prefix => choices.map(value => prefix + value + literal.text))
  }
  return queries
}

export function validateAnalytics(sql: string) {
  const datasets = Array.from(sql.matchAll(/\bFROM\s+([\w.]+)/gi), m => m[1])
  if (!/^\s*SELECT\b/i.test(sql) || !datasets.length
    || datasets.some(name => !['device_info', 'app_log', 'device_usage', 'version_usage'].includes(name))
    || /\b(?:undefined|NaN)\b|\$\{|\$\d+|;/.test(sql))
    throw new Error('Invalid Analytics Engine query fixture')
}

// A CTE or subquery is covered only when its literal segments actually occur
// in order in a complete statement produced by the corresponding builder.
export function containsTemplate(node: TemplateExpression, sql: string) {
  // A bare SELECT with one arbitrary hole is not evidence that the builder
  // emitted this template. The session settings list has its own known shape.
  if (node.templateSpans.length === 1 && !node.templateSpans[0].literal.text.trim()
    && /^\s*SELECT\s*$/i.test(node.head.text))
    return node.templateSpans[0].expression.getText() === "parts.join(', ')" && sql.startsWith('SELECT pg_catalog.set_config(')
  let offset = 0
  for (const chunk of [node.head.text, ...node.templateSpans.map(span => span.literal.text)]) {
    const at = sql.indexOf(chunk, offset)
    if (at < 0)
      return false
    offset = at + chunk.length
  }
  return true
}

export function coverTemplates(
  templates: DynamicTemplate[],
  builders: Record<string, string[]>,
  analytics: Record<string, string[]>,
  expand: (file: string, node: TemplateExpression) => string[],
) {
  const cases: { location: string, sql: string }[] = []
  const report: string[] = []
  const missing: string[] = []
  let cloudflare = 0
  let composed = 0
  for (const statement of Object.values(analytics).flat())
    validateAnalytics(statement)
  for (const { location, node } of templates) {
    const file = node.getSourceFile().fileName.replace('supabase/functions/_backend/', '')
    if (analytics[file]?.some(sql => containsTemplate(node, sql))) {
      report.push('Analytics Engine ' + location)
      cloudflare++
      continue
    }
    if (builders[file]?.some(sql => containsTemplate(node, sql))) {
      report.push('PostgreSQL builder ' + location)
      composed++
      continue
    }
    const variants = expand(file, node)
    if (!variants.length)
      missing.push(location)
    report.push('PostgreSQL variants (' + variants.length + ') ' + location)
    for (const sql of variants)
      cases.push({ location, sql })
  }
  if (missing.length)
    throw new Error('Uncovered dynamic SQL templates:\n' + missing.join('\n'))
  return { cases, report, cloudflare, composed, postgres: templates.length - cloudflare }
}

function combinations(columns: string[]) {
  return columns.reduce<string[][]>((sets, column) => [...sets, ...sets.map(set => [...set, column])], [[]])
}

function assignments(columns: string[], start: number) {
  return combinations(columns).slice(1).map(set => set.map((column, i) => `"${column}" = $${i + start}`).join(', '))
}

function usageCases(node: TemplateExpression, deviceFilters: string[]): Parts[] {
  const text = node.getText()
  if (text.includes('namedArgs.join')) {
    const args = 'p_app_id => $1, p_period_start => $2, p_period_end => $3'
    return [
      { fn: ['read_device_usage', 'read_bandwidth_usage', 'read_version_usage'], "namedArgs.join(', ')": args },
      { fn: 'read_version_usage', "namedArgs.join(', ')": [args + ', p_channel_name => $4', args + ', p_channel_id => $4'] },
    ]
  }
  if (text.includes('quoteIdent(column)')) {
    return [{ 'quoteIdent(column)': text.includes('public.orgs')
      ? ['require_apikey_expiration', 'enforce_hashed_api_keys']
      : ['mau_exceeded', 'storage_exceeded'] }]
  }
  const action = 'AND action = ANY($4::public.stats_action[])'
  return [{
    fn: ['read_native_version_usage', 'read_native_active_devices_summary', 'read_native_daily_platform_active'],
    where: deviceFilters,
    orderBy: ['device_id ASC', 'updated_at ASC, device_id ASC', 'updated_at DESC, device_id ASC'],
    'values.length': '3',
    'devicesOffsetClause(params.offset)': ['', 'OFFSET 10'],
    "assignments.join(', ')": 'version = $1, public = $2',
    'values.length - 2': '3',
    'values.length - 1': '4',
    "clauses.join(' AND ')": ['app_id = $1', 'app_id = $1 AND device_id = $2'],
    "orderBy.length ? ` ORDER BY ${orderBy.join(', ')}` : ''": ['', ' ORDER BY created_at DESC'],
    limit: '100',
    extraFilter: ['', action, 'AND version_name = $4', action + ' AND version_name = $5'],
    userFilter: ['', ' AND user_id = $2'],
  }]
}

export async function coverageCases(queueNames: string[]) {
  const { PUBLIC_SELECT_SQL } = await import('../supabase/functions/_backend/public/apikey/put.ts')
  const { PROFILE_COLUMNS, UPDATABLE_COLUMNS } = await import('../supabase/functions/_backend/public/user/index.ts')
  const { APIKEY_DELETE_TABLES, ADMIN_DELETE_TABLES } = await import('../supabase/functions/_backend/public/app/delete.ts')
  const { CLI_CHANNEL_SELECT } = await import('../supabase/functions/_backend/private/cli/index.ts')
  const { UPDATABLE_PROVIDER_COLUMNS } = await import('../supabase/functions/_backend/private/sso/providers.ts')
  const { CHANNEL_PATCH_COLUMNS } = await import('../supabase/functions/_backend/triggers/cron_rollout_auto_pause.ts')
  const { STRIPE_INFO_SYNC_COLUMNS } = await import('../supabase/functions/_backend/utils/stripe.ts')
  const { buildDevicesSqlWhere } = await import('../supabase/functions/_backend/utils/supabase.ts')
  const { VERSION_COMPARE_OPS } = await import('../supabase/functions/_backend/utils/versionCompare.ts')
  const app = { app_id: 'com.example.test' }
  const filters = {
    ...app,
    deviceIds: ['fixture'],
    customIds: ['custom'],
    search: 'test',
    version_name: ['1.0', '2.0'],
    default_channel: 'test',
    installSources: ['test'],
    updated_at_gt: '2026-01-01',
    updated_at_lte: '2026-01-02',
    cursor: '2026-01-01|fixture',
  }
  const deviceFilters = [
    buildDevicesSqlWhere(app, false).where,
    buildDevicesSqlWhere({ ...app, search: 'test', version_name: '1.0', platform: 'ios' }, false).where,
    buildDevicesSqlWhere(filters, true).where,
    ...(['asc', 'desc'] as const).map(sortable => buildDevicesSqlWhere({ ...filters, order: [{ key: 'updated_at', sortable }] }, false).where),
    ...VERSION_COMPARE_OPS.map(op => buildDevicesSqlWhere({ ...app, version_name_compare: { op, value: '1.2' }, os_version_compare: { op, value: '15' } }, false).where),
  ]
  const byFile: Record<string, Parts[]> = {
    'files/preview.ts': [{ columns: ['id, name, checksum, session_key, manifest_count, r2_path, external_url', 'id, session_key, manifest_count'] }],
    'private/accept_invitation.ts': [false, true].map((invite) => {
      const fields = ['id', 'email', 'first_name', 'last_name', 'country', 'enable_notifications', 'opt_for_newsletters']
      if (invite)
        fields.push('created_via_invite')
      return { "columns.join(', ')": fields.join(', '), "columns.map((_, i) => `$${i + 1}`).join(', ')": fields.map((_, i) => '$' + (i + 1)).join(', ') }
    }),
    'private/cli/index.ts': [{
      call: ['public.request_actor_user_id()', 'public.get_organization_cli_warnings(orgid => $1, cli_version => $2)', 'public.request_actor_email_adress()', 'public.has_2fa_enabled()'],
      CLI_CHANNEL_SELECT,
      "filters.join(' AND ')": combinations(['ch.name = $2', '(ch.version = $3 OR ch.rollout_version = $3)']).map(filters => ['ch.app_id = $1', ...filters].join(' AND ')),
      CHANNELS_PAGE_SIZE: '1000',
      MANIFEST_PAGE_SIZE: '1000',
      from: ['0', '1000'],
    }],
    'private/credits.ts': [{
      columns: 'id, grant_id, balance_after',
      "paymentIntentId ? ' OR source_ref->>\\'paymentIntentId\\' = $4' : ''": ['', " OR source_ref->>'paymentIntentId' = $4"],
    }],
    'private/sso/providers.ts': [{ setClause: assignments([...UPDATABLE_PROVIDER_COLUMNS], 2) }],
    'public/apikey/put.ts': [{ PUBLIC_SELECT_SQL, setSql: assignments(['name', 'expires_at'], 3) }],
    'public/apikey/scope.ts': [{ 'apiKeySelectColumns(columns)': ['*', PUBLIC_SELECT_SQL], 'filter.column': ['id', 'key'] }],
    'public/app/delete.ts': [{ table: [...APIKEY_DELETE_TABLES, ...ADMIN_DELETE_TABLES] }],
    'public/app/put.ts': [{
      "columns.map(column => `\"${column}\" = p.\"${column}\"`).join(', ')": ['name', 'icon_url', 'retention', 'expose_metadata', 'allow_device_custom_id', 'need_onboarding', 'existing_app', 'block_provider_infra_requests', 'device_data_collection', 'allow_preview', 'build_timeout_seconds', 'default_upload_channel', 'bundle_incompatible_alert', 'ios_store_url', 'android_store_url', 'serving_regions', 'serving_region_mode'].map(col => `"${col}" = p."${col}"`),
    }],
    'public/build/upload.ts': [{ columns: ['status, upload_expires_at', 'app_id, owner_org, builder_job_id, upload_path, upload_expires_at, status, uses_stored_credentials'] }],
    'public/bundle/get.ts': [{
      columns: ['*', BUNDLE_SUMMARY_COLUMNS],
      "conditions.join(' AND ')": combinations(['deleted = false', 'name = $2', 'id = $3']).map(filters => ['app_id = $1', ...filters].join(' AND ')),
    }],
    'public/bundle/update_metadata.ts': [{ "columns.map((column, i) => `${column} = $${i + 3}`).join(', ')": assignments(['link', 'comment'], 3) }],
    'public/bundle/upsert.ts': [{
      "columns.join(', ')": 'name, app_id, checksum',
      conflict: ['', ' ON CONFLICT (name, app_id) DO UPDATE SET checksum = EXCLUDED.checksum'],
      "columns.map(column => `${column} = source.${column}`).join(', ')": 'checksum = source.checksum, comment = source.comment',
    }],
    'public/organization/audit.ts': [{
      where: combinations(['table_name = $2', 'operation = $3']).map(filters => ['org_id = $1', ...filters].join(' AND ')),
      'params.length + 1': '4',
      'params.length + 2': '5',
    }],
    'public/queue_health.ts': [{ queueName: queueNames }],
    'public/user/index.ts': [...UPDATABLE_COLUMNS.map(column => column + ' = $1'), "email_preferences = COALESCE(email_preferences, '{}'::jsonb) || $1::jsonb"]
      .map(value => ({ PROFILE_COLUMNS, "assignments.join(', ')": value, 'params.length': '2' })),
    'public/webhooks/deliveries.ts': [{ where: ['webhook_id = $1', 'webhook_id = $1 AND status = $2'], 'filterParams.length + 1': '3', 'filterParams.length + 2': '4' }],
    'public/webhooks/put.ts': [{ webhookPublicSelect, "columns.map((column, index) => `${column} = $${index + 2}`).join(', ')": assignments(['name', 'url', 'events', 'enabled', 'delivery_version'], 2) }],
    'triggers/cron_rollout_auto_pause.ts': [{ assignments: [...CHANNEL_PATCH_COLUMNS].map(column => column + ' = $3') }],
    'triggers/on_app_delete.ts': [{ table: ['app_versions_meta', 'daily_version', 'version_usage', 'channel_devices', 'channels', 'devices', 'org_users', 'deploy_history', 'app_versions'] }],
    'triggers/on_channel_update.ts': [{ scope: ['ios', 'android', 'electron'] }],
    'triggers/queue_consumer.ts': [{ rowValues: "ROW(1::bigint, 'fixture'::varchar, 'queue'::varchar)::message_update" }],
    'utils/stripe.ts': [{ assignments: [...STRIPE_INFO_SYNC_COLUMNS].map(column => column + ' = $2') }],
    'utils/pg_rls.ts': [{ text: ['SELECT id FROM public.apps', 'DELETE FROM public.apps WHERE app_id = $1 RETURNING *'] }],
    'utils/plans.ts': [{ query: 'SELECT * FROM public.plans' }],
  }
  return (file: string, node: TemplateExpression) => {
    const cases = file === 'utils/supabase.ts' ? usageCases(node, deviceFilters) : byFile[file] ?? []
    return cases.flatMap(parts => expandTemplate(node, parts))
  }
}

export async function builderStatements() {
  const { dailyMauSql, dailyVersionSql } = await import('../supabase/functions/_backend/triggers/cron_stat_app.ts')
  const bundle = await import('../supabase/functions/_backend/private/bundle_install_stats.ts')
  const delivery = await import('../supabase/functions/_backend/private/update_delivery_stats.ts')
  const native = await import('../supabase/functions/_backend/private/native_observe_stats.ts')
  const { planStatusSql } = await import('../supabase/functions/_backend/private/cli/index.ts')
  const { rlsContextSql } = await import('../supabase/functions/_backend/utils/pg_rls.ts')
  const { buildInsertSql, buildUpsertSql } = await import('../supabase/functions/_backend/utils/supabase.ts')
  const { consoleRoleSetupSql } = await import('../supabase/functions/_backend/private/console_query_run.ts')
  const { buildOrganizationUpdateQuery, ORGANIZATION_UPDATE_COLUMNS } = await import('../supabase/functions/_backend/public/organization/put.ts')
  const { buildStripeInfoUpdateStatement, STRIPE_INFO_TRANSACTION_COLUMNS } = await import('../supabase/functions/_backend/triggers/stripe_event.ts')
  const fixture = '00000000-0000-4000-8000-000000000001'
  return {
    'triggers/cron_stat_app.ts': [dailyMauSql, dailyVersionSql],
    'public/organization/put.ts': [
      buildOrganizationUpdateQuery(fixture, {}).query,
      ...Object.keys(ORGANIZATION_UPDATE_COLUMNS).map(column =>
        buildOrganizationUpdateQuery(fixture, { [column]: null }, { expectedCurrentName: 'fixture' }).query),
    ],
    'triggers/stripe_event.ts': STRIPE_INFO_TRANSACTION_COLUMNS.map(column => {
      const statement = buildStripeInfoUpdateStatement('fixture', { [column]: null })
      if (!statement)
        throw new Error('No Stripe assignment for ' + column)
      return statement.text
    }),
    'private/bundle_install_stats.ts': [true, false].flatMap(filter => [bundle.buildSuccessRateQuery(filter), bundle.buildInstallTimingQuery(filter)]),
    'private/update_delivery_stats.ts': [delivery.buildStatsQuery('app'), delivery.buildStatsQuery('org')],
    'private/native_observe_stats.ts': [
      native.dailyStatsQuery,
      native.actionStatsQuery,
      native.overviewStatsQuery,
      native.buildVersionStatsQuery('version'),
      native.buildVersionStatsQuery('version_platform'),
      native.buildVersionStatsQuery('version_platform_channel'),
    ],
    'private/cli/index.ts': [undefined, 'com.example.test'].flatMap(id => [planStatusSql('all', id), planStatusSql('upload', id)]),
    'private/console_query_run.ts': [
      consoleRoleSetupSql({ role: 'authenticated', claims: { sub: fixture } }),
      consoleRoleSetupSql({ role: 'anon' }),
    ],
    'utils/pg_rls.ts': [
      rlsContextSql({ kind: 'service' }),
      rlsContextSql({ kind: 'jwt', userId: fixture }),
      rlsContextSql({ kind: 'apikey', apikey: 'fixture' }),
      rlsContextSql({ kind: 'anon' }),
    ],
    'utils/supabase.ts': [
      buildInsertSql('public.bandwidth_usage', { device_id: '', app_id: '', file_size: 1 }),
      buildInsertSql('public.version_usage', { version_name: '', app_id: '', action: '', channel_name: null, channel_id: null }),
      buildInsertSql('public.device_usage', { device_id: '', app_id: '', org_id: fixture, platform: '', version_build: '' }),
      buildInsertSql('public.stats', { app_id: '', created_at: '', metadata: null, device_id: '', action: '', version_name: '' }),
      buildUpsertSql('public.devices', { device_id: '', app_id: '', updated_at: '', platform: 'ios', version_name: '', is_prod: false, is_emulator: false, default_channel: null }, ['device_id', 'app_id']),
      buildUpsertSql('public.channel_devices', { device_id: '', app_id: '', channel_id: 1 }, ['app_id', 'device_id']),
    ].map(result => result.text),
  }
}

export async function analyticsStatements(): Promise<Record<string, string[]>> {
  const { buildStatsInsightsCFQueries } = await import('../supabase/functions/_backend/plugin_runtime/utils/appLogSampling.ts')
  const { releaseLiveTestUtils: release } = await import('../supabase/functions/_backend/private/release_live.ts')
  const todo = await import('../supabase/functions/_backend/utils/app_onboarding_todo_evidence.ts')
  const population = await import('../supabase/functions/_backend/utils/channel_impact_population.ts')
  const rollout = await import('../supabase/functions/_backend/utils/cloudflare_rollout_stats.ts')
  const { buildPublicLiveUpdateQueries } = await import('../supabase/functions/_backend/utils/public_live_update_metrics.ts')
  const appId = 'com.example.test'
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2026-01-02T00:00:00Z')
  const channel = { name: 'test', id: 1 }
  const candidates = [{ appId, createdAt: start.toISOString(), onboarding: {}, ownerOrg: 'fixture' }]
  const windows = [{ appId, channel, versionName: '1.0', start: start.toISOString() }]
  return {
    'plugin_runtime/utils/appLogSampling.ts': Object.values(buildStatsInsightsCFQueries("index1 = 'com.example.test'")),
    'private/release_live.ts': [
      release.buildSeriesQueryCF(appId, '1.0', +start, +end, 60, channel),
      release.buildFailuresQueryCF(appId, '1.0', +start, +end, channel),
      release.buildFailedDevicesQueryCF(appId, '1.0', +start, +end, channel),
    ],
    'utils/app_onboarding_todo_evidence.ts': [todo.buildTodoDeviceQuery(candidates, +start), todo.buildTodoSetQuery(candidates, +start)],
    'utils/channel_impact_population.ts': [
      population.buildChannelPopulationCFQuery(appId, channel.name, undefined, start),
      population.buildChannelPopulationCountCFQuery(appId, channel.name, undefined, start),
    ],
    'utils/cloudflare_rollout_stats.ts': [rollout.buildRolloutVersionTotalsCFQuery(windows, end.toISOString()), rollout.buildRolloutLegacyFailsCFQuery(windows, end.toISOString())],
    'utils/public_live_update_metrics.ts': Object.values(buildPublicLiveUpdateQueries(end)),
  }
}
