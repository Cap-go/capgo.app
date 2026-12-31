import type { InjectionKey } from 'vue'
import type { BuildRequestRow } from '~/composables/useBuildCardStats'
import { provide } from 'vue'

type ReadRows = () => Promise<BuildRequestRow[]>
export const buildChartRequests: InjectionKey<(key: string, read: ReadRows) => Promise<BuildRequestRow[]>> = Symbol('buildChartRequests')

// The status and success cards mount and refresh together. Give both the same
// snapshot (including its end time), but never reuse it on a later refresh.
export function provideBuildChartRequests() {
  const reads = new Map<string, Promise<BuildRequestRow[]>>()
  provide(buildChartRequests, (key, read) => {
    const existing = reads.get(key)
    if (existing)
      return existing

    const rows = read()
    reads.set(key, rows)
    queueMicrotask(() => reads.delete(key))
    return rows
  })
}
