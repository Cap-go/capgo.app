import { describe, expect, it } from 'vitest'
import { selectReplicaAccess } from '../supabase/functions/_backend/public/replication.ts'

describe('/replication replica source', () => {
  it('reads the EU replica binding when the Worker has it', () => {
    expect(selectReplicaAccess({
      HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU: { connectionString: 'postgresql://eu-replica' },
    })).toBe('eu-replica')
  })

  it('keeps the region-routed read without the EU binding (preprod, local)', () => {
    expect(selectReplicaAccess({})).toBe(true)
    expect(selectReplicaAccess(undefined)).toBe(true)
    expect(selectReplicaAccess({ HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU: { connectionString: '' } })).toBe(true)
  })
})
