import { Hono } from 'hono/tiny'
import { resolveCapgoApiVersion } from '../utils/api_version.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { BRES, parseBody } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', async (c) => {
  const body = await parseBody<any>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'body', data: body })
  const apiVersion = resolveCapgoApiVersion(c)

  return apiVersion.handle({
    '2025-10-01': () => c.json(BRES),
    '2025-10-02': info => c.json({ ...BRES, version: info.normalized, detail: 'ok endpoint 2025-10-02 response' }),
    'default': () => c.json(BRES),
  })
})

app.get('/', (c) => {
  const apiVersion = resolveCapgoApiVersion(c)

  return apiVersion.handle({
    '2025-10-01': () => c.json(BRES),
    '2025-10-02': info => c.json({ ...BRES, version: info.normalized, detail: 'ok endpoint 2025-10-02 response' }),
    'default': () => c.json(BRES),
  })
})
