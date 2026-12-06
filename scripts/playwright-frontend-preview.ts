import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { getSupabaseWorktreeConfig } from './supabase-worktree-config'

// The worktree API port is deterministic and ENV=local resolves the local publishable key
// from configs.json, so CI can build the frontend while Supabase is still starting
// instead of waiting for `status`.
const supabaseUrl = process.env.SUPABASE_URL || `http://127.0.0.1:${getSupabaseWorktreeConfig().ports.api}`

// The API is served by the local Cloudflare Workers (`bun run backend:playwright`).
const apiDomain = `127.0.0.1:${8787 + Number(process.env.CLOUDFLARE_WORKER_PORT_OFFSET || '0')}`

const env: Record<string, string | undefined> = {
  ...process.env,
  API_DOMAIN: apiDomain,
  CAPTCHA_KEY: '',
  CAPGO_PLAYWRIGHT_FIXTURES: 'true',
  ENV: 'local',
  SUPA_URL: supabaseUrl,
}
if (process.env.SUPABASE_ANON_KEY)
  env.SUPA_ANON = process.env.SUPABASE_ANON_KEY
else
  delete env.SUPA_ANON

if (process.env.SKIP_FRONTEND_BUILD !== 'true') {
  console.log(`Building Playwright frontend for ${supabaseUrl}`)
  const build = spawnSync('bun', ['run', 'build'], { env, stdio: 'inherit' })
  if ((build.status ?? 1) !== 0)
    process.exit(build.status ?? 1)
}
else {
  console.log('Skipping Playwright frontend build (reusing prebuilt dist/)')
}

const preview = spawnSync('bunx', ['vite', 'preview', '--host', '127.0.0.1', '--port', '5173'], {
  env,
  stdio: 'inherit',
})

process.exit(preview.status ?? 1)
