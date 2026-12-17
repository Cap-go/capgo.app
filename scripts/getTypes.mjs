import { execFile as execFileCb } from 'node:child_process'
import { writeFile, copyFile, readFile } from 'node:fs/promises'
import util from 'node:util'
import { supa_url } from './utils.mjs'

const execFile = util.promisify(execFileCb)

async function getLinkedProjectRef() {
  try {
    return (await readFile('supabase/.temp/project-ref', 'utf8')).trim()
  }
  catch {
    return ''
  }
}

async function getTypeGenTarget() {
  const configuredUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPA_URL || supa_url
  const branch = process.env.BRANCH || process.env.ENV

  if (branch === 'local')
    return ['--local']

  // Production has no Supabase URL: its types come from TYPES_DB_URL or an explicit project ref.
  let hostname = ''
  if (configuredUrl) {
    try {
      hostname = new URL(configuredUrl).hostname
    }
    catch {
      throw new Error(`Invalid Supabase URL: ${configuredUrl}`)
    }
  }

  if (['localhost', '127.0.0.1'].includes(hostname))
    return ['--local']

  const explicitProjectRef = process.env.SUPABASE_PROJECT_REF || process.env.SUPABASE_PROJECT_ID
  if (explicitProjectRef)
    return [`--project-id=${explicitProjectRef}`]

  const linkedProjectRef = await getLinkedProjectRef()
  if (linkedProjectRef)
    return [`--project-id=${linkedProjectRef}`]

  if (hostname.endsWith('.supabase.co'))
    return [`--project-id=${hostname.split('.')[0]}`]

  throw new Error(
    `Unable to resolve Supabase project ref from ${configuredUrl || 'an empty Supabase URL'}. Set TYPES_DB_URL, or SUPABASE_PROJECT_REF (or SUPABASE_PROJECT_ID), in the environment.`,
  )
}

// TYPES_DB_URL (set by the schema sync workflow) reads a database through its connection string
// instead of a Supabase project. `supabase gen types --db-url` can't be used for that: the CLI pins
// postgres-meta v0.96.6, whose output differs from the Management API generator the committed types
// come from. postgres-meta v1.1.0 with the PostgREST version set produces the same output.
const PG_META_IMAGE = 'public.ecr.aws/supabase/postgres-meta:v1.1.0'
const POSTGREST_VERSION = '14.15'
// The CLI's default schemas: [api].schemas in supabase/config.toml.
const TYPE_SCHEMAS = 'public,graphql_public'

/**
 * postgres-meta connects without TLS when the URL has no sslmode, unlike libpq tools such as pg_dump.
 * @param {string} databaseUrl
 */
function withDefaultSslMode(databaseUrl) {
  if (/[?&]sslmode=/.test(databaseUrl))
    return databaseUrl
  return `${databaseUrl}${databaseUrl.includes('?') ? '&' : '?'}sslmode=require`
}

/**
 * @param {string} databaseUrl
 * @returns {TypeGenerationCommand}
 */
function getPgMetaCommand(databaseUrl) {
  return {
    file: 'docker',
    args: [
      'run',
      '--rm',
      '--network',
      'host',
      // The URL is passed through the environment so it never appears in a process listing.
      '-e',
      'PG_META_DB_URL',
      '-e',
      'PG_META_GENERATE_TYPES=typescript',
      '-e',
      `PG_META_GENERATE_TYPES_INCLUDED_SCHEMAS=${TYPE_SCHEMAS}`,
      '-e',
      'PG_META_GENERATE_TYPES_DETECT_ONE_TO_ONE_RELATIONSHIPS=true',
      '-e',
      `PG_META_POSTGREST_VERSION=${POSTGREST_VERSION}`,
      PG_META_IMAGE,
      'node',
      'dist/server/server.js',
    ],
    options: { env: { ...process.env, PG_META_DB_URL: withDefaultSslMode(databaseUrl) }, maxBuffer: 64 * 1024 * 1024 },
  }
}

/**
 * @typedef {object} TypeGenerationCommand
 * @property {string} file
 * @property {string[]} args
 * @property {import('node:child_process').ExecFileOptions} [options]
 */

/**
 * @typedef {object} TypeGenerationDependencies
 * @property {(source: string, destination: string) => Promise<void>} [copy]
 * @property {string} [databaseUrl]
 * @property {(file: string, args: string[], options?: import('node:child_process').ExecFileOptions) => Promise<{ stdout: string, stderr: string }>} [execute]
 * @property {() => Promise<string[]>} [resolveTarget]
 * @property {(file: string, contents: string) => Promise<void>} [write]
 */

/** @param {TypeGenerationDependencies} [dependencies] */
export async function generateTypes(dependencies = {}) {
  const {
    copy = copyFile,
    databaseUrl = process.env.TYPES_DB_URL,
    execute = execFile,
    resolveTarget = getTypeGenTarget,
    write = writeFile,
  } = dependencies
  const { file, args, options } = databaseUrl
    ? getPgMetaCommand(databaseUrl)
    : { file: 'bunx', args: ['supabase', 'gen', 'types', 'typescript', ...await resolveTarget()] }
  const { stdout, stderr } = await execute(file, args, options)
  if (!stdout.trim())
    throw new Error(`Type generation produced no output${stderr ? `: ${stderr}` : ''}`)
  await write('src/types/database.types.ts', stdout)
  if (stderr)
    console.error(stderr)
  else
    console.log('Type generated ✅')

  await copy('src/types/database.types.ts', 'supabase/functions/_backend/utils/supabase.types.ts')
  console.log('Copy done ✅')
}

if (import.meta.main)
  await generateTypes()
