import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { CONTAINER_CA_BUNDLE, dumpSchema, EXCLUDED_SCHEMAS, keepUploadIndex, PG_DUMP_IMAGE } from '../scripts/dumpSchema.mjs'
import { generateTypes } from '../scripts/getTypes.mjs'
import { resolveSchemaDbUrl } from '../scripts/schema-db.mjs'

const LOCAL_URL = 'postgresql://postgres:postgres@127.0.0.1:54328/postgres'
const localDatabase = async () => ({ url: LOCAL_URL, local: true })
const noop = async () => {}

describe('schema database resolution', () => {
  it.concurrent('uses TYPES_DB_URL without asking for the local database', async () => {
    const calls: string[][] = []
    const resolved = await resolveSchemaDbUrl({
      env: { TYPES_DB_URL: 'postgresql://prod.example/db' },
      execute: async (file, args) => {
        calls.push([file, ...args])
        return { stdout: '', stderr: '' }
      },
    })
    expect(resolved).toEqual({ url: 'postgresql://prod.example/db', local: false })
    expect(calls).toEqual([])
  })

  it.concurrent('falls back to the db:up database with TLS disabled', async () => {
    const calls: string[][] = []
    const resolved = await resolveSchemaDbUrl({
      env: {},
      execute: async (file, args) => {
        calls.push([file, ...args])
        return { stdout: `${LOCAL_URL}\n`, stderr: '' }
      },
    })
    expect(calls).toEqual([['bun', 'scripts/local-db.ts', 'url']])
    expect(resolved).toEqual({ url: `${LOCAL_URL}?sslmode=disable`, local: true })
  })

  it.concurrent('fails when local-db prints no URL', async () => {
    await expect(resolveSchemaDbUrl({ env: {}, execute: async () => ({ stdout: '\n', stderr: '' }) }))
      .rejects
      .toThrow('printed no database URL')
  })
})

describe('Supabase type generation', () => {
  it.concurrent('runs postgres-meta in Docker, with the URL only in the environment', async () => {
    const written: string[] = []
    let command: { file: string, args: string[], env?: NodeJS.ProcessEnv } | undefined
    await generateTypes({
      copy: noop,
      execute: async (file, args, options) => {
        command = { file, args, env: options?.env }
        return { stderr: '', stdout: 'export interface Database {}' }
      },
      resolveDatabase: localDatabase,
      write: async (file) => {
        written.push(file)
      },
    })
    expect(command?.file).toBe('docker')
    expect(command?.args).toContain('public.ecr.aws/supabase/postgres-meta:v1.1.0')
    expect(command?.args.join(' ')).not.toContain(LOCAL_URL)
    expect(command?.env?.PG_META_DB_URL).toBe(`${LOCAL_URL}?sslmode=require`)
    expect(written).toEqual(['src/types/database.types.ts'])
  })

  it.concurrent('points at db:up when a local run produces nothing', async () => {
    await expect(generateTypes({
      copy: noop,
      execute: async () => ({ stderr: '', stdout: '' }),
      resolveDatabase: localDatabase,
      write: noop,
    })).rejects.toThrow('bun run db:up')
  })

  it.concurrent('propagates command generation failures', async () => {
    await expect(generateTypes({
      copy: noop,
      execute: async () => {
        throw new Error('generation failed')
      },
      resolveDatabase: localDatabase,
      write: noop,
    })).rejects.toThrow('generation failed')
  })

  it.concurrent('propagates generated type copy failures', async () => {
    await expect(generateTypes({
      copy: async () => {
        throw new Error('copy failed')
      },
      execute: async () => ({ stderr: '', stdout: 'export interface Database {}' }),
      resolveDatabase: localDatabase,
      write: noop,
    })).rejects.toThrow('copy failed')
  })
})

describe('prod.sql dump', () => {
  it.concurrent('keeps only the tracked upload index during a concurrent build and publishes other drift', async () => {
    const tracked = await readFile(new URL('../backend/schemas/prod.sql', import.meta.url), 'utf8')
    const declaration = tracked.split('\n').find(line => line.startsWith('CREATE INDEX "idx_app_versions_unfinished_upload"'))
    expect(declaration).toBeTruthy()
    const drift = '\nCREATE TABLE "public"."additional_table" ();\n'
    const raced = tracked.replace(`${declaration}\n\n\n\n`, '') + drift
    expect(raced).not.toContain('idx_app_versions_unfinished_upload')
    let written = ''
    await dumpSchema({
      trackedSchema: tracked,
      execute: async () => ({ stderr: '', stdout: raced }),
      resolveDatabase: localDatabase,
      write: async (_, contents) => {
        written = contents
      },
    })
    expect(written === tracked + drift).toBe(true)
    expect(keepUploadIndex(raced, raced) === raced).toBe(true)
    expect(keepUploadIndex(tracked, tracked) === tracked).toBe(true)
    const wrong = tracked.replace(declaration!, 'CREATE UNIQUE INDEX "idx_app_versions_unfinished_upload" ON "public"."app_versions" ("name");')
    expect(keepUploadIndex(wrong, tracked) === wrong).toBe(true)
  })

  it.concurrent('runs pg_dump 18 in Docker with the Supabase CLI schema filters', async () => {
    const written: Record<string, string> = {}
    let command: { file: string, args: string[], env?: NodeJS.ProcessEnv } | undefined
    await dumpSchema({
      execute: async (file, args, options) => {
        command = { file, args, env: options?.env }
        return { stderr: '', stdout: 'CREATE TABLE IF NOT EXISTS "public"."apps" ();\n' }
      },
      resolveDatabase: async () => ({ url: 'postgresql://reader:s%40cret@prod.example:5432/db?sslmode=require&options=-c%20x%3D1', local: false }),
      write: async (file, contents) => {
        written[file] = contents
      },
    })
    expect(command?.file).toBe('docker')
    expect(command?.args).toContain(PG_DUMP_IMAGE)
    expect(PG_DUMP_IMAGE).toBe('postgres:18')
    expect(command?.args.join(' ')).not.toContain('prod.example')
    // pg_dump gets the URL on its command line inside the container, so the password goes in PGPASSWORD.
    // The rest of the URL is passed through untouched (no `%20` to `+` rewrite).
    expect(command?.env?.DUMP_DB_URL).toBe('postgresql://reader@prod.example:5432/db?sslmode=require&options=-c%20x%3D1')
    expect(command?.env?.PGPASSWORD).toBe('s@cret')
    expect(command?.args).toContain(`EXCLUDED_SCHEMAS=${EXCLUDED_SCHEMAS}`)
    for (const schema of ['auth', 'storage', 'extensions', 'cron', 'graphql_public', 'supabase_migrations'])
      expect(EXCLUDED_SCHEMAS.split('|')).toContain(schema)
    const script = command?.args.at(-1) ?? ''
    expect(script).toContain('--schema-only')
    expect(script).toContain('--quote-all-identifier')
    expect(script).toContain('sed -E \'/^--/d\'')
    expect(written).toEqual({ 'backend/schemas/prod.sql': 'CREATE TABLE IF NOT EXISTS "public"."apps" ();\n' })
  })

  it.concurrent('moves a password query parameter to PGPASSWORD too', async () => {
    let env: NodeJS.ProcessEnv | undefined
    await dumpSchema({
      execute: async (_file, _args, options) => {
        env = options?.env
        return { stderr: '', stdout: '-- dump\nSELECT 1;\n' }
      },
      resolveDatabase: async () => ({ url: 'postgresql://reader@prod.example/db?sslmode=require&password=s+%40cret&options=-c%20x%3D1', local: false }),
      write: noop,
    })
    // libpq keeps `+` literal in a URI, and the other parameters keep their encoding.
    expect(env?.DUMP_DB_URL).toBe('postgresql://reader@prod.example/db?sslmode=require&options=-c%20x%3D1')
    expect(env?.PGPASSWORD).toBe('s+@cret')
  })

  it.concurrent('uses the password libpq would: the last query value over the userinfo', async () => {
    let env: NodeJS.ProcessEnv | undefined
    await dumpSchema({
      execute: async (_file, _args, options) => {
        env = options?.env
        return { stderr: '', stdout: 'SELECT 1;\n' }
      },
      resolveDatabase: async () => ({ url: 'postgresql://reader:old@prod.example/db?password=older&password=current', local: false }),
      write: noop,
    })
    expect(env?.DUMP_DB_URL).toBe('postgresql://reader@prod.example/db')
    expect(env?.PGPASSWORD).toBe('current')
  })

  it.concurrent('gives pg_dump the host CA bundle so it can verify the server certificate', async () => {
    let command: { args: string[], env?: NodeJS.ProcessEnv } | undefined
    await dumpSchema({
      execute: async (_file, args, options) => {
        command = { args, env: options?.env }
        return { stderr: '', stdout: 'SELECT 1;\n' }
      },
      findCaBundle: () => '/host/ca.pem',
      resolveDatabase: async () => ({ url: 'postgresql://reader:secret@prod.example/db?sslmode=verify-full', local: false }),
      write: noop,
    })
    const args = command?.args ?? []
    // The postgres image has no CA roots of its own: the bundle is mounted read-only before the image name.
    const mount = args.indexOf(`/host/ca.pem:${CONTAINER_CA_BUNDLE}:ro`)
    expect(args[mount - 1]).toBe('-v')
    expect(args).toContain(`PGSSLROOTCERT=${CONTAINER_CA_BUNDLE}`)
    expect(mount).toBeLessThan(args.indexOf(PG_DUMP_IMAGE))
    // Verification stays as the URL asks.
    expect(command?.env?.DUMP_DB_URL).toBe('postgresql://reader@prod.example/db?sslmode=verify-full')
  })

  it.concurrent('mounts nothing when the host has no CA bundle', async () => {
    let args: string[] = []
    await dumpSchema({
      execute: async (_file, dockerArgs) => {
        args = dockerArgs
        return { stderr: '', stdout: 'SELECT 1;\n' }
      },
      findCaBundle: () => undefined,
      resolveDatabase: localDatabase,
      write: noop,
    })
    expect(args).not.toContain('-v')
    expect(args.some(arg => arg.startsWith('PGSSLROOTCERT='))).toBe(false)
  })

  it.concurrent('leaves prod.sql untouched when pg_dump fails', async () => {
    const written: string[] = []
    await expect(dumpSchema({
      execute: async () => {
        throw new Error('pg_dump: error: connection refused')
      },
      resolveDatabase: localDatabase,
      write: async (file) => {
        written.push(file)
      },
    })).rejects.toThrow('connection refused')
    expect(written).toEqual([])
  })
})
