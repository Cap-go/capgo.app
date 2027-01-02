import type { SimulatorBody } from '../public/build/simulator.ts'
import { Hono } from 'hono/tiny'
import { savedOutputsForJobs } from '../public/build/outputs.ts'
import { ensureBuildPermission, getBuildOwnerOrg } from '../public/build/request.ts'
import { listSimulators, readSimulator, startSimulator, stopSimulator } from '../public/build/simulator.ts'
import { parseBody, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { authPrincipal } from '../utils/pg_rls.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

export const app = new Hono()

// Paywall (no-op without Stripe). Listing and stopping simulators stay open.
const billingGate = orgBillingGate()

app.use('/*', useCors)

function userId(c: { get: (key: 'auth') => { userId?: string } | undefined }) {
  const id = c.get('auth')?.userId
  if (!id)
    throw simpleError('not_authorized', 'Not authorized')
  return id
}

app.get('/outputs', middlewareAuth, billingGate, async (c) => {
  const appId = c.req.query('app_id') ?? ''
  const jobIds = (c.req.query('job_ids') ?? '').split(',').map(id => id.trim()).filter(Boolean)
  const id = userId(c)
  const principal = authPrincipal(c)
  await ensureBuildPermission(c, appId, id)
  const ownerOrg = await getBuildOwnerOrg(c, principal, appId)
  const failed: string[] = []
  const outputs = await savedOutputsForJobs(c, principal, appId, ownerOrg, jobIds, failed)
  return c.json({ outputs, failed })
})

// The app's last 50 simulators, with the build time each one counted. Not gated: the console
// calls it to settle billable simulator time before deleting an app.
app.get('/', middlewareAuth, async (c) => {
  const id = userId(c)
  return listSimulators(c, { app_id: c.req.query('app_id') }, id, authPrincipal(c))
})

app.post('/', middlewareAuth, billingGate, async (c) => {
  const body = await parseBody<SimulatorBody & { renderMode?: string }>(c)
  const id = userId(c)
  // CLI and MCP sessions can run without a viewer, so keep this default on the dashboard.
  const renderMode = body.renderMode === 'cloud' ? 'cloud' : 'browser'
  return startSimulator(c, body, id, authPrincipal(c), renderMode)
})

app.get('/:id', middlewareAuth, billingGate, async (c) => {
  const body = await parseBody<SimulatorBody>(c).catch(() => c.req.query() as SimulatorBody)
  const id = userId(c)
  return readSimulator(c, c.req.param('id'), body, id, authPrincipal(c))
})

app.post('/:id/stop', middlewareAuth, async (c) => {
  const body = await parseBody<SimulatorBody>(c)
  const id = userId(c)
  return stopSimulator(c, c.req.param('id'), body, id, authPrincipal(c))
})
