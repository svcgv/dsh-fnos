import { mkdtemp } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { root } from './build.mjs'

/**
 * Boot the supervisor against a real Harness payload and verify the single
 * workspace page. Run after `scripts/build-harness-payload.mjs`.
 */
const entry = process.env.DSH_FNOS_HARNESS_ENTRY ?? join(root, 'packaging', 'fpk', 'app', 'harness', 'entry.js')
const port = Number(process.env.DSH_FNOS_SMOKE_PORT ?? 3099)
const state = await mkdtemp(join(tmpdir(), 'dsh-fnos-smoke-'))

const child = spawn(process.execPath, [join(root, 'dist', 'src', 'index.js')], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    TRIM_APPNAME: 'dsh-fnos',
    TRIM_APPDEST: join(root, 'packaging', 'fpk', 'app'),
    TRIM_PKGETC: join(state, 'etc'),
    TRIM_PKGVAR: join(state, 'var'),
    TRIM_PKGHOME: join(state, 'home'),
    DSH_FNOS_LISTEN_PORT: String(port),
    DSH_FNOS_DEV_UID: '1000',
    DSH_FNOS_HARNESS_ENTRY: entry,
    DSH_FNOS_START_TIMEOUT_MS: '180000',
  },
})

const logs = []
child.stdout.on('data', (chunk) => logs.push(chunk.toString()))
child.stderr.on('data', (chunk) => logs.push(chunk.toString()))

const base = `http://127.0.0.1:${port}`
const headers = { 'x-trim-userid': '1000', 'x-trim-username': 'svcgv' }

async function waitForHealth() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.ok) return
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error('supervisor did not become healthy')
}

try {
  await waitForHealth()

  const page = await fetch(`${base}/workspace/`, { headers })
  const body = await page.text()
  console.log(`smoke: page ${page.status} ${page.headers.get('content-type')} ${body.length} bytes`)
  if (page.status !== 200 || !body.includes('__DSH_BOOT__')) {
    throw new Error('workspace page did not return the Harness shell')
  }
  // Third-party plugins request their host routes with root-absolute paths;
  // the overlay must inject the compatibility shim ahead of the app scripts.
  if (!body.includes('__dshFnosPluginBaseCompat__')) {
    throw new Error('workspace page did not include the plugin compatibility shim')
  }
  // Reverse-proxied account sign-in is unsupported upstream; the page must carry
  // the notice that guides users to the supported API-key path.
  if (!body.includes('__dshFnosAccountLoginHint__')) {
    throw new Error('workspace page did not include the account sign-in compatibility notice')
  }
  console.log('smoke: ok')
} catch (error) {
  console.error(String(error))
  console.error(logs.join(''))
  process.exitCode = 1
} finally {
  child.kill('SIGTERM')
}
