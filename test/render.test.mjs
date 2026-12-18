import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import sharp from 'sharp'
import { moderate } from '../moderation.mjs'
import { reviewRenderer } from '../render.mjs'

test('a production renderer requires a secure, operator-configured endpoint', async () => {
  assert.equal(reviewRenderer({ REVIEW_BROWSER_LOCAL: 'chrome' }), null)
  const render = reviewRenderer({ REVIEW_BROWSER_WS: 'ws://localhost:9222' })
  await assert.rejects(render({ signal: new AbortController().signal }), /Invalid browser configuration/)
})

// Opt in explicitly so npm test works offline even when no browser is installed.
// npm run test:browser launches a real sandboxed Chrome with fixture-only I/O.
const browserTest = process.env.STRANGERLINKS_BROWSER_TEST === '1' ? test : test.skip
const local = reviewRenderer({ NETLIFY_DEV: 'true', REVIEW_BROWSER_LOCAL: 'chrome' })
const origin = 'https://museum.org/gallery'
function fixture(source, csp) {
  const assets = new Map([
    ['/gallery', ['text/html', '<!DOCTYPE html><body><main></main><script src="/app.js"></script>']],
    ['/app.js', ['application/javascript', source]],
    ['/art.json', ['application/json', '{"title":"A walk through the history of the printing press"}']]
  ])
  const paths = []
  const reviews = []
  const options = {
    apiKey: 'fixture', renderPage: local,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    request(config, resolve) {
      paths.push(config.path)
      assert.equal(config.servername, 'museum.org')
      assert.equal(config.hostname, '93.184.216.34')
      assert.equal(config.headers.Cookie, undefined)
      const [type, body] = assets.get(config.path)
      const res = Readable.from([Buffer.from(body)])
      res.statusCode = 200
      res.headers = { 'content-type': type }
      if (csp) res.headers['content-security-policy'] = csp
      resolve(res)
      return res
    },
    fetchModel: async (url, init) => {
      reviews.push(JSON.parse(init.body))
      if (url.endsWith('/decisions')) return Response.json({ answers: { device: { type: 'choice', choice: 'safe' } } })
      const content = JSON.stringify({ assessment: { activity: 'collection', verdict: 'pg', reason: 'none' } })
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })
    }
  }
  return { options, paths, reviews }
}

browserTest('real offline Chrome renders a same-origin app and blocks cross-origin requests and POSTs', async () => {
  const { options, paths, reviews } = fixture(`
    document.cookie = 'untrusted=1'
    fetch('https://other.org/data').catch(() => {})
    fetch('/action', {method:'POST', body:'must never leave the browser'}).catch(() => {})
    fetch('/art.json').then(res => res.json()).then(data => {
      document.querySelector('main').innerHTML = '<h1>' + data.title + '</h1><input type="password">'
    })
  `)
  assert.equal(await moderate(origin, options), origin)
  assert.deepEqual(paths, ['/gallery', '/app.js', '/art.json'])
  assert.equal(reviews.length, 2)
  const [raw, frame] = reviews[0].state
  assert.equal(JSON.parse(raw).deviceHints.passwordField, true)
  assert.match(JSON.parse(raw).visibleText, /printing press/)
  assert.deepEqual(frame, reviews[1].messages[1].content[1])
  const image = sharp(Buffer.from(frame.image_url.url.split(',')[1], 'base64'))
  assert.ok((await image.stats()).channels[0].stdev > 3)
})

browserTest('real Chrome preserves CSP and local policy, and refuses a client-side change of destination', async () => {
  for (const [source, csp, code] of [
    ['document.body.innerText = "This page should never render"', "script-src 'none'", 'unverified_page'],
    ['document.body.innerText = "This page is NSFW"', undefined, 'adult'],
    ['document.body.innerText = "A fine public museum"; history.pushState({}, "", "/another")', undefined, 'unverified_page']
  ]) {
    const { options, reviews } = fixture(source, csp)
    await assert.rejects(moderate(origin, options), { status: 422, code })
    assert.deepEqual(reviews, [])
  }
})
