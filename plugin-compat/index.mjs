// Host half of the dsh-fnos browser compatibility injections.
//
// Two page scripts are injected into every rendered index document through the
// upstream `webserver/index-inject` table, before the application scripts run:
//
// - shim.js: rebases root-absolute same-origin requests from third-party plugin
//   browser halves onto the fnOS gateway mount (/app/<app>/workspace/).
// - account-login.js: explains the upstream DeepSeek account sign-in limitation
//   behind a reverse proxy and points the sign-in failure dialog at its own
//   "Add API Key" action.
//
// The upstream table is the supported extension point for exactly this: rows are
// rendered into the served index.html ahead of the application scripts, so the
// shim is installed before any plugin client half can capture `fetch`,
// `XMLHttpRequest` or `WebSocket`.
//
// The rows are contributed by the always-on workspace overlay
// (harness-patches/workspace.patch.yml), not by the user's profile: it must not
// edit, depend on, or appear in a user's plugin selection.

import { readFileSync } from 'node:fs'

export const name = '@dsh-fnos/plugin-compat'
export const inject = ['webServer']

/** Browser scripts injected ahead of the application scripts, in order. */
export const SCRIPT_FILES = ['shim.js', 'account-login.js']
export const SCRIPT_URLS = SCRIPT_FILES.map((file) => new URL(`./${file}`, import.meta.url))

function readScript(url) {
  try {
    return readFileSync(url, 'utf8')
  } catch (error) {
    return undefined
  }
}

const scripts = SCRIPT_URLS.map((url) => readScript(url))

/**
 * Register the index-injection rows.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const rows = []
  for (let index = 0; index < scripts.length; index += 1) {
    const text = scripts[index]
    const file = SCRIPT_FILES[index]
    if (text === undefined) {
      ctx.logger?.warn?.(`dsh-fnos plugin-compat: ${file} is missing; its compatibility injection was skipped`)
      continue
    }
    // The row renderer places script text verbatim inside <script>; a closing
    // tag inside the script would end the element early and break the page.
    if (text.includes('</script')) {
      ctx.logger?.warn?.(`dsh-fnos plugin-compat: ${file} contains a closing script tag and was not injected`)
      continue
    }
    rows.push({ kind: 'script', placement: 'head', text })
  }
  if (rows.length === 0) return
  ctx.on('webserver/index-inject', (table) => {
    table.push(...rows)
  })
}
