/**
 * Some clients send camelCase tool arguments in snake_case (`app_id` for `appId`), which strict
 * validation would reject or silently ignore. Before validation, rename each snake_case key to the
 * camelCase property the tool's input JSON Schema declares, at every nesting level. A key is only
 * renamed when the schema does not declare it as-is and the camelCase spelling is not already sent,
 * so declared snake_case properties (`job_id`) and free-form maps keep their keys untouched.
 */

type JsonSchema = Record<string, unknown>

const MAX_DEPTH = 32
// Real property names are short; longer keys are passed through untouched.
const MAX_ALIASED_KEY_LENGTH = 128

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `app_id` -> `appId`. Linear scan: an underscore run followed by [a-z0-9] collapses, any other run is kept. */
export function snakeToCamel(key: string): string {
  let out = ''
  let i = 0
  while (i < key.length) {
    if (key[i] !== '_') {
      out += key[i]
      i++
      continue
    }
    let end = i
    while (end < key.length && key[end] === '_')
      end++
    const next = key[end]
    if (next !== undefined && /[a-z0-9]/.test(next)) {
      out += next.toUpperCase()
      i = end + 1
    }
    else {
      out += key.slice(i, end)
      i = end
    }
  }
  return out
}

function resolveRef(schema: JsonSchema, root: JsonSchema): JsonSchema {
  const ref = schema.$ref
  if (typeof ref !== 'string' || !ref.startsWith('#/'))
    return schema
  let target: unknown = root
  for (const part of ref.slice(2).split('/')) {
    if (!isRecord(target))
      return schema
    target = target[part.replace(/~1/g, '/').replace(/~0/g, '~')]
  }
  return isRecord(target) ? target : schema
}

/** Every object/array branch a value could match (anyOf/oneOf/allOf, nullable wrappers, $ref). */
function branches(schema: unknown, root: JsonSchema, depth: number): JsonSchema[] {
  if (!isRecord(schema) || depth > MAX_DEPTH)
    return []
  const resolved = resolveRef(schema, root)
  const out: JsonSchema[] = [resolved]
  for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
    const list = resolved[keyword]
    if (Array.isArray(list)) {
      for (const entry of list)
        out.push(...branches(entry, root, depth + 1))
    }
  }
  return out
}

function aliasValue(value: unknown, schema: unknown, root: JsonSchema, depth: number): unknown {
  if (depth > MAX_DEPTH)
    return value
  const candidates = branches(schema, root, depth)
  if (Array.isArray(value)) {
    const itemSchemas = candidates.map(candidate => candidate.items).filter(isRecord)
    if (itemSchemas.length === 0)
      return value
    const itemSchema = itemSchemas.length === 1 ? itemSchemas[0] : { anyOf: itemSchemas }
    return value.map(item => aliasValue(item, itemSchema, root, depth + 1))
  }
  if (!isRecord(value))
    return value

  // Null prototype: argument keys such as `constructor` or `__proto__` never match inherited members.
  const properties: Record<string, unknown[]> = Object.create(null)
  for (const candidate of candidates) {
    if (!isRecord(candidate.properties))
      continue
    for (const [name, propertySchema] of Object.entries(candidate.properties))
      (properties[name] ??= []).push(propertySchema)
  }
  if (Object.keys(properties).length === 0)
    return value

  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    let target = key
    if (!(key in properties) && key.includes('_') && key.length <= MAX_ALIASED_KEY_LENGTH) {
      const camel = snakeToCamel(key)
      if (camel !== key && camel in properties && !Object.hasOwn(value, camel))
        target = camel
    }
    const propertySchemas = properties[target]
    const aliased = propertySchemas
      ? aliasValue(entry, propertySchemas.length === 1 ? propertySchemas[0] : { anyOf: propertySchemas }, root, depth + 1)
      : entry
    // defineProperty keeps a `__proto__` argument an own property instead of changing the result's prototype.
    Object.defineProperty(result, target, { value: aliased, enumerable: true, writable: true, configurable: true })
  }
  return result
}

/** Rename snake_case argument keys to the camelCase names declared by `inputSchema` (a JSON Schema). */
export function aliasSnakeCaseArguments(args: unknown, inputSchema: JsonSchema): unknown {
  return aliasValue(args, inputSchema, inputSchema, 0)
}
