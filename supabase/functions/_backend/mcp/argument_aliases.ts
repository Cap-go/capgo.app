/**
 * Some clients send camelCase tool arguments in snake_case (`app_id` for `appId`), which strict
 * validation would reject or silently ignore. Before validation, rename each snake_case key to the
 * camelCase property the tool's input JSON Schema declares, at every nesting level. A key is only
 * renamed when the schema does not declare it as-is and the camelCase spelling is not already sent,
 * so declared snake_case properties (`job_id`) and free-form maps keep their keys untouched.
 */

type JsonSchema = Record<string, unknown>

const MAX_DEPTH = 32

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function snakeToCamel(key: string): string {
  return key.replace(/_+([a-z0-9])/g, (_match, char: string) => char.toUpperCase())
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

  const properties: Record<string, unknown[]> = {}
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
    if (!(key in properties) && key.includes('_')) {
      const camel = snakeToCamel(key)
      if (camel !== key && camel in properties && !(camel in value))
        target = camel
    }
    const propertySchemas = properties[target]
    result[target] = propertySchemas
      ? aliasValue(entry, propertySchemas.length === 1 ? propertySchemas[0] : { anyOf: propertySchemas }, root, depth + 1)
      : entry
  }
  return result
}

/** Rename snake_case argument keys to the camelCase names declared by `inputSchema` (a JSON Schema). */
export function aliasSnakeCaseArguments(args: unknown, inputSchema: JsonSchema): unknown {
  return aliasValue(args, inputSchema, inputSchema, 0)
}
