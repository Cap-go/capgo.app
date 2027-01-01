import type { BuildLogger } from '../../request.js'
import { useMemo, useState } from 'react'
import { handleCustomMsg } from '../../qr.js'
import { sanitizeBuildLogLines } from '../build-log.js'

const PAGE_SIZE = 128

// React can process many WebSocket messages in one render. Share completed
// pages between updates and copy only the unfinished page and page index.
function appendLines(pages: string[][], lines: string[]): string[][] {
  const next = pages.slice()
  const tail = next.at(-1)
  let offset = 0
  if (tail && tail.length < PAGE_SIZE) {
    offset = Math.min(PAGE_SIZE - tail.length, lines.length)
    next[next.length - 1] = tail.concat(lines.slice(0, offset))
  }
  for (; offset < lines.length; offset += PAGE_SIZE)
    next.push(lines.slice(offset, offset + PAGE_SIZE))
  return next
}

function updateProgress(pages: string[][], percent: number): string[][] {
  const line = `Uploading: ${percent.toFixed(0)}%`
  for (const [i, page] of pages.entries()) {
    const index = page.findIndex(l => l.startsWith('Uploading:'))
    if (index >= 0)
      return pages.with(i, page.with(index, line))
  }
  return appendLines(pages, [line])
}

export function useBuildOutput() {
  const [pages, setPages] = useState<string[][]>([])
  // The viewer, recovery details and support uploads all expect a flat snapshot.
  // concat is faster here, but avoid the engine's argument limit for huge logs.
  const buildOutput = useMemo(() => pages.length < 8192 ? Array<string>().concat(...pages) : pages.flat(), [pages])

  function createBuildLogger(cancelled: () => boolean): BuildLogger {
    const info = (line: string) => {
      if (!cancelled())
        setPages(prev => appendLines(prev, [line]))
    }
    return {
      info,
      error: msg => info(`✖ ${msg}`),
      warn: msg => info(`⚠ ${msg}`),
      success: msg => info(`✔ ${msg}`),
      buildLog: (msg) => {
        if (!cancelled())
          setPages(prev => appendLines(prev, sanitizeBuildLogLines(msg)))
      },
      uploadProgress: (percent) => {
        if (!cancelled())
          setPages(prev => updateProgress(prev, percent))
      },
      customMsg: (kind, data) => handleCustomMsg(kind, data, info, info),
    }
  }

  return { buildOutput, createBuildLogger, resetBuildOutput: () => setPages([]) }
}
