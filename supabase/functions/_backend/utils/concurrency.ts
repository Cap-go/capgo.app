/**
 * Run an async mapper over `items` with a bounded worker pool while preserving
 * input order. If any worker throws, no new items are started and all already
 * in-flight promises are awaited before rethrowing, so no background promises
 * are left dangling on Cloudflare Workers or Durable Objects.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0)
    return []

  const results = new Array<R>(items.length)
  let nextIndex = 0
  let aborted = false
  let hasError = false
  let firstError: unknown

  const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), items.length)
  const runners = Array.from({ length: workerCount }, async () => {
    while (!aborted) {
      const index = nextIndex++
      if (index >= items.length)
        return
      try {
        results[index] = await worker(items[index]!, index)
      }
      catch (error) {
        if (!hasError) {
          hasError = true
          firstError = error
        }
        aborted = true
        return
      }
    }
  })

  await Promise.all(runners)
  if (hasError)
    throw firstError
  return results
}
