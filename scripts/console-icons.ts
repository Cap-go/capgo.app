import type { Plugin } from 'vite'
import { readFile } from 'node:fs/promises'
import { compileTemplate } from '@vue/compiler-sfc'

// Compile only checked-in console icons. Native navigation imports the same files
// with Vite's normal ?raw loader, without Vue or CSS dependencies.
export function consoleIcons(): Plugin {
  return {
    name: 'capgo-console-icons',
    enforce: 'pre',
    async load(id) {
      if (!/\/src\/icons\/(?:brands\/)?[a-z0-9-]+\.svg\?component$/.test(id))
        return
      const filename = id.slice(0, -'?component'.length)
      const source = await readFile(filename, 'utf8')
      const { code, errors } = compileTemplate({
        filename,
        id: filename,
        source: source.replace('<svg ', '<svg width="1.2em" height="1.2em" aria-hidden="true" '),
      })
      if (errors.length)
        this.error(errors.map(String).join('\n'))
      // Declaring props makes Vue forward all attributes (including ARIA and size)
      // to the root of a functional component, just as it does for an SFC.
      return `${code}\nexport default Object.assign(() => render({}, []), { props: {} })`
    },
  }
}
