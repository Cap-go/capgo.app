import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse } from 'yaml'

const CONFIG = 'cloudflare_workers/gotrue/cloudflare.config.ts'
const COMPOSE_FILES = ['selfhost/compose.yml', 'backend/local-db.compose.yml']

it('pins one stock GoTrue version that Renovate reads in every file', () => {
  const { customManagers } = JSON.parse(readFileSync('renovate.json', 'utf8'))
  const manager = customManagers.find((m: { managerFilePatterns: string[] }) => m.managerFilePatterns.includes(CONFIG))
  const pattern = new RegExp(manager.matchStrings[0], 'g')
  const versions = [CONFIG, ...COMPOSE_FILES].map((file) => {
    const matches = [...readFileSync(file, 'utf8').matchAll(pattern)]
    expect(matches, file).toHaveLength(1)
    return matches[0].groups?.currentValue
  })

  expect(manager.managerFilePatterns).toContain('backend/local-db.compose.yml')
  expect(new Set(versions).size).toBe(1)
  for (const file of COMPOSE_FILES)
    expect(parse(readFileSync(file, 'utf8')).services.auth.image, file).toBe(`supabase/gotrue:${versions[0]}`)
})
