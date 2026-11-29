import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

function createStorage() {
  const values = new Map()
  return { getItem: key => values.has(key) ? values.get(key) : null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) }
}

async function fixture(react = {}, options = {}) {
  const code = await readFile(new URL('./client.js', import.meta.url), 'utf8')
  let factory, body, inject, close, definition
  const sockets = [], tabs = [], actions = []
  tabs.push(...(options.restoredTabs ?? []))
  let mounted, expanded = false, active, serial = options.serial ?? 0
  const mountedListeners = new Set(), cleanups = []
  class Socket {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this) }
    open() { this.readyState = 1; this.onopen?.() }
    send(value) { this.sent.push(JSON.parse(value)) }
    close() { this.readyState = 3; this.onclose?.() }
  }
  const storage = options.storage ?? createStorage()
  const context = { window: { location: { href: 'https://example.test/gateway/workspace/' }, __ModuleLoader__: { load: value => { factory = value.factory; assert.equal(value.id, '@dsh-fnos/controlled-browser-sidebar') } } }, document: { baseURI: 'https://example.test/gateway/workspace/' }, localStorage: storage, URL, WebSocket: Socket, setTimeout, clearTimeout, Math, JSON, TextEncoder }
  vm.runInNewContext(code, context)
  const plugin = factory(() => react)
  const ctx = {
    locale: { bind: () => x => x, register: () => () => {} },
    sidebarRightTabs: { register: x => { definition = x; return () => {} } },
    sidebarRight: {
      registerCloseHandler: (_, fn) => { close = fn; return () => {} },
      mounted: { getSnapshot: () => mounted, subscribe: fn => { mountedListeners.add(fn); return () => mountedListeners.delete(fn) } },
      openTabs: { getSnapshot: () => tabs },
      openTab: kind => { const tabId = `tab-${++serial}`; active = { id: tabId, kind }; tabs.push({ sessionId: mounted, tabId, kind }); expanded = true; actions.push(['open', mounted, tabId]) },
      close: tabId => { const index = tabs.findIndex(item => item.sessionId === mounted && item.tabId === tabId); if (index < 0) return; const [tab] = tabs.splice(index, 1); close?.(mounted, { ...tab, id: tabId }); if (active?.id === tabId) active = tabs.filter(item => item.sessionId === mounted).at(-1); actions.push(['close', mounted, tabId]) },
      active: () => active,
      isExpanded: () => expanded,
      toggleExpanded: () => { expanded = !expanded; actions.push(['expand', mounted]) },
      focus: tab => actions.push(['focus', mounted, tab])
    },
    slots: { inject: (_, fn) => fn(), register: (opts, component) => { body = component; inject = opts.inject; return () => {} } },
    effect: fn => { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup) }
  }
  plugin.apply(ctx)
  return { sockets, definition, body, inject, close, tabs, actions, storage, sidebar: ctx.sidebarRight, dispose: () => cleanups.reverse().forEach(fn => fn()), setMounted: value => { mounted = value; mountedListeners.forEach(fn => fn()) }, setExpanded: value => { expanded = value } }
}

test('multi-instance type and session-scoped websocket identity', async () => {
  const f = await fixture()
  assert.equal(f.definition.multiple, true)
  assert.equal(f.definition.guide.length, 1)
  assert.equal(typeof f.body, 'function')
  const a = f.inject('session A').controller('tab-1')
  const b = f.inject('session B').controller('tab-1')
  assert.notEqual(a, b)
  assert.equal(f.sockets.length, 0, 'render preparation must not connect')
  a.start(); b.start()
  const u = new URL(f.sockets[0].url)
  assert.equal(u.href, 'wss://example.test/gateway/workspace/browser-live/ws?sessionId=session+A&tabId=tab-1')
  assert.equal(new URL(f.sockets[1].url).searchParams.get('sessionId'), 'session B')
  a.setVisible(true); f.sockets[0].open()
  assert.equal(f.sockets[0].sent[0].type, 'subscribe')
  a.setVisible(false)
  assert.equal(f.sockets[0].sent[1].type, 'unsubscribe')
  f.close('session A', { id: 'tab-1' })
  assert.equal(f.sockets[0].sent.at(-1).type, 'close')
  assert.equal(f.sockets[1].readyState, 0)
  b.dispose()
})

test('permission card exposes the full destination and submits only an explicit decision', async () => {
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useMemo: fn => fn(), useSyncExternalStore: (_, get) => get(),
    useState: initial => [initial, () => {}], useCallback: fn => fn, useEffect: () => {}
  }
  const f = await fixture(react)
  const controller = f.inject('session').controller('tab')
  controller.start(); f.sockets[0].open()
  const socket = f.sockets[0]
  const render = () => f.body({ useTabInfo: () => ({ tab: { id: 'tab', visible: true, actions: {} } }), controller: () => controller, t: x => x })
  const url = 'http://nas.local:8080/files?folder=a%2Fb#details'
  const deliver = message => socket.onmessage({ data: JSON.stringify(message) })
  for (const [scope, allow] of [['lan', false], ['unexpected', true]]) {
    const requestId = `request-${scope}`
    const before = socket.sent.length
    deliver({ type: 'permission', url, requestId, scope })
    const tree = render()
    const dialog = tree.children[2].children[2].children[0]
    const [, title, hint, destination, actions] = dialog.children
    const [label, address] = destination.children
    assert.equal(dialog.props.role, 'alertdialog')
    assert.equal(dialog.props['aria-labelledby'], title.props.id)
    assert.equal(dialog.props['aria-describedby'], `${address.props.id} ${hint.props.id}`)
    assert.equal(address.children[0], url)
    assert.equal(label.children[1]?.children[0], scope === 'lan' ? 'lan' : undefined)
    assert.equal(tree.children[3].children[0], 'awaitingDecision')
    assert.equal(socket.sent.length, before)
    assert.deepEqual(actions.children.map(button => button.children[0]), ['deny', 'allow'])
    assert.equal(actions.children[0].props.autoFocus, true)
    actions.children[Number(allow)].props.onClick()
    assert.deepEqual(socket.sent.at(-1), { type: 'permission-response', requestId, allow })
    actions.children[Number(!allow)].props.onClick()
    assert.equal(socket.sent.length, before + 1, 'ignore duplicate decisions before the server clears the request')
    assert.equal(render().children[3].children[0], 'sent')
    deliver({ type: 'permission-clear', requestId })
    assert.equal(render().children[2].children[2], null)
  }
  const css = render().children[0].children[0]
  assert.match(css, /color:var\(--dsw-alias-label-primary,#171b24\)/)
  assert.match(css, /background:var\(--dsw-specific-sidebar-fill,#f4f6fa\)/)
  assert.match(css, /\.dfb-permission-url\{[^}]*overflow-wrap:anywhere/)
  assert.match(css, /prefers-reduced-motion:no-preference/)
  controller.dispose()
})

test('address bar adds https and reports invalid addresses', async () => {
  let cursor = 0
  const hooks = []
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useMemo: fn => fn(), useSyncExternalStore: (_, get) => get(),
    useState: initial => { const index = cursor++; if (!(index in hooks)) hooks[index] = initial; return [hooks[index], value => { hooks[index] = value }] },
    useCallback: fn => fn, useEffect: () => {},
  }
  const f = await fixture(react)
  const controller = f.inject('session').controller('tab')
  controller.start(); f.sockets[0].open()
  const render = () => { cursor = 0; return f.body({ useTabInfo: () => ({ tab: { id: 'tab', visible: true, actions: {} } }), controller: () => controller, t: x => x }) }
  const form = tree => tree.children[1]
  let tree = render()
  form(tree).children[3].props.onChange({ target: { value: 'example.com' } })
  tree = render(); form(tree).props.onSubmit({ preventDefault() {} })
  assert.equal(f.sockets[0].sent.at(-1).url, 'https://example.com/')
  tree = render(); form(tree).children[3].props.onChange({ target: { value: 'http://127.0.0.1:8080/' } })
  tree = render(); form(tree).props.onSubmit({ preventDefault() {} })
  assert.equal(f.sockets[0].sent.at(-1).url, 'http://127.0.0.1:8080/')
  tree = render(); form(tree).children[3].props.onChange({ target: { value: 'javascript:alert(1)' } })
  tree = render(); const count = f.sockets[0].sent.length; form(tree).props.onSubmit({ preventDefault() {} })
  tree = render(); assert.equal(f.sockets[0].sent.length, count)
  assert.equal(tree.children[3].children[1], ' — invalidAddress')
  controller.dispose()
})

test('show and permission reveal only the owning on-screen session and existing tab', async () => {
  const f = await fixture()
  f.tabs.push({ sessionId: 'A', tabId: 'same', kind: 'controlled-browser' }, { sessionId: 'B', tabId: 'same', kind: 'controlled-browser' })
  const a = f.inject('A').controller('same')
  const b = f.inject('B').controller('same')
  a.start(); b.start(); f.sockets[0].open(); f.sockets[1].open()
  const message = (socket, value) => socket.onmessage({ data: JSON.stringify(value) })
  f.setMounted('B')
  message(f.sockets[0], { type: 'show' })
  message(f.sockets[0], { type: 'permission', requestId: 'r1', url: 'https://example.com/' })
  assert.equal(f.actions.length, 0, 'background session cannot reveal or focus the same tab id')
  assert.equal(a.getSnapshot().permission.requestId, 'r1', 'permission remains available')
  message(f.sockets[1], { type: 'show' })
  assert.deepEqual(f.actions, [['expand', 'B'], ['focus', 'B', 'same']])
  f.setMounted('A'); f.setExpanded(true); f.actions.length = 0
  message(f.sockets[0], { type: 'permission', requestId: 'r2', url: 'https://example.com/' })
  assert.deepEqual(f.actions, [['focus', 'A', 'same']])
  f.actions.length = 0; f.tabs.splice(0, 1); f.setExpanded(false)
  message(f.sockets[0], { type: 'show' })
  assert.equal(f.actions.length, 0, 'removed tab cannot expand the sidebar')
  a.dispose(); b.dispose()
})

test('session control creates real tabs without any existing tab, expands, deduplicates and switches safely', async () => {
  const f = await fixture()
  f.setMounted('A')
  const a = f.sockets[0]; a.open()
  assert.equal(new URL(a.url).pathname, '/gateway/workspace/browser-live/control')
  assert.equal(new URL(a.url).searchParams.get('sessionId'), 'A')
  const request = { type: 'create_tab', sessionId: 'A', requestId: 'r1', expiresAt: Date.now() + 30000 }
  const deliver = (socket, value) => socket.onmessage({ data: JSON.stringify(value) })
  deliver(a, request)
  assert.equal(a.sent[0].tabId, 'tab-1')
  assert.equal(f.sidebar.isExpanded(), true)
  deliver(a, request)
  assert.equal(a.sent[1].tabId, 'tab-1')
  assert.equal(f.tabs.length, 1)
  deliver(a, { ...request, requestId: 'expired', expiresAt: Date.now() - 1 })
  assert.match(a.sent[2].error, /expired/)
  deliver(a, { ...request, requestId: 'wrong', sessionId: 'B' })
  assert.equal(a.sent.length, 3)
  f.setMounted('B')
  const b = f.sockets[1]; b.open()
  deliver(a, { ...request, requestId: 'late' })
  assert.equal(f.tabs.length, 1)
  deliver(b, { ...request, requestId: 'b', sessionId: 'B' })
  assert.equal(b.sent[0].tabId, 'tab-2')
  assert.equal(f.tabs[1].sessionId, 'B')
  f.dispose()
  assert.equal(b.readyState, 3)
})

test('creation fails closed if sidebar identity is ambiguous or not mounted', async () => {
  const f = await fixture(); f.setMounted('A')
  const socket = f.sockets[0]; socket.open()
  const open = f.sidebar.openTab
  f.sidebar.openTab = kind => { open(kind); open(kind) }
  socket.onmessage({ data: JSON.stringify({ type: 'create_tab', sessionId: 'A', requestId: 'r', expiresAt: Date.now() + 30000 }) })
  assert.match(socket.sent[0].error, /identify/)
  assert.equal(socket.sent[0].tabId, undefined)
  f.setMounted(undefined)
  assert.equal(socket.readyState, 3)
  f.dispose()
})

test('second device restores host tabs and keeps identity across refresh', async () => {
  const storage = createStorage()
  const first = await fixture({}, { storage, restoredTabs: [{ sessionId: 'A', tabId: 'tab-1', kind: 'other' }], serial: 1 })
  first.setMounted('A')
  const control = first.sockets[0]; control.open()
  const inventory = { type: 'tabs_sync', sessionId: 'A', tabs: [{ tabId: 'tab-9' }] }
  control.onmessage({ data: JSON.stringify(inventory) })
  const local = first.tabs.find(item => item.sessionId === 'A' && item.kind === 'controlled-browser')?.tabId
  assert.equal(local, 'tab-2')
  const controller = first.inject('A').controller(local); controller.start()
  assert.equal(new URL(first.sockets.at(-1).url).searchParams.get('tabId'), 'tab-9')
  first.dispose()

  const second = await fixture({}, { storage, restoredTabs: [{ sessionId: 'A', tabId: 'tab-1', kind: 'other' }, { sessionId: 'A', tabId: local, kind: 'controlled-browser' }], serial: 2 })
  second.setMounted('A')
  const refreshed = second.sockets[0]; refreshed.open()
  refreshed.onmessage({ data: JSON.stringify(inventory) })
  assert.equal(second.tabs.filter(item => item.sessionId === 'A' && item.kind === 'controlled-browser').length, 1)
  const restored = second.inject('A').controller(local); restored.start()
  assert.equal(new URL(second.sockets.at(-1).url).searchParams.get('tabId'), 'tab-9')
  refreshed.onmessage({ data: JSON.stringify({ type: 'tabs_sync', sessionId: 'A', tabs: [] }) })
  assert.equal(second.tabs.some(item => item.sessionId === 'A' && item.tabId === local), false)
  second.dispose()
})

test('remote close before panel connection does not recreate the host tab', async () => {
  const f = await fixture(); f.setMounted('A')
  const control = f.sockets[0]; control.open()
  control.onmessage({ data: JSON.stringify({ type: 'tabs_sync', sessionId: 'A', tabs: [{ tabId: 'one' }] }) })
  assert.equal(f.tabs.filter(item => item.sessionId === 'A' && item.kind === 'controlled-browser').length, 1)
  const before = f.sockets.length
  control.onmessage({ data: JSON.stringify({ type: 'tabs_sync', sessionId: 'A', tabs: [] }) })
  assert.equal(f.tabs.filter(item => item.sessionId === 'A' && item.kind === 'controlled-browser').length, 0)
  assert.equal(f.sockets.length, before, 'a remotely closed tab must not reconnect and recreate itself')
  f.dispose()
})

test('closing an unmounted tab sends explicit close after connection', async () => {
  const f = await fixture()
  f.close('session', { id: 'tab' })
  assert.equal(f.sockets.length, 1)
  f.sockets[0].open()
  assert.equal(f.sockets[0].sent[0].type, 'close')
  assert.equal(f.sockets[0].readyState, 3)
})
