import pixelmatch from 'pixelmatch'

/** Decoded RGBA pixels: encoding and metadata are already gone. */
export interface Pixels { width: number, height: number, data: Uint8Array }

export interface Tolerance {
  /** pixelmatch colour threshold for one pixel (0 to 1). */
  pixel: number
  /** Clearly different pixels allowed in one TILE x TILE area. */
  tilePixels: number
  /** Average colour shift (0 to 255, per channel) allowed in one TILE x TILE area. */
  tileShift: number
}

const TILE = 16

// Judged per small tile, never over the whole image: one changed digit is a tiny share of a
// 2160px capture but fills its own tile, while compression noise is spread thin everywhere.
// Measured on real captures: 0.06 ignores a WebP quality of 90 instead of 80 and random noise of
// 3 levels per pixel, and still sees a new 1px divider. 0.1 misses the divider, 0.05 sees the noise.
export const IMAGE_TOLERANCE: Tolerance = { pixel: 0.06, tilePixels: 8, tileShift: 4 }
// Video frames went through a much lossier codec twice (screencast, then H.264).
export const VIDEO_TOLERANCE: Tolerance = { pixel: 0.1, tilePixels: 16, tileShift: 6 }

/** Why `next` is a visible change from `previous`, or null when only noise differs. */
export function visibleChange(previous: Pixels, next: Pixels, tolerance: Tolerance = IMAGE_TOLERANCE): string | null {
  const { width, height } = next
  if (previous.width !== width || previous.height !== height)
    return `size ${previous.width}x${previous.height} -> ${width}x${height}`
  // Common for a video that stands still, and much faster than the per-tile check.
  if (Buffer.compare(previous.data, next.data) === 0)
    return null

  const mask = new Uint8Array(width * height * 4)
  // includeAA: anti-aliased pixels count too, otherwise thin text can change unnoticed.
  pixelmatch(previous.data, next.data, mask, width, height, { threshold: tolerance.pixel, includeAA: true, diffMask: true })

  // Half-tile steps, so a change on a tile border is still whole in a neighbouring tile.
  for (let top = 0; top < height; top += TILE / 2) {
    for (let left = 0; left < width; left += TILE / 2) {
      const bottom = Math.min(top + TILE, height)
      const right = Math.min(left + TILE, width)
      let different = 0
      const shift = [0, 0, 0]
      for (let y = top; y < bottom; y++) {
        for (let i = (y * width + left) * 4, end = (y * width + right) * 4; i < end; i += 4) {
          if (mask[i + 3] > 0)
            different++
          for (let channel = 0; channel < 3; channel++)
            shift[channel] += next.data[i + channel] - previous.data[i + channel]
        }
      }
      if (different > tolerance.tilePixels)
        return `${different} different pixels near ${left},${top}`
      const area = (bottom - top) * (right - left)
      const average = Math.max(...shift.map(Math.abs)) / area
      // Slivers at the edge have too few pixels for a meaningful average.
      if (area >= TILE * TILE / 4 && average > tolerance.tileShift)
        return `colour shift of ${average.toFixed(1)} near ${left},${top}`
    }
  }
  return null
}

/**
 * Same question for two recordings, given as frames sampled at `fps`. Two takes never line up
 * exactly, so only frames where the picture stands still are compared, each with the frames of
 * the other take within `slackSeconds`.
 */
export function visibleVideoChange(previous: Pixels[], next: Pixels[], fps: number, slackSeconds = 1.5): string | null {
  const slack = Math.ceil(slackSeconds * fps)
  if (Math.abs(previous.length - next.length) > slack)
    return `length ${(previous.length / fps).toFixed(1)}s -> ${(next.length / fps).toFixed(1)}s`

  const unmatched = (from: Pixels[], to: Pixels[]) => {
    const sameAsNext = from.slice(1).map((frame, i) => !visibleChange(from[i], frame, VIDEO_TOLERANCE))
    return from.findIndex((frame, i) => {
      // Nearest frame first: it nearly always matches, and each comparison reads the whole picture.
      const nearby = to.map((_, j) => j).filter(j => Math.abs(j - i) <= slack).sort((a, b) => Math.abs(a - i) - Math.abs(b - i))
      return sameAsNext[i - 1] && sameAsNext[i] && !nearby.some(j => !visibleChange(frame, to[j], VIDEO_TOLERANCE))
    })
  }
  // Both ways: a screen that disappeared is a change too.
  for (const index of [unmatched(next, previous), unmatched(previous, next)]) {
    if (index >= 0)
      return `different picture at ${(index / fps).toFixed(1)}s`
  }
  return null
}
