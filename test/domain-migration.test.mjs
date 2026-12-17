import assert from 'node:assert/strict'
import test from 'node:test'
import canonicalHost from '../netlify/edge-functions/canonical-host.js'

test('old public URLs redirect permanently, retaining paths and query strings', () => {
  for (const host of ['strangerupon.online', 'www.strangerupon.online', 'strangerupon.xyz', 'www.strangerupon.xyz', 'www.strangerlinks.online']) {
    for (const method of ['GET', 'HEAD']) {
      const response = canonicalHost(new Request(`https://${host}/how-to/swap.mp4?source=facebook&next=%2Fqueue%2F`, { method }))
      assert.equal(response.status, 301)
      assert.equal(response.headers.get('location'), 'https://strangerlinks.online/how-to/swap.mp4?source=facebook&next=%2Fqueue%2F')
    }
  }
})

test('canonical URLs, deploy previews and lookalike hostnames do not redirect', () => {
  for (const host of ['strangerlinks.online', 'deploy-preview-1--strangerupon.netlify.app', 'notstrangerupon.online', 'strangerupon.online.example.org']) {
    assert.equal(canonicalHost(new Request(`https://${host}/`)), undefined)
  }
})

test('the owner queue and registered security-key origin remain usable', () => {
  for (const path of ['/queue', '/queue/', '/queue/queue.js', '/queue/queue.css']) {
    assert.equal(canonicalHost(new Request('https://strangerupon.online' + path)), undefined)
    for (const host of ['strangerlinks.online', 'www.strangerlinks.online', 'www.strangerupon.online']) {
      const response = canonicalHost(new Request(`https://${host}${path}?view=active`))
      assert.equal(response.status, 302)
      assert.equal(response.headers.get('location'), `https://strangerupon.online${path}?view=active`)
      assert.equal(response.headers.get('cache-control'), 'no-store')
    }
  }
  // A public path sharing the queue prefix is not mistaken for the private queue.
  assert.equal(canonicalHost(new Request('https://strangerupon.online/queueing')).status, 301)
})

test('legacy POST requests and Discord callbacks are never converted into GETs', () => {
  for (const path of ['/', '/api/discord', '/api/owner', '/api/tickets', '/api/swap']) {
    assert.equal(canonicalHost(new Request('https://strangerupon.online' + path, { method: 'POST', body: '{}' })), undefined)
  }
})

test('legacy APIs, private queue styling and service-worker updates retain their origin', () => {
  for (const path of ['/api/owner', '/api/tickets', '/api/discord', '/.netlify/functions/owner', '/style.css', '/sw.js']) {
    assert.equal(canonicalHost(new Request('https://strangerupon.online' + path)), undefined)
  }
})

test('a path or query cannot change the redirect destination host', () => {
  const response = canonicalHost(new Request('https://strangerupon.online//example.org/a%2Fb?next=https://example.org/'))
  const destination = new URL(response.headers.get('location'))
  assert.equal(destination.origin, 'https://strangerlinks.online')
  assert.equal(destination.pathname, '//example.org/a%2Fb')
  assert.equal(destination.searchParams.get('next'), 'https://example.org/')
})
