import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { apply, inject, name, SCRIPT_FILES, SCRIPT_URLS } from '../plugin-compat/index.mjs'

const scripts = Object.fromEntries(await Promise.all(
  SCRIPT_FILES.map(async (file, index) => [file, await readFile(SCRIPT_URLS[index], 'utf8')]),
))
const shimText = scripts['shim.js']
const accountText = scripts['account-login.js']

const MOUNT = 'http://nas.local:5666/app/dsh-fnos/workspace/'
const PREFIX = '/app/dsh-fnos/workspace'

/** Web-standard globals the vm context does not provide by itself. */
const webGlobals = { URL, Request }

/**
 * Evaluate the classic shim script against a minimal browser-like page.
 * @param {string} baseUri - document.baseURI of the fake page.
 */
function install(baseUri) {
  const calls = { fetch: [], beacon: [] }
  class FakeXmlHttpRequest {
    constructor() { this.opened = undefined }
    open(...args) { this.opened = args; calls.fetch.push({ type: 'xhr', args }) }
  }
  class FakeWebSocket {
    constructor(url, protocols) {
      this.url = url
      this.protocols = protocols
      calls.fetch.push({ type: 'websocket', url, protocols })
    }
  }
  FakeWebSocket.CONNECTING = 0
  FakeWebSocket.OPEN = 1
  FakeWebSocket.CLOSING = 2
  FakeWebSocket.CLOSED = 3
  class FakeEventSource {
    constructor(url, options) {
      this.url = url
      this.options = options
      calls.fetch.push({ type: 'eventsource', url, options })
    }
  }
  const sandbox = {
    ...webGlobals,
    document: { baseURI: baseUri },
    location: { origin: new URL(baseUri).origin },
    fetch: (input, init) => {
      calls.fetch.push({ type: 'fetch', input, init })
      return Promise.resolve({ ok: true, status: 200 })
    },
    XMLHttpRequest: FakeXmlHttpRequest,
    WebSocket: FakeWebSocket,
    EventSource: FakeEventSource,
    navigator: {
      sendBeacon: (url, data) => {
        calls.beacon.push({ url, data })
        return true
      },
    },
  }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(shimText, sandbox, { filename: 'plugin-compat/shim.js' })
  return { sandbox, calls }
}

/**
 * Evaluate the account notice script with only the globals its DOM gate needs.
 * @param {string} origin - page origin the script should see.
 */
function installAccountNotice(origin) {
  const sandbox = { location: { origin }, document: {} }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(accountText, sandbox, { filename: 'plugin-compat/account-login.js' })
  return sandbox
}

test('browser scripts are safe to place inside a script element', () => {
  for (const [file, text] of Object.entries(scripts)) {
    assert.equal(text.includes('</script'), false, `${file} must not close the injected script element`)
    assert.doesNotThrow(() => new vm.Script(text), `${file} must parse as a classic script`)
  }
})

test('rebases root-absolute HTTP and WebSocket URLs onto the fnOS mount', () => {
  const { sandbox } = install(MOUNT)
  const compat = sandbox.window.__dshFnosPluginBaseCompat__
  assert.equal(compat.basePath, `${PREFIX}/`)

  assert.equal(
    compat.rebase('/api/dsh-quota-overview/status'),
    `${PREFIX}/api/dsh-quota-overview/status`,
  )
  assert.equal(
    compat.rebase('/api/dsh-quota-overview/status?fresh=1'),
    `${PREFIX}/api/dsh-quota-overview/status?fresh=1`,
  )
  assert.equal(compat.rebase('/sidebar/api/tree#anchor'), `${PREFIX}/sidebar/api/tree#anchor`)
  // Absolute same-origin input keeps its origin.
  assert.equal(
    compat.rebase('http://nas.local:5666/api/models'),
    `http://nas.local:5666${PREFIX}/api/models`,
  )
  assert.equal(compat.rebaseSocket('/browser-live/ws?tab=1'), `${PREFIX}/browser-live/ws?tab=1`)
  assert.equal(
    compat.rebaseSocket('ws://nas.local:5666/api/ws'),
    `ws://nas.local:5666${PREFIX}/api/ws`,
  )
})

test('leaves already-mounted, gateway, relative and cross-origin URLs alone', () => {
  const { sandbox } = install(MOUNT)
  const compat = sandbox.window.__dshFnosPluginBaseCompat__

  assert.equal(compat.rebase(`${PREFIX}/api/x`), undefined)
  assert.equal(compat.rebase(PREFIX), undefined)
  assert.equal(compat.rebase('/app'), undefined)
  assert.equal(compat.rebase('/app/other'), undefined)
  assert.equal(compat.rebase('api/x'), undefined)
  assert.equal(compat.rebase('https://other.example/api/x'), undefined)
  assert.equal(compat.rebase('ws://other.example/api'), undefined)
  assert.equal(compat.rebase(''), undefined)
  assert.equal(compat.rebase(undefined), undefined)
})

test('is a no-op when the Harness is served from the origin root', () => {
  const { sandbox, calls } = install('http://127.0.0.1:43905/')
  assert.equal(sandbox.window.__dshFnosPluginBaseCompat__, undefined)
  return sandbox.window.fetch('/api/x').then(() => {
    assert.equal(calls.fetch.length, 1)
    assert.equal(calls.fetch[0].input, '/api/x')
  })
})

test('rewrites fetch strings, URL objects and Request objects', async () => {
  const { sandbox, calls } = install(MOUNT)
  await sandbox.window.fetch('/api/status')
  await sandbox.window.fetch(new URL('http://nas.local:5666/api/models'))
  const request = new Request('http://nas.local:5666/api/key', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  await sandbox.window.fetch(request)

  assert.equal(calls.fetch[0].input, `${PREFIX}/api/status`)
  assert.equal(calls.fetch[1].input, `http://nas.local:5666${PREFIX}/api/models`)
  const rewritten = calls.fetch[2].input
  assert.ok(rewritten instanceof Request)
  assert.equal(new URL(rewritten.url).pathname, `${PREFIX}/api/key`)
  assert.equal(rewritten.method, 'POST')
  assert.equal(rewritten.headers.get('content-type'), 'application/json')
})

test('rewrites XMLHttpRequest, WebSocket, EventSource and sendBeacon', async () => {
  const { sandbox, calls } = install(MOUNT)

  const xhr = new sandbox.XMLHttpRequest()
  xhr.open('GET', '/api/status?fresh=1')
  assert.deepEqual(xhr.opened, ['GET', `${PREFIX}/api/status?fresh=1`])
  const urlXhr = new sandbox.XMLHttpRequest()
  urlXhr.open('GET', new URL('http://nas.local:5666/api/url-object'))
  assert.deepEqual(urlXhr.opened, ['GET', `http://nas.local:5666${PREFIX}/api/url-object`])

  const socket = new sandbox.WebSocket('/browser-live/ws')
  assert.equal(socket.url, `${PREFIX}/browser-live/ws`)
  const absoluteSocket = new sandbox.WebSocket(new URL('ws://nas.local:5666/api/ws'))
  assert.equal(absoluteSocket.url, `ws://nas.local:5666${PREFIX}/api/ws`)
  assert.equal(sandbox.WebSocket.CONNECTING, 0)
  assert.equal(sandbox.WebSocket.OPEN, 1)
  assert.ok(socket instanceof sandbox.WebSocket)

  const source = new sandbox.EventSource('/events')
  assert.equal(source.url, `${PREFIX}/events`)

  assert.equal(sandbox.navigator.sendBeacon('/beacon', 'x'), true)
  assert.equal(calls.beacon[0].url, `${PREFIX}/beacon`)
})

test('account notice recognizes only loopback origins as supported', () => {
  const nonLoopback = installAccountNotice('http://nas.local:5666').window.__dshFnosAccountLoginHint__
  assert.equal(nonLoopback.isLoopbackOrigin('http://127.0.0.1:37293'), true)
  assert.equal(nonLoopback.isLoopbackOrigin('http://localhost:8080'), true)
  assert.equal(nonLoopback.isLoopbackOrigin('http://[::1]:3000'), true)
  assert.equal(nonLoopback.isLoopbackOrigin('http://nas.local:5666'), false)
  assert.equal(nonLoopback.isLoopbackOrigin('https://127.0.0.1:37293'), false)
  assert.equal(nonLoopback.isLoopbackOrigin('http://127.0.0.1'), false)
  assert.equal(nonLoopback.isLoopbackOrigin(undefined), false)
})

test('account notice localizes from the rendered sign-in failure title', () => {
  const notice = installAccountNotice('http://nas.local:5666').window.__dshFnosAccountLoginHint__
  assert.equal(notice.localeFor('登录失败'), 'zh')
  assert.equal(notice.localeFor('Could not sign in'), 'en')
  assert.equal(notice.localeFor('Impossible de se connecter'), 'en')
  assert.equal(notice.localeFor('Something else'), 'en')
  for (const locale of ['zh', 'en']) {
    const copy = notice.copy[locale]
    assert.ok(copy.title.length > 0)
    assert.ok(copy.body.includes('API Key'))
    assert.ok(copy.action.includes('API Key'))
  }
  // An already-added official API key keeps working; the notice says so.
  assert.match(notice.copy.zh.body, /已添加官方 API Key/u)
  assert.match(notice.copy.en.body, /already added/u)
  assert.ok(notice.addLabels.includes('添加 API Key'))
  assert.ok(notice.addLabels.includes('Add API Key'))
})

test('account notice stays inert on loopback pages', () => {
  const sandbox = installAccountNotice('http://127.0.0.1:37293')
  assert.equal(typeof sandbox.window.__dshFnosAccountLoginHint__?.isLoopbackOrigin, 'function')
  // No DOM work was attempted: the gate returned before observing.
  assert.equal(sandbox.window.__dshFnosAccountLoginHint__.copy.zh.action, '添加 / 管理 API Key')
})

test('host plugin contributes the shim and account-notice rows', () => {
  const listeners = new Map()
  const warnings = []
  const ctx = {
    logger: { warn: (message) => warnings.push(message) },
    on: (event, listener) => listeners.set(event, listener),
  }

  assert.equal(name, '@dsh-fnos/plugin-compat')
  assert.deepEqual(inject, ['webServer'])
  assert.deepEqual(SCRIPT_FILES, ['shim.js', 'account-login.js'])
  apply(ctx)

  const listener = listeners.get('webserver/index-inject')
  assert.equal(typeof listener, 'function')
  const table = []
  listener(table, {})
  assert.equal(table.length, 2)
  for (const row of table) {
    assert.deepEqual(Object.keys(row).sort(), ['kind', 'placement', 'text'])
    assert.equal(row.kind, 'script')
    assert.equal(row.placement, 'head')
  }
  assert.equal(table[0].text, shimText)
  assert.equal(table[1].text, accountText)
  assert.doesNotThrow(() => JSON.stringify(table))
  assert.deepEqual(warnings, [])
})

/** Minimal DOM element used to exercise the account notice mount path. */
function fakeElement(tag, text = '') {
  const element = {
    tagName: String(tag).toUpperCase(),
    textContent: text,
    children: [],
    attributes: {},
    listeners: {},
    parentElement: null,
    tabIndex: undefined,
    style: { values: {}, setProperty(name, value) { this.values[name] = value } },
    appendChild(child) { this.children.push(child); child.parentElement = this; return child },
    insertBefore(child, reference) {
      const index = this.children.indexOf(reference)
      if (index === -1) this.children.push(child)
      else this.children.splice(index, 0, child)
      child.parentElement = this
      return child
    },
    getAttribute(name) { return this.attributes[name] ?? null },
    setAttribute(name, value) { this.attributes[name] = String(value) },
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener) },
    click() { for (const listener of this.listeners.click ?? []) listener() },
    querySelectorAll(selector) {
      const tokens = selector.split(',').map((token) => token.trim()).filter(Boolean)
      const matchesToken = (candidate) => tokens.some((token) => {
        const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/u.exec(token)
        if (attribute !== null) {
          const value = candidate.attributes[attribute[1]]
          return value !== undefined && (attribute[2] === undefined || value === attribute[2])
        }
        return candidate.tagName === token.toUpperCase()
      })
      const found = []
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesToken(child)) found.push(child)
          visit(child)
        }
      }
      visit(this)
      return found
    },
    closest(selector) {
      const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/u.exec(selector)
      let node = this
      while (node !== null) {
        if (attribute !== null) {
          const value = node.attributes?.[attribute[1]]
          if (value !== undefined && (attribute[2] === undefined || value === attribute[2])) return node
        } else if (node.tagName === selector.toUpperCase()) {
          return node
        }
        node = node.parentElement
      }
      return null
    },
  }
  return element
}

/**
 * Build a fake sign-in failure dialog and run the account notice script on it.
 * @param {string} origin - page origin the script should see.
 */
function mountAccountNotice(origin, menuLabels = []) {
  const heading = fakeElement('h2', '登录失败')
  const header = fakeElement('div')
  header.appendChild(heading)
  const content = fakeElement('div')
  content.appendChild(header)
  const paragraph = fakeElement('p', '操作未完成，请重试。')
  content.appendChild(paragraph)

  const clicks = { addKey: 0, retry: 0 }
  const addKey = fakeElement('button', '添加 API Key')
  addKey.addEventListener('click', () => { clicks.addKey += 1 })
  const retry = fakeElement('button', '重新登录')
  retry.addEventListener('click', () => { clicks.retry += 1 })
  const actions = fakeElement('div')
  actions.appendChild(addKey)
  actions.appendChild(retry)

  const dialog = fakeElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.appendChild(content)
  dialog.appendChild(actions)

  const head = fakeElement('head')
  const body = fakeElement('body')
  body.appendChild(dialog)
  const menuItems = menuLabels.map((label) => {
    const item = fakeElement('button', label)
    item.setAttribute('role', 'menuitem')
    body.appendChild(item)
    return item
  })
  const document = {
    readyState: 'complete',
    head,
    body,
    documentElement: fakeElement('html'),
    createElement: (tag) => fakeElement(tag),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    listeners: {},
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener) },
    dispatchClick(target) {
      const event = {
        target,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true },
        stopImmediatePropagation() { this.propagationStopped = true },
      }
      for (const listener of this.listeners.click ?? []) listener(event)
      return event
    },
  }
  const observers = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this) }
    observe() {}
  }
  const sandbox = {
    location: { origin },
    document,
    MutationObserver: FakeMutationObserver,
    setTimeout: (callback) => { callback(); return 0 },
  }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(accountText, sandbox, { filename: 'plugin-compat/account-login.js' })
  return { sandbox, dialog, actions, clicks, observers, menuItems, document }
}

test('account notice explains the reverse-proxy limitation and opens API Key setup', () => {
  const mounted = mountAccountNotice('http://nas.local:5666')
  const notice = mounted.dialog.children.find((child) => child.className === 'dsh-fnos-account-hint')
  assert.ok(notice !== undefined, 'notice should be inserted into the dialog')
  assert.equal(notice.children.length, 4)
  assert.match(notice.children[0].textContent, /飞牛入口/u)
  assert.match(notice.children[1].textContent, /localhost/u)
  assert.match(notice.children[1].textContent, /API Key/u)
  // The notice sits before the dialog action row.
  assert.equal(mounted.dialog.children.indexOf(notice), mounted.dialog.children.indexOf(mounted.actions) - 1)
  // Its action reuses the dialog's own "Add API Key" button.
  notice.children[3].click()
  assert.equal(mounted.clicks.addKey, 1)
  assert.equal(mounted.clicks.retry, 0)
  assert.equal(mounted.dialog.getAttribute('data-dsh-fnos-account-hint'), '1')
})

test('account notice does not duplicate when the dialog re-renders', () => {
  const mounted = mountAccountNotice('http://nas.local:5666')
  const before = mounted.dialog.children.length
  for (const observer of mounted.observers) observer.callback()
  assert.equal(mounted.dialog.children.length, before)
})

test('account notice does not mount on loopback pages', () => {
  const mounted = mountAccountNotice('http://127.0.0.1:37293')
  assert.equal(mounted.observers.length, 0)
  assert.equal(mounted.dialog.children.some((child) => child.className === 'dsh-fnos-account-hint'), false)
})


test('account notice recognizes every localized sign-in label', () => {
  const notice = installAccountNotice('http://nas.local:5666').window.__dshFnosAccountLoginHint__
  assert.equal(notice.signInLabels.length, 8)
  for (const label of notice.signInLabels) {
    assert.equal(notice.isSignInLabel(label), true, label)
    assert.equal(notice.isSignInLabel(`  ${label}  `), true, label)
  }
  assert.equal(notice.isSignInLabel('设置'), false)
  assert.equal(notice.isSignInLabel('Settings'), false)
  assert.equal(notice.isSignInLabel('退出登录'), false)
  assert.equal(notice.isSignInLabel(undefined), false)
})

test('hides only the account sign-in menu row on reverse-proxied pages', () => {
  const mounted = mountAccountNotice('http://nas.local:5666', ['设置', '登录', 'Sign in', 'Settings'])
  const [settings, signInZh, signInEn, settingsEn] = mounted.menuItems
  for (const hidden of [signInZh, signInEn]) {
    assert.equal(hidden.getAttribute('data-dsh-fnos-signin-hidden'), '1')
    assert.equal(hidden.getAttribute('aria-hidden'), 'true')
    assert.equal(hidden.tabIndex, -1)
    assert.equal(hidden.style.values.display, 'none')
  }
  for (const visible of [settings, settingsEn]) {
    assert.equal(visible.getAttribute('data-dsh-fnos-signin-hidden'), null)
    assert.equal(visible.style.values.display, undefined)
  }
})

test('suppresses activation of a sign-in row that survived in the DOM', () => {
  const mounted = mountAccountNotice('http://nas.local:5666', ['登录'])
  const [signIn] = mounted.menuItems
  const event = mounted.document.dispatchClick(signIn)
  assert.equal(event.defaultPrevented, true)
  assert.equal(event.propagationStopped, true)
  const quiet = mounted.document.dispatchClick(fakeElement('button', '设置'))
  assert.equal(quiet.defaultPrevented, false)
})

test('keeps the sign-in menu row on loopback pages where login works', () => {
  const mounted = mountAccountNotice('http://127.0.0.1:37293', ['登录'])
  const [signIn] = mounted.menuItems
  assert.equal(signIn.getAttribute('data-dsh-fnos-signin-hidden'), null)
  assert.equal(signIn.style.values.display, undefined)
  assert.equal(mounted.observers.length, 0)
})

