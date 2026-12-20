/**
 * The runtime Reylo's generated modules import (`reylo/module`), plus the clause builders
 * `.extend()` takes. `reylo/clauses` is not an export of the package and the root `reylo`
 * entry pulls the whole analyzer (~1.6 MB), so both come straight from their source files.
 */
export const REYLO_RUNTIME_ENTRY = [
  `export * from './node_modules/reylo/src/module.js'`,
  `export { count, limit, offset, orderBy, sql, where } from './node_modules/reylo/src/clauses.js'`,
  '',
].join('\n')
