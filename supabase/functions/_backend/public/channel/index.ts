import type { Database } from '../../utils/supabase.types.ts'
import type { ChannelSet } from './delete.ts'
import { getBodyOrQuery, honoFactory, parseBody } from '../../utils/hono.ts'
import { middlewareKey } from '../../utils/hono_middleware.ts'
import { orgBillingGate } from '../../utils/org_billing_gate.ts'
import { getCurrentBundle } from './current_bundle.ts'
import { deleteChannel } from './delete.ts'
import { get } from './get.ts'
import { post } from './post.ts'

export const app = honoFactory.createApp()
// Paywall (no-op without Stripe): every channel route is scoped by `app_id`.
const appGate = orgBillingGate()

app.get('/current-bundle', middlewareKey(), appGate, async (c) => {
  const body = await getBodyOrQuery<{ app_id: string, channel: string }>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return getCurrentBundle(c, body, apikey)
})

app.post('/', middlewareKey(), appGate, async (c) => {
  const body = await parseBody<ChannelSet>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return post(c, body, apikey)
})

app.get('/', middlewareKey(), appGate, async (c) => {
  const body = await getBodyOrQuery<ChannelSet>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return get(c, body, apikey)
})

app.delete('/', middlewareKey(), appGate, async (c) => {
  const body = await getBodyOrQuery<ChannelSet>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return deleteChannel(c, body, apikey)
})
