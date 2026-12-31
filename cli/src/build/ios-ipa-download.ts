import { open, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export async function downloadIpaToFile(url: string, destPath: string): Promise<void> {
  // The installer supplies a fresh path. Only clean up a file we created.
  const file = await open(destPath, 'wx', 0o600)
  try {
    const response = await fetch(url)
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error(`Failed to download IPA from Capgo build output (HTTP ${response.status})`)
    }
    // Batch small network chunks without waiting on disk after each one.
    await pipeline(Readable.fromWeb(response.body), file.createWriteStream({ highWaterMark: 256 * 1024 }))
  }
  catch (error) {
    // Release the handle before unlinking on Windows, even if fetch failed
    // before the pipeline took ownership of the stream.
    await file.close().finally(() => rm(destPath, { force: true }))
    throw error
  }
}
