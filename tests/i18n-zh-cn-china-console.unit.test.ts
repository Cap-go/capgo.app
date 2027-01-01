import { describe, expect, it } from 'vitest'
import enMessages from '../messages/en.json'
import zhCnCommittedMessages from '../messages/zh-cn.json'
import { applyCommittedLocaleOverrides, i18n } from '../src/modules/i18n'

describe('zh-cn committed china console copy', () => {
  it('ships a Chinese china-console-suggestion string', () => {
    expect(zhCnCommittedMessages['china-console-suggestion']).toMatch(/[\u4e00-\u9fff]/)
    expect(zhCnCommittedMessages['china-console-suggestion']).not.toContain('Having trouble')
  })

  it('overrides remote zh-cn catalog strings for the china banner key', () => {
    const merged = applyCommittedLocaleOverrides('zh-cn', {
      'china-console-suggestion': 'Having trouble reaching the API from your network? Try the China console at',
    })
    expect(merged['china-console-suggestion']).toBe(zhCnCommittedMessages['china-console-suggestion'])
  })

  it('boots zh-cn with only committed overrides and falls back to en for missing keys', () => {
    const zhMessages = i18n.global.getLocaleMessage('zh-cn') as Record<string, unknown>
    expect(Object.keys(zhMessages)).toEqual(['china-console-suggestion'])
    expect(Object.keys(zhMessages).length).toBeLessThan(Object.keys(enMessages).length)
    expect(i18n.global.t('china-console-suggestion', {}, { locale: 'zh-cn' })).toBe(
      zhCnCommittedMessages['china-console-suggestion'],
    )
    expect(i18n.global.t('credits-flexibility-cta-description', {}, { locale: 'zh-cn' })).toBe(
      enMessages['credits-flexibility-cta-description'],
    )
  })
})
