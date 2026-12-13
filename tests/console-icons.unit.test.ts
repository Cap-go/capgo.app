import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const source = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter(file => /\.(?:vue|ts)$/.test(file))
  .map(file => readFileSync(join('src', file), 'utf8'))
  .join('\n')

it('keeps console icons local, including automatically resolved components', () => {
  const { dependencies, devDependencies } = JSON.parse(readFileSync('package.json', 'utf8'))
  const packages = Object.keys({ ...dependencies, ...devDependencies })
  expect(packages.filter(name => /^(?:@iconify|@heroicons|unplugin-icons|lucide|@fortawesome|@tabler\/icons)/.test(name))).toEqual([])
  expect(source.match(/~icons\/|virtual:icons\/|<i-heroicons-|<IHeroicons/g)).toBeNull()
})

it('uses every console SVG and inherits the surrounding text color', () => {
  const files = readdirSync('src/icons', { recursive: true, encoding: 'utf8' })
  for (const file of files.filter(name => name.endsWith('.svg'))) {
    const svg = readFileSync(join('src/icons', file), 'utf8')
    expect(source.includes(`~/icons/${file.replaceAll('\\', '/')}?`), file).toBe(true)
    expect(svg, file).toContain('currentColor')
    expect(svg, file).not.toMatch(/(?:fill|stroke)="#|<script|<foreignObject|\son\w+=/i)
  }
})

it('keeps both loading drawings inside the shared Spinner', () => {
  const spinner = readFileSync('src/components/Spinner.vue', 'utf8')
  for (const drawing of ['loader', 'spinner']) {
    const path = `~/icons/${drawing}.svg?component`
    expect(spinner).toContain(path)
    expect(source.split(path)).toHaveLength(2)
  }
})
