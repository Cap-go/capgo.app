import assert from 'node:assert/strict'
import fs, { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findMainFile, findMainFileForProjectType, findProjectType, getDeclaredPackageVersionMap } from '../src/utils.ts'

async function test(name, fn) {
  try {
    await fn()
    process.stdout.write(`✓ ${name}\n`)
  }
  catch (error) {
    process.stderr.write(`✗ ${name}\n`)
    throw error
  }
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

function makeProjectDir(name) {
  const dir = join(tmpdir(), `capgo-cli-${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const originalCwd = process.cwd()

await test('root Vue package wins over nested React package', async () => {
  const dir = makeProjectDir('root-vue-nested-react')
  try {
    writeJson(join(dir, 'package.json'), {
      name: 'vue-app',
      dependencies: {
        vue: '3.5.0',
      },
    })
    writeJson(join(dir, 'tsconfig.json'), {})

    const nestedCliDir = join(dir, 'cli')
    mkdirSync(nestedCliDir, { recursive: true })
    writeJson(join(nestedCliDir, 'package.json'), {
      name: 'nested-cli',
      dependencies: {
        react: '19.0.0',
      },
    })

    process.chdir(dir)
    assert.equal(await findProjectType({ quiet: true }), 'vue-ts')
  }
  finally {
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('selected package.json is used before the current monorepo root', async () => {
  const dir = makeProjectDir('selected-package')
  try {
    writeJson(join(dir, 'package.json'), {
      name: 'workspace-root',
      dependencies: {
        react: '19.0.0',
      },
    })

    const appDir = join(dir, 'apps', 'mobile')
    mkdirSync(appDir, { recursive: true })
    writeJson(join(appDir, 'package.json'), {
      name: 'mobile-app',
      dependencies: {
        vue: '3.5.0',
      },
    })
    writeJson(join(appDir, 'tsconfig.json'), {})

    const selectedPackageJson = join(appDir, 'package.json')
    assert(existsSync(selectedPackageJson))

    process.chdir(dir)
    assert.equal(await findProjectType({ quiet: true, packageJsonPath: selectedPackageJson }), 'vue-ts')
  }
  finally {
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('rollup config does not override React dependencies', async () => {
  const dir = makeProjectDir('rollup-react')
  try {
    writeJson(join(dir, 'package.json'), {
      name: 'rollup-react-app',
      dependencies: {
        react: '19.0.0',
      },
    })
    writeJson(join(dir, 'tsconfig.json'), {})
    writeFileSync(join(dir, 'rollup.config.js'), 'export default {}\n')

    process.chdir(dir)
    assert.equal(await findProjectType({ quiet: true }), 'react-ts')
  }
  finally {
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('direct and nested detection skip installed manifests for ordinary declarations', async () => {
  const dir = makeProjectDir('declared-framework')
  const readFileSync = fs.readFileSync
  const reads = []
  try {
    const manifest = join(dir, 'node_modules', 'react', 'package.json')
    mkdirSync(join(dir, 'node_modules', 'react'), { recursive: true })
    writeJson(manifest, { name: 'react', version: '19.0.0' })
    const pkg = {
      dependencies: { react: '>=18 <20', vue: 'workspace:*' },
      devDependencies: { '@sveltejs/kit': 'npm:@sveltejs/kit@next' },
    }
    writeJson(join(dir, 'package.json'), pkg)
    process.chdir(dir)
    fs.readFileSync = (file, ...args) => {
      if (String(file).endsWith(join('node_modules', 'react', 'package.json')))
        reads.push(file)
      return readFileSync(file, ...args)
    }
    syncBuiltinESMExports()
    assert.equal(await findProjectType({ quiet: true }), 'sveltekit-js')
    writeJson(join(dir, 'package.json'), {})
    mkdirSync(join(dir, 'web'))
    writeJson(join(dir, 'web', 'package.json'), pkg)
    assert.equal(await findProjectType({ quiet: true }), 'sveltekit-js')
    assert.deepEqual(reads, [])
  }
  finally {
    fs.readFileSync = readFileSync
    syncBuiltinESMExports()
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('empty versions depend on installation and devDependencies override dependencies', async () => {
  const dir = makeProjectDir('empty-framework')
  try {
    process.chdir(dir)
    writeJson(join(dir, 'package.json'), {
      dependencies: { vue: '^3', react: 'workspace:^' },
      devDependencies: { vue: '' },
    })
    // Keep Bun from auto-installing packages when Vue has no installed version.
    mkdirSync(join(dir, 'node_modules', 'react'), { recursive: true })
    writeJson(join(dir, 'node_modules', 'react', 'package.json'), { version: '19.0.0' })
    mkdirSync(join(dir, 'node_modules', 'vue'), { recursive: true })
    writeJson(join(dir, 'node_modules', 'vue', 'package.json'), { name: 'vue' })
    assert.equal(await findProjectType({ quiet: true }), 'react-js')
    writeJson(join(dir, 'node_modules', 'vue', 'package.json'), { version: '3.5.0' })
    assert.equal(await findProjectType({ quiet: true }), 'vue-js')
    assert.equal((await getDeclaredPackageVersionMap()).get('vue'), '')
  }
  finally {
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('invalid declarations and JSON still fail unless config takes priority', async () => {
  const dir = makeProjectDir('framework-errors')
  try {
    process.chdir(dir)
    const file = join(dir, 'package.json')
    mkdirSync(join(dir, 'node_modules', 'invalid'), { recursive: true })
    writeJson(join(dir, 'node_modules', 'invalid', 'package.json'), {})
    writeJson(file, { dependencies: { invalid: null, react: '*' } })
    await assert.rejects(findProjectType({ quiet: true }), TypeError)
    assert.deepEqual(Object.fromEntries(await getDeclaredPackageVersionMap()), { react: '*' })
    writeFileSync(file, '{')
    await assert.rejects(findProjectType({ quiet: true }), SyntaxError)
    writeJson(file, { dependencies: { '@angular/core': '^17' } })
    writeFileSync(join(dir, 'next.config.mjs'), 'export default {}')
    assert.equal(await findProjectType({ quiet: true }), 'nextjs-js')
  }
  finally {
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('main file lookup uses the selected package directory', async () => {
  const dir = makeProjectDir('selected-main-file')
  try {
    const appDir = join(dir, 'apps', 'mobile')
    const srcDir = join(appDir, 'src')
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(join(srcDir, 'main.tsx'), 'import React from \'react\'\n')

    process.chdir(dir)
    assert.equal(findMainFileForProjectType('react-ts', true, appDir), 'src/main.tsx')
    assert.equal(await findMainFile(true, appDir), join(srcDir, 'main.tsx'))
  }
  finally {
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('findMainFile skips native/coverage dirs and bounds traversal depth', async () => {
  const dir = makeProjectDir('find-main-depth-and-excludes')
  try {
    // Excluded directories that cannot hold web entry files
    for (const excluded of ['android', 'ios', 'Pods', 'coverage']) {
      const excludedDir = join(dir, excluded)
      mkdirSync(join(excludedDir, 'nested', 'deep'), { recursive: true })
      writeFileSync(join(excludedDir, 'index.js'), 'export {}\n')
      writeFileSync(join(excludedDir, 'nested', 'deep', 'main.ts'), 'export {}\n')
    }
    // Depth > 2 file inside a non-excluded dir must be ignored
    mkdirSync(join(dir, 'app', 'nested'), { recursive: true })
    writeFileSync(join(dir, 'app', 'nested', 'index.tsx'), 'export {}\n')

    // With no depth <= 2 main file outside excluded dirs, returns empty string
    assert.equal(await findMainFile(true, dir), '')

    // Adding `src/main.ts` (depth 2) is found immediately
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src', 'main.ts'), 'console.log("app")\n')
    assert.equal(await findMainFile(true, dir), join(dir, 'src', 'main.ts'))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('findMainFile preserves detection of www/index.js and build/index.js', async () => {
  for (const webDir of ['www', 'build']) {
    const dir = makeProjectDir(`find-main-${webDir}`)
    try {
      mkdirSync(join(dir, webDir), { recursive: true })
      writeFileSync(join(dir, webDir, 'index.js'), 'console.log("web")\n')
      assert.equal(await findMainFile(true, dir), join(dir, webDir, 'index.js'))
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

await test('findMainFile locates app/index.tsx alongside native directories', async () => {
  const dir = makeProjectDir('find-main-app-index')
  try {
    mkdirSync(join(dir, 'android', 'app', 'build'), { recursive: true })
    mkdirSync(join(dir, 'ios', 'App', 'Pods'), { recursive: true })
    mkdirSync(join(dir, 'app'), { recursive: true })
    writeFileSync(join(dir, 'app', 'index.tsx'), 'export default function App() {}\n')

    assert.equal(await findMainFile(true, dir), join(dir, 'app', 'index.tsx'))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('findProjectType still traverses deep directories via default getFiles()', async () => {
  const dir = makeProjectDir('find-project-type-deep')
  try {
    const deepDir = join(dir, 'apps', 'nested', 'web')
    mkdirSync(deepDir, { recursive: true })
    writeJson(join(deepDir, 'angular.json'), {})

    process.chdir(dir)
    assert.equal(await findProjectType({ quiet: true }), 'angular-js')
  }
  finally {
    process.chdir(originalCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

process.stdout.write('OK\n')
