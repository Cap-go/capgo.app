import { describe, expect, it } from 'vitest'
import { embedMarkdown, findExistingUploads, parseUploadArgs, screenshotPath, screenshotUrl } from '../scripts/upload-pr-screenshots.ts'

describe('upload-pr-screenshots', () => {
  it('stores files in the folder named after the pull request', () => {
    expect(screenshotPath(4213, '.context/pr-screenshots/after.png')).toBe('capgo.app/4213/after.png')
  })

  it('builds commit-pinned raw URLs and markdown embeds', () => {
    const url = screenshotUrl('abc123', 'capgo.app/4213/after.png')
    expect(url).toBe('https://raw.githubusercontent.com/Cap-go/pr-screenshots/abc123/capgo.app/4213/after.png')
    expect(embedMarkdown('after.png', url)).toBe(`![after.png](${url})`)
    expect(embedMarkdown('demo.mp4', url)).toBe(`[demo.mp4](${url})`)
  })

  it('encodes file names that are not URL-safe', () => {
    expect(screenshotUrl('abc123', 'capgo.app/42/before #1?.png'))
      .toBe('https://raw.githubusercontent.com/Cap-go/pr-screenshots/abc123/capgo.app/42/before%20%231%3F.png')
  })

  it('validates arguments', () => {
    expect(parseUploadArgs(['42', 'a.png', 'dir/b.webp'])).toEqual({ pr: 42, files: ['a.png', 'dir/b.webp'] })
    expect(() => parseUploadArgs([])).toThrow('Usage')
    expect(() => parseUploadArgs(['abc', 'a.png'])).toThrow('Usage')
    expect(() => parseUploadArgs(['42'])).toThrow('at least one file')
    expect(parseUploadArgs(['42', 'bench.csv', 'perf.log'])).toEqual({ pr: 42, files: ['bench.csv', 'perf.log'] })
    expect(() => parseUploadArgs(['42', 'notes.zip'])).toThrow('Unsupported file type')
    expect(() => parseUploadArgs(['42', 'a/x.png', 'b/x.png'])).toThrow('Two files are named x.png')
  })

  it('reports files that would overwrite an existing upload', () => {
    expect(findExistingUploads(['after.png', 'before.png'], ['.context/pr-screenshots/after.png', 'new.png'])).toEqual(['after.png'])
    expect(findExistingUploads([], ['a.png'])).toEqual([])
  })
})
