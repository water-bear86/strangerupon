import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const browserTest = process.env.STRANGERLINKS_BROWSER_TEST === '1' ? test : test.skip
const publicDir = new URL('../public/', import.meta.url)
const site = 'https://strangerlinks.online'
const csp = (await readFile(new URL('../netlify.toml', import.meta.url), 'utf8')).match(
  /Content-Security-Policy = "([^"]+)"/
)[1]

// All traffic stays in the fixture, including the X script and the framed destination.
async function home(t, mobile) {
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: mobile ? { width: 375, height: 667 } : { width: 1280, height: 800 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block'
  })
  page.setDefaultTimeout(6000)
  const errors = []
  const calls = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (event) => {
    if (event.type() === 'error') errors.push(event.text())
  })
  await page.context().route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== site)
      return route.fulfill({
        body: '',
        contentType: req.resourceType() === 'script' ? 'text/javascript' : 'text/html'
      })
    if (!url.pathname.startsWith('/api/'))
      return route.fulfill({
        path: new URL(url.pathname.slice(1) || 'index.html', publicDir).pathname,
        headers: { 'Content-Security-Policy': csp }
      })
    const data = req.postDataJSON()
    calls.push({ path: url.pathname, data })
    switch (url.pathname) {
      case '/api/swap':
        return route.fulfill({ json: { url: 'https://maps.example/' } })
      case '/api/vote':
        return route.fulfill({ json: { host: 'maps.example', vote: data.vote, score: data.vote } })
      case '/api/elsewhere':
        return route.fulfill({ json: { id: 'second', url: 'https://art.example/', time: Date.now() } })
      case '/api/tickets':
        return route.fulfill({ json: data.action === 'options' ? { discord: false } : { reported: true } })
      case '/api/report':
        return route.fulfill({ json: { reported: true } })
      default:
        return route.abort()
    }
  })
  await page.goto(site)
  return { page, errors, calls }
}

browserTest(
  'desktop appearances share the live form, vote receipt, discovery and reporting flow',
  async (t) => {
    const { page, errors, calls } = await home(t, false)
    assert.equal(await page.inputValue('#mode'), 'platinum')
    if (await page.isVisible('#pin')) await page.uncheck('#pin')
    await page.click('#min')
    assert.equal(await page.isVisible('#swap'), false)
    await page.click('#launch')
    await page.fill('#url', 'unsent')
    await page.click('#macTrash')
    await page.click('#clear-address')
    assert.equal(await page.inputValue('#url'), '')
    await page.fill('#url', 'https://gallery.example/')
    await page.click('#strip [data-appearance=xp]')
    assert.equal(await page.inputValue('#url'), 'https://gallery.example/')
    await page.click('#min')
    await page.click('#task')
    await page.click('#swap button')
    await page.click('#handoff-close')
    await page.selectOption('#mode', 'original')
    assert.equal(await page.textContent('#last'), 'maps.example')
    await page.click('#receipt [value="1"]')
    await page.waitForSelector('#elsewhere')
    await page.reload()
    assert.equal(await page.inputValue('#mode'), 'original')
    assert.equal(await page.textContent('#score'), '+1')
    await page.selectOption('#mode', 'platinum')
    await page.click('#elsewhere')
    await page.click('#handoff-close')
    await page.click('#report')
    await page.click('#site-form button')
    await page.waitForSelector('#url')
    assert.deepEqual(
      calls.map((c) => c.path),
      ['/api/swap', '/api/vote', '/api/elsewhere', '/api/tickets', '/api/report']
    )
    assert.equal(calls[0].data.url, 'https://gallery.example/')
    assert.equal(calls[1].data.requestId, calls[0].data.requestId)
    assert.equal(calls.at(-1).data.requestId, 'second')
    assert.deepEqual(errors, [])
  }
)

browserTest('mobile appearances keep the viewer, voting, help and private feedback usable', async (t) => {
  const { page, errors, calls } = await home(t, true)
  for (const theme of ['original', 'xp', 'platinum']) {
    await page.selectOption('#mode', theme)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.click('#help')
    await page.click('#help-dialog .close')
  }
  await page.click('#problem')
  await page.fill('#problem-message', 'A private test')
  await page.click('#problem-form button')
  await page.getByText('Thanks for letting us know. Your report was sent.').waitFor()
  await page.click('#problem-dialog .close')
  await page.fill('#url', 'https://gallery.example/')
  await page.click('#swap button')
  await page.click('#handoff-view')
  await page.click('#viewer [value="-1"]')
  await page.waitForSelector('#viewer-next')
  await page.click('#viewer .close')
  assert.equal(await page.textContent('#score'), '-1')
  assert.equal(calls.find((c) => c.data.action === 'create').data.message, 'A private test')
  assert.deepEqual(errors, [])
})
