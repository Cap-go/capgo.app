import type { Connection } from 'drizzle-orm/postgres/client'
import { EventEmitter } from 'node:events'
import { createPool } from 'drizzle-orm/postgres/client'
import { createPool as createPoolWithTransport } from 'drizzle-orm/postgres/client/core'
import type { ClientConfig, PgQueryOptions } from './pg_client.ts'
import { Client, DRIZZLE_POOL, postgresConnectionSettings, recordQueryFailure } from './pg_client.ts'

export {
  Client,
  type ClientConfig,
  DRIZZLE_CONNECTION,
  DRIZZLE_POOL,
  escapeIdentifier,
  escapeLiteral,
  isQueryFailure,
  type PgQueryOptions,
  postgresConnectionSettings,
  type PostgresSocket,
  type QueryResult,
  type QueryResultRow,
  recordQueryFailure,
  type Transport,
  type TransportTarget,
} from './pg_client.ts'

export class PoolClient extends Client {
  override readonly isPooled = true

  release(error?: Error | boolean) {
    if (!this.connection)
      return
    const connection = this.connection
    this.connection = undefined
    this.emit('release', connection, error)
  }
}

interface PoolOptions extends ClientConfig {
  max?: number
  idleTimeoutMillis?: number
  maxLifetimeSeconds?: number
}

export class Pool extends EventEmitter {
  readonly [DRIZZLE_POOL] = true
  private readonly pool: ReturnType<typeof createPool>
  private readonly expiry = new WeakMap<Connection, number>()
  private readonly lifetime: number

  constructor({ max, idleTimeoutMillis, maxLifetimeSeconds, ...config }: PoolOptions = {}) {
    super()
    this.lifetime = (maxLifetimeSeconds ?? 0) * 1000
    const settings = postgresConnectionSettings(config)
    const pool = settings.transport ? createPoolWithTransport : createPool
    this.pool = pool({ ...settings, max, idleTimeoutMillis, acquireTimeoutMillis: config.connectionTimeoutMillis })
  }

  async connect() {
    let connection: Connection
    try {
      connection = await this.pool.acquire()
    }
    catch (error) {
      recordQueryFailure(error)
      throw error
    }
    if (this.lifetime && !this.expiry.has(connection))
      this.expiry.set(connection, Date.now() + this.lifetime)
    const client = new PoolClient({}, connection)
    client.once('release', (conn: Connection, error?: Error | boolean) => {
      this.emit('release', error, client)
      if (error || Date.now() >= (this.expiry.get(conn) ?? Infinity)) {
        void conn.end().catch(err => this.emit('error', err))
        this.emit('remove', client)
      }
      this.pool.release(conn)
    })
    this.emit('connect', client)
    this.emit('acquire', client)
    return client
  }

  async query<R = any>(text: string, values?: readonly unknown[], options?: PgQueryOptions) {
    const client = await this.connect()
    try {
      return await client.query<R>(text, values, options)
    }
    finally {
      client.release()
    }
  }

  get totalCount() {
    return this.pool.size
  }

  end() {
    return this.pool.end()
  }
}
