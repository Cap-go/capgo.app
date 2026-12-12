// SQL fragments are branded objects. Plain strings, arrays and request JSON
// always become driver parameters, even when they contain SQL-looking text.
export class SQL<T = unknown> {
  declare readonly result: T
  constructor(readonly strings: readonly string[], readonly values: readonly unknown[]) {}
}

export function sql<T = unknown>(strings: TemplateStringsArray, ...values: unknown[]): SQL<T> {
  return new SQL<T>(strings, values)
}

// Only for trusted, developer-authored syntax. Use identifier for column names.
sql.raw = (text: string) => new SQL([text], [])
sql.identifier = (name: string) => sql.raw('"' + name.replaceAll('"', '""') + '"')
sql.join = (parts: SQL[], separator = sql.raw('')) => {
  const values: SQL[] = []
  for (const part of parts) {
    if (values.length)
      values.push(separator)
    values.push(part)
  }
  return new SQL(Array.from({ length: values.length + 1 }, () => ''), values)
}

export function compileSql(statement: SQL) {
  const params: unknown[] = []
  let text = ''
  function append(part: SQL) {
    text += part.strings[0]
    for (let index = 0; index < part.values.length; index++) {
      const value = part.values[index]
      if (value instanceof SQL)
        append(value)
      else
        text += '$' + params.push(value)
      text += part.strings[index + 1]
    }
  }
  append(statement)
  return { sql: text, params }
}
