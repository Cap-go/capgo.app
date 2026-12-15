#!/usr/bin/env bun
// During the Supabase -> PlanetScale logical replication window, DDL is not
// replicated: each release pushes its migrations to PlanetScale first, then to
// Supabase (scripts/push-release-migrations.sh). Two kinds of migration break
// the subscription in that window, so this check rejects them:
// - contract DDL (DROP / RENAME / SET SCHEMA of a table or column, ALTER COLUMN
//   TYPE, enum RENAME VALUE): PlanetScale would apply it while Supabase still
//   sends rows in the old shape;
// - data changes (INSERT / UPDATE / DELETE / MERGE / TRUNCATE / COPY FROM /
//   CREATE TABLE AS / SELECT INTO): they run once per database, and replication
//   then copies Supabase's rows to PlanetScale again (duplicate keys).
// Off unless supabase/replication-window.json says "active": true.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { parse, parsePlPgSQL, scan } from 'libpg-query'

interface ReplicationWindowConfig {
  active: boolean
  checkAfter: string
  replicatedSchemas: string[]
}

interface Finding {
  line: number
  message: string
}

type Node = Record<string, any>

const MIGRATION_FILE = /^(\d{14})_.+\.sql$/
const ALLOW_ANNOTATION = /^--\s*replication-window:\s*allow\b(.*)$/m
// The annotation counts only in the comment block at the top of the file, never inside SQL.
const HEADER_COMMENTS = /^(?:[ \t]*(?:--[^\n]*)?\n)*/

const WAIT_FOR_SWITCH = 'Contract changes wait for the switch: keep the old shape and stop using it instead.'
const DATA_CHANGE_REASON = 'A migration runs on PlanetScale and on Supabase, and replication then copies Supabase\'s rows to PlanetScale again (duplicate keys stop the subscription). Run the data change once on Supabase outside the migrations; replication carries it to PlanetScale.'
const DML_NODES: Record<string, string> = {
  InsertStmt: 'INSERT into',
  UpdateStmt: 'UPDATE of',
  DeleteStmt: 'DELETE from',
  MergeStmt: 'MERGE into',
}
// Subtrees that only define code for later: their statements don't run now.
const DEFINITION_NODES = new Set(['CreateFunctionStmt', 'RuleStmt'])

function qualify(schema: string | undefined, name: string) {
  return `${schema ?? 'public'}.${name}`
}

function rangeVarName(rel: Node) {
  return qualify(rel.schemaname, rel.relname)
}

function rangeVarSchema(rel: Node) {
  return rel.schemaname ?? 'public'
}

function nameListParts(items: Node[]): { schema: string, name: string } {
  const parts = items.map(item => item.String?.sval as string)
  const name = parts.at(-1) ?? ''
  const schema = parts.length >= 2 ? parts.at(-2)! : 'public'
  return { schema, name }
}

class StatementChecker {
  readonly findings: Finding[] = []

  constructor(private readonly schemas: Set<string>, private readonly line: number) {}

  private report(message: string) {
    if (!this.findings.some(finding => finding.message === message))
      this.findings.push({ line: this.line, message })
  }

  private replicated(schema: string) {
    return this.schemas.has(schema)
  }

  private dataChange(verb: string, rel: Node) {
    if (this.replicated(rangeVarSchema(rel)))
      this.report(`${verb} ${rangeVarName(rel)}: ${DATA_CHANGE_REASON}`)
  }

  private contractChange(what: string, why: string) {
    this.report(`${what}: PlanetScale gets each migration before Supabase, ${why}. ${WAIT_FOR_SWITCH}`)
  }

  // `source` is the statement's SQL text, for the few cases the AST alone can't tell apart.
  async check(stmt: Node, source: string) {
    this.findDml(stmt)
    const [type, node] = Object.entries(stmt)[0] ?? []
    switch (type) {
      case 'TruncateStmt':
        for (const item of node.relations ?? [])
          this.dataChange('TRUNCATE of', item.RangeVar)
        break
      case 'CopyStmt':
        if (node.is_from && node.relation)
          this.dataChange('COPY into', node.relation)
        break
      case 'CreateTableAsStmt':
        if (node.objtype === 'OBJECT_TABLE')
          this.createdWithData('CREATE TABLE AS', node.into)
        break
      case 'DropStmt':
        this.checkDrop(node)
        break
      case 'AlterTableStmt':
        this.checkAlterTable(node)
        break
      case 'RenameStmt':
        this.checkRename(node)
        break
      case 'AlterObjectSchemaStmt':
        this.checkSetSchema(node)
        break
      case 'AlterEnumStmt':
        await this.checkEnumRename(node, source)
        break
      case 'DoStmt':
        await this.checkDoBlock(node)
        break
      case 'ExplainStmt':
        // EXPLAIN ANALYZE runs the statement; checking plain EXPLAIN too costs nothing.
        await this.check(node.query, source)
        break
    }
  }

  // INSERT / UPDATE / DELETE / MERGE anywhere in the statement, writable CTEs included.
  private findDml(value: unknown) {
    if (Array.isArray(value)) {
      value.forEach(item => this.findDml(item))
      return
    }
    if (!value || typeof value !== 'object')
      return
    for (const [key, child] of Object.entries(value)) {
      if (DEFINITION_NODES.has(key))
        continue
      if (key === 'FuncCall')
        this.checkQueueCreate(child as Node)
      // SELECT ... INTO a new table, also inside UNION branches.
      if (key === 'intoClause')
        this.createdWithData('SELECT INTO', child as Node)
      if (key in DML_NODES && (child as Node).relation)
        this.dataChange(DML_NODES[key], (child as Node).relation)
      this.findDml(child)
    }
  }

  // pgmq.create*() inserts the queue's row into pgmq.meta, so it is a data change too.
  private checkQueueCreate(call: Node) {
    const [schema, name] = (call.funcname ?? []).map((part: Node) => part.String?.sval as string)
    if (schema === 'pgmq' && name?.startsWith('create') && this.replicated('pgmq'))
      this.report(`pgmq.${name}() inserts into pgmq.meta, which runs on both databases and replicates again (duplicate keys stop the subscription). Wait for the switch to add a queue, or create its q_/a_ tables with CREATE TABLE in the migration and insert the pgmq.meta row once on Supabase after the release.`)
  }

  private createdWithData(verb: string, into: Node) {
    const rel = into.rel
    if (into.skipData || rel.relpersistence === 't' || rel.relpersistence === 'u')
      return
    if (this.replicated(rangeVarSchema(rel)))
      this.report(`${verb} ${rangeVarName(rel)}: the new table is filled on both databases, and REFRESH PUBLICATION then copies Supabase's rows into it again (duplicate keys). Create the table empty; fill it once on Supabase after the release.`)
  }

  private checkDrop(node: Node) {
    if (node.removeType === 'OBJECT_SCHEMA') {
      for (const object of node.objects ?? []) {
        if (this.replicated(object.String?.sval))
          this.contractChange(`DROP SCHEMA ${object.String.sval}`, 'so it would lose every table in it while Supabase still sends their rows')
      }
      return
    }
    if (node.removeType === 'OBJECT_TYPE' && node.behavior === 'DROP_CASCADE') {
      for (const object of node.objects ?? []) {
        const { schema, name } = nameListParts(object.TypeName?.names ?? [])
        if (this.replicated(schema))
          this.contractChange(`DROP TYPE ${qualify(schema, name)} CASCADE`, 'so it would drop the columns of that type while Supabase still sends them')
      }
      return
    }
    if (node.removeType !== 'OBJECT_TABLE')
      return
    for (const object of node.objects ?? []) {
      const { schema, name } = nameListParts(object.List?.items ?? [])
      if (this.replicated(schema))
        this.contractChange(`DROP TABLE ${qualify(schema, name)}`, 'so it would lose the table while Supabase still sends its rows')
    }
  }

  private checkAlterTable(node: Node) {
    if (node.objtype !== 'OBJECT_TABLE' || !this.replicated(rangeVarSchema(node.relation)))
      return
    const table = rangeVarName(node.relation)
    for (const { AlterTableCmd: cmd } of node.cmds ?? []) {
      if (cmd?.subtype === 'AT_DropColumn')
        this.contractChange(`DROP COLUMN ${table}.${cmd.name}`, 'so it would lose the column while Supabase still sends it')
      if (cmd?.subtype === 'AT_SetLogged')
        this.report(`ALTER TABLE ${table} SET LOGGED: the table keeps its rows on both databases and becomes publishable, so REFRESH PUBLICATION would copy Supabase's rows into it again (duplicate keys). Wait for the switch.`)
      if (cmd?.subtype === 'AT_AlterColumnType')
        this.contractChange(`ALTER COLUMN ${table}.${cmd.name} TYPE`, 'so it would expect the new type while Supabase still sends the old one')
    }
  }

  private checkRename(node: Node) {
    if (node.renameType === 'OBJECT_SCHEMA' && this.replicated(node.subname)) {
      this.contractChange(`ALTER SCHEMA ${node.subname} RENAME TO ${node.newname}`, 'so the subscription would no longer find any of its tables')
      return
    }
    const isTableRename = node.renameType === 'OBJECT_TABLE'
    const isColumnRename = node.renameType === 'OBJECT_COLUMN' && node.relationType === 'OBJECT_TABLE'
    if ((!isTableRename && !isColumnRename) || !this.replicated(rangeVarSchema(node.relation)))
      return
    const table = rangeVarName(node.relation)
    if (isTableRename)
      this.contractChange(`RENAME TABLE ${table} TO ${node.newname}`, 'so the subscription would no longer find the table Supabase sends')
    else
      this.contractChange(`RENAME COLUMN ${table}.${node.subname} TO ${node.newname}`, 'so it would no longer have the column Supabase sends')
  }

  private checkSetSchema(node: Node) {
    if (node.objectType !== 'OBJECT_TABLE')
      return
    const from = rangeVarSchema(node.relation)
    if (this.replicated(from) || this.replicated(node.newschema))
      this.contractChange(`ALTER TABLE ${rangeVarName(node.relation)} SET SCHEMA ${node.newschema}`, 'so the table would move while Supabase still sends it under its old name')
  }

  // ADD VALUE and RENAME VALUE can parse to the same node (the parser drops empty
  // labels), so read the RENAME VALUE keywords from the statement's tokens.
  private async checkEnumRename(node: Node, source: string) {
    const ignored = new Set(['SCONST', 'IDENT', 'SQL_COMMENT', 'C_COMMENT'])
    const words = (await scan(source)).tokens
      .filter(token => !ignored.has(token.tokenName))
      .map(token => token.text.toUpperCase())
    const isRename = node.oldVal !== undefined || words.some((word, i) => word === 'RENAME' && words[i + 1] === 'VALUE')
    if (!isRename)
      return
    const { schema, name } = nameListParts(node.typeName ?? [])
    if (this.replicated(schema))
      this.contractChange(`ALTER TYPE ${qualify(schema, name)} RENAME VALUE '${node.oldVal ?? ''}'`, 'so it would reject the old value Supabase still sends')
  }

  private async checkDoBlock(node: Node) {
    const args: Node[] = node.args ?? []
    const body = args.find(arg => arg.DefElem?.defname === 'as')?.DefElem.arg.String.sval as string | undefined
    const language = args.find(arg => arg.DefElem?.defname === 'language')?.DefElem.arg.String.sval ?? 'plpgsql'
    if (body === undefined || language.toLowerCase() !== 'plpgsql') {
      this.report(`DO block in language ${language}: it can't be checked. Rewrite it as plain SQL or PL/pgSQL.`)
      return
    }
    let tag = 'replication_window_check'
    while (body.includes(`$${tag}$`))
      tag += '_'
    const wrapped = `CREATE FUNCTION pg_temp.replication_window_check() RETURNS void LANGUAGE plpgsql AS $${tag}$${body}$${tag}$`
    const parsed = await parsePlPgSQL(wrapped)
    const queries: string[] = []
    const expressions: string[] = []
    this.collectPlpgsql(parsed, queries, expressions)
    for (const query of queries) {
      for (const { stmt } of (await parse(query)).stmts ?? []) {
        if (stmt)
          await this.check(stmt, query)
      }
    }
    // Conditions and assignments run too (IF pgmq.create(...) ...). Only calls matter there,
    // so look for the pgmq.create* call in the tokens instead of parsing the expression.
    for (const expression of expressions) {
      const words = (await scan(expression)).tokens
        .filter(token => token.tokenName !== 'SQL_COMMENT' && token.tokenName !== 'C_COMMENT')
        .map(token => token.tokenName === 'IDENT' && token.text.startsWith('"') ? token.text.slice(1, -1).replaceAll('""', '"') : token.text.toLowerCase())
      words.forEach((word, i) => {
        if (word === 'pgmq' && words[i + 1] === '.' && words[i + 2]?.startsWith('create') && words[i + 3] === '(')
          this.checkQueueCreate({ funcname: [{ String: { sval: 'pgmq' } }, { String: { sval: words[i + 2] } }] })
      })
    }
  }

  // Collects the SQL statements a PL/pgSQL body runs; flags dynamic SQL, which can't be checked.
  private collectPlpgsql(value: unknown, queries: string[], expressions: string[]) {
    if (Array.isArray(value)) {
      value.forEach(item => this.collectPlpgsql(item, queries, expressions))
      return
    }
    if (!value || typeof value !== 'object')
      return
    for (const [key, child] of Object.entries(value)) {
      if (key === 'PLpgSQL_stmt_dynexecute' || key === 'PLpgSQL_stmt_dynfors' || key === 'dynquery') {
        this.report('EXECUTE in a DO block: dynamic SQL can\'t be checked against the replication window rules. Write the statements out, or add a "-- replication-window: allow <reason>" line if they are safe.')
        continue
      }
      const expr = child as Node
      if (key === 'PLpgSQL_expr' && typeof expr.query === 'string')
        (expr.parseMode === 0 ? queries : expressions).push(expr.query)
      else
        this.collectPlpgsql(child, queries, expressions)
    }
  }
}

const utf8 = new TextDecoder()

function lineAt(sql: Uint8Array, byteOffset: number) {
  return utf8.decode(sql.subarray(0, byteOffset)).split('\n').length
}

/** Statements in `sql` that break Supabase -> PlanetScale replication. */
export async function checkMigrationSql(sql: string, replicatedSchemas: string[]): Promise<Finding[]> {
  const bytes = new TextEncoder().encode(sql)
  const schemas = new Set(replicatedSchemas)
  const findings: Finding[] = []
  for (const { stmt, stmt_location: location = 0, stmt_len: length = 0 } of (await parse(sql)).stmts ?? []) {
    // stmt_location points just after the previous ';', so skip leading whitespace and comments.
    if (!stmt)
      continue
    const leading = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/.exec(utf8.decode(bytes.subarray(location)))?.[0] ?? ''
    const checker = new StatementChecker(schemas, lineAt(bytes, location + new TextEncoder().encode(leading).length))
    const source = utf8.decode(length ? bytes.subarray(location, location + length) : bytes.subarray(location))
    await checker.check(stmt, source)
    findings.push(...checker.findings)
  }
  return findings
}

function parseConfig(raw: unknown): ReplicationWindowConfig {
  const config = raw as Partial<ReplicationWindowConfig>
  if (typeof config?.active !== 'boolean')
    throw new Error('"active" must be true or false')
  if (typeof config.checkAfter !== 'string' || !/^\d{14}$/.test(config.checkAfter))
    throw new Error('"checkAfter" must be a 14-digit migration timestamp (YYYYMMDDHHMMSS)')
  if (!Array.isArray(config.replicatedSchemas) || config.replicatedSchemas.length === 0 || !config.replicatedSchemas.every(s => typeof s === 'string' && s.length > 0))
    throw new Error('"replicatedSchemas" must be a non-empty list of schema names')
  return { active: config.active, checkAfter: config.checkAfter, replicatedSchemas: config.replicatedSchemas }
}

interface CheckResult {
  ok: boolean
  output: string[]
}

export async function runReplicationWindowCheck(configPath: string, migrationsDir: string): Promise<CheckResult> {
  const output: string[] = []
  let config: ReplicationWindowConfig
  try {
    config = parseConfig(JSON.parse(readFileSync(configPath, 'utf8')))
  }
  catch (error) {
    return { ok: false, output: [`❌ Invalid ${configPath}: ${(error as Error).message}`] }
  }
  if (!config.active)
    return { ok: true, output: ['Replication window is not active; skipping the additive-only migration check.'] }

  const files = readdirSync(migrationsDir)
    .filter(file => MIGRATION_FILE.exec(file)?.[1]! > config.checkAfter)
    .sort()
  output.push(`Replication window is active: checking ${files.length} migration(s) newer than ${config.checkAfter}.`)

  let ok = true
  for (const file of files) {
    const path = join(migrationsDir, file)
    const sql = readFileSync(path, 'utf8')
    const allow = ALLOW_ANNOTATION.exec(HEADER_COMMENTS.exec(sql)?.[0] ?? '')
    if (allow) {
      const reason = allow[1].trim()
      if (!reason) {
        ok = false
        output.push(`❌ ${path}: "-- replication-window: allow" needs a reason after it.`)
      }
      else {
        output.push(`⚠️  ${path}: skipped by annotation (${reason})`)
      }
      continue
    }
    let findings: Finding[]
    try {
      findings = await checkMigrationSql(sql, config.replicatedSchemas)
    }
    catch (error) {
      ok = false
      output.push(`❌ ${path}: could not parse the SQL: ${(error as Error).message}`)
      continue
    }
    for (const finding of findings) {
      ok = false
      output.push(`❌ ${path}:${finding.line}: ${finding.message}`)
    }
  }

  if (ok) {
    output.push('✅ Migrations are additive-only, as the replication window requires.')
  }
  else {
    output.push('')
    output.push('During the Supabase -> PlanetScale replication window, migrations must be additive only (see "Replication window" in AGENTS.md).')
    output.push('If a statement only touches a table that is not published (for example an UNLOGGED table), add "-- replication-window: allow <reason>" to the file.')
  }
  return { ok, output }
}

if (import.meta.main) {
  const root = process.cwd()
  const result = await runReplicationWindowCheck(
    process.env.REPLICATION_WINDOW_CONFIG ?? join(root, 'supabase', 'replication-window.json'),
    process.env.REPLICATION_WINDOW_MIGRATIONS_DIR ?? join(root, 'supabase', 'migrations'),
  )
  for (const line of result.output)
    process.stdout.write(`${line}\n`)
  process.exit(result.ok ? 0 : 1)
}
