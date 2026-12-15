import { describe, expect, it } from 'vitest'
import { planReadReplicaSchemaSync } from '../read_replicate/schema_additive_sync.ts'
import { readReplicaSchemaCatalog, REPLICA_TABLES } from '../read_replicate/schema_catalog.ts'
import { readReplicaSubscriberCompatibilityIssues } from '../read_replicate/schema_compatibility.ts'
import { createMigratedPgliteDatabase } from './pglite-migrated-snapshot.ts'

describe('manifest-per-version replication exclusion', () => {
  it('does not select the primary-only table for subscriber schema reconciliation', async () => {
    const { database } = await createMigratedPgliteDatabase()

    try {
      expect(REPLICA_TABLES).not.toContain('manifest_per_version')
      const catalog = await readReplicaSchemaCatalog(database) as { tables: Array<{ name: string }> }
      expect(catalog.tables.map(table => table.name)).not.toContain('manifest_per_version')
      expect(planReadReplicaSchemaSync(catalog, catalog)).toEqual({ statements: [], skipped: [] })
      expect(readReplicaSubscriberCompatibilityIssues(catalog, catalog)).toEqual([])
    }
    finally {
      await database.close()
    }
  }, 30_000)

})
