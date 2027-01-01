import type * as tsTypes from 'typescript'
import type { OnboardingScanProject } from './notify-app-ready-project'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { NodeTypes, parse as parseVue } from '@vue/compiler-dom'

const UPDATER_PACKAGE = '@capgo/capacitor-updater'
const NOTIFY_APP_READY = 'notifyAppReady'
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?|vue)$/
const EXCLUDED_DIRECTORY = /^(?:\..*|node_modules|dist|build|www|coverage|android|ios|test|tests|__tests__|__mocks__|fixtures|__fixtures__|e2e|cypress|playwright|scripts)$/
const EXCLUDED_FILE = /\.(?:test|spec|d)\.[cm]?[jt]sx?$|^capacitor\.config\./
const REQUIRE_TOKEN = /\brequire\b/
const IMPORT_PREFILTER = /\b(?:import|export|require)\b/
const JS_ESCAPE = /\\(?:\r\n|[\r\n\u2028\u2029]|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([bfnrtv0])|(.))/g
const SINGLE_ESCAPES: Record<string, string> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  0: '\0',
}

function decodeJsEscapes(content: string): string {
  return content.replace(
    JS_ESCAPE,
    (match, braced: string | undefined, hex4: string | undefined, hex2: string | undefined, single: string | undefined, other: string | undefined) => {
      if (braced !== undefined || hex4 !== undefined || hex2 !== undefined) {
        const codePoint = Number.parseInt(braced ?? hex4 ?? hex2 ?? '', 16)
        return codePoint <= 0x10FFFF ? String.fromCodePoint(codePoint) : match
      }
      if (single !== undefined)
        return SINGLE_ESCAPES[single]!
      return other ?? ''
    },
  )
}

let cachedTs: typeof tsTypes | undefined

function loadTypeScript(): typeof tsTypes {
  if (!cachedTs)
    cachedTs = createRequire(import.meta.url)('typescript') as typeof tsTypes
  return cachedTs
}

function contained(root: string, path: string): boolean {
  const fromRoot = relative(root, path)
  return !isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`)
}

function compilerOptions(ts: typeof tsTypes, dir: string): tsTypes.CompilerOptions {
  const path = ts.findConfigFile(dir, ts.sys.fileExists)
  if (!path)
    return {}
  const config = ts.readConfigFile(path, ts.sys.readFile)
  if (config.error)
    return {}
  return ts.parseJsonConfigFileContent({ ...config.config, files: [], include: [] }, ts.sys, dirname(path)).options
}

function vueScripts(content: string): string {
  // Only script blocks are JavaScript; markup/comments must not complete a todo.
  const root = parseVue(content, { parseMode: 'sfc', onError: (error) => { throw error } })
  return root.children.flatMap((node) => {
    if (node.type !== NodeTypes.ELEMENT || node.tag !== 'script')
      return []
    return node.children.flatMap(child => child.type === NodeTypes.TEXT ? [child.content] : [])
  }).join('\n')
}

function extractImportSpecifiers(ts: typeof tsTypes, filePath: string, content: string): string[] {
  const isVue = extname(filePath) === '.vue'
  const script = isVue ? vueScripts(content) : content
  if (isVue) {
    const scriptSearch = script.includes('\\') ? decodeJsEscapes(script) : script
    if (!IMPORT_PREFILTER.test(script) && !IMPORT_PREFILTER.test(scriptSearch))
      return []
  }
  return ts.preProcessFile(script, true, true).importedFiles
    .map(file => file.fileName)
    .filter(spec => spec && spec !== UPDATER_PACKAGE && !spec.startsWith('node:'))
}

function packageNameFromSpecifier(spec: string): string | undefined {
  if (spec.startsWith('.') || spec.startsWith('/'))
    return undefined
  if (spec.startsWith('@')) {
    const parts = spec.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined
  }
  return spec.split('/')[0]
}

function findNearestPackageName(startDir: string, workspaceRoot: string, cache: Map<string, string | null>): string | null {
  const visited: string[] = []
  let current = startDir
  while (true) {
    if (cache.has(current)) {
      const cached = cache.get(current)!
      for (const dir of visited)
        cache.set(dir, cached)
      return cached
    }
    visited.push(current)
    const pkgJsonPath = join(current, 'package.json')
    if (existsSync(pkgJsonPath)) {
      let name: string | null = null
      try {
        const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { name?: unknown }
        if (typeof parsed.name === 'string' && parsed.name.length > 0)
          name = parsed.name
      }
      catch {
        // Ignore unreadable package.json.
      }
      for (const dir of visited)
        cache.set(dir, name)
      return name
    }
    if (current === workspaceRoot)
      break
    const parent = dirname(current)
    if (parent === current)
      break
    current = parent
  }
  for (const dir of visited)
    cache.set(dir, null)
  return null
}

function hasWorkspaceNodeModule(pkgName: string, startDir: string, workspaceRoot: string): boolean {
  let current = startDir
  while (true) {
    const pkgDir = join(current, 'node_modules', pkgName)
    if (existsSync(pkgDir)) {
      try {
        const real = realpathSync(pkgDir)
        if (contained(workspaceRoot, real) && !relative(workspaceRoot, real).split(sep).some(part => EXCLUDED_DIRECTORY.test(part)))
          return true
      }
      catch {
        // Ignore broken symlinks.
      }
    }
    if (current === workspaceRoot)
      return false
    const parent = dirname(current)
    if (parent === current)
      return false
    current = parent
  }
}

function findTsConfig(startDir: string): string | undefined {
  let current = startDir
  while (true) {
    const candidate = join(current, 'tsconfig.json')
    if (existsSync(candidate))
      return candidate
    const parent = dirname(current)
    if (parent === current)
      return undefined
    current = parent
  }
}

function inspectTsConfigResolution(tsConfigPath: string | undefined): { mayUseAliases: boolean, mayUseRootDirs: boolean } {
  if (!tsConfigPath)
    return { mayUseAliases: false, mayUseRootDirs: false }
  try {
    const parsed = JSON.parse(readFileSync(tsConfigPath, 'utf8')) as {
      extends?: unknown
      compilerOptions?: { paths?: unknown, baseUrl?: unknown, rootDirs?: unknown }
    }
    const hasExtends = Boolean(parsed.extends)
    return {
      mayUseAliases: Boolean(hasExtends || parsed.compilerOptions?.paths || parsed.compilerOptions?.baseUrl),
      mayUseRootDirs: Boolean(hasExtends || parsed.compilerOptions?.rootDirs),
    }
  }
  catch {
    // JSONC / comments / trailing commas: let TypeScript parse it lazily.
    return { mayUseAliases: true, mayUseRootDirs: true }
  }
}

function importDeclaration(ts: typeof tsTypes, node: tsTypes.Node): tsTypes.ImportDeclaration | undefined {
  for (let parent: tsTypes.Node | undefined = node.parent; parent; parent = parent.parent) {
    if (ts.isImportDeclaration(parent))
      return parent
  }
  return undefined
}

function updaterImport(ts: typeof tsTypes, node: tsTypes.Node): boolean {
  const declaration = importDeclaration(ts, node)
  return !!declaration && ts.isStringLiteral(declaration.moduleSpecifier)
    && declaration.moduleSpecifier.text === UPDATER_PACKAGE
    && !declaration.importClause?.isTypeOnly
}

function isUpdaterReference(ts: typeof tsTypes, node: tsTypes.Expression, checker: tsTypes.TypeChecker): boolean {
  if (ts.isIdentifier(node)) {
    return !!checker.getSymbolAtLocation(node)?.declarations?.some((declaration) => {
      if (ts.isImportSpecifier(declaration)) {
        return !declaration.isTypeOnly && (declaration.propertyName ?? declaration.name).text === 'CapacitorUpdater'
          && updaterImport(ts, declaration)
      }
      if (!ts.isBindingElement(declaration) || !ts.isObjectBindingPattern(declaration.parent))
        return false
      const variable = declaration.parent.parent
      const name = declaration.propertyName ?? declaration.name
      if (!ts.isIdentifier(name) || name.text !== 'CapacitorUpdater' || !ts.isVariableDeclaration(variable))
        return false
      const initializer = variable.initializer
      return !!initializer && ts.isCallExpression(initializer)
        && ts.isIdentifier(initializer.expression) && initializer.expression.text === 'require'
        && !checker.getSymbolAtLocation(initializer.expression)
        && initializer.arguments.length === 1 && ts.isStringLiteral(initializer.arguments[0])
        && initializer.arguments[0].text === UPDATER_PACKAGE
        && ts.isVariableDeclarationList(variable.parent) && !!(variable.parent.flags & ts.NodeFlags.Const)
    })
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'CapacitorUpdater' && ts.isIdentifier(node.expression)) {
    return !!checker.getSymbolAtLocation(node.expression)?.declarations?.some(declaration =>
      ts.isNamespaceImport(declaration) && updaterImport(ts, declaration),
    )
  }
  return false
}

function hasCall(ts: typeof tsTypes, source: tsTypes.SourceFile, checker: tsTypes.TypeChecker): boolean {
  function visit(node: tsTypes.Node): boolean {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === NOTIFY_APP_READY
        && isUpdaterReference(ts, callee.expression, checker)) {
        return true
      }
      if (ts.isElementAccessExpression(callee) && ts.isStringLiteral(callee.argumentExpression)
        && callee.argumentExpression.text === NOTIFY_APP_READY && isUpdaterReference(ts, callee.expression, checker)) {
        return true
      }
    }
    return ts.forEachChild(node, visit) ?? false
  }
  return visit(source)
}

export function scanNotifyAppReadySource(project: OnboardingScanProject): 'found' | 'not_found' | 'unknown' {
  try {
    const deadline = Date.now() + 5_000
    const canonicalProjectDir = realpathSync(project.dir)
    const canonicalWebDir = project.webDir && project.webDir !== project.dir && existsSync(project.webDir)
      ? realpathSync(project.webDir)
      : project.webDir
    const seen = new Set<string>()
    const walkedFiles: string[] = []
    const skippedPackageDirs: string[] = []
    let sawSymlink = false
    let bytes = 0

    const checkBudget = () => {
      if (Date.now() > deadline || seen.size > 10_000 || bytes > 20 * 1024 * 1024)
        throw new Error('Source scan budget exceeded')
    }

    function walk(dir: string): void {
      checkBudget()
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isSymbolicLink()) {
          sawSymlink = true
          continue
        }
        if (entry.isDirectory()) {
          if (EXCLUDED_DIRECTORY.test(entry.name))
            continue
          // Other workspace packages/apps are only followed through imports.
          if (existsSync(join(path, 'package.json'))) {
            try {
              skippedPackageDirs.push(realpathSync(path))
            }
            catch {
              // Ignore unreadable nested package dirs.
            }
            continue
          }
          walk(path)
        }
        else if (entry.isFile() && SOURCE_EXTENSION.test(path) && !EXCLUDED_FILE.test(basename(path))) {
          walkedFiles.push(path)
        }
      }
    }
    walk(canonicalProjectDir)

    // When the entire workspace root is project.dir with no nested packages or symlinks,
    // walk() has already discovered every reachable non-excluded file in the workspace.
    const needsImportFollowing = project.workspaceRoot !== canonicalProjectDir || skippedPackageDirs.length > 0 || sawSymlink

    const updaterCandidates = new Map<string, string>()
    const notifyCandidates = new Map<string, string>()
    const requireShadowCandidates = new Map<string, string>()
    let anyUpdaterUsesRequire = false
    const importQueue: Array<{ original: string, specs: string[] }> = []

    function addFile(path: string, alreadyCanonical = false): void {
      checkBudget()
      if (!SOURCE_EXTENSION.test(path) || EXCLUDED_FILE.test(basename(path)))
        return
      const canonical = alreadyCanonical ? path : realpathSync(path)
      if (seen.has(canonical) || !contained(project.workspaceRoot, canonical)
        || relative(project.workspaceRoot, canonical).split(sep).some(part => EXCLUDED_DIRECTORY.test(part))
        || (canonicalWebDir && canonicalWebDir !== canonicalProjectDir && contained(canonicalWebDir, canonical))) {
        return
      }
      seen.add(canonical)
      const size = statSync(canonical).size
      if (size > 1024 * 1024)
        throw new Error('Source file too large')
      bytes += size
      checkBudget()

      const content = readFileSync(canonical, 'utf8')
      const searchText = content.includes('\\') ? decodeJsEscapes(content) : content
      const hasUpdater = content.includes(UPDATER_PACKAGE) || searchText.includes(UPDATER_PACKAGE)
      const hasNotify = content.includes(NOTIFY_APP_READY) || searchText.includes(NOTIFY_APP_READY)
      const hasRequire = REQUIRE_TOKEN.test(content) || (searchText !== content && REQUIRE_TOKEN.test(searchText))
      if (hasUpdater) {
        updaterCandidates.set(canonical, content)
        if (hasRequire)
          anyUpdaterUsesRequire = true
      }
      if (hasNotify) {
        notifyCandidates.set(canonical, content)
      }
      if (!hasUpdater && !hasNotify && hasRequire) {
        requireShadowCandidates.set(canonical, content)
      }

      if (needsImportFollowing && (IMPORT_PREFILTER.test(content) || (searchText !== content && IMPORT_PREFILTER.test(searchText)))) {
        const specs = extractImportSpecifiers(loadTypeScript(), canonical, content)
        if (specs.length > 0)
          importQueue.push({ original: canonical, specs })
      }
    }

    for (const file of walkedFiles)
      addFile(file, true)

    if (needsImportFollowing && importQueue.length > 0) {
      let cachedOptions: tsTypes.CompilerOptions | undefined
      let resolutionCache: tsTypes.ModuleResolutionCache | undefined
      const tsConfigPath = findTsConfig(canonicalProjectDir)
      const { mayUseAliases: mayUseTsAliases, mayUseRootDirs } = inspectTsConfigResolution(tsConfigPath)
      const bareCache = new Map<string, string | null>()
      const workspacePkgCache = new Map<string, boolean>()
      const nearestPkgNameCache = new Map<string, string | null>()

      const getResolver = (): { ts: typeof tsTypes, options: tsTypes.CompilerOptions, cache: tsTypes.ModuleResolutionCache } => {
        const ts = loadTypeScript()
        if (!cachedOptions) {
          cachedOptions = compilerOptions(ts, canonicalProjectDir)
          resolutionCache = ts.createModuleResolutionCache(canonicalProjectDir, s => s, cachedOptions)
        }
        return { ts, options: cachedOptions, cache: resolutionCache! }
      }

      // Follow local shared modules, including tsconfig paths and workspace symlinks.
      for (let i = 0; i < importQueue.length; i++) {
        checkBudget()
        const { original, specs } = importQueue[i]!
        const fromProjectDir = contained(canonicalProjectDir, original)
        const baseDir = dirname(original)
        for (const name of specs) {
          checkBudget()
          if (name.startsWith('.')) {
            const target = resolve(baseDir, name)
            if (!mayUseRootDirs && fromProjectDir && !sawSymlink && contained(canonicalProjectDir, target)
              && !skippedPackageDirs.some(dir => contained(dir, target))) {
              continue
            }
            const { ts, options, cache } = getResolver()
            const resolved = ts.resolveModuleName(name, original, options, ts.sys, cache).resolvedModule?.resolvedFileName
              ?? (SOURCE_EXTENSION.test(name) ? target : undefined)
            if (resolved && existsSync(resolved))
              addFile(resolved)
            continue
          }

          const cacheKey = `${baseDir}\0${name}`
          if (bareCache.has(cacheKey)) {
            const cached = bareCache.get(cacheKey)
            if (cached)
              addFile(cached)
            continue
          }

          const isSubpathImport = name.startsWith('#')
          const pkgName = isSubpathImport ? undefined : packageNameFromSpecifier(name)
          let isWorkspacePkg = false
          if (pkgName) {
            const pkgKey = `${baseDir}\0${pkgName}`
            if (workspacePkgCache.has(pkgKey)) {
              isWorkspacePkg = workspacePkgCache.get(pkgKey)!
            }
            else {
              isWorkspacePkg = hasWorkspaceNodeModule(pkgName, baseDir, project.workspaceRoot)
                || findNearestPackageName(baseDir, project.workspaceRoot, nearestPkgNameCache) === pkgName
              workspacePkgCache.set(pkgKey, isWorkspacePkg)
            }
          }

          if (!mayUseTsAliases && !isWorkspacePkg && !isSubpathImport) {
            bareCache.set(cacheKey, null)
            continue
          }

          const { ts, options, cache } = getResolver()
          const resolved = ts.resolveModuleName(name, original, options, ts.sys, cache).resolvedModule?.resolvedFileName
          bareCache.set(cacheKey, resolved ?? null)
          if (resolved && existsSync(resolved))
            addFile(resolved)
        }
      }
    }

    // Fast path: without both a package reference and a notifyAppReady token anywhere in
    // the reachable source files, hasCall() cannot match, so skip spinning up TypeScript.
    if (updaterCandidates.size === 0 || notifyCandidates.size === 0)
      return 'not_found'

    const candidateFiles = new Map<string, string>()
    for (const [canonical, content] of updaterCandidates)
      candidateFiles.set(canonical, content)
    for (const [canonical, content] of notifyCandidates)
      candidateFiles.set(canonical, content)
    if (anyUpdaterUsesRequire) {
      for (const [canonical, content] of requireShadowCandidates)
        candidateFiles.set(canonical, content)
    }

    const contents = new Map<string, string>()
    for (const [canonical, raw] of candidateFiles) {
      checkBudget()
      const normalizedPath = canonical.split(sep).join('/')
      const virtualPath = extname(canonical) === '.vue' ? `${normalizedPath}.tsx` : normalizedPath
      const script = extname(canonical) === '.vue' ? vueScripts(raw) : raw
      contents.set(virtualPath, script)
    }

    const ts = loadTypeScript()
    const parseOptions: tsTypes.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, types: [], jsx: ts.JsxEmit.Preserve }
    const host = ts.createCompilerHost(parseOptions)
    host.getSourceFile = (path, languageVersion) => {
      const content = contents.get(path)
      return content === undefined ? undefined : ts.createSourceFile(path, content, languageVersion, true)
    }
    const program = ts.createProgram([...contents.keys()], parseOptions, host)
    const checker = program.getTypeChecker()
    let unknown = false
    for (const source of program.getSourceFiles()) {
      checkBudget()
      if (program.getSyntacticDiagnostics(source).length) {
        unknown = true
        continue
      }
      if (hasCall(ts, source, checker))
        return 'found'
    }
    return unknown ? 'unknown' : 'not_found'
  }
  catch {
    return 'unknown'
  }
}
