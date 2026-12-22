import type { Database } from '../../utils/supabase.types.ts'
import type { CreateDemoApp } from './demo.ts'
import type { CreateApp } from './post.ts'
import type { SaveStoreListingsBody } from './store_listing_lookup.ts'
import type { FetchStoreMetadataBody } from './store_metadata.ts'
import { getBodyOrQuery, honoFactory, simpleError, useCors } from '../../utils/hono.ts'
import { middlewareAuth, middlewareKey } from '../../utils/hono_middleware.ts'
import { orgBillingGate } from '../../utils/org_billing_gate.ts'
import { deleteApp } from './delete.ts'
import { createDemoApp } from './demo.ts'
import { enableAppOnboarding, getBuilderOnboardingAccess } from './enable_onboarding.ts'
import { get, getAll } from './get.ts'
import { deleteOtaKeyVault, getOtaKeyVault, putOtaKeyVault } from './ota_key_vault.ts'
import { post } from './post.ts'
import { prewarm } from './prewarm.ts'
import { put } from './put.ts'
import { getStoreListings, saveStoreListings } from './store_listing_lookup.ts'
import { fetchStoreMetadata } from './store_metadata.ts'

export const app = honoFactory.createApp()

// Paywall (no-op without Stripe). `GET /`, `GET /:id` and `DELETE /:id` stay open so unpaid orgs
// and already-published CLI versions can list, inspect, and delete their apps.
const appIdGate = orgBillingGate({ fields: { appParam: 'id' } })
const ownerOrgGate = orgBillingGate({ fields: { orgKeys: ['owner_org'], appKeys: [] } })
const userGate = orgBillingGate({ resolve: () => null, userFallback: true })

// Enable CORS for all routes (browser requests need OPTIONS preflight for all app endpoints)
app.use('*', useCors)

app.get('/', middlewareKey(), async (c) => {
  const pageQuery = c.req.query('page')
  const limitQuery = c.req.query('limit')
  const orgId = c.req.query('org_id')

  const page = pageQuery ? Number.parseInt(pageQuery) : undefined
  const limit = limitQuery ? Number.parseInt(limitQuery) : undefined

  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  const subkey = c.get('subkey') as Database['public']['Tables']['apikeys']['Row'] | undefined
  const keyToUse = subkey || apikey

  return getAll(c, keyToUse, page, limit, orgId)
})

app.get('/:id', middlewareKey(), async (c) => {
  const id = c.req.param('id')
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  const subkey = c.get('subkey') as Database['public']['Tables']['apikeys']['Row'] | undefined
  const keyToUse = subkey || apikey
  return get(c, id, keyToUse)
})

app.post('/', middlewareAuth(), ownerOrgGate, async (c) => {
  const body = await getBodyOrQuery<CreateApp>(c)
  return post(c, body)
})

app.post('/:id/onboarding/builder', middlewareAuth({ preferApiKey: true }), appIdGate, c => enableAppOnboarding(c, c.req.param('id'), 'builder'))
app.post('/:id/onboarding/ota', middlewareAuth({ preferApiKey: true }), appIdGate, c => enableAppOnboarding(c, c.req.param('id'), 'ota'))
app.get('/:id/onboarding/builder', middlewareAuth({ preferApiKey: true }), appIdGate, c => getBuilderOnboardingAccess(c, c.req.param('id')))

app.get('/:id/store-listings', middlewareAuth({ preferApiKey: true }), appIdGate, c => getStoreListings(c, c.req.param('id')))
app.post('/:id/store-listings', middlewareAuth({ preferApiKey: true }), appIdGate, async (c) => {
  const body = await getBodyOrQuery<SaveStoreListingsBody>(c)
  return saveStoreListings(c, c.req.param('id'), body)
})

app.post('/:id/prewarm', middlewareKey(), appIdGate, c => prewarm(c, c.req.param('id')))

// Optional customer-encrypted OTA private key (beta). Capgo stores ciphertext only. See ota_key_vault.ts.
app.get('/:id/ota-key-vault', middlewareAuth({ preferApiKey: true }), appIdGate, c => getOtaKeyVault(c, c.req.param('id')))
app.put('/:id/ota-key-vault', middlewareAuth({ preferApiKey: true }), appIdGate, c => putOtaKeyVault(c, c.req.param('id')))
app.delete('/:id/ota-key-vault', middlewareAuth({ preferApiKey: true }), appIdGate, c => deleteOtaKeyVault(c, c.req.param('id')))

app.put('/:id', middlewareAuth({ preferApiKey: true }), appIdGate, async (c) => {
  const id = c.req.param('id')
  interface PutAppBody {
    name?: string
    icon?: string
    retention?: number
    expose_metadata?: boolean
    allow_device_custom_id?: boolean
    need_onboarding?: boolean
    existing_app?: boolean
    block_provider_infra_requests?: boolean
    allow_preview?: boolean
    build_timeout_seconds?: number
    default_upload_channel?: string
    bundle_incompatible_alert?: 'default' | 'all'
    device_data_collection?: unknown
    ios_store_url?: string | null
    android_store_url?: string | null
    onboarding?: unknown
  }
  let fromQuery = false
  let body: PutAppBody
  try {
    body = await c.req.json<PutAppBody>()
  }
  catch {
    body = c.req.query() as unknown as PutAppBody
    fromQuery = true
  }
  if (!body || Object.keys(body).length === 0) {
    throw simpleError('invalid_json_parse_body', 'Invalid JSON body')
  }
  const rawRetention: unknown = body.retention
  if (fromQuery && typeof rawRetention === 'string') {
    const trimmedRetention = rawRetention.trim()
    if (/^-?\d+(?:\.\d+)?$/.test(trimmedRetention))
      body.retention = Number(trimmedRetention)
  }
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  const subkey = c.get('subkey') as Database['public']['Tables']['apikeys']['Row'] | undefined
  const keyToUse = subkey || apikey
  return put(c, id, body, keyToUse)
})

app.delete('/:id', middlewareKey(), async (c) => {
  const id = c.req.param('id')
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  const subkey = c.get('subkey') as Database['public']['Tables']['apikeys']['Row'] | undefined
  const keyToUse = subkey || apikey
  return deleteApp(c, id, keyToUse)
})

// Demo app creation supports both JWT (browser) and API key authentication
app.post('/demo', middlewareAuth(), ownerOrgGate, async (c) => {
  const body = await getBodyOrQuery<CreateDemoApp>(c)
  return createDemoApp(c, body)
})

app.post('/store-metadata', middlewareAuth(), userGate, async (c) => {
  const body = await getBodyOrQuery<FetchStoreMetadataBody>(c)
  return fetchStoreMetadata(c, body)
})
