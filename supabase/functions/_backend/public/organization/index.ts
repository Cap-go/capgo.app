import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { getBodyOrQuery, honoFactory, useCors } from '../../utils/hono.ts'
import { middlewareAuth, middlewareKey } from '../../utils/hono_middleware.ts'
import { orgBillingGate, peekJsonBody } from '../../utils/org_billing_gate.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { getUserEmailById } from '../../utils/shared_queries/lookups.ts'
import { getAuditLogs } from './audit.ts'
import { deleteOrg } from './delete.ts'
import { get } from './get.ts'
import { deleteMember } from './members/delete.ts'
import { get as getMembers } from './members/get.ts'
import { post as inviteUser } from './members/post.ts'
import { updateMemberRole } from './members/put.ts'
import { post } from './post.ts'
import { put } from './put.ts'

export const app = honoFactory.createApp()

/** `DELETE /members` naming the caller's own email: leaving an org never needs a paid plan. */
async function isSelfMemberRemoval(c: Context<MiddlewareKeyVariables>): Promise<boolean> {
  const auth = c.get('auth')
  const body = await peekJsonBody(c)
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : (c.req.query('email') ?? '').trim().toLowerCase()
  if (!auth?.userId || !email)
    return false
  if (auth.claims?.email)
    return auth.claims.email.toLowerCase() === email
  const pg = await getPgClient(c)
  try {
    return (await getUserEmailById(pg, auth.userId))?.toLowerCase() === email
  }
  finally {
    closeClient(c, pg)
  }
}

// Paywall (no-op without Stripe). `GET /`, `POST /`, `DELETE /` and leaving an org stay open.
const orgGate = orgBillingGate({ fields: { orgKeys: ['orgId', 'org_id'], appKeys: [] } })
const removeMemberGate = orgBillingGate({ fields: { orgKeys: ['orgId', 'org_id'], appKeys: [] }, skip: isSelfMemberRemoval })

// Browser clients call this function directly and need CORS preflight support.
app.use('*', useCors)

app.get('/', middlewareKey(), async (c) => {
  const body = await getBodyOrQuery<any>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return get(c, body, apikey)
})

app.put('/', middlewareAuth(), orgGate, async (c) => {
  const body = await getBodyOrQuery<any>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return put(c, body, apikey)
})

app.post('/', middlewareAuth(), async (c) => {
  const body = await getBodyOrQuery<any>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row'] | null | undefined
  return post(c, body, apikey)
})

app.delete('/', middlewareKey(), async (c) => {
  const body = await getBodyOrQuery<any>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return deleteOrg(c, body, apikey)
})

app.get('/members', middlewareKey(), orgGate, async (c) => {
  const body = await getBodyOrQuery<any>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return getMembers(c, body, apikey)
})

app.post('/members', middlewareKey(), orgGate, async (c) => {
  const body = await getBodyOrQuery<any>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return inviteUser(c, body, apikey)
})

app.put('/members', middlewareAuth(), orgGate, async (c) => {
  const body = await getBodyOrQuery<any>(c)
  return updateMemberRole(c, body)
})

app.delete('/members', middlewareAuth(), removeMemberGate, async (c) => {
  const body = await getBodyOrQuery<any>(c)
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  return deleteMember(c, body, apikey)
})

app.get('/audit', middlewareAuth(), orgGate, async (c) => {
  const body = await getBodyOrQuery<any>(c)
  return getAuditLogs(c, body)
})
