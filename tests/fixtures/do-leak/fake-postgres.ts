// A tiny Postgres server in Node for tests/do-leak-workerd.unit.test.ts. It
// speaks just enough of the wire protocol for drizzle's client: trust auth,
// simple and extended queries, transactions. Every query returns no rows,
// except `pgmq.read`, which returns the rows the test queued.
//
// Like real Postgres, it closes its side of the TCP connection on Terminate,
// so a socket that stays open in workerd after that is the client's leak.
import type { AddressInfo, Server, Socket } from 'node:net'
import { Buffer } from 'node:buffer'
import { createServer } from 'node:net'

export interface PgmqRow {
  msg_id: number
  read_ct: number
  message: Record<string, unknown>
}

export interface Column {
  name: string
  oid: number
}

interface Result {
  columns: Column[]
  rows: string[][]
}

/** Type OIDs for `respond()` columns. */
export const PG_TYPES = { int4: 23, int8: 20, json: 114, text: 25 } as const
const { int4: INT4, int8: INT8, json: JSON_OID, text: TEXT } = PG_TYPES
const SSL_REQUEST_CODE = 80877103

function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(5)
  header.write(type, 0, 'latin1')
  header.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([header, body])
}

function int16(value: number): Buffer {
  const buf = Buffer.alloc(2)
  buf.writeInt16BE(value)
  return buf
}

function int32(value: number): Buffer {
  const buf = Buffer.alloc(4)
  buf.writeInt32BE(value)
  return buf
}

function cstring(value: string): Buffer {
  return Buffer.from(`${value}\0`, 'utf8')
}

function rowDescription(columns: Column[]): Buffer {
  return message('T', Buffer.concat([
    int16(columns.length),
    ...columns.map(column => Buffer.concat([cstring(column.name), int32(0), int16(0), int32(column.oid), int16(-1), int32(-1), int16(0)])),
  ]))
}

function dataRow(values: string[]): Buffer {
  return message('D', Buffer.concat([
    int16(values.length),
    ...values.map((value) => {
      const bytes = Buffer.from(value, 'utf8')
      return Buffer.concat([int32(bytes.length), bytes])
    }),
  ]))
}

function commandTag(sql: string, rowCount: number): string {
  const verb = sql.trim().split(/\s+/)[0]?.toUpperCase() ?? ''
  if (verb === 'SELECT')
    return `SELECT ${rowCount}`
  if (verb === 'INSERT')
    return 'INSERT 0 0'
  if (['UPDATE', 'DELETE'].includes(verb))
    return `${verb} 0`
  return verb || 'SELECT 0'
}

function parameterCount(sql: string): number {
  let max = 0
  for (const match of sql.matchAll(/\$(\d+)/g))
    max = Math.max(max, Number(match[1]))
  return max
}

export class FakePostgres {
  readonly #server: Server
  readonly #sockets = new Set<Socket>()
  readonly #pgmqRows: PgmqRow[] = []
  readonly #responders: Array<{ pattern: RegExp, result: Result }> = []
  /** Connections the server saw, so a test can tell the database was really used. */
  connections = 0

  constructor() {
    this.#server = createServer({ allowHalfOpen: false }, socket => this.#accept(socket))
  }

  async listen(): Promise<string> {
    await new Promise<void>(resolve => this.#server.listen(0, '127.0.0.1', resolve))
    const { port } = this.#server.address() as AddressInfo
    return `postgresql://leak@127.0.0.1:${port}/leak`
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets)
      socket.destroy()
    await new Promise<void>(resolve => this.#server.close(() => resolve()))
  }

  /** Rows the next `pgmq.read` returns (each message is read once). */
  queuePgmqRows(rows: PgmqRow[]): void {
    this.#pgmqRows.push(...rows)
  }

  /** Answer every query matching `pattern` with these rows (text values), until reset(). */
  respond(pattern: RegExp, columns: Column[], rows: string[][]): void {
    this.#responders.push({ pattern, result: { columns, rows } })
  }

  reset(): void {
    this.#pgmqRows.length = 0
    this.#responders.length = 0
  }

  #result(sql: string, consume = true): Result {
    const responder = this.#responders.find(({ pattern }) => pattern.test(sql))
    if (responder)
      return responder.result
    if (/pgmq\.read\s*\(/i.test(sql)) {
      const rows = consume ? this.#pgmqRows.splice(0) : []
      return {
        columns: [{ name: 'msg_id', oid: INT8 }, { name: 'message', oid: JSON_OID }, { name: 'read_ct', oid: INT4 }],
        rows: rows.map(row => [String(row.msg_id), JSON.stringify(row.message), String(row.read_ct)]),
      }
    }
    if (/^\s*select\s+1\s*$/i.test(sql))
      return { columns: [{ name: '?column?', oid: INT4 }], rows: [['1']] }
    return { columns: [], rows: [] }
  }

  #accept(socket: Socket) {
    this.connections++
    this.#sockets.add(socket)
    socket.on('close', () => this.#sockets.delete(socket))
    socket.on('error', () => {})
    let buffer = Buffer.alloc(0)
    let started = false
    let inTransaction = false
    let statement = ''
    let failed = false

    const ready = () => message('Z', Buffer.from(inTransaction ? 'T' : 'I', 'latin1'))
    const track = (sql: string) => {
      const verb = sql.trim().split(/\s+/)[0]?.toUpperCase()
      if (verb === 'BEGIN' || verb === 'START')
        inTransaction = true
      if (verb === 'COMMIT' || verb === 'ROLLBACK' || verb === 'END')
        inTransaction = false
    }
    const resultMessages = (sql: string, describe: boolean): Buffer[] => {
      const result = this.#result(sql)
      track(sql)
      const out: Buffer[] = []
      if (describe)
        out.push(result.columns.length > 0 ? rowDescription(result.columns) : message('n'))
      out.push(...result.rows.map(dataRow), message('C', cstring(commandTag(sql, result.rows.length))))
      return out
    }

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      const out: Buffer[] = []
      for (;;) {
        if (!started) {
          if (buffer.length < 8 || buffer.length < buffer.readInt32BE(0))
            break
          const length = buffer.readInt32BE(0)
          const code = buffer.readInt32BE(4)
          buffer = buffer.subarray(length)
          if (code === SSL_REQUEST_CODE) {
            out.push(Buffer.from('N'))
            continue
          }
          started = true
          out.push(
            message('R', int32(0)),
            message('S', Buffer.concat([cstring('server_version'), cstring('17.0')])),
            message('S', Buffer.concat([cstring('client_encoding'), cstring('UTF8')])),
            message('S', Buffer.concat([cstring('standard_conforming_strings'), cstring('on')])),
            message('S', Buffer.concat([cstring('integer_datetimes'), cstring('on')])),
            message('K', Buffer.concat([int32(1), int32(2)])),
            ready(),
          )
          continue
        }
        if (buffer.length < 5 || buffer.length < 1 + buffer.readInt32BE(1))
          break
        const type = String.fromCharCode(buffer[0])
        const length = buffer.readInt32BE(1)
        const body = buffer.subarray(5, 1 + length)
        buffer = buffer.subarray(1 + length)
        switch (type) {
          case 'Q': {
            const sql = body.toString('utf8', 0, body.indexOf(0))
            for (const part of sql.split(';').filter((piece: string) => piece.trim().length > 0))
              out.push(...resultMessages(part, true))
            if (sql.trim().length === 0)
              out.push(message('I'))
            out.push(ready())
            break
          }
          case 'P': {
            const nameEnd = body.indexOf(0)
            statement = body.toString('utf8', nameEnd + 1, body.indexOf(0, nameEnd + 1))
            out.push(message('1'))
            break
          }
          case 'B':
            out.push(message('2'))
            break
          case 'D': {
            const result = this.#result(statement, false)
            if (body[0] === 'S'.charCodeAt(0))
              out.push(message('t', Buffer.concat([int16(parameterCount(statement)), ...Array.from({ length: parameterCount(statement) }, () => int32(TEXT))])))
            out.push(result.columns.length > 0 ? rowDescription(result.columns) : message('n'))
            break
          }
          case 'E':
            if (!failed)
              out.push(...resultMessages(statement, false))
            break
          case 'S':
            failed = false
            out.push(ready())
            break
          case 'C':
            out.push(message('3'))
            break
          case 'H':
            break
          case 'X':
            socket.end()
            return
          default:
            failed = true
            out.push(message('E', Buffer.concat([cstring('SERROR'), cstring('C0A000'), cstring(`Munsupported message ${type}`), Buffer.from([0])])))
        }
      }
      if (out.length > 0)
        socket.write(Buffer.concat(out))
    })
  }
}
