import type { Pixels } from './compare'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import sharp from 'sharp'
import { visibleChange, visibleVideoChange } from './compare'

const VIDEO_FPS = 4

export async function decodeImage(encoded: Buffer): Promise<Pixels> {
  const { data, info } = await sharp(encoded).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data }
}

function readVideoFrames(file: string): Pixels[] {
  const run = (command: string, args: string[]) => {
    const result = spawnSync(command, args, { maxBuffer: 2 ** 31 - 1 })
    if (result.status !== 0)
      throw new Error(`${command} could not read ${file}: ${result.error?.message ?? result.stderr}`)
    return result.stdout
  }
  const [width, height] = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]).toString().trim().split(',').map(Number)
  const raw = run('ffmpeg', ['-loglevel', 'error', '-i', file, '-vf', `fps=${VIDEO_FPS}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'])
  const size = width * height * 4
  return Array.from({ length: Math.floor(raw.length / size) }, (_, i) => ({ width, height, data: raw.subarray(i * size, (i + 1) * size) }))
}

function write(target: string, data: Buffer) {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
}

/** Replace `target` only when the new image looks different. Returns why it was written, or null when it was kept. */
export async function publishImage(target: string, data: Buffer): Promise<string | null> {
  let reason: string | null = 'new file'
  if (existsSync(target)) {
    const current = readFileSync(target)
    reason = current.equals(data) ? null : visibleChange(await decodeImage(current), await decodeImage(data))
  }
  if (reason)
    write(target, data)
  return reason
}

/**
 * Same for one recording. `base` is the path without extension; the mp4, the webm, and the
 * poster come from one take, so they are replaced together or not at all.
 */
export async function publishVideo(base: string, files: { mp4: string, webm: string, poster: Buffer }): Promise<string | null> {
  const targets = { mp4: `${base}.mp4`, webm: `${base}.webm`, poster: `${base}-poster.webp` }
  const reason = Object.values(targets).every(existsSync)
    ? visibleVideoChange(readVideoFrames(targets.mp4), readVideoFrames(files.mp4), VIDEO_FPS)
    : 'new file'
  if (reason) {
    write(targets.mp4, readFileSync(files.mp4))
    write(targets.webm, readFileSync(files.webm))
    write(targets.poster, files.poster)
  }
  return reason
}
