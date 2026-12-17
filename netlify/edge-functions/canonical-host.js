const primary = 'https://strangerlinks.online'
const ownerOrigin = 'https://strangerupon.online'
const publicAliases = new Set([
  'strangerupon.online', 'www.strangerupon.online',
  'strangerupon.xyz', 'www.strangerupon.xyz', 'www.strangerlinks.online'
])

export default function canonicalHost(request) {
  if (!['GET', 'HEAD'].includes(request.method)) return
  const url = new URL(request.url)
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/') ||
      ['/style.css', '/sw.js'].includes(url.pathname)) return
  const queue = url.pathname === '/queue' || url.pathname.startsWith('/queue/')
  // A registered security key cannot change its relying-party hostname.
  // Keep the existing queue and its same-origin API on the original domain.
  if (queue) {
    if (url.hostname !== new URL(ownerOrigin).hostname &&
        (url.hostname === 'strangerlinks.online' || publicAliases.has(url.hostname))) {
      return redirect(url, ownerOrigin, 302)
    }
    return
  }
  if (publicAliases.has(url.hostname)) return redirect(url, primary, 301)
}

function redirect(url, origin, status) {
  const target = new URL(origin)
  target.pathname = url.pathname
  target.search = url.search
  return new Response(null, {
    status,
    headers: {
      Location: target.href,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    }
  })
}

export const config = {
  path: '/*',
  // Guard methods in the handler: Netlify's routing manifest rejects HEAD.
  excludedPath: ['/api/*', '/.netlify/*', '/style.css', '/sw.js']
}
