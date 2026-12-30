import { get } from 'node:https'

/**
 * Fetches the latest version of an npm package from the registry
 * @param packageName - The name of the package to check
 * @param signal - Stops the request. Uses node:https because an aborted `fetch` that is
 * still connecting keeps the process alive until its 10 s connect timeout.
 * @returns The latest version string, or null if not found
 */
export async function getLatestVersion(packageName: string, signal?: AbortSignal): Promise<string | null> {
  try {
    // The dist-tags answer is under 1 KB; the package document lists every release (400 KB for @capgo/cli).
    const encodedName = encodeURIComponent(packageName.toLowerCase())
    const tags = JSON.parse(await getText(`https://registry.npmjs.org/-/package/${encodedName}/dist-tags`, signal)) as { latest?: string }
    return tags.latest || null
  }
  catch {
    return null
  }
}

function getText(url: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    get(url, { signal, headers: { accept: 'application/json' } }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`HTTP error! status: ${response.statusCode}`))
        return
      }
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => body += chunk)
      response.on('end', () => resolve(body))
      response.on('error', reject)
    }).on('error', reject)
  })
}
