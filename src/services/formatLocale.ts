import { getActivePinia } from 'pinia'
import { i18n } from '~/modules/i18n'
import { useMainStore } from '~/stores/main'

export const DEFAULT_FORMAT_LOCALE = 'en-GB'

const FORMAT_SAMPLE_DATE = new Date(2026, 6, 13)
const FORMAT_SAMPLE_NUMBER = 1234567.89

export const FORMAT_LOCALE_REGIONS = [
  { countryCode: 'AE', locale: 'ar-AE' },
  { countryCode: 'AR', locale: 'es-AR' },
  { countryCode: 'AT', locale: 'de-AT' },
  { countryCode: 'AU', locale: 'en-AU' },
  { countryCode: 'BE', locale: 'nl-BE' },
  { countryCode: 'BR', locale: 'pt-BR' },
  { countryCode: 'CA', locale: 'en-CA' },
  { countryCode: 'CH', locale: 'de-CH' },
  { countryCode: 'CL', locale: 'es-CL' },
  { countryCode: 'CN', locale: 'zh-CN' },
  { countryCode: 'CO', locale: 'es-CO' },
  { countryCode: 'DE', locale: 'de-DE' },
  { countryCode: 'DK', locale: 'da-DK' },
  { countryCode: 'ES', locale: 'es-ES' },
  { countryCode: 'FI', locale: 'fi-FI' },
  { countryCode: 'FR', locale: 'fr-FR' },
  { countryCode: 'GB', locale: 'en-GB' },
  { countryCode: 'HK', locale: 'en-HK' },
  { countryCode: 'ID', locale: 'id-ID' },
  { countryCode: 'IE', locale: 'en-IE' },
  { countryCode: 'IL', locale: 'en-IL' },
  { countryCode: 'IN', locale: 'en-IN' },
  { countryCode: 'IT', locale: 'it-IT' },
  { countryCode: 'JP', locale: 'ja-JP' },
  { countryCode: 'KR', locale: 'ko-KR' },
  { countryCode: 'MX', locale: 'es-MX' },
  { countryCode: 'NL', locale: 'nl-NL' },
  { countryCode: 'NO', locale: 'nb-NO' },
  { countryCode: 'NZ', locale: 'en-NZ' },
  { countryCode: 'PL', locale: 'pl-PL' },
  { countryCode: 'PT', locale: 'pt-PT' },
  { countryCode: 'RU', locale: 'ru-RU' },
  { countryCode: 'SA', locale: 'ar-SA-u-ca-gregory-nu-latn' },
  { countryCode: 'SE', locale: 'sv-SE' },
  { countryCode: 'SG', locale: 'en-SG' },
  { countryCode: 'TH', locale: 'th-TH-u-ca-gregory-nu-latn' },
  { countryCode: 'TR', locale: 'tr-TR' },
  { countryCode: 'TW', locale: 'zh-TW' },
  { countryCode: 'UA', locale: 'uk-UA' },
  { countryCode: 'US', locale: 'en-US' },
  { countryCode: 'VN', locale: 'vi-VN' },
  { countryCode: 'ZA', locale: 'en-ZA' },
] as const

export interface FormatLocaleOption {
  label: string
  value: string
}

function getCanonicalLocale(locale: string) {
  try {
    return Intl.getCanonicalLocales(locale)[0] ?? null
  }
  catch {
    return null
  }
}

export function normalizeFormatLocale(locale?: string | null) {
  const canonical = getCanonicalLocale(String(locale || '').trim())
  if (!canonical)
    return null

  const hasDateSupport = Intl.DateTimeFormat.supportedLocalesOf([canonical]).length > 0
  const hasNumberSupport = Intl.NumberFormat.supportedLocalesOf([canonical]).length > 0
  return hasDateSupport && hasNumberSupport ? canonical : null
}

// Regional convention used when the account has no explicit format_locale, so a French UI shows French numbers.
const UI_LANGUAGE_FORMAT_LOCALES: Record<string, string> = {
  'de': 'de-DE',
  'es': 'es-ES',
  'fr': 'fr-FR',
  'hi': 'en-IN',
  'id': 'id-ID',
  'it': 'it-IT',
  'ja': 'ja-JP',
  'ko': 'ko-KR',
  'pl': 'pl-PL',
  'pt-br': 'pt-BR',
  'ru': 'ru-RU',
  'tr': 'tr-TR',
  'vi': 'vi-VN',
  'zh-cn': 'zh-CN',
}

export function getUiFormatLocale() {
  return UI_LANGUAGE_FORMAT_LOCALES[String(i18n.global.locale.value)] ?? DEFAULT_FORMAT_LOCALE
}

export function resolveFormatLocale(locale?: string | null) {
  return normalizeFormatLocale(locale) ?? getUiFormatLocale()
}

const NUMBER_FORMATTER_CACHE_LIMIT = 128
const DATE_TIME_FORMATTER_CACHE_LIMIT = 128
const DISPLAY_NAMES_CACHE_LIMIT = 64

class BoundedFormatterCache<V> {
  private readonly map = new Map<string, V>()
  private lastKey: string | undefined
  private lastValue: V | undefined

  constructor(private readonly maxSize: number) {}

  getOrCreate(key: string, create: () => V): V {
    if (this.lastKey === key && this.lastValue !== undefined)
      return this.lastValue

    const existing = this.map.get(key)
    if (existing !== undefined) {
      this.map.delete(key)
      this.map.set(key, existing)
      this.lastKey = key
      this.lastValue = existing
      return existing
    }

    const created = create()
    if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey)
        if (this.lastKey === oldestKey) {
          this.lastKey = undefined
          this.lastValue = undefined
        }
      }
    }
    this.map.set(key, created)
    this.lastKey = key
    this.lastValue = created
    return created
  }
}

const numberFormatterCache = new BoundedFormatterCache<Intl.NumberFormat>(NUMBER_FORMATTER_CACHE_LIMIT)
const dateTimeFormatterCache = new BoundedFormatterCache<Intl.DateTimeFormat>(DATE_TIME_FORMATTER_CACHE_LIMIT)
const displayNamesCache = new BoundedFormatterCache<Intl.DisplayNames>(DISPLAY_NAMES_CACHE_LIMIT)

function formatOptionEntry(key: string, value: unknown): string {
  return `${key}=${typeof value}:${String(value)}`
}

function buildIntlCacheKey(locale: string, options?: object): string {
  if (!options)
    return locale
  const record = options as Record<string, unknown>
  const keys = Object.keys(record)
  const len = keys.length
  if (len === 0)
    return locale
  if (len === 1) {
    const k0 = keys[0]
    const v0 = record[k0]
    return v0 === undefined ? locale : `${locale}\0${formatOptionEntry(k0, v0)}`
  }
  if (len === 2) {
    const k0 = keys[0]
    const k1 = keys[1]
    const v0 = record[k0]
    const v1 = record[k1]
    if (v0 === undefined && v1 === undefined)
      return locale
    if (v0 === undefined)
      return `${locale}\0${formatOptionEntry(k1, v1)}`
    if (v1 === undefined)
      return `${locale}\0${formatOptionEntry(k0, v0)}`
    return k0 < k1
      ? `${locale}\0${formatOptionEntry(k0, v0)}\0${formatOptionEntry(k1, v1)}`
      : `${locale}\0${formatOptionEntry(k1, v1)}\0${formatOptionEntry(k0, v0)}`
  }
  keys.sort()
  let serialized = ''
  for (let i = 0; i < len; i++) {
    const key = keys[i]
    const value = record[key]
    if (value === undefined)
      continue
    serialized += `\0${formatOptionEntry(key, value)}`
  }
  return serialized ? `${locale}${serialized}` : locale
}

export function getNumberFormatter(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = buildIntlCacheKey(locale, options)
  return numberFormatterCache.getOrCreate(key, () => new Intl.NumberFormat(locale, options))
}

export function getDateTimeFormatter(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = buildIntlCacheKey(locale, options)
  return dateTimeFormatterCache.getOrCreate(key, () => new Intl.DateTimeFormat(locale, options))
}

export function getDisplayNames(locale: string, options: Intl.DisplayNamesOptions): Intl.DisplayNames {
  const key = buildIntlCacheKey(locale, options)
  return displayNamesCache.getOrCreate(key, () => new Intl.DisplayNames([locale], options))
}

function getAccountFormatLocale() {
  const pinia = getActivePinia()
  if (!pinia)
    return null

  return useMainStore(pinia).user?.format_locale ?? null
}

let lastAccountLocale: string | null = null
let normalizedAccountLocale: string | null = null

export function getFormatLocale() {
  const locale = getAccountFormatLocale()
  if (locale !== lastAccountLocale) {
    normalizedAccountLocale = normalizeFormatLocale(locale)
    lastAccountLocale = locale
  }
  // Always read the reactive UI language when the account has no usable override.
  return normalizedAccountLocale ?? getUiFormatLocale()
}

export function createNumberFormatter(options?: Intl.NumberFormatOptions) {
  let locale: string
  let formatter: Intl.NumberFormat
  return (value: number | bigint) => {
    const current = getFormatLocale()
    if (locale !== current) {
      formatter = getNumberFormatter(current, options)
      locale = current
    }
    return formatter.format(value)
  }
}

const formatDefaultNumber = createNumberFormatter()

export function formatNumber(value: number | bigint, options?: Intl.NumberFormatOptions) {
  return options ? getNumberFormatter(getFormatLocale(), options).format(value) : formatDefaultNumber(value)
}

export function formatNumberValue(value: number | null | undefined, options?: Intl.NumberFormatOptions) {
  return formatNumber(Number(value ?? 0), options)
}

export function getFormatLocaleOptions(displayLanguage?: string | null): FormatLocaleOption[] {
  const language = String(displayLanguage || i18n.global.locale.value || 'en')
  const regionNames = typeof Intl.DisplayNames === 'function'
    ? getDisplayNames(language, { type: 'region' })
    : null

  return FORMAT_LOCALE_REGIONS.map(({ countryCode, locale }) => {
    const countryName = regionNames?.of(countryCode) ?? countryCode
    const dateSample = getDateTimeFormatter(locale).format(FORMAT_SAMPLE_DATE)
    const numberSample = getNumberFormatter(locale).format(FORMAT_SAMPLE_NUMBER)

    return {
      label: `${countryName} - ${dateSample} - ${numberSample}`,
      value: locale,
    }
  }).sort((left, right) => left.label.localeCompare(right.label, language))
}
