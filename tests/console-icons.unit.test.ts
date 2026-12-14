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

it('keeps ad hoc loaders and standalone icon glyphs out of console templates', () => {
  const violations: string[] = []
  for (const file of readdirSync('src', { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.vue'))
      continue
    const code = readFileSync(join('src', file), 'utf8')
    // Exclude scripts (including the terminal transcript) and descriptive copy.
    const template = code.slice(code.indexOf('<template>'), code.lastIndexOf('</template>'))
    if (/\bd-loading-(?:spinner|dots)\b|border-t-transparent[^"]*animate-spin|animate-spin[^"]*border-t-transparent/.test(code)
      || />\s*(?:\p{Extended_Pictographic}|[×✕✓○←→✦])+\uFE0F?\s*</u.test(template))
      violations.push(file)
  }
  expect(violations).toEqual([])
})

it('allows inline SVG only for branding and illustrated scenes', () => {
  const illustrations = new Set([
    'CapgoLoader.vue',
    'CapgoWordtype.vue',
    'dashboard/BuilderPresentationModal.vue',
    'dashboard/ChannelDefaultRoutingMockup.vue',
    'dashboard/ChannelSelfAssignMockup.vue',
    'dashboard/WelcomeBanner.vue',
  ])
  const unexpected = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.vue') && !illustrations.has(file.replaceAll('\\', '/').replace(/^components\//, '')))
    .filter(file => /<svg\b/i.test(readFileSync(join('src', file), 'utf8')))
  expect(unexpected).toEqual([])
})

it('overrides the icon defaults in the toast and calendar libraries', () => {
  const toast = readFileSync('src/components/Toast.vue', 'utf8')
  for (const kind of ['success', 'error', 'warning', 'info', 'loading', 'close'])
    expect(toast).toContain(`#${kind}-icon`)

  const pickers = source.match(/<VueDatePicker\b/g) ?? []
  expect(pickers.length).toBeGreaterThan(0)
  expect(source.match(/v-for="\(icon, slot\) in datePickerIcons"/g)).toHaveLength(pickers.length)
})
