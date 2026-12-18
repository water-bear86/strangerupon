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
async function home(t, mobile, { reducedMotion = 'no-preference', reward = false, direct = false } = {}) {
  const binary = process.env.STRANGERLINKS_TEST_CHROMIUM_PATH
  const browser = await chromium.launch(binary
    ? { executablePath: binary, chromiumSandbox: process.env.STRANGERLINKS_TEST_NO_SANDBOX !== '1' }
    : { channel: 'chrome', chromiumSandbox: true })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: mobile ? { width: 375, height: 667 } : { width: 1280, height: 800 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion,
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
        return route.fulfill({ json: { url: 'https://maps.example/',
          ...(reward && { reward: { host: 'gallery.example', number: 42, ...(!data.url && { recovered: true }) } }) } })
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
  if (!direct) await page.addInitScript(() => {
    window.open = () => null
    const original = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.href === 'https://maps.example/' || this.href === 'https://art.example/') throw new Error('blocked')
      return original.apply(this)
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
  assert.equal(await page.isVisible('#handoff-view'), false)
  await page.click('#handoff-close')
  await page.click('#receipt [value="-1"]')
  await page.waitForSelector('#elsewhere')
  assert.equal(await page.textContent('#score'), '-1')
  assert.equal(calls.find((c) => c.data.action === 'create').data.message, 'A private test')
  assert.deepEqual(errors, [])
})

browserTest('First Find celebrates a successful swap and downloads a square PNG', async t => {
  const { page, errors, calls } = await home(t, false, { reward: true })
  await page.fill('#url', 'https://gallery.example/private?token=discard')
  await page.click('#swap button')
  await page.waitForSelector('#handoff-dialog[open] #first-find:not([hidden])')
  assert.match(await page.textContent('#first-find-title'), /gallery\.example/)
  assert.doesNotMatch(await page.textContent('#first-find'), /discard|private/)
  assert.equal(await page.locator('.first-find-confetti').count(), 1)
  assert.equal(await page.textContent('#handoff-host'), 'maps.example')
  assert.equal(calls.filter(c => c.path === '/api/swap').length, 1)
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#first-find-save')])
  assert.equal(download.suggestedFilename(), 'strangerlinks-first-find.png')
  const png = await readFile(await download.path())
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 1080])
  await page.click('#handoff-close')
  await page.waitForSelector('#first-find-home #first-find:not([hidden])')
  await page.click('#first-find-close')
  assert.equal(await page.isVisible('#first-find'), false)
  assert.deepEqual(errors, [])
})

browserTest('mobile First Find keeps the share card without motion and does not replay on recovery', async t => {
  const { page, errors } = await home(t, true, { reducedMotion: 'reduce', reward: true })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: data => data.files[0].type === 'image/png' })
    Object.defineProperty(navigator, 'share', { value: async data => {
      window.sharedCard = { name: data.files[0].name, text: data.text }
    } })
  })
  await page.reload()
  await page.fill('#url', 'https://gallery.example/')
  await page.click('#swap button')
  await page.waitForSelector('#first-find-share:not([hidden])')
  assert.equal(await page.locator('.first-find-confetti').count(), 0)
  const bounds = await page.locator('#first-find-card').boundingBox()
  assert.ok(bounds.width > 100 && bounds.x >= 0 && bounds.x + bounds.width <= 375)
  await page.click('#first-find-share')
  assert.deepEqual(await page.evaluate(() => window.sharedCard), {
    name: 'strangerlinks-first-find.png',
    text: 'FIRST FIND | Website number: 42 | strangerlinks.online'
  })
  await page.reload()
  await page.getByRole('button', { name: 'Recover my swap' }).click()
  await page.waitForSelector('#handoff-dialog[open]')
  await page.waitForSelector('#handoff-dialog[open] #first-find:not([hidden])')
  assert.match(await page.textContent('#first-find-title'), /gallery\.example/)
  assert.equal(await page.locator('.first-find-confetti').count(), 0)
  assert.deepEqual(errors, [])
})

browserTest('a lost swap response recovers the same downloadable card without confetti', async t => {
  const { page, errors } = await home(t, false, { reward: true })
  await page.route('**/api/swap', route => route.request().postDataJSON().url
    ? route.fulfill({ contentType: 'application/json', status: 200,
        // A truncated body models a connection lost after the server committed.
        body: '{"url":' })
    : route.fallback())
  await page.fill('#url', 'https://gallery.example/')
  await page.click('#swap button')
  const recover = page.getByRole('button', { name: 'Recover my swap' })
  await recover.click()
  await page.waitForSelector('#handoff-dialog[open] #first-find-save:enabled')
  assert.match(await page.textContent('#first-find-title'), /gallery\.example/)
  assert.equal(await page.locator('.first-find-confetti').count(), 0)
  assert.deepEqual(errors, [])
})


browserTest('mobile web opens a no-frame pick in the same tab and Back restores vote and card', async t => {
  const { page, errors } = await home(t, true, { reward: true, direct: true, reducedMotion: 'reduce' })
  await page.fill('#url', 'https://gallery.example/')
  await Promise.all([page.waitForURL('https://maps.example/'), page.click('#swap button')])
  await page.goBack()
  await page.waitForSelector('#first-find-home #first-find:not([hidden])')
  assert.match(await page.getAttribute('#first-find-card', 'aria-label'), /Website number: 42/)
  assert.equal(await page.textContent('#last'), 'maps.example')
  assert.equal(await page.isVisible('#handoff-dialog'), false)
  await page.click('#receipt [value="1"]')
  await page.waitForSelector('#elsewhere')
  assert.deepEqual(errors, [])
})

browserTest('desktop opens the pick in a new isolated tab, with no handoff menu', async t => {
  const { page, errors } = await home(t, false, { direct: true })
  if (await page.isVisible('#pin')) await page.uncheck('#pin')
  await page.fill('#url', 'https://gallery.example/')
  const [pick] = await Promise.all([page.waitForEvent('popup'), page.click('#swap button')])
  await pick.waitForURL('https://maps.example/')
  assert.equal(await pick.evaluate(() => window.opener), null)
  assert.equal(await pick.evaluate(() => document.referrer), '')
  assert.equal(await page.isVisible('#handoff-dialog'), false)
  await pick.close()
  await page.click('#receipt [value="1"]')
  await page.waitForSelector('#elsewhere')
  assert.deepEqual(errors, [])
})

browserTest('real desktop floating controls track the receipt across a direct handoff', async t => {
  const { page, errors } = await home(t, false, { direct: true })
  if (!(await page.evaluate(() => !!window.documentPictureInPicture?.requestWindow))) return t.skip('Document PiP unavailable')
  await page.click('#url')
  await page.waitForFunction(() => !!documentPictureInPicture.window?.document.querySelector('.vote'))
  await page.fill('#url', 'https://gallery.example/')
  const [pick] = await Promise.all([page.waitForEvent('popup'), page.click('#swap button')])
  await pick.waitForURL('https://maps.example/')
  await page.waitForFunction(() => documentPictureInPicture.window?.document.querySelector('strong')?.textContent === 'maps.example')
  assert.equal(await page.evaluate(() => documentPictureInPicture.window?.document.querySelector('.vote').disabled), false)
  assert.equal(await page.evaluate(() => Array.from(documentPictureInPicture.window.document.querySelectorAll('button')).some(b => b.textContent === 'Report' && !b.disabled)), true)
  await pick.close()
  assert.deepEqual(errors, [])
})
