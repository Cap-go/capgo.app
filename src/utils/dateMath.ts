export type DateInput = Date | string | number

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function toDate(input?: DateInput): Date {
  if (input === undefined)
    return new Date()
  if (typeof input === 'string') {
    const match = DATE_ONLY_RE.exec(input.trim())
    if (match)
      return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  }
  return new Date(input)
}

export function startOfLocalDay(input?: DateInput): Date {
  const date = toDate(input)
  date.setHours(0, 0, 0, 0)
  return date
}

export function endOfLocalDay(input?: DateInput): Date {
  const date = toDate(input)
  date.setHours(23, 59, 59, 999)
  return date
}

export function addDays(input: DateInput, days: number): Date {
  const date = toDate(input)
  date.setDate(date.getDate() + days)
  return date
}

export function addMonths(input: DateInput, months: number): Date {
  const date = toDate(input)
  const day = date.getDate()
  date.setDate(1)
  date.setMonth(date.getMonth() + months)
  const daysInTargetMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  date.setDate(Math.min(day, daysInTargetMonth))
  return date
}

export function addHours(input: DateInput, hours: number): Date {
  return new Date(toDate(input).getTime() + hours * 3_600_000)
}

export function addMinutes(input: DateInput, minutes: number): Date {
  return new Date(toDate(input).getTime() + minutes * 60_000)
}
