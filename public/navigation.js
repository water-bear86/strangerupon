// The app shell only runs bundled StrangerLinks code. Third-party URLs open
// in the OS browser surface, never in the WebView that owns the native bridge.
window.strangerNavigation = (() => {
  const cap = window.Capacitor
  const native = cap?.isNativePlatform?.() === true
  const desktop = !native && matchMedia('(hover: hover) and (pointer: fine)').matches
  const canonical = 'https://strangerlinks.online'
  const allowed = new Set(['swap', 'vote', 'elsewhere', 'report', 'tickets'])

  async function post(route, data, timeout) {
    if (!allowed.has(route)) throw new Error('Unknown request')
    if (native) {
      const origin = cap.getPlatform() === 'ios' ? 'capacitor://localhost' : 'https://localhost'
      const res = await cap.Plugins.CapacitorHttp.request({
        url: canonical + '/api/' + route, method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        data, connectTimeout: timeout, readTimeout: timeout, disableRedirects: true
      })
      return { status: res.status, ok: res.status >= 200 && res.status < 300, json: async () => res.data }
    }
    return fetch('/api/' + route, {
      method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(timeout)
    })
  }

  function reserve(owner = window) {
    if (!desktop) return null
    let tab
    try {
      tab = owner.open('about:blank', '_blank')
      if (!tab) return null
      tab.opener = null
      tab.document.title = 'Finding a site | StrangerLinks'
      tab.document.body.textContent = 'Finding your next site…'
      return tab
    } catch {
      tab?.close()
      return null
    }
  }

  async function open(destination, tab, durableReceipt) {
    if (native) {
      await cap.Plugins.Browser.open({ url: destination.href, presentationStyle: 'fullscreen' })
      return true
    }
    if (tab && !tab.closed) {
      try {
        const link = tab.document.createElement('a')
        link.href = destination.href
        link.rel = 'noreferrer noopener'
        link.referrerPolicy = 'no-referrer'
        tab.document.body.append(link)
        link.click()
        return true
      } catch { tab.close() }
    }
    if (!desktop && durableReceipt) {
      const link = document.createElement('a')
      link.href = destination.href
      link.rel = 'noreferrer noopener'
      link.referrerPolicy = 'no-referrer'
      document.body.append(link)
      link.click()
      link.remove()
      return true
    }
    return false
  }

  const nativeShare = native && cap.isPluginAvailable('Share') && cap.isPluginAvailable('Filesystem')
  async function shareFile(file, text) {
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    const { uri } = await cap.Plugins.Filesystem.writeFile({
      path: 'first-find/' + crypto.randomUUID() + '.png', data: encoded, directory: 'CACHE', recursive: true
    })
    await cap.Plugins.Share.share({ title: 'FIRST FIND', text, files: [uri] })
  }

  return { native, nativeShare, shareFile, post, reserve, open }
})()
