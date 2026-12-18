// The browser replays a checked response offline. Every permitted subrequest
// is fulfilled by the server's downloader, never by Chromium's network stack.
const policy = [
  "sandbox allow-scripts allow-same-origin", "default-src 'none'", "base-uri 'self'",
  "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "connect-src 'self'", "worker-src 'none'", "form-action 'none'"
].join('; ')

export function reviewRenderer(env) {
  const endpoint = env.REVIEW_BROWSER_WS
  const local = env.NETLIFY_DEV === 'true' && env.REVIEW_BROWSER_LOCAL === 'chrome'
  if (!endpoint && !local) return null
  return input => capturePage(input, async () => {
    const { chromium } = await import('playwright-core')
    input.signal.throwIfAborted()
    if (endpoint) {
      // The endpoint is operator configuration. It must provision an isolated,
      // egress-denied browser per connection, with a short session TTL.
      if (new URL(endpoint).protocol !== 'wss:') throw new Error('Invalid browser configuration')
      return chromium.connectOverCDP(endpoint, { timeout: 3000, noDefaults: true })
    }
    return chromium.launch({
      chromiumSandbox: true, channel: 'chrome', timeout: 3000,
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME }
    })
  })
}

// Read in a separate JS world so scripts cannot replace the DOM getters.
// Bound both serialized fields before transferring them to the function.
async function snapshot(page) {
  const session = await page.context().newCDPSession(page)
  const { frameTree } = await session.send('Page.getFrameTree')
  const { executionContextId } = await session.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id
  })
  const { result } = await session.send('Runtime.evaluate', {
    contextId: executionContextId, returnByValue: true, timeout: 500,
    expression: `(() => {
      const html = document.documentElement.outerHTML
      const text = document.body?.innerText || ''
      if (html.length > 2_000_000 || text.length > 500_000) return null
      return { html, text }
    })()`
  })
  return result.value
}

export async function capturePage({ document, load, signal }, connect) {
  signal.throwIfAborted()
  const browser = await connect()
  const stop = () => { browser.close().catch(() => {}) }
  signal.addEventListener('abort', stop, { once: true })
  let context
  try {
    signal.throwIfAborted()
    context = await browser.newContext({
      viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1,
      offline: true, serviceWorkers: 'block', acceptDownloads: false,
      permissions: [], proxy: { server: 'http://127.0.0.1:1', bypass: '<-loopback>' }
    })
    const page = await context.newPage()
    const { url, type, bytes, csp } = document
    const origin = new URL(url).origin
    let served = false
    let navigated = false
    let failure
    let pending = 0
    context.on('page', popup => {
      navigated = true
      popup.close().catch(() => {})
    })
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame() && frame.url() !== url) navigated = true
    })
    await context.routeWebSocket(/.*/, socket => socket.close())
    await context.route(/.*/, async route => {
      const req = route.request()
      const abort = () => route.abort().catch(() => {})
      if (signal.aborted || failure || navigated) return abort()
      try {
        if (req.isNavigationRequest()) {
          if (served || req.url() !== url || req.frame() !== page.mainFrame()) {
            navigated = true
            return abort()
          }
          served = true
          return await route.fulfill({ body: bytes, contentType: type + '; charset=utf-8', headers: {
            'content-security-policy': [policy, csp].filter(Boolean).join(', '),
            'referrer-policy': 'no-referrer', 'x-dns-prefetch-control': 'off'
          } })
        }
        if (req.method() !== 'GET' || new URL(req.url()).origin !== origin ||
            req.frame() !== page.mainFrame()) return abort()
        pending++
        try {
          const asset = await load(req.url(), req.resourceType())
          if (!asset || signal.aborted) return abort()
          await route.fulfill({ body: asset.bytes, contentType: asset.type,
            headers: { 'x-content-type-options': 'nosniff' } })
        } finally {
          pending--
        }
      } catch (error) {
        failure = error
        await abort()
      }
    })
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 4000 })
    // Give hydration and a first paint time to settle. Don't wait for a site
    // that polls forever or let timers extend the caller's deadline.
    await page.waitForLoadState('load', { timeout: 1000 }).catch(() => {})
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => setTimeout(resolve, 400))
      if (signal.aborted || failure || !pending) break
    }
    signal.throwIfAborted()
    if (failure) throw failure
    if (!served || navigated || page.url() !== url || pending) return null
    const dom = await snapshot(page)
    if (!dom) return null
    const screenshot = await page.screenshot({ type: 'jpeg', quality: 78, timeout: 1200 })
    if (failure) throw failure
    if (navigated || page.url() !== url || pending) return null
    return { ...dom, screenshot }
  } finally {
    await context?.close().catch(() => {})
    await browser.close().catch(() => {})
    signal.removeEventListener('abort', stop)
  }
}
