import catalog from './skills.generated.json' with { type: 'json' }

export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills'
export const PUBLIC_CATALOG_CACHE = { ttlMs: 3_600_000, cacheScope: 'public' } as const

// Platform discovery accepts at most five names. Detailed CLI guides remain readable resources.
const discoverableSkillNames = new Set([
  'check-update-health',
  'ship-live-update',
  'native-builds',
  'organization-management',
  'usage',
])
const discoverableSkills = catalog.skills.filter(skill => discoverableSkillNames.has(skill.frontmatter.name))

const skillsByUri = new Map(catalog.skills.map(skill => [skill.uri, skill]))
const contentsByUri = new Map(catalog.contents.map(content => [content.uri, content]))

export function listSkills() {
  return discoverableSkills
}

const librarySkills = catalog.skills.filter(skill => !discoverableSkillNames.has(skill.frontmatter.name))
const LIBRARY_SUMMARY_LENGTH = 240

export interface LibrarySkillEntry {
  uri: string
  name: string
  description: string
}

function summarize(description: string) {
  const firstSentence = description.split(/(?<=\.)\s/)[0] ?? description
  return firstSentence.length <= LIBRARY_SUMMARY_LENGTH ? firstSentence : `${firstSentence.slice(0, LIBRARY_SUMMARY_LENGTH - 1)}…`
}

/**
 * The full public skill library beyond the five discoverable workflow guides
 * (Capacitor plugins, upgrades, migrations, live-update patterns and more).
 * Without a query, entries carry a short summary. With a query, only skills whose name
 * or description contain every query word are returned, with their full description.
 */
export function listLibrarySkills(query?: string): LibrarySkillEntry[] {
  const words = (query ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  if (!words.length)
    return librarySkills.map(skill => ({ uri: skill.uri, name: skill.frontmatter.name, description: summarize(skill.frontmatter.description) }))
  return librarySkills
    .filter((skill) => {
      const haystack = `${skill.frontmatter.name} ${skill.frontmatter.description}`.toLowerCase()
      return words.every(word => haystack.includes(word))
    })
    .map(skill => ({ uri: skill.uri, name: skill.frontmatter.name, description: skill.frontmatter.description }))
}

export function getSkill(uri: string) {
  return skillsByUri.get(uri)
}

export function readSkillResource(uri: string) {
  // Exact catalog lookup only: no filesystem access, URL fetching or path normalization.
  return contentsByUri.get(uri)
}

export function listSkillResources() {
  return catalog.skills.map(skill => ({
    uri: skill.uri,
    name: skill.frontmatter.name,
    description: skill.frontmatter.description,
    mimeType: 'text/markdown',
  }))
}
