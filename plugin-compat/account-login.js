/**
 * dsh-fnos DeepSeek account sign-in compatibility notice.
 *
 * The fnOS gateway serves the Web GUI from a non-loopback reverse-proxy origin,
 * while the Platform OAuth flow only accepts a loopback (localhost/127.0.0.1)
 * callback origin. Upstream therefore fails the sign-in attempt with the
 * generic "could not complete the operation" state and documents API-key entry
 * as the supported fallback for reverse-proxied deployments.
 *
 * This classic script (injected beside the path shim) detects exactly that
 * case on non-loopback pages and:
 *
 * - hides the account menu's sign-in row, so the entry no longer dead-ends;
 * - suppresses activation of a sign-in row that survived a re-render;
 * - if a sign-in failure dialog is reached through some other entry, adds a
 *   localized explanation plus a button that invokes the dialog's own
 *   "Add API Key" action, without changing the sign-in flow.
 *
 * It is a no-op on loopback pages (desktop client / direct dsh web), where
 * sign-in works.
 */
;(function (root) {
  'use strict'

  var MARK = '__dshFnosAccountLoginHint__'
  if (!root || root[MARK]) return
  var doc = root.document
  if (!doc) return

  var LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):[1-9][0-9]*$/i

  /**
   * Whether a page origin can host the Platform's loopback OAuth callback.
   * @param {unknown} origin
   * @returns {boolean}
   */
  function isLoopbackOrigin(origin) {
    return typeof origin === 'string' && LOOPBACK.test(origin)
  }

  var COPY = {
    zh: {
      title: '无法在飞牛入口登录 DeepSeek 账号',
      body: '飞牛应用通过网关反向代理访问，而 DeepSeek 账号登录只接受本机 localhost 回调地址，因此当前入口无法完成账号登录。若尚未配置 API Key，请点击下方按钮添加；若已添加官方 API Key，可直接关闭此弹窗，DeepSeek 模型仍可正常使用。',
      action: '添加 / 管理 API Key',
      hint: '需要账号登录时，请使用桌面客户端或在本机运行 dsh web。',
    },
    en: {
      title: 'DeepSeek account sign-in is unavailable in this app',
      body: 'The fnOS app is reached through the gateway reverse proxy, but DeepSeek account sign-in only accepts a loopback (localhost) callback. If no API Key is configured yet, add one below; if the official API Key is already added, close this dialog — DeepSeek models keep working.',
      action: 'Add / manage API Key',
      hint: 'To sign in with a DeepSeek account, use the desktop client or run dsh web on the same machine.',
    },
  }

  var TITLES = {
    '登录失败': 'zh',
    'Could not sign in': 'en',
    'ログインできませんでした': 'en',
    'No se pudo iniciar sesión': 'en',
    'Impossible de se connecter': 'en',
  }
  var ADD_LABELS = ['添加 API Key', 'Add API Key', 'API Key を追加', 'Agregar clave API', 'Ajouter une clé API']
  // Account launcher labels across every locale the upstream client ships.
  var SIGN_IN_LABELS = [
    'Sign in', '登录', 'ログイン', 'Iniciar sesión', 'Connectez-vous',
    'Melden Sie sich an', 'Войти', 'Faça login',
  ]

  /**
   * Pick the notice copy from the rendered dialog title.
   * @param {string} title
   * @returns {keyof COPY}
   */
  function localeFor(title) {
    return TITLES[title] || 'en'
  }

  /**
   * Whether a menu row is the account sign-in entry.
   * @param {unknown} text
   * @returns {boolean}
   */
  function isSignInLabel(text) {
    if (typeof text !== 'string') return false
    return SIGN_IN_LABELS.indexOf(text.replace(/\s+/gu, ' ').trim()) !== -1
  }

  // Expose the pure helpers for tests and diagnostics before any DOM gate.
  root[MARK] = {
    isLoopbackOrigin: isLoopbackOrigin,
    localeFor: localeFor,
    isSignInLabel: isSignInLabel,
    copy: COPY,
    addLabels: ADD_LABELS,
    signInLabels: SIGN_IN_LABELS,
  }

  if (isLoopbackOrigin(root.location && root.location.origin)) return
  if (typeof root.MutationObserver !== 'function' || typeof doc.querySelectorAll !== 'function') return

  var STYLE = [
    '.dsh-fnos-account-hint{box-sizing:border-box;margin:12px 0 0;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2,#d8dee7);border-radius:10px;background:var(--dsw-specific-sidebar-fill,#f4f6fa);color:var(--dsw-alias-label-primary,#171b24);font-size:13px;line-height:1.6}',
    '.dsh-fnos-account-hint-title{margin:0 0 4px;font-size:13px;font-weight:600}',
    '.dsh-fnos-account-hint-body{margin:0;color:var(--dsw-alias-label-secondary,#515c6c)}',
    '.dsh-fnos-account-hint-foot{margin:6px 0 0;color:var(--dsw-alias-label-secondary,#515c6c);font-size:12px}',
    '.dsh-fnos-account-hint-action{margin-top:10px;min-height:36px;padding:6px 12px;border:1px solid transparent;border-radius:8px;background:var(--dsw-alias-button-primary-fill,#202734);color:var(--dsw-alias-label-primary-foreground,#fff);font:inherit;font-weight:600;cursor:pointer}',
    '.dsh-fnos-account-hint-action:hover{background:var(--dsw-alias-button-primary-hover,#384154)}',
    '.dsh-fnos-account-hint-action:focus-visible{outline:3px solid #2563eb;outline-offset:2px}',
  ].join('')
  var styleInstalled = false

  function installStyle() {
    if (styleInstalled) return
    styleInstalled = true
    try {
      var style = doc.createElement('style')
      style.textContent = STYLE
      ;(doc.head || doc.documentElement).appendChild(style)
    } catch (error) {
      // Styling is optional; the notice stays readable without it.
    }
  }

  /** @returns {Element | null} */
  function findFailureTitle() {
    var dialogs = doc.querySelectorAll('[role="dialog"]')
    for (var index = 0; index < dialogs.length; index += 1) {
      var headings = dialogs[index].querySelectorAll('h1,h2,h3,[role="heading"]')
      for (var heading = 0; heading < headings.length; heading += 1) {
        var text = (headings[heading].textContent || '').trim()
        if (TITLES[text] !== undefined) return headings[heading]
      }
    }
    return null
  }

  /**
   * Hide the account menu's sign-in row: reverse-proxied deployments cannot
   * complete the Platform login, so the entry only dead-ends.
   * @returns {number} rows hidden by this call
   */
  function hideSignInMenuItems() {
    var items = doc.querySelectorAll('[role="menuitem"]')
    var hidden = 0
    for (var index = 0; index < items.length; index += 1) {
      var item = items[index]
      if (!isSignInLabel(item.textContent)) continue
      if (item.getAttribute('data-dsh-fnos-signin-hidden') === '1') continue
      item.setAttribute('data-dsh-fnos-signin-hidden', '1')
      item.setAttribute('aria-hidden', 'true')
      item.tabIndex = -1
      if (item.style && typeof item.style.setProperty === 'function') item.style.setProperty('display', 'none', 'important')
      hidden += 1
    }
    return hidden
  }

  // Keyboard or scripted activation must not reach the hidden row either.
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', function (event) {
      var target = event.target
      var item = target && typeof target.closest === 'function' ? target.closest('[role="menuitem"]') : null
      if (item === null || !isSignInLabel(item.textContent)) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
    }, true)
  }

  /** @param {Element} scope @returns {Element | null} */
  function findAddKeyAction(scope) {
    var buttons = scope.querySelectorAll('button')
    for (var index = 0; index < buttons.length; index += 1) {
      var text = (buttons[index].textContent || '').trim()
      for (var label = 0; label < ADD_LABELS.length; label += 1) {
        if (text === ADD_LABELS[label]) return buttons[index]
      }
    }
    return null
  }

  /** @param {Element} title @returns {Element | null} */
  function findDialog(title) {
    var node = title
    while (node && node !== doc.body) {
      if (node.getAttribute && node.getAttribute('role') === 'dialog') return node
      node = node.parentElement
    }
    return null
  }

  /**
   * Add the notice once per rendered sign-in failure dialog.
   * @returns {boolean} whether a notice was added by this call
   */
  function mount() {
    var title = findFailureTitle()
    if (title === null) return false
    var dialog = findDialog(title)
    if (dialog === null || dialog.getAttribute('data-dsh-fnos-account-hint') === '1') return false

    var action = findAddKeyAction(dialog)
    var locale = localeFor((title.textContent || '').trim())
    var copy = COPY[locale] || COPY.en
    installStyle()

    var notice = doc.createElement('div')
    notice.className = 'dsh-fnos-account-hint'
    var heading = doc.createElement('p')
    heading.className = 'dsh-fnos-account-hint-title'
    heading.textContent = copy.title
    var body = doc.createElement('p')
    body.className = 'dsh-fnos-account-hint-body'
    body.textContent = copy.body
    var foot = doc.createElement('p')
    foot.className = 'dsh-fnos-account-hint-foot'
    foot.textContent = copy.hint
    notice.appendChild(heading)
    notice.appendChild(body)
    notice.appendChild(foot)

    if (action !== null) {
      var button = doc.createElement('button')
      button.type = 'button'
      button.className = 'dsh-fnos-account-hint-action'
      button.textContent = copy.action
      button.addEventListener('click', function () { action.click() })
      notice.appendChild(button)
    }

    var actions = action === null ? null : action.parentElement
    if (actions !== null && actions.parentElement === dialog) dialog.insertBefore(notice, actions)
    else dialog.appendChild(notice)
    dialog.setAttribute('data-dsh-fnos-account-hint', '1')
    return true
  }

  var scheduled = false
  function schedule() {
    if (scheduled) return
    scheduled = true
    var run = function () {
      scheduled = false
      try { hideSignInMenuItems() } catch (error) { /* A transient menu must never break the app. */ }
      try { mount() } catch (error) { /* A malformed dialog must never break the app. */ }
    }
    if (typeof root.requestAnimationFrame === 'function') root.requestAnimationFrame(run)
    else root.setTimeout(run, 17)
  }

  var observer = new root.MutationObserver(schedule)
  observer.observe(doc.documentElement || doc.body, { childList: true, subtree: true })
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', schedule)
  else schedule()
})(typeof window !== 'undefined' ? window : this)
