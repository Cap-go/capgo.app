import type { Pixels } from '../scripts/marketing-screenshots/compare'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_NOW, demoSeedSql } from '../scripts/marketing-screenshots/clock'
import { visibleVideoChange } from '../scripts/marketing-screenshots/compare'
import { decodeImage, publishImage, publishVideo } from '../scripts/marketing-screenshots/publish-files'

const WIDTH = 640
const HEIGHT = 400
const DEMOS = 'apps/web/public/landing-demos'

type Rect = [x: number, y: number, width: number, height: number, color: [number, number, number]]
const TEXT: [number, number, number] = [226, 232, 240]
const CARD: [number, number, number] = [30, 41, 59]

/** Rows of thin strokes on a dark card: as hard for WebP as the console's text. */
function screen(extra: Rect[] = []): Pixels {
  const data = new Uint8Array(WIDTH * HEIGHT * 4)
  const fill = ([x, y, width, height, color]: Rect) => {
    for (let row = y; row < y + height; row++) {
      for (let column = x; column < x + width; column++)
        data.set([...color, 255], (row * WIDTH + column) * 4)
    }
  }
  fill([0, 0, WIDTH, HEIGHT, [15, 23, 42]])
  fill([20, 20, 600, 360, CARD])
  for (let y = 40; y < 360; y += 30) {
    for (let x = 40; x < 400; x += 9)
      fill([x, y, 2 + (x + y) % 4, 14, TEXT])
  }
  extra.forEach(fill)
  return { width: WIDTH, height: HEIGHT, data }
}

/** Every pixel moves a little, as with another GPU or font rasterizer. */
function withNoise(image: Pixels, amount: number): Pixels {
  let seed = 7
  return { ...image, data: image.data.map((value, i) => {
    if (i % 4 === 3)
      return value
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.max(0, Math.min(255, value + Math.round((seed / 2147483648 - 0.5) * 2 * amount)))
  }) }
}

function webp(image: Pixels, quality = 80) {
  return sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).webp({ quality })
}

// "3" to "8": two short strokes, about the smallest real change a capture can have.
const OTHER_DIGIT: Rect[] = [[500, 100, 2, 6, TEXT], [500, 108, 2, 6, TEXT]]

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'marketing-screenshots-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('publishImage', () => {
  async function publishOver(current: Buffer, next: Buffer) {
    const target = join(dir, 'shot.webp')
    writeFileSync(target, current)
    const reason = await publishImage(target, next)
    expect(readFileSync(target).equals(reason ? next : current)).toBe(true)
    return reason
  }

  it('keeps an identical image', async () => {
    const image = await webp(screen()).toBuffer()
    expect(await publishOver(image, Buffer.from(image))).toBeNull()
  })

  it('keeps the file when only its metadata differs', async () => {
    const next = await webp(screen()).withExif({ IFD0: { ImageDescription: 'captured on another day' } }).toBuffer()
    const current = await webp(screen()).toBuffer()
    expect(next.equals(current)).toBe(false)
    expect(await publishOver(current, next)).toBeNull()
  })

  it('keeps the file when only its encoding differs', async () => {
    expect(await publishOver(await webp(screen(), 80).toBuffer(), await webp(screen(), 90).toBuffer())).toBeNull()
  })

  it('keeps the file when the rendering is only noisy', async () => {
    expect(await publishOver(await webp(screen()).toBuffer(), await webp(withNoise(screen(), 3)).toBuffer())).toBeNull()
  })

  it('replaces the file when one digit changes', async () => {
    expect(await publishOver(await webp(screen()).toBuffer(), await webp(screen(OTHER_DIGIT)).toBuffer())).not.toBeNull()
  })

  it('replaces the file when a faint 1px divider appears', async () => {
    const next = screen([[420, 290, 180, 1, [51, 65, 85]]])
    expect(await publishOver(await webp(screen()).toBuffer(), await webp(next).toBuffer())).not.toBeNull()
  })

  it('replaces the file when a surface gets a slightly different colour', async () => {
    const next = screen([[420, 200, 100, 60, [CARD[0] + 8, CARD[1] + 8, CARD[2] + 8]]])
    expect(await publishOver(await webp(screen()).toBuffer(), await webp(next).toBuffer())).toContain('colour shift')
  })

  it('replaces the file when its size changes', async () => {
    const next = await webp(screen()).extend({ bottom: 2 }).toBuffer()
    expect(await publishOver(await webp(screen()).toBuffer(), next)).toBe('size 640x400 -> 640x402')
  })

  it('writes a new file', async () => {
    const target = join(dir, 'new/shot.webp')
    const image = await webp(screen()).toBuffer()
    expect(await publishImage(target, image)).toBe('new file')
    expect(readFileSync(target).equals(image)).toBe(true)
  })
})

describe('videos', () => {
  const first = screen()
  const second = screen([[420, 60, 180, 200, [16, 185, 129]]])
  const other = screen([[420, 60, 180, 200, [16, 185, 129]], [440, 80, 60, 40, TEXT]])
  const take = (...parts: [Pixels, number][]) => parts.flatMap(([frame, count]) => Array.from({ length: count }, () => frame))

  it('ignores timing and compression differences between two takes', async () => {
    const lossy = await decodeImage(await webp(second, 60).toBuffer())
    expect(visibleVideoChange(take([first, 6], [second, 8]), take([first, 8], [lossy, 7]), 4)).toBeNull()
  })

  it('sees a changed, a new, and a missing screen', () => {
    expect(visibleVideoChange(take([first, 6], [second, 8]), take([first, 6], [other, 8]), 4)).toContain('different picture')
    expect(visibleVideoChange(take([first, 10]), take([first, 6], [second, 4]), 4)).toContain('different picture')
    expect(visibleVideoChange(take([first, 6], [second, 4]), take([first, 10]), 4)).toContain('different picture')
  })

  it('sees one changed digit', () => {
    expect(visibleVideoChange(take([first, 10]), take([screen(OTHER_DIGIT), 10]), 4)).toContain('different picture')
  })

  it('sees a much longer recording', () => {
    expect(visibleVideoChange(take([first, 6]), take([first, 20]), 4)).toBe('length 1.5s -> 5.0s')
  })

  it('replaces the mp4, the webm, and the poster together when one is missing', async () => {
    const base = join(dir, 'tour')
    for (const [name, content] of [['tour.mp4', 'old'], ['tour.webm', 'old'], ['next.mp4', 'new mp4'], ['next.webm', 'new webm']])
      writeFileSync(join(dir, name), content)
    expect(await publishVideo(base, { mp4: join(dir, 'next.mp4'), webm: join(dir, 'next.webm'), poster: Buffer.from('new poster') })).toBe('new file')
    expect(['.mp4', '.webm', '-poster.webp'].map(suffix => readFileSync(base + suffix, 'utf8'))).toEqual(['new mp4', 'new webm', 'new poster'])
  })
})

describe('demo clock', () => {
  it('stays in the past, so the login token is not seen as expired', () => {
    expect(DEMO_NOW).toBeLessThan(Date.now())
  })

  it('leaves no real date in the seed', () => {
    const statements = demoSeedSql().replace(/^\s*--.*$/gm, '')
    expect(statements).toContain(`'${new Date(DEMO_NOW).toISOString()}'::timestamptz`)
    expect(statements).not.toMatch(/\b(?:now\s*\(|current_date|current_timestamp|random\s*\()/i)
  })
})

describe('publish.sh', () => {
  const script = resolve(import.meta.dirname, '../scripts/marketing-screenshots/publish.sh')
  let website: string
  let ghLog: string

  function git(...args: string[]) {
    return execFileSync('git', args, { cwd: website, encoding: 'utf8', stdio: 'pipe' }).trim()
  }

  function publish(dryRun: string, prState = '') {
    return execFileSync('bash', [script], {
      cwd: website,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, GH_LOG: ghLog, PR_STATE: prState, DRY_RUN: dryRun, RUN_URL: 'https://example.com/run/1' },
    })
  }

  const state = () => ({ head: git('rev-parse', 'HEAD'), remote: git('ls-remote', 'origin') })
  const prCreated = () => existsSync(ghLog) && readFileSync(ghLog, 'utf8').includes('pr create')

  beforeEach(() => {
    website = join(dir, 'website')
    ghLog = join(dir, 'gh.log')
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin/gh'), '#!/bin/sh\necho "$@" >> "$GH_LOG"\n[ "$2" = view ] && [ -n "$PR_STATE" ] && echo "$PR_STATE"\nexit 0\n')
    chmodSync(join(dir, 'bin/gh'), 0o755)
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'origin.git')])
    execFileSync('git', ['init', '-q', '-b', 'main', website])
    git('config', 'user.name', 'test')
    git('config', 'user.email', 'test@example.com')
    git('config', 'commit.gpgsign', 'false')
    git('remote', 'add', 'origin', join(dir, 'origin.git'))
    mkdirSync(join(website, DEMOS), { recursive: true })
    writeFileSync(join(website, DEMOS, 'a.webp'), 'a')
    writeFileSync(join(website, DEMOS, 'b.webp'), 'b')
    git('add', '-A')
    git('commit', '-qm', 'first')
    git('push', '-q', 'origin', 'main')
  })

  it('makes no commit, push, or pull request when nothing changed', () => {
    const before = state()
    expect(publish('false')).toContain('nothing to commit')
    expect(state()).toEqual(before)
    expect(existsSync(ghLog)).toBe(false)
  })

  it('only lists the changes in a dry run', () => {
    writeFileSync(join(website, DEMOS, 'a.webp'), 'changed')
    const before = state()
    expect(publish('true')).toContain(`M\t${DEMOS}/a.webp`)
    expect(state()).toEqual(before)
    expect(existsSync(ghLog)).toBe(false)
  })

  it('commits only the changed and new files', () => {
    writeFileSync(join(website, DEMOS, 'a.webp'), 'changed')
    writeFileSync(join(website, DEMOS, 'c.webp'), 'new')
    writeFileSync(join(website, 'unrelated.txt'), 'x')
    publish('false')
    expect(git('show', '--format=', '--name-status', 'origin/chore/refresh-console-screenshots').split('\n')).toEqual([`M\t${DEMOS}/a.webp`, `A\t${DEMOS}/c.webp`])
    expect(prCreated()).toBe(true)
  })

  it('does not push again when the open pull request has the same images', () => {
    writeFileSync(join(website, DEMOS, 'a.webp'), 'changed')
    publish('false')
    git('switch', '-q', 'main')
    writeFileSync(join(website, DEMOS, 'a.webp'), 'changed')
    const before = state()
    expect(publish('false', 'OPEN')).toContain('nothing to push')
    expect(state()).toEqual(before)
    git('reset', '-q', '--hard')
    writeFileSync(join(website, DEMOS, 'a.webp'), 'changed again')
    publish('false', 'OPEN')
    expect(state().remote).not.toBe(before.remote)
  })
})

describe('workflow', () => {
  it('publishes only from main and gives the token to the publishing step alone', () => {
    const workflow = readFileSync(resolve(import.meta.dirname, '../.github/workflows/marketing_screenshots.yml'), 'utf8')
    expect(workflow).toContain('PUBLISH: ${{ github.ref == \'refs/heads/main\' && !inputs.dry_run && secrets.PERSONAL_ACCESS_TOKEN != \'\' }}')
    const steps = workflow.split(/^ {6}- /m).filter(step => step.includes('${{ secrets.PERSONAL_ACCESS_TOKEN }}'))
    expect(steps).toHaveLength(1)
    expect(steps[0]).toContain('if: env.PUBLISH == \'true\'')
  })
})
