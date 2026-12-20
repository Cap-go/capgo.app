// Stands in for `cloudflare:sockets` in the do-leak test worker. It is its own
// module in the worker (build.ts): static imports of `cloudflare:sockets` point
// here, and so do the runtime `import('cloudflare:sockets')` calls some code
// uses to stay loadable in Node and Deno. Only this module imports the real one.
//
// A workerd socket is open until `close()` is called or the runtime reports it
// closed (`socket.closed` settles). Ending the stream is not enough: that is
// exactly the Cap-go/capgo.app#4541 leak, where drizzle ended the Postgres
// connection but never called `close()`, and each QueueConsumer stayed billed
// for ~15 minutes.
import type { SocketLedgerHooks } from './ledger.ts'
import { connect as realConnect } from 'cloudflare:sockets'

function ledger(): SocketLedgerHooks {
  const hooks = (globalThis as { __doLeakLedger?: SocketLedgerHooks }).__doLeakLedger
  if (!hooks)
    throw new Error('do-leak ledger is not installed: worker.ts must import ledger.ts first')
  return hooks
}

type Connect = typeof realConnect

export function connect(...[address, options]: Parameters<Connect>): ReturnType<Connect> {
  const target = typeof address === 'string' ? address : `${address.hostname}:${address.port}`
  const { openEntry, closeEntry } = ledger()
  const socket = realConnect(address, options)
  const id = openEntry('socket', `socket ${target}`)
  socket.closed.then(() => closeEntry(id), () => closeEntry(id))
  return socket
}
