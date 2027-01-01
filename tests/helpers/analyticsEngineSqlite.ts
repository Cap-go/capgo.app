import { DatabaseSync } from 'node:sqlite'

export interface AppLogRow {
  device: string
  action: string
  version?: string
  /** double2: the rate our own sampling stored. 0 means a row written before sampling. */
  rate?: number
  /** _sample_interval: the rate Analytics Engine itself applied. */
  interval?: number
  /** 'YYYY-MM-DD HH:MM:SS', UTC. */
  at: string
}

/**
 * Runs the real Analytics Engine SQL on an in-memory `app_log`, for tests that
 * compare what two sets of queries return on the same rows. It covers only the
 * date and argMax calls these queries use; it does not prove a query is valid
 * Analytics Engine SQL (use lintAnalyticsEngineSql and the live check for that).
 */
export function createAppLogSqlite(appId: string, rows: AppLogRow[]) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE app_log (
    index1 TEXT, blob1 TEXT, blob2 TEXT, blob3 TEXT, blob4 TEXT,
    double1 REAL, double2 REAL, _sample_interval INTEGER, timestamp TEXT
  )`)
  const insert = db.prepare('INSERT INTO app_log VALUES (?, ?, ?, ?, \'\', 0, ?, ?, ?)')
  for (const row of rows)
    insert.run(appId, row.device, row.action, row.version ?? '1.0.0', row.rate ?? 0, row.interval ?? 1, row.at)

  return (sql: string) => {
    const translated = sql
      .replace(/formatDateTime\(toStartOfInterval\(timestamp, INTERVAL '1' DAY\), '%Y-%m-%d'\)/g, 'substr(timestamp, 1, 10)')
      .replace(/toDateTime\(('[^']+')\)/g, '$1')
      // The newest row's value: timestamps have a fixed width, so max() sorts them.
      .replace(/argMax\((\w+), timestamp\)/g, 'substr(max(timestamp || $1), 20)')
    const statement = db.prepare(translated)
    const data = statement.all()
    const names = statement.columns().map(column => column.name)
    return {
      meta: names.map(name => ({ name, type: data.some(row => typeof row[name] === 'string') ? 'String' : 'Float64' })),
      data,
      rows: data.length,
    }
  }
}
