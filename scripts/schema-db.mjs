import { execFile as execFileCb } from 'node:child_process'
import util from 'node:util'

const execFile = util.promisify(execFileCb)

/**
 * @typedef {(file: string, args: string[], options?: import('node:child_process').ExecFileOptions) => Promise<{ stdout: string, stderr: string }>} Execute
 */

/**
 * The database `bun types` and `bun run schemas` read: TYPES_DB_URL when set (the schema sync
 * workflow sets it to production), otherwise this worktree's `bun run db:up` database.
 * @param {{ env?: NodeJS.ProcessEnv, execute?: Execute }} [dependencies]
 * @returns {Promise<{ url: string, local: boolean }>}
 */
export async function resolveSchemaDbUrl({ env = process.env, execute = execFile } = {}) {
  if (env.TYPES_DB_URL)
    return { url: env.TYPES_DB_URL, local: false }
  const { stdout } = await execute('bun', ['scripts/local-db.ts', 'url'])
  const url = stdout.trim()
  if (!url)
    throw new Error('`bun scripts/local-db.ts url` printed no database URL')
  // The local container has no TLS; postgres-meta would otherwise default to sslmode=require.
  return { url: `${url}${url.includes('?') ? '&' : '?'}sslmode=disable`, local: true }
}

export const LOCAL_DB_HINT = 'Is the local database running and provisioned? Run `bun run db:up && bun run db:provision`.'
