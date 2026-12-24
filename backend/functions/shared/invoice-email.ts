const EMAIL_REGEX = /^(?!\.)(?!.*\.\.)([a-z0-9_'+\-.]*)[a-z0-9_+-]@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i

export interface InvoiceEmailPreferences {
  enabled: boolean
  recipients: string[]
  defaultEmail: string
}

export interface ParsedInvoiceEmailPreferences {
  enabled: boolean
  recipients: string[]
}

export type InvoiceEmailPreferencesParseResult
  = | { success: true, data: ParsedInvoiceEmailPreferences }
    | { success: false, error: Error }

function safeParse(value: unknown): InvoiceEmailPreferencesParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return { success: false, error: new Error('Invalid invoice email preferences') }

  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'enabled' && key !== 'recipients')
      return { success: false, error: new Error(`Unexpected key: ${key}`) }
  }

  if (typeof record.enabled !== 'boolean')
    return { success: false, error: new Error('enabled must be a boolean') }

  if (!Array.isArray(record.recipients) || record.recipients.length > 5)
    return { success: false, error: new Error('recipients must be an array of at most 5 email addresses') }

  const normalized: string[] = []
  for (const entry of record.recipients) {
    if (typeof entry !== 'string')
      return { success: false, error: new Error('Each recipient must be a string') }
    const trimmed = entry.trim()
    if (trimmed.length === 0 || trimmed.length > 254 || /[\r\n]/.test(trimmed) || !EMAIL_REGEX.test(trimmed))
      return { success: false, error: new Error('Invalid recipient email address') }
    normalized.push(trimmed.toLowerCase())
  }

  return {
    success: true,
    data: {
      enabled: record.enabled,
      recipients: [...new Set(normalized)],
    },
  }
}

export const invoiceEmailPreferencesSchema = {
  safeParse,
  parse(value: unknown): ParsedInvoiceEmailPreferences {
    const result = safeParse(value)
    if (!result.success)
      throw result.error
    return result.data
  },
}
