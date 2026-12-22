import { toast } from 'vue-sonner'
import { getSelectedLanguage, i18n, loadLanguageAsync, normalizeLanguage, RemoteLanguageError } from '../modules/i18n'

const BLACK_FLAG = '🏴'
const CANCEL_TAG = '\u{E007F}'
const REGIONAL_INDICATOR_OFFSET = 0x1F1E6 - 0x61
const TAG_LATIN_OFFSET = 0xE0061 - 0x61

function shiftLowercaseLetter(letter: string, offset: number): string {
  return String.fromCodePoint(letter.toLowerCase().charCodeAt(0) + offset)
}

export function countryCodeToFlagEmoji(countryCode: string): string {
  if (!countryCode)
    throw new Error('countryCode is required')
  const upper = countryCode.toUpperCase()
  if (upper.startsWith('GB-')) {
    const extended = (upper === 'GB-CYM' ? 'GB-WLS' : upper).replace('-', '')
    return BLACK_FLAG + Array.from(extended, letter => shiftLowercaseLetter(letter, TAG_LATIN_OFFSET)).join('') + CANCEL_TAG
  }
  const region = upper.split('-').pop() ?? upper
  return Array.from(region, letter => shiftLowercaseLetter(letter, REGIONAL_INDICATOR_OFFSET)).join('')
}

const countryCodes: Record<string, string> = {
  'en': 'US',
  'hi': 'IN',
  'ja': 'JP',
  'ko': 'KR',
  'pt-br': 'BR',
  'vi': 'VN',
  'zh-cn': 'CN',
}

export function getEmoji(locale: string) {
  return countryCodeToFlagEmoji((countryCodes[locale] ?? locale).toUpperCase())
}

export async function changeLanguage(lang: string) {
  const currentLanguage = getSelectedLanguage()
  const nextLanguage = normalizeLanguage(lang)

  if (currentLanguage === nextLanguage)
    return currentLanguage

  try {
    await loadLanguageAsync(nextLanguage)
    return nextLanguage
  }
  catch (error) {
    if (error instanceof RemoteLanguageError && error.reason === 'pending')
      toast.info(i18n.global.t('translation-not-ready'))
    else
      toast.error(i18n.global.t('translation-unavailable'))

    return currentLanguage
  }
}
