import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { readJson } from '../receipt-request.mjs'

const script = await readFile(new URL('../public/navigation.js', import.meta.url), 'utf8')
test('Capacitor opens an OS browser, limits its API bridge, and shares the PNG through the OS', async () => {
  for (const [platform, origin] of [['ios', 'capacitor://localhost'], ['android', 'https://localhost']]) {
    const seen = []
    const plugin = name => async args => { seen.push([name, args]); return { status: 200, data: { accepted: true }, uri: 'file:///cache/first-find.png' } }
    const window = { Capacitor: {
      isNativePlatform: () => true, getPlatform: () => platform, isPluginAvailable: () => true,
      Plugins: { Browser: { open: plugin('browser') }, CapacitorHttp: { request: plugin('api') },
        Filesystem: { writeFile: plugin('cache') }, Share: { share: plugin('share') } }
    } }
    const Reader = class { readAsDataURL() { this.result = 'data:image/png;base64,QUJD'; this.onload() } }
    runInNewContext(script, { window, FileReader: Reader, crypto: { randomUUID: () => 'test' } })
    const nav = window.strangerNavigation
    assert.equal(nav.reserve(), null)
    assert.equal(await nav.open(new URL('https://example.com/'), null, false), true)
    assert.equal(seen[0][0], 'browser')
    assert.equal(seen[0][1].url, 'https://example.com/')
    assert.equal((await (await nav.post('vote', { vote: 1 }, 50)).json()).accepted, true)
    assert.equal(seen[1][1].url, 'https://strangerlinks.online/api/vote')
    assert.equal(seen[1][1].headers.Origin, origin)
    assert.equal(seen[1][1].disableRedirects, true)
    await assert.rejects(nav.post('../owner', {}, 50), /Unknown request/)
    await nav.shareFile({}, 'FIRST FIND | Website number: 42 | strangerlinks.online')
    assert.equal(seen[2][1].directory, 'CACHE')
    assert.equal(seen[3][1].files[0], 'file:///cache/first-find.png')
  }
})
test('native public API origins are exact, canonical-only, and cannot replace the POST/JSON checks', async () => {
  const ask = (origin, url='https://strangerlinks.online/api/tickets', method='POST', type='application/json') =>
    readJson(new Request(url, { method, headers: { origin, 'content-type': type }, ...(method === 'POST' ? { body: '{}' } : {}) }))
  assert.deepEqual(await ask('capacitor://localhost'), {})
  assert.deepEqual(await ask('https://localhost'), {})
  assert.equal((await ask('capacitor://other')).status, 403)
  assert.equal((await ask('capacitor://localhost','https://example.test/api/tickets')).status, 403)
  assert.equal((await ask('https://localhost', undefined, 'GET')).status, 403)
  assert.equal((await ask('https://localhost', undefined, 'POST', 'text/plain')).status, 403)
})
