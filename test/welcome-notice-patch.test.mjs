import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { patchWelcomeNotice } from '../scripts/welcome-notice-patch.mjs'

async function fixture(source) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-welcome-'))
  const modules = join(directory, 'node_modules', '@deepseek-ai')
  const cli = join(modules, 'dsh')
  const web = join(modules, 'dsh-web-app')
  const settings = join(modules, 'dsh-client-ui-settings-models')
  await Promise.all([mkdir(join(cli, 'lib'), { recursive: true }), mkdir(web, { recursive: true }), mkdir(join(settings, 'lib'), { recursive: true })])
  await Promise.all([
    writeFile(join(cli, 'lib', 'bin.js'), ''),
    writeFile(join(cli, 'package.json'), JSON.stringify({ version: '0.3.0-rc.1' })),
    writeFile(join(web, 'package.json'), JSON.stringify({ exports: { './package.json': './package.json' } })),
    writeFile(join(settings, 'package.json'), JSON.stringify({ exports: { './package.json': './package.json' } })),
    writeFile(join(settings, 'lib', 'client.js'), source),
  ])
  return { directory, bundle: join(settings, 'lib', 'client.js') }
}

test('updates each stale preview translation using the deployed version', async (t) => {
  const notices = [
    'welcomeBody:`DeepSeek Harness 目前的 0.2 版本仍处于预览阶段`',
    '"welcomeBody":`DeepSeek Harness 0.2はまだプレビュー版`',
    ...Array(6).fill('welcomeBody:`DeepSeek Harness 0.2 is still in preview`'),
  ]
  const f = await fixture(`${notices.join('\n')}\nother: \`DeepSeek Harness 0.2\``)
  t.after(() => rm(f.directory, { recursive: true, force: true }))
  assert.equal((await patchWelcomeNotice(f.directory)).changed, true)
  const result = await readFile(f.bundle, 'utf8')
  assert.equal((result.match(/0\.3\.0-rc\.1/gu) ?? []).length, 8)
  assert.match(result, /other: `DeepSeek Harness 0\.2`/u)
  assert.equal((await patchWelcomeNotice(f.directory)).changed, false)
})

test('rejects an incomplete set of stale translations', async (t) => {
  const f = await fixture('welcomeBody:`DeepSeek Harness 目前的 0.2 版本仍处于预览阶段`')
  t.after(() => rm(f.directory, { recursive: true, force: true }))
  await assert.rejects(patchWelcomeNotice(f.directory), /unexpected preview notice translations/u)
})
