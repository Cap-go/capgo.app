import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { absoluteFileOptions, buildWorker, runInWorker } from './cloudflare.ts'
import { readWorkerConfig, writeWranglerConfig } from './lib/cloudflare-config.ts'

const MODE = 'prod_eu'

const commands = {
  build: () => {
    buildWorker('plugin', MODE)
  },
  /** Uploads a Worker version; cf writes its ID to `output`. */
  upload: (output: string) => runInWorker('cf', 'plugin', ['workers', 'versions', 'create', '--prebuilt', '--mode', MODE, ...absoluteFileOptions(process.argv.slice(2))], { env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: output } }),
  // `cf workers deployments create` only moves traffic. Wrangler also applies the
  // settings a version does not carry (logpush, observability).
  promote: (version: string, config: string) => {
    execFileSync('bunx', ['wrangler', 'versions', 'deploy', `${version}@100`, '--config', config, '--yes'], { stdio: 'inherit' })
  },
}

export async function deployPluginEu(run: typeof commands = commands) {
  const directory = mkdtempSync(join(tmpdir(), 'capgo-plugin-deploy-'))
  const output = join(directory, 'upload.jsonl')
  try {
    const { name, compatibility_date, logpush, observability } = await readWorkerConfig('plugin', MODE)
    run.build()
    run.upload(output)
    const records = readFileSync(output, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const uploaded = records.find(record => record.type === 'version-upload' && record.worker_name === name)
    if (typeof uploaded?.version_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(uploaded.version_id))
      throw new Error('Worker upload did not return a valid Version ID; refusing to deploy another version.')
    // Version deployment preserves routes managed by the custom-domain API.
    run.promote(uploaded.version_id, writeWranglerConfig(directory, { name, compatibility_date, logpush, observability }))
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main)
  await deployPluginEu()
