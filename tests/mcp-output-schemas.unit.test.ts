import type { McpToolContext } from '../supabase/functions/_backend/mcp/tools.ts'
import type { McpToolName } from '../supabase/functions/_backend/mcp/output_schemas.ts'
import { Context } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MCP_OUTPUT_SCHEMAS } from '../supabase/functions/_backend/mcp/output_schemas.ts'
import {
  handleJsonRpcMessage,
  listTools,
} from '../supabase/functions/_backend/mcp/protocol.ts'
import {
  getSkill,
  listLibrarySkills,
  listSkills,
  readSkillResource,
} from '../supabase/functions/_backend/mcp/skills.ts'
import {
  MAX_RESULT_CHARS,
  MCP_TOOLS,
  MCP_TOOLS_BY_NAME,
} from '../supabase/functions/_backend/mcp/tools.ts'
import { MCP_EVENT_CATALOG } from '../supabase/functions/_backend/utils/mcp_events.ts'
import { getBuildStatus } from '../supabase/functions/_backend/public/build/status.ts'

vi.mock('../supabase/functions/_backend/mcp/mobile_app.ts', async original => ({
  ...(await original<typeof import('../supabase/functions/_backend/mcp/mobile_app.ts')>()),
  latestCapacitorRelease: async () => ({ latest: '8.6.2', next: '9.0.0-rc.0', source: 'npm' }),
}))
vi.mock('../supabase/functions/_backend/utils/docs_search.ts', () => ({
  DOCS_SEARCH_MAX_RESULTS: 20,
  searchCapgoDocs: async () => [docsPage],
}))
vi.mock('../supabase/functions/_backend/public/build/status.ts', () => ({
  getBuildStatus: vi.fn(async () =>
    Response.json(payloads.capgo_get_build_status),
  ),
}))
vi.mock(
  '../supabase/functions/_backend/utils/mcp_events.ts',
  async (original) => ({
    ...(await original<
      typeof import('../supabase/functions/_backend/utils/mcp_events.ts')
    >()),
    upsertMcpEventSubscription: async () => payloads.capgo_subscribe_events,
    unsubscribeMcpEvent: async () => true,
  }),
)
vi.mock(
  '../supabase/functions/_backend/mcp/events_rpc.ts',
  async (original) => ({
    ...(await original<
      typeof import('../supabase/functions/_backend/mcp/events_rpc.ts')
    >()),
    handleCapgoListEventSubscriptions: async () => [subscription],
  }),
)

const appId = 'com.example.output'
const orgId = '11111111-1111-4111-8111-111111111111'
const stamp = '2026-11-01T00:00:00Z'
const ack = { status: 'ok' }
const app = { app_id: appId, owner_org: orgId, name: 'Example app' }
const profile = {
  id: 'example-user',
  email: 'example-user@example.com',
  first_name: 'Example',
  email_preferences: {},
}
const organization = { id: orgId, name: 'Example organization' }
const bundle = { id: 1, name: '1.0.0', app_id: appId }
const channel = {
  id: 1,
  name: 'production',
  app_id: appId,
  version: { id: 1, name: '1.0.0' },
}
const device = { device_id: 'example-device', app_id: appId }
const webhook = {
  id: 'example-webhook',
  name: 'Example receiver',
  url: 'https://example.com/webhook',
}
const day = {
  date: stamp,
  mau: 1,
  storage: 12,
  bandwidth: 10,
  build_time_seconds: 30,
}
const versionUsage = {
  labels: ['2026-11-01'],
  datasets: [{ label: '1.0.0', data: [100], metaCounts: [1] }],
  latestVersion: { name: '1.0.0', percentage: '100.0' },
}
const signed = {
  job_id: 'example-job',
  upload_url: 'https://example.com/upload',
  method: 'PUT',
  headers: { 'Content-Type': 'application/zip' },
  expires_at: stamp,
  max_bytes: 10000,
}
const diagnostic = {
  classification: 'normal',
  meaning: 'Expected lifecycle state.',
  next_steps: [],
  docs_url: 'https://capgo.app/docs/builder/troubleshooting/',
}
const subscription = {
  id: 'example-subscription',
  name: 'build.succeeded',
  expires_at: stamp,
}
const settings = {
  appId,
  pushUpdateEnabled: false,
  pushUpdateInstallMode: 'next',
  pushUpdateChannel: null,
}
const send = {
  ...ack,
  campaignId: 'example-campaign',
  queued: true,
  queuedBuckets: 1,
  targeted: null,
}
const docsPage = {
  title: 'Example docs',
  url: 'https://capgo.app/docs/',
  snippet: 'Example instructions',
}
const uri = 'skill://capgo/ship-live-update/SKILL.md'

// Endpoint-shaped fixtures include non-empty lists, nullable values and the API's actual casing.
const payloads = {
  capgo_whoami: {
    user_id: 'example-user',
    apikey_id: 1,
    apikey_name: 'Example key',
    apikey_expires_at: null,
  },
  capgo_get_account: profile,
  capgo_update_account: profile,
  capgo_list_organizations: [organization],
  capgo_get_organization: organization,
  capgo_add_organization: { id: orgId },
  capgo_update_organization: {
    status: 'Organization updated',
    id: orgId,
    data: organization,
  },
  capgo_delete_organization: ack,
  capgo_list_organization_members: [
    {
      uid: 'example-user',
      email: 'example-user@example.com',
      role: 'org_admin',
      image_url: '',
      is_tmp: false,
    },
  ],
  capgo_invite_organization_member: ack,
  capgo_update_organization_member_role: ack,
  capgo_remove_organization_member: ack,
  capgo_list_audit_logs: {
    data: [
      {
        id: 1,
        created_at: stamp,
        table_name: 'apps',
        record_id: appId,
        operation: 'UPDATE',
        user_id: null,
        org_id: orgId,
        old_record: {},
        new_record: {},
        changed_fields: [],
        actor_type: 'apikey',
        actor_user_id: null,
        actor_user_email: null,
        actor_apikey_id: 1,
        actor_apikey_name: 'Example key',
      },
    ],
    total: 1,
    page: 0,
    limit: 20,
  },
  capgo_list_api_keys: [{ id: 1, name: 'Example key', expires_at: null }],
  capgo_delete_api_key: ack,
  capgo_list_apps: [app],
  capgo_get_app: app,
  capgo_add_app: app,
  capgo_update_app: app,
  capgo_delete_app: ack,
  capgo_create_demo_app: {
    ...ack,
    app_id: appId,
    name: 'Example app',
    message: 'Created',
  },
  capgo_fetch_store_metadata: {
    ...ack,
    name: 'Example app',
    icon_url: null,
    icon_data_url: null,
    screenshot_url: null,
    app_id: null,
    app_id_lookup_failed: true,
    android_app_id: null,
    ios_bundle_id: null,
    url: 'https://example.com/store',
  },
  capgo_get_upload_command: {
    command: 'example-command',
    note: 'Local execution only',
  },
  capgo_list_bundles: [bundle],
  capgo_create_bundle_from_url: { status: 'success', bundle },
  capgo_update_bundle_metadata: ack,
  capgo_set_bundle_channel: { status: 'success', message: 'Deployed' },
  capgo_delete_bundle: { ...ack, id: 1, name: '1.0.0' },
  capgo_prepare_bundle_upload: {
    upload_token: 'example-token',
    expires_at: stamp,
    app_id: appId,
    version: '1.0.0',
    version_id: 1,
    encrypted: false,
    checksum_algorithm: 'sha256',
    min_update_version: null,
    delta: 'none',
    bundle_upload: {
      url: signed.upload_url,
      method: 'PUT',
      headers: signed.headers,
      expires_at: stamp,
      max_size_bytes: 10000,
    },
    channels: [
      { name: 'production', compatibility: 'compatible', reasons: [] },
    ],
  },
  capgo_complete_bundle_upload: {
    ...ack,
    app_id: appId,
    version: '1.0.0',
    version_id: 1,
    checksum: 'example-checksum',
    encrypted: false,
    storage_provider: 'r2',
    channels_updated: ['production'],
    channels_skipped_same_checksum: [],
    warnings: [],
    delta: null,
    deleted_linked_bundles: [],
  },
  capgo_abort_bundle_upload: {
    ...ack,
    app_id: appId,
    version: '1.0.0',
    aborted: true,
  },
  capgo_list_channels: [channel],
  capgo_get_channel: channel,
  capgo_add_channel: { ...ack, ...channel },
  capgo_update_channel: ack,
  capgo_update_channel_rollout: ack,
  capgo_delete_channel: ack,
  capgo_list_devices: {
    data: [device],
    nextCursor: 'example-cursor',
    hasMore: true,
  },
  capgo_get_device: device,
  capgo_set_device_channel: ack,
  capgo_unset_device_channel: ack,
  capgo_get_app_statistics: [day],
  capgo_get_organization_statistics: {
    global: [day],
    byApp: [{ ...day, app_id: appId }],
  },
  capgo_get_account_statistics: [day],
  capgo_get_bundle_usage: versionUsage,
  capgo_get_native_usage: {
    ...versionUsage,
    activeDevices: { android: 1, ios: 2, electron: 0, unknown: 0, total: 3 },
    previousPeriodActiveDevices: { android: 0, ios: 1, electron: 0, unknown: 0, total: 1 },
    dailyPlatformActive: { labels: versionUsage.labels, android: [1], ios: [2], electron: [0], unknown: [0], total: [3] },
  },
  capgo_observe: {
    app_id: appId,
    view: 'errors',
    summary: { total: 1 },
    actions: [{ action: 'update_fail', total: 1 }],
    samples: [
      {
        device_id: device.device_id,
        action: 'update_fail',
        version_name: '1.0.0',
        created_at: stamp,
        duration_ms: null,
        route: null,
        metadata: null,
        diagnostic,
      },
    ],
  },
  capgo_request_build: {
    job_id: signed.job_id,
    upload: signed,
    next_step: 'Upload then start',
  },
  capgo_get_build_upload_url: signed,
  capgo_start_build: { job_id: signed.job_id, status: 'running' },
  capgo_get_ota_key_vault: {
    app_id: appId,
    configured: true,
    revision: 1,
    public_key: '-----BEGIN RSA PUBLIC KEY-----\nMIIBCgKCAQEA\n-----END RSA PUBLIC KEY-----\n',
    public_key_sha256: 'a'.repeat(64),
    kdf_iterations: 600000,
    created_at: stamp,
    updated_at: stamp,
    envelope_access: false,
  },
  capgo_get_build_credentials: {
    app_id: appId,
    platforms: [
      { platform: 'ios', configured: false },
      {
        platform: 'android',
        configured: true,
        summary: { keys: ['keystore'] },
        created_at: stamp,
        updated_at: stamp,
      },
    ],
  },
  capgo_prepare_build_credentials_upload: {
    app_id: appId,
    platform: 'ios',
    mode: 'replace',
    method: 'PUT',
    upload_url: signed.upload_url,
    content_type: 'application/json',
    max_bytes: 10000,
    expires_at: stamp,
    curl: 'example-upload-command',
  },
  capgo_delete_build_credentials: {
    ...ack,
    app_id: appId,
    platform: 'ios',
    deleted: true,
  },
  capgo_get_build_status: {
    job_id: signed.job_id,
    status: 'running',
    diagnostic,
    persisted: false,
    started_at: 1794391200000,
    completed_at: null,
    timeout_exceeded: true,
    timeout_warning: 'Inspect before cancelling',
  },
  capgo_get_build_logs: {
    app_id: appId,
    job_id: signed.job_id,
    logs: '',
    cursor: 1,
    first_available_id: 2,
    truncated: true,
    retention: 'Live backlog only',
    diagnostics: [],
    format: 'text',
    poll_after_seconds: 15,
    docs_url: diagnostic.docs_url,
    agent_instructions: 'Empty does not mean success',
  },
  capgo_cancel_build: {
    job_id: signed.job_id,
    status: 'cancelled',
    message: 'Cancelled',
  },
  capgo_list_webhooks: [webhook],
  capgo_add_webhook: { status: 'Webhook created', webhook },
  capgo_update_webhook: { status: 'Webhook updated', webhook },
  capgo_delete_webhook: { status: 'Webhook deleted', webhookId: webhook.id },
  capgo_test_webhook: {
    success: false,
    status: null,
    duration_ms: 100,
    delivery_id: 'example-delivery',
    message: 'Receiver unavailable',
  },
  capgo_list_webhook_deliveries: {
    deliveries: [{ id: 'example-delivery', status: 'pending' }],
    pagination: { page: 0, per_page: 20, total: 1, has_more: false },
  },
  capgo_retry_webhook_delivery: {
    status: 'Delivery queued for retry',
    deliveryId: 'example-delivery',
  },
  capgo_list_event_types: { events: MCP_EVENT_CATALOG },
  capgo_subscribe_events: {
    id: subscription.id,
    refreshBefore: stamp,
    verificationFailed: true,
    verificationReason: 'challenge_failed',
  },
  capgo_list_event_subscriptions: [subscription],
  capgo_unsubscribe_events: { id: subscription.id, unsubscribed: true },
  capgo_get_notification_settings: settings,
  capgo_update_notification_settings: settings,
  capgo_list_notification_providers: {
    data: [
      { id: 'example-provider', app_id: appId, owner_org: orgId, platform: 'android', status: 'configured', config: {}, secret_ref: null, has_secret: true, created_at: stamp, updated_at: stamp },
    ],
  },
  capgo_send_notification: send,
  capgo_trigger_update_check: send,
  capgo_list_notification_campaigns: {
    data: [{ id: 'example-campaign', app_id: appId, owner_org: orgId, name: null, kind: 'alert', status: 'queued', audience: { broadcast: true }, payload: { title: 'Example alert' }, counters: {}, created_at: stamp, updated_at: stamp, scheduled_at: null, queued_at: stamp, completed_at: null }],
  },
  capgo_get_notification_stats: { data: [{ event: 'delivered', count: 1 }] },
  capgo_list_skills: { skills: listSkills(), library: listLibrarySkills() },
  capgo_get_skill: { skill: getSkill(uri), contents: [readSkillResource(uri)] },
  capgo_search_docs: { results: [docsPage] },
  capgo_submit_doc_feedback: { data: { id: '11111111-1111-4111-8111-111111111111', deduplicated: false, repeatCount: 1 } },
  capgo_start_simulator: {
    id: '11111111-1111-4111-8111-111111111111',
    url: 'https://ios-emulator.capgo.app/s/11111111-1111-4111-8111-111111111111/',
    status: 'in-progress',
    platform: 'ios',
    kind: 'simulator',
  },
  capgo_get_simulator: {
    id: '11111111-1111-4111-8111-111111111111',
    url: 'https://ios-emulator.capgo.app/s/11111111-1111-4111-8111-111111111111/',
    status: 'in-progress',
    platform: 'ios',
    kind: 'simulator',
  },
  capgo_stop_simulator: {
    id: '11111111-1111-4111-8111-111111111111',
    url: 'https://ios-emulator.capgo.app/s/11111111-1111-4111-8111-111111111111/',
    status: 'stopped',
    platform: 'ios',
    kind: 'simulator',
    build_time_seconds: 30,
  },
  capgo_simulator_command: {
    data: {
      id: '11111111-1111-4111-8111-111111111111',
      command: 'devices',
      result: { devices: [] },
    },
  },
  capgo_start_terminal: {
    data: {
      session_id: '22222222-2222-4222-8222-222222222222',
      app_id: 'com.example.app',
      status: 'active',
      workspace: '/workspace/project',
      started_at: '2026-12-02T10:00:00.000Z',
      expires_at: '2026-12-02T11:00:00.000Z',
      max_duration_minutes: 60,
      idle_timeout_minutes: 10,
    },
  },
  capgo_terminal_run_command: {
    data: { session_id: '22222222-2222-4222-8222-222222222222', tool: 'run_command', exitCode: 0, stdout: 'v24.0.0\n', truncated: false },
  },
  capgo_terminal_read_file: {
    data: { session_id: '22222222-2222-4222-8222-222222222222', tool: 'read_file', content: '<h1>Hi</h1>', truncated: false },
  },
  capgo_terminal_write_file: {
    data: { session_id: '22222222-2222-4222-8222-222222222222', tool: 'write_file', ok: true, path: '/workspace/project/index.html' },
  },
  capgo_stop_terminal: {
    data: { session_id: '22222222-2222-4222-8222-222222222222', status: 'ended' },
  },
  capgo_terminal_git_push: {
    data: { session_id: '22222222-2222-4222-8222-222222222222', action: 'push', ok: true, status: 'pushed', repository: 'octo/app', repository_url: 'https://github.com/octo/app', branch: 'main', commit: 'abc1234', output: '' },
  },
  capgo_terminal_git_pull: {
    data: { session_id: '22222222-2222-4222-8222-222222222222', action: 'pull', ok: true, status: 'remote_empty', repository: 'octo/app', repository_url: 'https://github.com/octo/app', branch: 'main', commit: null, output: '' },
  },
  capgo_get_code_sync: {
    app_id: appId,
    configured: true,
    provider: 'github',
    repository: 'octo/app',
    repository_url: 'https://github.com/octo/app',
    branch: 'main',
    account_login: 'octo',
    updated_at: stamp,
    setup_url: `https://console.capgo.app/app/${appId}/builds/credentials#code-sync`,
  },
  capgo_setup_ios_signing: {
    app_id: appId,
    distribution: 'ad_hoc',
    team_id: 'ABCDE12345',
    certificate: { id: 'CERT1', created: true, expires_at: stamp },
    profiles: [{ bundle_id: appId, name: `Capgo ${appId} AdHoc`, type: 'IOS_APP_ADHOC', expires_at: stamp, device_count: 1 }],
    registered_devices: 1,
    failed_devices: [],
  },
  capgo_setup_android_signing: {
    app_id: appId,
    created: true,
    alias: 'capgo',
    sha256: 'AB:CD',
  },
  capgo_get_ios_device_registration_link: {
    app_id: appId,
    url: 'https://api.capgo.app/build/ios/register/token',
    expires_at: stamp,
    apple_key_saved: true,
    max_devices: 100,
    steps: ['Open the link on the iPhone, in Safari.'],
  },
  capgo_list_ios_devices: {
    app_id: appId,
    devices: [{ udid: '00008110-000A1B2C3D4E5F60', name: 'iPhone', product: 'iPhone16,1', os_version: '18.1', status: 'registered', last_error: null, created_at: stamp }],
    max_devices: 100,
  },
  capgo_remove_ios_device: {
    app_id: appId,
    udid: '00008110-000A1B2C3D4E5F60',
    deleted: true,
  },
  capgo_get_build_install_link: {
    app_id: appId,
    job_id: 'job_1',
    platform: 'ios',
    url: 'https://api.capgo.app/build/install/token',
    expires_at: stamp,
    instructions: 'Open the link on a registered iPhone in Safari and tap Install.',
  },
  // Guidance tools answer without the API; the payload is unused.
  capgo_plan_mobile_app: null,
  capgo_recommend_plugins: null,
  capgo_get_mobile_checklist: null,
  capgo_check_mobile_readiness: null,
} satisfies Record<McpToolName, unknown>

function context(payload: unknown): McpToolContext {
  return {
    caller: {
      userId: 'example-user',
      apikeyId: 1,
      apikeyName: 'Example key',
      apikeyExpiresAt: null,
    },
    apikeyRow: {
      id: 1,
      name: 'Example key',
      user_id: 'example-user',
      key: 'example-test-key',
      key_hash: null,
      rbac_id: 'example-rbac',
      created_at: null,
      updated_at: null,
      expires_at: null,
      check_apikey_hashed_key_enforcement: null,
    },
    hono: new Context(new Request('https://example.com/mcp')),
    call: async (request) => ({
      ok: true,
      status: 200,
      data: request.path.startsWith('/build/upload_url/') ? signed : payload,
    }),
  }
}

function hasOutputDescription(value: unknown): boolean {
  const schema = z.record(z.string(), z.unknown()).parse(value)
  if (typeof schema.description === 'string' && schema.description.trim())
    return true
  // Zod can keep a nullable field's description on its non-null union branch.
  const branches = Array.isArray(schema.anyOf) ? schema.anyOf : []
  const values = branches.filter(
    (branch) => z.record(z.string(), z.unknown()).parse(branch).type !== 'null',
  )
  return values.length > 0 && values.every(hasOutputDescription)
}

function missingOutputDescriptions(value: unknown, path = '#'): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value))
    return value.flatMap((item, index) =>
      missingOutputDescriptions(item, `${path}/${index}`),
    )
  const node = z.record(z.string(), z.unknown()).parse(value)
  const properties =
    node.properties && typeof node.properties === 'object'
      ? z.record(z.string(), z.unknown()).parse(node.properties)
      : {}
  const missing = Object.entries(properties).flatMap(([name, property]) =>
    hasOutputDescription(property) ? [] : [`${path}/properties/${name}`],
  )
  return [
    ...missing,
    ...Object.entries(node).flatMap(([name, child]) =>
      missingOutputDescriptions(child, `${path}/${name}`),
    ),
  ]
}

describe('every hosted MCP tool has a usable output contract', () => {
  it('publishes a non-empty object output schema for the entire catalog', () => {
    expect(MCP_TOOLS.map((tool) => tool.name).sort()).toEqual(
      Object.keys(MCP_OUTPUT_SCHEMAS).sort(),
    )
    const missingDescriptions: string[] = []
    for (const entry of listTools()) {
      const tool = z
        .object({
          name: z.string(),
          outputSchema: z
            .object({
              type: z.literal('object'),
              properties: z.record(z.string(), z.unknown()),
            })
            .passthrough(),
        })
        .parse(entry)
      expect(
        Object.keys(tool.outputSchema.properties).length,
        tool.name,
      ).toBeGreaterThan(0)
      missingDescriptions.push(
        ...missingOutputDescriptions(tool.outputSchema).map(
          (path) => `${tool.name}: ${path}`,
        ),
      )
    }
    expect(missingDescriptions).toEqual([])
  })

  const toolRunInputOverrides: Partial<Record<McpToolName, Record<string, unknown>>> = {
    capgo_search_docs: { query: 'live updates' },
    capgo_submit_doc_feedback: { page: '/docs/cli/reference/mcp/', kind: 'question', message: 'Example doc feedback for schema tests' },
  }

  it.concurrent.each(Object.entries(payloads).filter(([name]) => name !== 'capgo_submit_doc_feedback'))(
    'validates successful structured output for %s',
    async (name, payload) => {
      const tool = MCP_TOOLS_BY_NAME.get(name)!
      const result = await tool.run(
        {
          appId,
          orgId,
          job_id: signed.job_id,
          name: 'build.succeeded',
          uri,
          subscriptionId: subscription.id,
          session_id: '11111111-1111-4111-8111-111111111111',
          platform: 'ios',
          command: 'devices',
          source: 'existing_web_app',
          features: ['camera'],
          ...toolRunInputOverrides[name as McpToolName],
        },
        context(payload),
      )
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
      expect(result.structuredContent).toBeDefined()
      expect(
        tool.outputSchema.safeParse(result.structuredContent).success,
        name,
      ).toBe(true)
    },
  )

  it.concurrent.each([null, { devices: [] }, [{ name: 'Example device' }], 'ok', 1, true])(
    'preserves command-specific JSON from the device service: %j',
    async (commandResult) => {
      const tool = MCP_TOOLS_BY_NAME.get('capgo_simulator_command')!
      const data = { id: 'example-session', command: 'devices', result: commandResult }
      const result = await tool.run({ appId, session_id: data.id, command: data.command }, context({ data }))
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent).toEqual({ data })
    },
  )

  it.concurrent.each(['capgo_get_app_statistics', 'capgo_get_account_statistics'])(
    '%s declares dated records rather than an organization breakdown',
    (name) => {
      const schema = MCP_TOOLS_BY_NAME.get(name)!.outputSchema
      expect(schema.safeParse({ data: [day] }).success).toBe(true)
      expect(schema.safeParse({ data: { global: [day], byApp: [] } }).success).toBe(false)
    },
  )

  it.concurrent.each(['capgo_request_build', 'capgo_get_build_upload_url'])(
    'preserves upload instructions for %s when the builder omits its optional size limit',
    async (name) => {
      const { max_bytes: _maxBytes, ...upload } = signed
      const ctx = context({ job_id: signed.job_id })
      ctx.call = async (request) => ({
        ok: true,
        status: 200,
        data: request.path.startsWith('/build/upload_url/')
          ? upload
          : { job_id: signed.job_id },
      })
      const result = await MCP_TOOLS_BY_NAME.get(name)!.run(
        { appId, job_id: signed.job_id, platform: 'ios' },
        ctx,
      )
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent).toMatchObject(
        name === 'capgo_request_build'
          ? {
              job_id: signed.job_id,
              upload,
              next_step: expect.stringContaining('capgo_start_build'),
            }
          : { data: upload },
      )
    },
  )

  it.each([
    { status: 'queued', started_at: null, completed_at: null },
    { status: 'running', started_at: 1794391200000, completed_at: null },
    {
      status: 'succeeded',
      started_at: 1794391200000,
      completed_at: 1794391260000,
    },
    {
      status: 'failed',
      started_at: 1794391200000,
      completed_at: 1794391260000,
      error: 'Example compiler failure',
    },
  ])('preserves builder timestamps for a $status native job', async (state) => {
    const payload = { job_id: signed.job_id, persisted: false, ...state }
    vi.mocked(getBuildStatus).mockResolvedValueOnce(Response.json(payload))
    const result = await MCP_TOOLS_BY_NAME.get('capgo_get_build_status')!.run(
      { appId, job_id: signed.job_id },
      context(null),
    )
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual(payload)
    expect(JSON.parse(result.content[0].text)).toEqual(payload)
  })

  it('validates skipped and ready-to-upload bundle preparation branches', async () => {
    const tool = MCP_TOOLS_BY_NAME.get('capgo_prepare_bundle_upload')!
    const existing = {
      ...ack,
      skipped: true,
      reason: 'VERSION_EXISTS',
      app_id: appId,
      version: '1.0.0',
    }
    const skipped = await tool.run({}, context(existing))
    expect(skipped.isError).not.toBe(true)
    expect(skipped.structuredContent).toEqual({ data: existing })
    const prepare = {
      ...payloads.capgo_prepare_bundle_upload,
      channels: [{ name: 'production', compatibility: 'skipped', reasons: [] }],
    }
    const prepared = await tool.run({}, context(prepare))
    expect(prepared.isError).not.toBe(true)
    expect(
      tool.outputSchema.safeParse(prepared.structuredContent).success,
    ).toBe(true)
  })

  it('preserves upstream API errors without requiring the success schema', async () => {
    const ctx = context(null)
    ctx.call = async () => ({
      ok: false,
      status: 403,
      data: { error: 'permission_denied' },
      requestId: 'example-request',
    })
    const result = await MCP_TOOLS_BY_NAME.get('capgo_get_app')!.run({}, ctx)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      status: 403,
      error: 'permission_denied',
      request_id: 'example-request',
    })
  })

  it.concurrent('preserves a failed webhook test without an HTTP response', async () => {
    const payload = {
      success: false,
      duration_ms: 100,
      response_preview: 'Error: Webhook delivery failed',
      delivery_id: 'example-delivery',
      message: 'Test webhook delivery failed',
    }
    const result = await MCP_TOOLS_BY_NAME.get('capgo_test_webhook')!.run(
      { orgId, webhookId: '22222222-2222-4222-8222-222222222222' },
      context(payload),
    )
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ data: payload })
    expect(JSON.parse(result.content[0].text)).toEqual(payload)
  })

  it('preserves legacy API text while adding a typed data envelope', async () => {
    const tool = MCP_TOOLS_BY_NAME.get('capgo_list_apps')!
    const result = await tool.run({}, context([app]))
    expect(JSON.parse(result.content[0].text)).toEqual([app])
    expect(result.structuredContent).toEqual({ data: [app] })
  })

  it.concurrent('preserves documentation search array text while adding a typed result object', async () => {
    const result = await MCP_TOOLS_BY_NAME.get('capgo_search_docs')!.run(
      { query: 'live updates' },
      context(null),
    )
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(result.content[0].text)).toEqual([docsPage])
    expect(result.structuredContent).toEqual({ results: [docsPage] })
  })

  it('turns malformed upstream data into an actionable error without exposing response values', async () => {
    const result = await MCP_TOOLS_BY_NAME.get('capgo_get_account')!.run(
      {},
      context({ id: 42, email: 'example-private-value' }),
    )
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      error: 'invalid_tool_output',
      how_to_fix: { kind: 'unexpected' },
    })
    expect(result.content[0].text).not.toContain('example-private-value')
  })

  it('does not bypass the size limit through structuredContent', async () => {
    const result = await MCP_TOOLS_BY_NAME.get('capgo_get_app')!.run(
      {},
      context({ ...app, name: 'x'.repeat(MAX_RESULT_CHARS + 1) }),
    )
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(result.content[0].text.length).toBeLessThan(MAX_RESULT_CHARS)
    expect(JSON.parse(result.content[0].text)).toHaveProperty(
      'error',
      'result_too_large',
    )
  })

  it('keeps validation errors separate from successful output schemas', async () => {
    const response = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'capgo_get_app', arguments: {} },
      },
      context(app),
    )
    const result = z
      .object({
        result: z.object({
          isError: z.literal(true),
          content: z.array(z.object({ text: z.string() })),
        }),
      })
      .parse(response)
    expect(result.result.content[0].text).toContain('appId')
    expect(result.result).not.toHaveProperty('structuredContent')
  })
})
