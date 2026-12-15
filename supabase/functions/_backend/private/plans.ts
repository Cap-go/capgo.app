import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { bytesToGb } from '../utils/conversion.ts'
import { useCors } from '../utils/hono.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { orderBy } from '../utils/reylo_clauses.ts'
import { plansFull } from '../utils/shared_queries/billing.generated.ts'

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

app.get('/', async (c) => {
  let plans: plansFull.Row[] | null = null
  const pg = await getPgClient(c)
  try {
    plans = await plansFull.extend(orderBy`${plansFull.$price_m}`).run(pg)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'plans query failed', error })
  }
  finally {
    closeClient(c, pg)
  }
  // use bytesToGb function to convert all column storage and bandwidth to GB
  const plansGb = plans?.map(plan => ({
    ...plan,
    price_m: Number(plan.price_m),
    price_y: Number(plan.price_y),
    storage: bytesToGb(Number(plan.storage)),
    bandwidth: bytesToGb(Number(plan.bandwidth)),
    mau: Number(plan.mau),
    build_time_unit: Number(plan.build_time_unit),
    observe_events: Number(plan.observe_events),
    terminal_time_unit: Number(plan.terminal_time_unit),
  }))
  return c.json(plansGb ?? [])
})
