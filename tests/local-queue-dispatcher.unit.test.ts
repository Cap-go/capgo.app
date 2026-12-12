import { describe, expect, it } from 'vitest'
import { readWorkerConfig } from '../scripts/lib/cloudflare-config.ts'
import { hostDbUrl, LOCAL_API_WORKER, pointDbUrlAtHost, scheduledTriggerUrl } from '../scripts/local-queue-dispatcher.ts'

describe('local queue dispatcher', () => {
  it('binds the dispatcher and its self service in the local API worker mode', async () => {
    const local = await readWorkerConfig('api', 'local')
    expect(local.name).toBe(LOCAL_API_WORKER)
    expect(local.durable_objects?.bindings).toContainEqual({ name: 'QUEUE_DISPATCHER', class_name: 'QueueDispatcher', script_name: LOCAL_API_WORKER })
    expect(local.services).toContainEqual({ binding: 'API_SELF', service: LOCAL_API_WORKER })
  })

  it('uses the host Supabase origin as db_url, so the dispatcher allows it as SUPABASE_URL', () => {
    expect(hostDbUrl('http://127.0.0.1:60321/')).toBe('http://127.0.0.1:60321')
    expect(hostDbUrl('http://127.0.0.1:54321')).toBe('http://127.0.0.1:54321')
  })

  it('fires the cron on the API worker by name, not on the router', () => {
    expect(scheduledTriggerUrl(8787)).toBe(`http://127.0.0.1:8787/cdn-cgi/local/explorer/api/local/scheduled?worker=${LOCAL_API_WORKER}`)
  })

  it('points db_url at the host Supabase URL', async () => {
    const queries: { sql: string, params?: unknown[] }[] = []
    const client = { query: async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params })
      return { rows: [] }
    } } as never
    await pointDbUrlAtHost(client, 'http://127.0.0.1:54321')
    expect(queries).toHaveLength(1)
    expect(queries[0].sql).toContain('INSERT INTO private.settings')
    expect(queries[0].params).toEqual(['http://127.0.0.1:54321'])
  })
})
