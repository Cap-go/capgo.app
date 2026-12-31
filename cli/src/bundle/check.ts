import type { Dirent } from 'node:fs'
import { Buffer } from 'node:buffer'
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'

const SCRIPT_TAG_RE = /<script\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi
const SCRIPT_SRC_ATTR_RE = /[\s"']src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const EXTERNAL_OR_SCHEME_SRC_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

function searchInFile(filePath: string, needle: Buffer): boolean {
  return readFileSync(filePath).indexOf(needle) !== -1
}

function isUnknownDirentType(entry: Dirent): boolean {
  return !entry.isDirectory()
    && !entry.isFile()
    && !entry.isSymbolicLink()
    && !entry.isBlockDevice()
    && !entry.isCharacterDevice()
    && !entry.isFIFO()
    && !entry.isSocket()
}

function resolveIndexHtmlScriptCandidate(rootDir: string, rawSrc: string): string | null {
  const cleaned = rawSrc.split(/[?#]/, 1)[0].trim()
  if (!cleaned || EXTERNAL_OR_SCHEME_SRC_RE.test(cleaned))
    return null

  let decoded = cleaned
  try {
    decoded = decodeURIComponent(cleaned)
  }
  catch {
    // Keep the raw path if percent-decoding fails.
  }

  const relativeSrc = decoded.replace(/^\/+/, '')
  if (!relativeSrc)
    return null

  const candidate = resolve(rootDir, relativeSrc)
  const rel = relative(rootDir, candidate)
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    return null
  if (extname(candidate) !== '.js')
    return null

  return candidate
}

function searchIndexHtmlScripts(rootDir: string, needle: Buffer, checkedFiles: Set<string>): boolean {
  let indexHtml: string
  try {
    if (!readdirSync(rootDir).includes('index.html'))
      return false
    indexHtml = readFileSync(join(rootDir, 'index.html'), 'utf8')
  }
  catch {
    return false
  }

  SCRIPT_TAG_RE.lastIndex = 0
  let tagMatch = SCRIPT_TAG_RE.exec(indexHtml)
  while (tagMatch !== null) {
    const srcMatch = SCRIPT_SRC_ATTR_RE.exec(tagMatch[0])
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3]
    if (rawSrc) {
      const candidate = resolveIndexHtmlScriptCandidate(rootDir, rawSrc)
      if (candidate && !checkedFiles.has(candidate)) {
        checkedFiles.add(candidate)
        try {
          if (statSync(candidate).isFile() && searchInFile(candidate, needle))
            return true
        }
        catch {
          // Ignore missing or unreadable script targets and fall back to directory walk.
        }
      }
    }
    tagMatch = SCRIPT_TAG_RE.exec(indexHtml)
  }

  return false
}

function walkDirectoryForString(
  currentDir: string,
  needle: Buffer,
  visitedDirs: Set<string>,
  checkedFiles: Set<string>,
): boolean {
  const entries = readdirSync(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const entryPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      if (walkDirectoryForString(entryPath, needle, visitedDirs, checkedFiles))
        return true
    }
    else if (entry.isFile()) {
      if (extname(entry.name) === '.js' && !checkedFiles.has(entryPath)) {
        if (searchInFile(entryPath, needle))
          return true
      }
    }
    else if (entry.isSymbolicLink() || isUnknownDirentType(entry)) {
      let stats: ReturnType<typeof statSync>
      try {
        stats = statSync(entryPath)
      }
      catch {
        // Ignore broken or inaccessible symlinks.
        continue
      }

      if (stats.isDirectory()) {
        let realTarget: string
        try {
          realTarget = realpathSync(entryPath)
        }
        catch {
          continue
        }
        if (visitedDirs.has(realTarget))
          continue
        visitedDirs.add(realTarget)
        if (walkDirectoryForString(entryPath, needle, visitedDirs, checkedFiles))
          return true
      }
      else if (stats.isFile() && extname(entry.name) === '.js' && !checkedFiles.has(entryPath)) {
        if (searchInFile(entryPath, needle))
          return true
      }
    }
  }

  return false
}

export function searchInDirectory(dirPath: string, searchString: string): boolean {
  const rootDir = resolve(dirPath)
  const needle = Buffer.from(searchString, 'utf8')
  const checkedFiles = new Set<string>()

  if (searchIndexHtmlScripts(rootDir, needle, checkedFiles))
    return true

  const visitedDirs = new Set<string>()
  try {
    visitedDirs.add(realpathSync(rootDir))
  }
  catch {
    // Let readdirSync below surface missing/inaccessible directory errors.
  }

  return walkDirectoryForString(rootDir, needle, visitedDirs, checkedFiles)
}

export function checkIndexPosition(dirPath: string): boolean {
  return readdirSync(dirPath).includes('index.html')
}
