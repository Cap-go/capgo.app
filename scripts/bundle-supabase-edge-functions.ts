import type { Plugin } from 'esbuild'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { REYLO_RUNTIME_ENTRY } from './reylo-runtime-entry'

/**
 * Supabase `functions deploy --use-api` rejects raw source uploads above 5 MB.
 * Keeping each bundled function well under 4 MB leaves comfortable headroom for
 * multipart headers, `deno.json`, and future growth.
 */
export const SUPABASE_USE_API_MAX_BYTES = 4 * 1024 * 1024

export interface BundleSupabaseFunctionsOptions {
  rootDir?: string
  outDir: string
  functions: readonly string[]
  maxBytesPerFunction?: number
}

export interface BundledFunctionReport {
  name: string
  entryPoint: string
  outFile: string
  bytes: number
}

export interface BundleSupabaseFunctionsResult {
  outDir: string
  denoJsonBytes: number
  functions: BundledFunctionReport[]
}

function shareReyloRuntimePlugin(rootDir: string): Plugin {
  return {
    name: 'share-reylo-runtime',
    setup(build) {
      // Unbundled Deno (`supabase functions serve`) imports `_backend/utils/reylo_module.generated.js`
      // directly, whereas esbuild bundles & tree-shakes `reylo/module` from `node_modules/reylo`.
      // Pointing the generated runtime at the source files it was built from (REYLO_RUNTIME_ENTRY)
      // keeps one tree-shaken copy of Reylo shared by `reylo/module` and `utils/reylo_clauses.ts`.
      build.onResolve({ filter: /reylo_module\.generated\.js$/ }, () => ({
        path: 'reylo-module-generated',
        namespace: 'reylo-runtime',
      }))
      build.onLoad({ filter: /.*/, namespace: 'reylo-runtime' }, () => ({
        contents: REYLO_RUNTIME_ENTRY,
        resolveDir: rootDir,
        loader: 'js',
      }))
    },
  }
}

export async function bundleSupabaseEdgeFunctions(options: BundleSupabaseFunctionsOptions): Promise<BundleSupabaseFunctionsResult> {
  const rootDir = resolve(options.rootDir ?? process.cwd())
  const outDir = resolve(options.outDir)
  const maxBytes = options.maxBytesPerFunction ?? SUPABASE_USE_API_MAX_BYTES

  if (!options.functions.length)
    throw new Error('At least one Supabase Edge Function name is required')

  const srcSupabaseDir = join(rootDir, 'supabase')
  const srcFunctionsDir = join(srcSupabaseDir, 'functions')
  const srcConfigToml = join(srcSupabaseDir, 'config.toml')
  const srcDenoJsonPath = join(srcFunctionsDir, 'deno.json')
  const srcDenoLockPath = join(srcFunctionsDir, 'deno.lock')

  const rawDenoJson = JSON.parse(readFileSync(srcDenoJsonPath, 'utf8')) as {
    imports?: Record<string, string>
    [key: string]: unknown
  }
  const srcImports = rawDenoJson.imports ?? {}

  // Keep every external npm:/jsr: import in deno.json so Supabase's remote bundler
  // resolves them natively; strip local relative `./` mappings (e.g. reylo_module.generated.js)
  // because esbuild bundles all local code + tree-shaken `reylo/module` and Reylo clauses into `index.ts`.
  const stagedImports: Record<string, string> = {}
  const external: string[] = ['node:*', 'npm:*', 'jsr:*']
  for (const [specifier, target] of Object.entries(srcImports)) {
    if (target.startsWith('./') || target.startsWith('../'))
      continue
    stagedImports[specifier] = target
    external.push(specifier.endsWith('/') ? `${specifier}*` : specifier)
  }

  const outSupabaseDir = join(outDir, 'supabase')
  const outFunctionsDir = join(outSupabaseDir, 'functions')
  mkdirSync(outFunctionsDir, { recursive: true })

  if (existsSync(srcConfigToml)) {
    copyFileSync(srcConfigToml, join(outSupabaseDir, 'config.toml'))
    // `supabase` CLI v3 validates template/seed paths referenced in config.toml and rejects
    // symlinks resolving outside `--workdir`, so copy them inside the staged workdir.
    const srcTemplatesDir = join(srcSupabaseDir, 'templates')
    if (existsSync(srcTemplatesDir)) {
      cpSync(srcTemplatesDir, join(outSupabaseDir, 'templates'), { recursive: true })
      cpSync(srcTemplatesDir, join(outDir, 'templates'), { recursive: true })
    }
    const srcSeedSql = join(srcSupabaseDir, 'seed.sql')
    if (existsSync(srcSeedSql))
      copyFileSync(srcSeedSql, join(outSupabaseDir, 'seed.sql'))
  }

  const stagedDenoJsonText = `${JSON.stringify({ ...rawDenoJson, imports: stagedImports }, null, 2)}\n`
  const outDenoJsonPath = join(outFunctionsDir, 'deno.json')
  writeFileSync(outDenoJsonPath, stagedDenoJsonText)
  const denoJsonBytes = Buffer.byteLength(stagedDenoJsonText, 'utf8')

  if (existsSync(srcDenoLockPath))
    copyFileSync(srcDenoLockPath, join(outFunctionsDir, 'deno.lock'))

  const reports: BundledFunctionReport[] = []
  for (const fn of options.functions) {
    if (!/^[a-z0-9_-]+$/i.test(fn))
      throw new Error(`Invalid Supabase Edge Function name: ${fn}`)
    const entryPoint = join(srcFunctionsDir, fn, 'index.ts')
    if (!existsSync(entryPoint))
      throw new Error(`Missing Supabase Edge Function entrypoint: ${entryPoint}`)

    const outFile = join(outFunctionsDir, fn, 'index.ts')
    mkdirSync(dirname(outFile), { recursive: true })

    await build({
      entryPoints: [entryPoint],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      target: 'es2022',
      minify: true,
      keepNames: true,
      external,
      plugins: [shareReyloRuntimePlugin(rootDir)],
      outfile: outFile,
      absWorkingDir: rootDir,
      banner: {
        js: '// @ts-nocheck\n// Pre-bundled for `supabase functions deploy --use-api` by scripts/bundle-supabase-edge-functions.ts',
      },
    })

    const bundledSource = readFileSync(outFile, 'utf8')
    if (bundledSource.includes('@reylosql/engine'))
      throw new Error(`Bundled ${fn} unexpectedly references @reylosql/engine`)

    const bytes = statSync(outFile).size
    if (bytes + denoJsonBytes > maxBytes) {
      throw new Error(
        `Bundled Supabase Edge Function ${fn} (${((bytes + denoJsonBytes) / 1048576).toFixed(2)} MB) `
        + `exceeds the ${(maxBytes / 1048576).toFixed(2)} MB safety budget for --use-api deploys`,
      )
    }

    reports.push({ name: fn, entryPoint, outFile, bytes })
  }

  return { outDir, denoJsonBytes, functions: reports }
}

function parseCliArgs(argv: string[]): { outDir: string, functions: string[] } {
  let outDir = ''
  const functions: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out') {
      outDir = argv[++i] ?? ''
    }
    else if (arg.startsWith('--out=')) {
      outDir = arg.slice('--out='.length)
    }
    else if (!arg.startsWith('-')) {
      functions.push(arg)
    }
    else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  if (!outDir)
    throw new Error('Usage: bun scripts/bundle-supabase-edge-functions.ts --out <dir> <fn...>')
  return { outDir, functions }
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isEntrypoint) {
  const { outDir, functions } = parseCliArgs(process.argv.slice(2))
  const result = await bundleSupabaseEdgeFunctions({ outDir, functions })
  for (const fn of result.functions) {
    const mb = (fn.bytes / 1048576).toFixed(2)
    console.log(`Bundled Supabase Edge Function ${fn.name}: ${mb} MB (${fn.bytes} bytes) -> ${fn.outFile}`)
  }
}
