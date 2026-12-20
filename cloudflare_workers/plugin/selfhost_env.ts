// The env of the self-hosted plugin Worker (cloudflare_workers/plugin/selfhost.ts).

export interface SelfhostEnv {
  SUPABASE_DB_URL?: string
  DATABASE_READ_URL?: string
  HYPERDRIVE_CAPGO_READ_EU?: { connectionString: string }
}

/**
 * Plugin reads require a replica binding. A Hyperdrive binding is an object with
 * `connectionString`, so self-host sets it from DATABASE_READ_URL, else the primary.
 */
export function withReadReplica<E extends SelfhostEnv>(env: E): E & Pick<SelfhostEnv, 'HYPERDRIVE_CAPGO_READ_EU'> {
  const connectionString = env.DATABASE_READ_URL || env.SUPABASE_DB_URL
  return connectionString ? { ...env, HYPERDRIVE_CAPGO_READ_EU: { connectionString } } : env
}
