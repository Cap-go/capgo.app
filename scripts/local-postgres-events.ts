import { Buffer } from 'node:buffer'
import { createConnection } from 'node:net'
import { connect } from 'drizzle-orm/postgres/client'
import { Client } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'

// Drizzle ignores NoticeResponse and NotificationResponse. These two local
// fixtures need the messages in addition to the normal query results. Observe
// complete frames on the driver's socket, including across split TCP reads.
export async function localEventClient(url: string, events: {
  notice?: (message: string) => void
  notification?: (channel: string, payload: string) => void
}) {
  const { hostname, port, searchParams } = new URL(url)
  if (!['localhost', '127.0.0.1', 'pgnet-bench-db'].includes(hostname) || !['disable', null].includes(searchParams.get('sslmode')) || searchParams.has('ssl'))
    throw new Error('The event fixture requires a local plaintext database')

  const connection = await connect({
    url,
    prepare: false,
    reconnect: false,
    socket: () => {
      const socket = createConnection({ host: hostname, port: Number(port || 5432) })
      const decoder = new TextDecoder()
      let pending: Buffer = Buffer.alloc(0)
      socket.on('data', (chunk: Buffer) => {
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
        while (pending.length >= 5) {
          const size = 1 + new DataView(pending.buffer, pending.byteOffset, 5).getUint32(1)
          if (size < 5 || size > 16 * 1024 * 1024) {
            socket.destroy(new Error('Unexpected PostgreSQL fixture frame length'))
            return
          }
          if (pending.length < size)
            return
          const frame = pending.subarray(0, size)
          pending = pending.subarray(size)
          if (frame[0] === 78) {
            const message = decoder.decode(frame.subarray(5)).split('\0').find(field => field.startsWith('M'))
            if (message)
              events.notice?.(message.slice(1))
          }
          else if (frame[0] === 65) {
            const [channel, payload] = decoder.decode(frame.subarray(9)).split('\0')
            events.notification?.(channel, payload)
          }
        }
      })
      return socket
    },
  })
  return new Client({}, connection)
}
