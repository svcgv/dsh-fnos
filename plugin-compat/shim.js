/**
 * dsh-fnos plugin compatibility shim.
 *
 * The fnOS unified gateway serves this Harness under /app/<app>/workspace/, but
 * third-party plugin browser halves commonly address their host routes with a
 * root-absolute path ("/api/<plugin>/...", "/sidebar/api/..."). On the gateway
 * origin those paths belong to the fnOS Web UI, so the request never reaches
 * the Harness and the plugin reports a query failure.
 *
 * This classic script (injected into the index document head by the
 * dsh-fnos-plugin-compat host plugin) rebases root-absolute same-origin
 * HTTP/WebSocket URLs onto the mount the document was served from. It is a
 * no-op when the Harness is served from the origin root, which is the normal
 * `dsh web` / desktop-client case, so direct access keeps working unchanged.
 */
;(function (root) {
  'use strict'

  var STATE_KEY = '__dshFnosPluginBaseCompat__'
  if (!root || root[STATE_KEY]) return

  var doc = root.document
  if (!doc || typeof doc.baseURI !== 'string') return

  var baseUrl
  try {
    baseUrl = new URL('.', doc.baseURI)
  } catch (error) {
    return
  }
  var basePath = baseUrl.pathname
  if (basePath.charAt(basePath.length - 1) !== '/') basePath += '/'
  // Served from the origin root: every absolute path already points at us.
  if (basePath === '/') return
  var origin = baseUrl.origin

  /**
   * Rebase one parsed same-origin URL, or return null when it must stay as is.
   * @param {URL} parsed
   * @returns {{ pathname: string, search: string, hash: string } | null}
   */
  function rebasePath(parsed) {
    var path = parsed.pathname
    if (path.charAt(0) !== '/') return null
    if (path === basePath.slice(0, -1) || path.slice(0, basePath.length) === basePath) return null
    // The gateway's own application namespace is outside this app.
    if (path === '/app' || path.slice(0, 5) === '/app/') return null
    return { pathname: basePath + path.slice(1), search: parsed.search, hash: parsed.hash }
  }

  /**
   * Rebase a request URL string; undefined means "leave the input unchanged".
   * Root-relative input stays root-relative, absolute same-origin input keeps
   * its origin so callers that compare URLs see the same convention back.
   * @param {unknown} value
   * @returns {string | undefined}
   */
  function rebaseString(value) {
    if (typeof URL === 'function' && value instanceof URL) value = value.href
    if (typeof value !== 'string' || value === '') return undefined
    var parsed
    try {
      parsed = new URL(value, baseUrl)
    } catch (error) {
      return undefined
    }
    if (parsed.origin !== origin) return undefined
    var rebased = rebasePath(parsed)
    if (rebased === null) return undefined
    var relative = rebased.pathname + rebased.search + rebased.hash
    return value.charAt(0) === '/' ? relative : origin + relative
  }

  /** WebSocket input may be ws:/wss: absolute, whose URL origin differs from the page. */
  function rebaseSocket(value) {
    if (typeof URL === 'function' && value instanceof URL) value = value.href
    if (typeof value !== 'string' || value === '') return undefined
    if (value.charAt(0) === '/') return rebaseString(value)
    var parsed
    try {
      parsed = new URL(value, baseUrl)
    } catch (error) {
      return undefined
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return undefined
    if (parsed.host !== baseUrl.host) return undefined
    var rebased = rebasePath(parsed)
    if (rebased === null) return undefined
    var secure = baseUrl.protocol === 'https:'
    return (secure ? 'wss://' : 'ws://') + baseUrl.host + rebased.pathname + rebased.search + rebased.hash
  }

  /** Expose the rewrite for tests and diagnostics; also marks the shim installed. */
  root[STATE_KEY] = { basePath: basePath, rebase: rebaseString, rebaseSocket: rebaseSocket }

  var nativeFetch = root.fetch
  if (typeof nativeFetch === 'function') {
    root.fetch = function (input, init) {
      try {
        var target
        if (typeof input === 'string') {
          target = rebaseString(input)
        } else if (typeof URL === 'function' && input instanceof URL) {
          target = rebaseString(input.href)
        } else if (typeof Request === 'function' && input instanceof Request) {
          target = rebaseString(input.url)
          if (target !== undefined) return nativeFetch.call(this, new Request(target, input), init)
        }
        if (target !== undefined) return nativeFetch.call(this, target, init)
      } catch (error) {
        // Fall through to the untouched request.
      }
      return nativeFetch.call(this, input, init)
    }
  }

  var XHR = root.XMLHttpRequest
  if (typeof XHR === 'function' && XHR.prototype && typeof XHR.prototype.open === 'function') {
    var nativeOpen = XHR.prototype.open
    XHR.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments)
      try {
        var target = rebaseString(url)
        if (target !== undefined) args[1] = target
      } catch (error) {
        // Fall through to the untouched request.
      }
      return nativeOpen.apply(this, args)
    }
  }

  if (typeof root.WebSocket === 'function') {
    var NativeWebSocket = root.WebSocket
    var CompatWebSocket = class extends NativeWebSocket {
      constructor(url, protocols) {
        var target = url
        try {
          var rewritten = rebaseSocket(url)
          if (rewritten !== undefined) target = rewritten
        } catch (error) {
          // Fall through to the untouched argument.
        }
        if (protocols === undefined) super(target)
        else super(target, protocols)
      }
    }
    root.WebSocket = CompatWebSocket
  }

  if (typeof root.EventSource === 'function') {
    var NativeEventSource = root.EventSource
    var CompatEventSource = class extends NativeEventSource {
      constructor(url, options) {
        var target = url
        try {
          var rewritten = rebaseString(url)
          if (rewritten !== undefined) target = rewritten
        } catch (error) {
          // Fall through to the untouched argument.
        }
        if (options === undefined) super(target)
        else super(target, options)
      }
    }
    root.EventSource = CompatEventSource
  }

  var navigator = root.navigator
  if (navigator && typeof navigator.sendBeacon === 'function') {
    var nativeSendBeacon = navigator.sendBeacon
    navigator.sendBeacon = function (url, data) {
      var target = url
      try {
        var rewritten = rebaseString(typeof url === 'string' ? url : String(url))
        if (rewritten !== undefined) target = rewritten
      } catch (error) {
        // Fall through to the untouched request.
      }
      return nativeSendBeacon.call(navigator, target, data)
    }
  }
})(typeof window !== 'undefined' ? window : this)
