export class BoundedFormatterCache<V> {
  private readonly map = new Map<string, V>()
  private lastKey: string | undefined
  private lastValue: V | undefined

  constructor(private readonly maxSize: number) {}

  getOrCreate(key: string, create: () => V): V {
    if (this.lastKey === key && this.lastValue !== undefined)
      return this.lastValue

    const existing = this.map.get(key)
    if (existing !== undefined) {
      this.map.delete(key)
      this.map.set(key, existing)
      this.lastKey = key
      this.lastValue = existing
      return existing
    }

    const created = create()
    if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey)
        if (this.lastKey === oldestKey) {
          this.lastKey = undefined
          this.lastValue = undefined
        }
      }
    }
    this.map.set(key, created)
    this.lastKey = key
    this.lastValue = created
    return created
  }
}
