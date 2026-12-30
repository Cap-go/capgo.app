import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it } from 'vitest'
import { i18n } from '../src/modules/i18n'
import {
  FORMAT_LOCALE_REGIONS,
  formatNumber,
  formatNumberValue,
  getDateTimeFormatter,
  getDisplayNames,
  getFormatLocale,
  getFormatLocaleOptions,
  getNumberFormatter,
  resolveFormatLocale,
} from '../src/services/formatLocale'
import { formatPlanAmount } from '../src/services/planPrices'
import { formatStripeAmount } from '../src/services/stripe'
import { useMainStore } from '../src/stores/main'

describe('format locale helpers', () => {
  it.concurrent('keeps explicit regional conventions separate from language', () => {
    expect(resolveFormatLocale('en-US')).toBe('en-US')
    expect(resolveFormatLocale('fr-FR')).toBe('fr-FR')
    expect(resolveFormatLocale('pt-BR')).toBe('pt-BR')
    expect(resolveFormatLocale('not-a-locale')).toBe('en-GB')
  })

  it('falls back to the UI language when the account has no format locale', () => {
    setActivePinia(createPinia())
    try {
      expect(formatNumberValue(2000)).toBe('2,000')
      i18n.global.locale.value = 'fr' as any
      expect(getFormatLocale()).toBe('fr-FR')
      expect(formatNumberValue(2000)).toBe(new Intl.NumberFormat('fr-FR').format(2000))
      expect(formatNumberValue(2000)).not.toBe('2,000')
    }
    finally {
      i18n.global.locale.value = 'en' as any
    }
  })

  it('uses the account format locale from the main store', () => {
    setActivePinia(createPinia())
    const main = useMainStore()
    main.user = {
      ban_time: null,
      country: 'France',
      created_at: null,
      created_via_invite: false,
      discord_username: null,
      email: 'test@capgo.app',
      email_preferences: {},
      enable_notifications: true,
      first_name: 'Test',
      format_locale: 'fr-FR',
      github_id: null,
      github_username: null,
      id: '00000000-0000-0000-0000-000000000000',
      image_url: null,
      last_name: 'User',
      onboarding: {},
      opt_for_newsletters: false,
      updated_at: null,
    }

    expect(getFormatLocale()).toBe('fr-FR')
    expect(formatNumberValue(1234567.89)).toBe(new Intl.NumberFormat('fr-FR').format(1234567.89))
    setActivePinia(createPinia())
  })

  it.concurrent('maps countries to locales that carry their date and number conventions', () => {
    expect(FORMAT_LOCALE_REGIONS.find(region => region.countryCode === 'BR')?.locale).toBe('pt-BR')
    expect(FORMAT_LOCALE_REGIONS.find(region => region.countryCode === 'RU')?.locale).toBe('ru-RU')
    expect(FORMAT_LOCALE_REGIONS.find(region => region.countryCode === 'TR')?.locale).toBe('tr-TR')
    expect(FORMAT_LOCALE_REGIONS.find(region => region.countryCode === 'TH')?.locale).toBe('th-TH-u-ca-gregory-nu-latn')
  })

  it.concurrent('lists country convention options with date and number samples', () => {
    const options = getFormatLocaleOptions('en')
    const france = options.find(option => option.value === 'fr-FR')
    const brazil = options.find(option => option.value === 'pt-BR')
    const us = options.find(option => option.value === 'en-US')

    expect(france?.label).toContain(new Intl.DateTimeFormat('fr-FR').format(new Date(2026, 6, 13)))
    expect(france?.label).toContain(new Intl.NumberFormat('fr-FR').format(1234567.89))
    expect(brazil?.label).toContain(new Intl.DateTimeFormat('pt-BR').format(new Date(2026, 6, 13)))
    expect(brazil?.label).toContain(new Intl.NumberFormat('pt-BR').format(1234567.89))
    expect(us?.label).toContain(new Intl.DateTimeFormat('en-US').format(new Date(2026, 6, 13)))
  })
})

it('tracks account and fallback changes without mixing custom number options', () => {
  setActivePinia(createPinia())
  const main = useMainStore()
  const original = i18n.global.locale.value
  try {
    for (const locale of ['de-DE', 'en-US', 'invalid-locale!', null]) {
      main.user = { format_locale: locale } as typeof main.user
      const expected = locale === 'de-DE' || locale === 'en-US' ? locale : 'en-GB'
      expect(formatNumberValue(1234.56)).toBe(new Intl.NumberFormat(expected).format(1234.56))
      const options = { maximumFractionDigits: 0 }
      expect(formatNumberValue(1234.56, options)).toBe(new Intl.NumberFormat(expected, options).format(1234.56))
    }
    i18n.global.locale.value = 'fr' as any
    expect(formatNumberValue(1234.56)).toBe(new Intl.NumberFormat('fr-FR').format(1234.56))
  }
  finally {
    i18n.global.locale.value = original
    setActivePinia(createPinia())
  }
})

describe('Intl formatter memoization and cache bounds', () => {
  it('matches fresh Intl.NumberFormat, formatPlanAmount, and formatStripeAmount output across locales and options', () => {
    setActivePinia(createPinia())
    const main = useMainStore()
    try {
      const locales = ['en-GB', 'en-US', 'fr-FR', 'de-DE', 'ja-JP', 'pt-BR']
      const currencies = ['usd', 'eur', 'gbp', 'jpy', 'kwd', 'brl']
      const optionSamples: Intl.NumberFormatOptions[] = [
        {},
        { maximumFractionDigits: 0 },
        { minimumFractionDigits: 2, maximumFractionDigits: 2 },
        { useGrouping: false },
        { useGrouping: true, maximumFractionDigits: 1 },
        { style: 'percent', maximumFractionDigits: 1 },
      ]

      for (const loc of locales) {
        main.user = { format_locale: loc } as typeof main.user
        for (const options of optionSamples) {
          expect(formatNumber(12345.678, options)).toBe(new Intl.NumberFormat(loc, options).format(12345.678))
        }
        for (const currency of currencies) {
          const code = currency.toUpperCase()
          const major = currency === 'jpy' ? 4900 : currency === 'kwd' ? 4.9 : 49
          expect(formatStripeAmount(4900, currency)).toBe(
            new Intl.NumberFormat(loc, { style: 'currency', currency: code }).format(major),
          )
          expect(formatPlanAmount(49, currency, { minimumFractionDigits: 0, maximumFractionDigits: 0 })).toBe(
            new Intl.NumberFormat(loc, { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(49),
          )
        }
        // Invalid currency preserves fallback string without caching a broken formatter
        expect(formatStripeAmount(1234, 'INVALID')).toBe('12.34 INVALID')
      }
    }
    finally {
      setActivePinia(createPinia())
    }
  })

  it('canonicalizes option keys regardless of property order, undefined entries, or post-call mutation', () => {
    const a = getNumberFormatter('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
    const b = getNumberFormatter('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 0 })
    const c = getNumberFormatter('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 0, currency: undefined })
    const d = getNumberFormatter('en-US', { currency: undefined, minimumFractionDigits: 0, maximumFractionDigits: 2 })
    expect(a).toBe(b)
    expect(a).toBe(c)
    expect(a).toBe(d)

    const emptyOpts = getNumberFormatter('en-US', {})
    const noOpts = getNumberFormatter('en-US')
    expect(emptyOpts).toBe(noOpts)

    const mutable: Intl.NumberFormatOptions = { style: 'currency', currency: 'USD' }
    const usdBefore = getNumberFormatter('en-US', mutable)
    mutable.currency = 'EUR'
    const eurAfter = getNumberFormatter('en-US', mutable)
    expect(usdBefore).not.toBe(eurAfter)
    expect(usdBefore.format(10)).toBe(new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(10))
    expect(eurAfter.format(10)).toBe(new Intl.NumberFormat('en-US', { style: 'currency', currency: 'EUR' }).format(10))
  })

  it('matches fresh Intl.DateTimeFormat and Intl.DisplayNames output across locales and preserves error behavior', () => {
    const sampleDate = new Date('2026-07-13T12:30:00Z')
    for (const loc of ['en', 'en-GB', 'fr-FR', 'de-DE', 'ja-JP']) {
      expect(getDateTimeFormatter(loc, { timeZone: 'UTC', dateStyle: 'medium' }).format(sampleDate))
        .toBe(new Intl.DateTimeFormat(loc, { timeZone: 'UTC', dateStyle: 'medium' }).format(sampleDate))
      expect(getDisplayNames(loc, { type: 'currency' }).of('EUR'))
        .toBe(new Intl.DisplayNames([loc], { type: 'currency' }).of('EUR'))
      expect(getDisplayNames(loc, { type: 'region' }).of('FR'))
        .toBe(new Intl.DisplayNames([loc], { type: 'region' }).of('FR'))
    }
    expect(() => getDisplayNames('not_a_valid_locale_!!!', { type: 'currency' })).toThrow(RangeError)
  })

  it('bounds NumberFormat, DateTimeFormat, and DisplayNames caches with LRU eviction', () => {
    // NumberFormat cache cap is 128
    const firstNumber = getNumberFormatter('en-US', { minimumIntegerDigits: 1, maximumFractionDigits: 0 })
    expect(getNumberFormatter('en-US', { minimumIntegerDigits: 1, maximumFractionDigits: 0 })).toBe(firstNumber)
    let inserted = 0
    for (let minInt = 1; minInt <= 20 && inserted < 128; minInt++) {
      for (let maxFrac = 0; maxFrac <= 10 && inserted < 128; maxFrac++) {
        if (minInt === 1 && maxFrac === 0)
          continue
        getNumberFormatter('en-US', { minimumIntegerDigits: minInt, maximumFractionDigits: maxFrac })
        inserted++
      }
    }
    const reloadedNumber = getNumberFormatter('en-US', { minimumIntegerDigits: 1, maximumFractionDigits: 0 })
    expect(reloadedNumber).not.toBe(firstNumber)
    expect(getNumberFormatter('en-US', { minimumIntegerDigits: 1, maximumFractionDigits: 0 })).toBe(reloadedNumber)

    // DateTimeFormat cache cap is 128
    const firstDate = getDateTimeFormatter('en-GB', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' })
    expect(getDateTimeFormatter('en-GB', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' })).toBe(firstDate)
    const months = ['numeric', '2-digit', 'long', 'short', 'narrow'] as const
    const locales = FORMAT_LOCALE_REGIONS.map(r => r.locale)
    let dateInserted = 0
    for (const loc of locales) {
      for (const month of months) {
        if (dateInserted >= 128)
          break
        getDateTimeFormatter(loc, { timeZone: 'UTC', month })
        dateInserted++
      }
    }
    const reloadedDate = getDateTimeFormatter('en-GB', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' })
    expect(reloadedDate).not.toBe(firstDate)
    expect(getDateTimeFormatter('en-GB', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' })).toBe(reloadedDate)

    // DisplayNames cache cap is 64
    const firstDisplay = getDisplayNames('en-GB', { type: 'currency', style: 'long' })
    expect(getDisplayNames('en-GB', { type: 'currency', style: 'long' })).toBe(firstDisplay)
    let displayInserted = 0
    for (const type of ['region', 'currency'] as const) {
      for (const loc of locales) {
        if (displayInserted >= 64)
          break
        getDisplayNames(loc, { type, style: 'short' })
        displayInserted++
      }
    }
    const reloadedDisplay = getDisplayNames('en-GB', { type: 'currency', style: 'long' })
    expect(reloadedDisplay).not.toBe(firstDisplay)
    expect(getDisplayNames('en-GB', { type: 'currency', style: 'long' })).toBe(reloadedDisplay)
  })
})
