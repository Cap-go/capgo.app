const ESC = '\\u001B'
const BEL = '\\u0007'
const ANSI_PATTERN = new RegExp(`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}]*(?:${BEL}|${ESC}\\\\)|[@-Z\\\\-_])`, 'g')
const MARK_PATTERN = /\p{Mark}/u

export type TableCell = string | number | boolean | null | undefined

export interface FormatTableOptions {
  headers?: TableCell[]
  rows: TableCell[][]
  measureWidth?: (value: string) => number
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '')
}

function isWideCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0x1100
    && (
      codePoint <= 0x115F
      || codePoint === 0x2329
      || codePoint === 0x232A
      || (codePoint >= 0x2600 && codePoint <= 0x27BF)
      || (codePoint >= 0x2E80 && codePoint <= 0xA4CF && codePoint !== 0x303F)
      || (codePoint >= 0xAC00 && codePoint <= 0xD7A3)
      || (codePoint >= 0xF900 && codePoint <= 0xFAFF)
      || (codePoint >= 0xFE10 && codePoint <= 0xFE19)
      || (codePoint >= 0xFE30 && codePoint <= 0xFE6F)
      || (codePoint >= 0xFF00 && codePoint <= 0xFF60)
      || (codePoint >= 0xFFE0 && codePoint <= 0xFFE6)
      || (codePoint >= 0x1F000 && codePoint <= 0x1FAFF)
    )
  )
}

export function visibleWidth(value: string): number {
  let width = 0

  for (const char of stripAnsi(value)) {
    const codePoint = char.codePointAt(0)
    if (!codePoint)
      continue

    if (codePoint <= 0x1F || (codePoint >= 0x7F && codePoint <= 0x9F))
      continue
    if (codePoint === 0x200D || (codePoint >= 0xFE00 && codePoint <= 0xFE0F) || MARK_PATTERN.test(char))
      continue

    width += isWideCodePoint(codePoint) ? 2 : 1
  }

  return width
}

function cellToString(cell: TableCell): string {
  if (cell == null)
    return ''

  return String(cell)
}

function bold(value: string): string {
  return `\x1B[1m${value}\x1B[0m`
}

export function formatTable({ headers = [], rows, measureWidth = visibleWidth }: FormatTableOptions): string {
  const normalizedHeaders = headers.map(cellToString)
  const normalizedRows = rows.map(row => row.map(cellToString))
  if (!normalizedHeaders.length && !normalizedRows.length)
    return ''

  // Bundle histories can exceed the argument limit of Math.max(...rows).
  const widths = normalizedHeaders.map(value => measureWidth(value))
  for (const row of normalizedRows) {
    for (let index = 0; index < row.length; index++)
      widths[index] = Math.max(widths[index] ?? 0, measureWidth(row[index] ?? ''))
  }

  const renderLine = (left: string, middle: string, right: string) =>
    `${left}${widths.map(width => '─'.repeat(width)).join(middle)}${right}`

  const renderRow = (row: string[], header = false) =>
    `│ ${widths.map((width, index) => {
      const value = row[index] ?? ''
      const padding = width - measureWidth(value)
      return (header ? bold(value) : value) + ' '.repeat(padding)
    }).join(' │ ')} │`

  return [
    renderLine('╭─', '─┬─', '─╮'),
    ...(normalizedHeaders.length
      ? [
          renderRow(normalizedHeaders, true),
          ...(normalizedRows.length ? [renderLine('├─', '─┼─', '─┤')] : []),
        ]
      : []),
    ...normalizedRows.map(row => renderRow(row)),
    renderLine('╰─', '─┴─', '─╯'),
  ].join('\n')
}
