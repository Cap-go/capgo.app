import { Buffer } from 'node:buffer'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { buildWorker } from '../cloudflare.ts'

/** Builds the minified plugin worker. Every deployed mode has the same code: prod_me stands for all. */
export function buildPluginBundle(timeout?: number) {
  const dir = buildWorker('plugin', 'prod_me', { stdio: 'pipe', encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout })
  // What gets uploaded, as Wrangler and cf count it: every module, not the source maps.
  const modules = readdirSync(dir).filter(file => !file.endsWith('.map')).map(file => readFileSync(join(dir, file)))
  return {
    scriptPath: join(dir, 'index.js'),
    uploadBytes: modules.reduce((total, content) => total + content.length, 0),
    gzipBytes: gzipSync(Buffer.concat(modules)).length,
  }
}
