import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { BRES, simpleError } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'
import { closeClient, getPgClient, selectOne } from '../utils/pg.ts'

export const app = new Hono<MiddlewareKeyVariables>()

app.get('/', async (c) => {
  cloudlog({ requestId: c.get('requestId'), message: 'Latency check' })
  async function probe() {
    const pgClient = await getPgClient(c, true)
    try {
      return await selectOne(pgClient)
    }
    finally {
      await closeClient(c, pgClient)
    }
  }

  // Cloudflare Workers sockets can close during connect or SELECT 1.
  const res = await probe().catch((error: unknown) => {
    if (!(error instanceof TypeError) || error.message !== 'This socket has been closed.')
      throw error
    cloudlog({ requestId: c.get('requestId'), message: 'Retrying latency check after socket closure' })
    return probe()
  })
  if (!res)
    throw simpleError('cannot_get_apps', 'Cannot get apps')
  return c.json(BRES)
})
