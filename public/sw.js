// Only intercept a plain homepage navigation. Never cache a form, API request,
// tracking parameter, receipt, or third-party page. Swaps always need a connection.
self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.mode !== 'navigate' ||
      request.url !== self.location.origin + '/') return
  event.respondWith(fetch(request).catch(() => new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>StrangerLinks | Offline</title>
    <style>body{margin:0;display:grid;min-height:100svh;place-items:center;text-align:center;
    background:#fff8e6;color:#100e0a;font:18px/1.45 system-ui}main{padding:24px}
    a{display:inline-block;padding:12px 24px;border:2px solid;border-radius:12px;background:#ff551c;
    color:inherit;font-weight:bold;text-decoration:none;box-shadow:0 3px}</style>
    <main><h1>StrangerLinks</h1><p>Reconnect to swap links or vote.</p><a href="/">Try again</a></main></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )))
})
