import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** Correct stale upstream preview text using the version of the deployed CLI. */
export async function patchWelcomeNotice(directory) {
  const entry = [
    join(directory, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    join(directory, 'lib', 'bin.js'),
  ].find((candidate) => existsSync(candidate))
  if (!entry) throw new Error(`cannot locate the Harness entry below ${directory}`)
  const cli = JSON.parse(await readFile(join(dirname(dirname(entry)), 'package.json'), 'utf8'))
  const version = cli.version
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new Error('deployed Harness has an invalid version')
  }
  const webApp = createRequire(entry).resolve('@deepseek-ai/dsh-web-app/package.json')
  const settings = createRequire(webApp).resolve('@deepseek-ai/dsh-client-ui-settings-models/package.json')
  const bundle = join(dirname(settings), 'lib', 'client.js')
  const source = await readFile(bundle, 'utf8')
  // Both quoted and unquoted keys occur in the published locale bundle.
  const stale = /((?:"welcomeBody"|welcomeBody):`DeepSeek Harness (?:目前的 )?)0\.2(?=\s|は)/gu
  const matches = [...source.matchAll(stale)]
  if (matches.length === 0 || version.startsWith('0.2.')) return { bundle, changed: false }
  if (matches.length !== 8) throw new Error(`unexpected preview notice translations in ${bundle}: ${matches.length}`)
  await writeFile(bundle, source.replace(stale, (_, prefix) => `${prefix}${version}`))
  return { bundle, changed: true }
}
