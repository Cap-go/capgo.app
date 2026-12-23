interface Constraint {
  min: number
  max: number
  aliases?: Record<string, string>
}

const MINUTE_CONSTRAINT: Constraint = { min: 0, max: 59 }
const HOUR_CONSTRAINT: Constraint = { min: 0, max: 23 }
const DAY_CONSTRAINT: Constraint = { min: 1, max: 31 }
const MONTH_CONSTRAINT: Constraint = {
  min: 1,
  max: 12,
  aliases: { jan: '1', feb: '2', mar: '3', apr: '4', may: '5', jun: '6', jul: '7', aug: '8', sep: '9', oct: '10', nov: '11', dec: '12' },
}
const WEEKDAY_CONSTRAINT: Constraint = {
  min: 0,
  max: 7,
  aliases: { mon: '1', tue: '2', wed: '3', thu: '4', fri: '5', sat: '6', sun: '7' },
}

const TIME_NICKNAMES: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@hourly': '0 * * * *',
  '@minutely': '* * * * *',
}

function parseElement(element: string, constraint: Constraint): Set<number> {
  const result = new Set<number>()
  if (element === '*') {
    for (let i = constraint.min; i <= constraint.max; i++)
      result.add(i)
    return result
  }
  const listElements = element.split(',')
  if (listElements.length > 1) {
    for (const item of listElements) {
      for (const value of parseElement(item, constraint))
        result.add(value)
    }
    return result
  }
  const parseSingle = (token: string): number => {
    const resolved = constraint.aliases?.[token.toLowerCase()] ?? token
    if (!/^\d+$/.test(resolved))
      throw new Error(`Failed to parse ${element}: ${resolved} is NaN.`)
    const num = Number.parseInt(resolved, 10)
    if (num < constraint.min || num > constraint.max)
      throw new Error(`Failed to parse ${element}: ${resolved} is outside of constraint range of ${constraint.min} - ${constraint.max}.`)
    return num
  }
  const match = /^(([0-9a-zA-Z]+)-([0-9a-zA-Z]+)|\*)(\/([0-9]+))?$/.exec(element)
  if (!match) {
    result.add(parseSingle(element))
    return result
  }
  let start = match[1] === '*' ? constraint.min : parseSingle(match[2]!)
  const end = match[1] === '*' ? constraint.max : parseSingle(match[3]!)
  if (constraint === WEEKDAY_CONSTRAINT && start === 7 && end !== 7)
    start = 0
  if (start > end)
    throw new Error(`Failed to parse ${element}: Invalid range (start: ${start}, end: ${end}).`)
  const step = match[5] === undefined ? 1 : Number.parseInt(match[5], 10)
  if (!Number.isInteger(step) || step < 1)
    throw new Error(`Failed to parse step: Expected ${match[5]} to be greater than 0.`)
  for (let i = start; i <= end; i += step)
    result.add(i)
  return result
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate()
}

function daysBetweenWeekdays(from: number, to: number): number {
  return from <= to ? to - from : 6 - from + to + 1
}

export interface ParsedCronExpression {
  getNextDate: (startDate?: Date) => Date
}

export function parseCronExpression(cronExpression: string): ParsedCronExpression {
  if (typeof cronExpression !== 'string')
    throw new TypeError('Invalid cron expression: must be of type string.')
  const trimmed = cronExpression.trim()
  const normalized = TIME_NICKNAMES[trimmed.toLowerCase()] ?? trimmed
  const elements = normalized.split(/\s+/).filter(Boolean)
  if (elements.length < 5 || elements.length > 6)
    throw new Error('Invalid cron expression: expected 5 or 6 elements.')
  const offset = elements.length === 6 ? 1 : 0
  const seconds = offset ? [...parseElement(elements[0]!, { min: 0, max: 59 })].sort((a, b) => a - b) : [0]
  const minutes = [...parseElement(elements[offset]!, MINUTE_CONSTRAINT)].sort((a, b) => a - b)
  const hours = [...parseElement(elements[offset + 1]!, HOUR_CONSTRAINT)].sort((a, b) => a - b)
  const days = [...parseElement(elements[offset + 2]!, DAY_CONSTRAINT)].sort((a, b) => a - b)
  const months = [...parseElement(elements[offset + 3]!, MONTH_CONSTRAINT)].map(m => m - 1).sort((a, b) => a - b)
  const weekdays = [...new Set([...parseElement(elements[offset + 4]!, WEEKDAY_CONSTRAINT)].map(w => w % 7))].sort((a, b) => a - b)
  const isWildcardField = (field: string) => /^\*(?:\/1)?$/.test(field)
  const daysRestricted = !isWildcardField(elements[offset + 2]!)
  const weekdaysRestricted = !isWildcardField(elements[offset + 4]!)

  const findNextTime = (hour: number, minute: number, second: number) => {
    const startHour = hours.find(h => h >= hour)
    if (startHour === undefined)
      return undefined
    if (startHour !== hour)
      return { hour: startHour, minute: minutes[0]!, second: seconds[0]! }
    const startMinute = minutes.find(m => m >= minute)
    if (startMinute !== undefined) {
      if (startMinute !== minute)
        return { hour, minute: startMinute, second: seconds[0]! }
      const nextSecond = seconds.find(s => s > second)
      if (nextSecond !== undefined)
        return { hour, minute, second: nextSecond }
      const followingMinute = minutes.find(m => m >= minute + 1)
      if (followingMinute !== undefined)
        return { hour, minute: followingMinute, second: seconds[0]! }
    }
    const followingHour = hours.find(h => h >= hour + 1)
    if (followingHour !== undefined)
      return { hour: followingHour, minute: minutes[0]!, second: seconds[0]! }
    return undefined
  }

  const findNextDay = (year: number, month: number, startDay: number): number | undefined => {
    const dim = daysInMonth(year, month)
    if (!daysRestricted && !weekdaysRestricted)
      return startDay > dim ? undefined : startDay
    let byDay: number | undefined
    if (daysRestricted) {
      const candidate = days.find(d => d >= startDay)
      if (candidate !== undefined && candidate <= dim)
        byDay = candidate
    }
    let byWeekday: number | undefined
    if (weekdaysRestricted) {
      const startWeekday = new Date(year, month, startDay).getDay()
      const target = weekdays.find(w => w >= startWeekday) ?? weekdays[0]
      if (target !== undefined) {
        const candidate = startDay + daysBetweenWeekdays(startWeekday, target)
        if (candidate <= dim)
          byWeekday = candidate
      }
    }
    if (byDay !== undefined && byWeekday !== undefined)
      return Math.min(byDay, byWeekday)
    return byDay ?? byWeekday
  }

  return {
    getNextDate(startDate = new Date()) {
      const startYear = startDate.getFullYear()
      const startMonth = startDate.getMonth()
      const startDay = startDate.getDate()
      const startHour = startDate.getHours()
      const startMinute = startDate.getMinutes()
      const startSecond = startDate.getSeconds()
      let minYear = startYear
      let startIndexMonth = months.findIndex(m => m >= startMonth)
      if (startIndexMonth === -1) {
        startIndexMonth = 0
        minYear++
      }
      const maxIterations = months.length * 400
      for (let i = 0; i < maxIterations; i++) {
        const year = minYear + Math.floor((startIndexMonth + i) / months.length)
        const month = months[(startIndexMonth + i) % months.length]!
        const isStartMonth = year === startYear && month === startMonth
        let day = findNextDay(year, month, isStartMonth ? startDay : 1)
        const isSameStartDay = isStartMonth && day === startDay
        if (day !== undefined && isSameStartDay) {
          const nextTime = findNextTime(startHour, startMinute, startSecond)
          if (nextTime)
            return new Date(year, month, day, nextTime.hour, nextTime.minute, nextTime.second)
          day = findNextDay(year, month, day + 1)
        }
        if (day !== undefined && !(isStartMonth && day === startDay))
          return new Date(year, month, day, hours[0]!, minutes[0]!, seconds[0]!)
      }
      throw new Error('No valid next date was found.')
    },
  }
}
