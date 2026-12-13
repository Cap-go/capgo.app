import type { DynamicTemplate } from './reylo-coverage'
import { realpathSync } from 'node:fs'
import ts from 'typescript'

// Keep Bun's global types out of the Worker typecheck.
interface Loader {
  onLoad: (options: { filter: RegExp }, load: () => { contents: string, loader: 'ts' }) => void
}
declare const Bun: { plugin: (options: { name: string, setup: (build: Loader) => void }) => void }

// Only the checker loads this plugin. Observe each evaluated template without
// changing its SQL, including fragments that end up nested in a larger query.
export function traceBuilders(templates: DynamicTemplate[]) {
  const sources = new Map<string, number[]>()
  for (const [id, { node }] of templates.entries()) {
    // A tagged template returns a SQL object. Keep its tag and parameter
    // binding intact and require an explicit expansion case for analysis.
    if (ts.isTaggedTemplateExpression(node.parent))
      continue
    const path = realpathSync(node.getSourceFile().fileName)
    const sites = sources.get(path) ?? []
    sites.push(id)
    sources.set(path, sites)
  }
  const values = new Map<number, Set<string>>()
  Object.assign(globalThis, {
    __reyloCapture(id: number, sql: string) {
      const results = values.get(id) ?? new Set<string>()
      results.add(sql)
      values.set(id, results)
      return sql
    },
  })
  Bun.plugin({
    name: 'reylo-template-coverage',
    setup(build) {
      for (const [file, sites] of sources) {
        const filter = new RegExp('^' + RegExp.escape(file) + '$')
        build.onLoad({ filter }, () => {
          let contents = templates[sites[0]].node.getSourceFile().text
          const edits = sites.flatMap((id) => {
            const { node } = templates[id]
            return [
              { at: node.getStart(), text: 'globalThis.__reyloCapture(' + id + ', ' },
              { at: node.end, text: ')' },
            ]
          })
          for (const { at, text } of edits.sort((a, b) => b.at - a.at))
            contents = contents.slice(0, at) + text + contents.slice(at)
          return { contents, loader: 'ts' }
        })
      }
    },
  })
  return values
}
