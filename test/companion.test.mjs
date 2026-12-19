import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { DomUtils, parseDocument } from 'htmlparser2'

const asset = name => readFile(new URL('../public/' + name, import.meta.url))
const client = String(await asset('companion.js'))
const html = parseDocument(String(await asset('index.html')))
const origin = 'https://strangerlinks.online'

function harness({ desktop = true, installed = false, open, userAgent = 'Android', userActivation, pip, store, explore, vote, accept, stay, sandbox = true } = {}) {
  const controls = {}
  const events = {}
  const document = {
    createElement() {
      return sandbox ? { sandbox: '', setAttribute(name, value) { this[name] = value } } : {}
    },
    querySelector(id) {
      return controls[id] ??= {
        hidden: true, cloneNode: () => ({}), showModal() { this.open = true },
        querySelector: key => document.querySelector(key),
        querySelectorAll: () => [document.querySelector('up'), document.querySelector('down')],
        setAttribute(key, value) { this[key] = value },
        removeAttribute(key) { delete this[key] },
        replaceChildren(frame) { this.frame = frame },
        close() { this.open = false; this.onClose?.() },
        addEventListener(name, handle) { this[name === 'close' ? 'onClose' : name] = handle }
      }
    }
  }
  const field = document.querySelector('#url')
  field.form = { hidden: false }
  document.activeElement = field
  const messages = []
  const window = { open, documentPictureInPicture: pip, focus() {}, addEventListener(name, handle) { events[name] = handle } }
  runInNewContext(client, {
    window, document, URL, crypto, location: { origin }, navigator: { userAgent, userActivation }, localStorage: store,
    matchMedia: query => ({ matches: query.includes('standalone') ? installed : desktop })
  })
  const service = window.createCompanion({ explore, vote, accept, stay, notify: text => messages.push(text) })
  return { controls, service, events, messages, document, window }
}

test('pinning is opt-out, waits for field selection and remembers an unchecked box', () => {
  const input = DomUtils.getElementById('pin', html)
  assert.equal(input.attribs.type, 'checkbox')
  assert.ok(Object.hasOwn(input.attribs, 'checked'))
  assert.equal(DomUtils.textContent(input.parent).trim(), 'Pin Vote Controls?')
  let prompts = 0
  const pip = { requestWindow() { prompts++ } }
  const values = new Map()
  const store = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }
  const first = harness({ pip, store })
  const checkbox = first.controls['#pin']
  assert.equal(first.controls['#pin-option'].hidden, false)
  assert.equal(checkbox.checked, true)
  assert.equal(prompts, 0)
  checkbox.checked = false
  checkbox.change()
  const second = harness({ pip, store })
  assert.equal(second.controls['#pin'].checked, false)
  second.controls['#url'].focus()
  second.controls['#url'].click()
  assert.equal(prompts, 0)
  assert.equal(harness({ pip, desktop: false }).controls['#pin-option'], undefined)
})

test('a pending pin cannot duplicate or steal focus after an opt-out', async () => {
  const request = Promise.withResolvers()
  let prompts = 0
  let closed = false
  const { controls, document, window } = harness({ pip: { requestWindow() { prompts++; return request.promise } } })
  const events = []
  window.twq = (...args) => events.push(args)
  const field = controls['#url']
  field.focus()
  field.click()
  assert.equal(prompts, 1)
  controls['#pin'].checked = false
  controls['#pin'].change()
  document.activeElement = {}
  field.focus = () => assert.fail('focus moved away from the field')
  request.resolve({ close() { closed = true } })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(closed)
  assert.deepEqual(events, [])
})

test('a browser denial keeps the field usable without opening another tab', async () => {
  const { controls, messages, window } = harness({
    pip: { requestWindow: async () => { throw new Error('denied') } }, open: assert.fail
  })
  const events = []
  window.twq = (...args) => events.push(args)
  const field = controls['#url']
  let focused = false
  field.focus()
  field.focus = options => { focused = options.preventScroll }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(focused, true)
  assert.equal(controls['#pin'].checked, false)
  assert.match(messages[0], /Return to this tab/)
  assert.deepEqual(events, [])
})

test('a desktop without pinning never opens or navigates a tab on its own', () => {
  const { service } = harness({ open: assert.fail })
  service.sync({ receipt: { id: 'x', host: 'art.example' }, openLink: 'https://art.example/' })
  assert.equal(service.canView, false)
  assert.doesNotMatch(client, /window\.open\(|location\.(assign|replace)\(/)
})

function floatingWindow(controls) {
  const tab = {
    document: { head: { append() {} }, body: {}, documentElement: {} },
    closed: false, close() { this.closed = true }
  }
  const element = name => ({
    name, setAttribute() {}, append(...children) { this.children = children },
    addEventListener(event, fn) { this[event] = fn }
  })
  const go = element()
  const elements = []
  tab.document.createElement = element
  tab.document.body.append = (...children) => elements.push(...children)
  tab.addEventListener = () => {}
  controls['#elsewhere'] = { cloneNode: () => go }
  controls['.choices'] = { cloneNode: () => ({
    querySelector: () => ({ remove() {} }), querySelectorAll: () => [], append() {}
  }) }
  return { tab, go, elements }
}

test('returning to a voted page only restores on a click and never resubmits the saved vote', async () => {
  const actions = []
  let saved = { id: 'prior', host: 'prior.example', time: Date.now() - 18 * 3600000, vote: 1, score: 3 }
  const elements = new Map()
  function querySelector(selector) {
    if (selector === 'a') return null
    if (!elements.has(selector)) elements.set(selector, {
      value: '', querySelector, querySelectorAll: () => [], setAttribute() {},
      classList: { toggle() {}, contains() { return false } },
      style: {}, replaceChildren() {}, removeAttribute(name) { delete this[name] },
      showModal() { this.open = true; actions.push('warning') },
      close() { this.open = false; this.onClose?.() },
      addEventListener(event, fn) { this[event === 'close' ? 'onClose' : event] = fn }
    })
    return elements.get(selector)
  }
  const up = querySelector('up')
  up.value = '1'
  querySelector('#receipt').querySelectorAll = () => [up]
  const window = {
    location: { search: '', assign(url) { actions.push(url) } },
    addEventListener(event, fn) { this[event] = fn },
    strangerNavigation: {
      reserve() { return null },
      open() { return false },
      async post(route) {
        actions.push('/api/' + route)
        return Response.json({ id: 'next', url: 'https://art.example/', time: Date.now() })
      }
    },
    createCompanion: () => ({
      sync() {}, pinControls() { actions.push('pin') }
    })
  }
  runInNewContext(String(await asset('app.js')), {
    window, document: { querySelector, createElement: querySelector, querySelectorAll: () => [] },
    localStorage: {
      getItem: key => key === 'su-last' ? JSON.stringify(saved) : 'visitor',
      setItem(key, data) { if (key === 'su-last') saved = JSON.parse(data) }
    },
    sessionStorage: { getItem() { return this.id }, setItem(key, id) { this.id = id } }, setTimeout() {}, clearTimeout() {},
    URL, URLSearchParams, AbortSignal, fetch: async route => {
      actions.push(route)
      return Response.json({ id: 'next', url: 'https://art.example/', time: Date.now() })
    }
  })
  window.pageshow()
  assert.deepEqual(actions, [])
  await up.click()
  assert.deepEqual(actions, ['pin'])
  await querySelector('#elsewhere').click()
  assert.deepEqual(actions, ['pin', '/api/elsewhere', 'warning'])
  assert.equal(saved.id, 'next')
  const link = querySelector('#handoff-open')
  assert.equal(link.href, 'https://art.example/')
  assert.equal(querySelector('#handoff-view').hidden, true)
  saved.time = 0
  let prevented = false
  link.click({ currentTarget: link, preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(querySelector('#handoff-dialog').open, false)
  assert.equal(querySelector('#receipt').hidden, true)
  assert.equal(actions.length, 3)
})

test('pinned controls wait for an explicit isolated link or dismissal, including on the next pick', async () => {
  const actions = []
  const { service, controls, document } = harness({
    pip: { requestWindow: async () => tab }, open: assert.fail,
    accept: e => actions.push(e.currentTarget.href), stay: () => actions.push('stay')
  })
  const { tab, elements } = floatingWindow(controls)
  document.activeElement = null
  service.pinControls()
  await new Promise(resolve => setImmediate(resolve))
  const [host, votes, status, go, offer] = elements
  const [open, decline] = offer.children
  assert.equal(offer.hidden, true)
  assert.equal(open.href, undefined)
  const receipt = { id: 'x', host: 'art.example' }
  const openLink = 'https://art.example/gallery'
  service.sync({ receipt, openLink })
  assert.equal(offer.hidden, false)
  assert.equal(votes.hidden, true)
  assert.equal(go.hidden, true)
  assert.equal(host.textContent, receipt.host)
  assert.match(status.textContent, /Untrusted website/)
  assert.equal(open.name, 'a')
  assert.equal(open.target, '_blank')
  assert.equal(open.rel, 'noopener noreferrer')
  assert.equal(open.referrerPolicy, 'no-referrer')
  assert.deepEqual(actions, [])
  decline.click()
  service.sync({ receipt })
  assert.equal(offer.hidden, true)
  assert.equal(votes.hidden, false)
  assert.deepEqual(actions, ['stay'])
  service.sync({ receipt: { id: 'y', host: 'next.example' }, openLink: 'https://next.example/' })
  open.click({ currentTarget: open })
  assert.deepEqual(actions, ['stay', 'https://next.example/'])
})

test('X counts the first rendered popup once, with no swap, link or visitor data', async () => {
  const events = []
  const request = Promise.withResolvers()
  let opens = 0
  const { controls, service, document, window } = harness({
    pip: { requestWindow: () => ++opens === 1 ? request.promise : floatingWindow(controls).tab }
  })
  window.twq = (...args) => events.push(args)
  const popup = floatingWindow(controls)
  controls['#url'].focus()
  controls['#url'].click()
  assert.equal(opens, 1)
  assert.equal(events.length, 0)
  document.activeElement = null
  request.resolve(popup.tab)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(events.length, 1)
  const [[action, id, data]] = events
  assert.equal(action, 'event')
  assert.equal(id, 'tw-rnqrs-rnx8g')
  assert.deepEqual(Object.keys(data), ['conversion_id'])
  assert.match(data.conversion_id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  service.sync({ receipt: { id: 'private', host: 'gallery.example', vote: 1 } })
  service.pinControls()
  popup.tab.close()
  service.pinControls()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(opens, 2)
  assert.equal(events.length, 1)
})

test('a failing X pixel cannot close a working popup or turn off pinning', async () => {
  const { controls, service, document, window, messages } = harness({
    pip: { requestWindow: async () => popup.tab }
  })
  const popup = floatingWindow(controls)
  document.activeElement = null
  let calls = 0
  window.twq = () => { calls++; throw new Error('blocked') }
  service.pinControls()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.equal(popup.tab.closed, false)
  assert.equal(controls['#pin'].checked, true)
  assert.deepEqual(messages, [])
})

test('opt-out closes an existing pin across tabs and prevents restoration', async () => {
  let pins = 0
  const { controls, service, events, document } = harness({
    pip: { requestWindow: async () => { pins++; return popup.tab } }, open: assert.fail
  })
  document.activeElement = null
  const popup = floatingWindow(controls)
  service.pinControls()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(popup.tab.closed, false)
  events.storage({ key: 'su-pin-votes', newValue: 'off' })
  assert.equal(popup.tab.closed, true)
  service.pinControls()
  assert.equal(pins, 1)
})

test('a vote can reopen closed controls but only on a supported desktop with an active gesture', async () => {
  let pins = 0
  const pip = { requestWindow: async () => { pins++; return floatingWindow(controls).tab } }
  const userActivation = { isActive: false }
  const { controls, service, document } = harness({ pip, userActivation })
  document.activeElement = null
  service.pinControls()
  userActivation.isActive = true
  service.sync({ busy: true })
  service.pinControls()
  const phone = harness({ desktop: false, pip }).service
  phone.pinControls()
  harness().service.pinControls()
  assert.equal(pins, 0)
  service.sync({ busy: false })
  service.pinControls()
  service.pinControls()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pins, 1)
  controls['#pin'].checked = false
  controls['#pin'].change()
  controls['#pin'].checked = true
  service.pinControls()
  assert.equal(pins, 2)
})

test('the floating next button follows the saved vote and passes only the current receipt ID', async () => {
  const ids = []
  const { controls, service } = harness({
    pip: { requestWindow: async () => tab },
    explore: id => ids.push(id)
  })
  const { tab, go, elements } = floatingWindow(controls)
  controls['#url'].click()
  controls['#url'].focus = () => {}
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(elements.includes(go))
  const first = { id: 'first', host: 'first.example' }
  const second = { id: 'second', host: 'second.example' }
  service.sync({ receipt: first, canExplore: true, busy: false })
  assert.equal(go.hidden, true)
  go.click()
  service.sync({ receipt: { ...first, vote: 1 }, canExplore: true, busy: false })
  assert.equal(go.hidden, false)
  go.click()
  service.sync({ receipt: { ...first, vote: 1 }, canExplore: true, busy: true })
  assert.equal(go.disabled, true)
  go.click()
  service.sync({ receipt: second, canExplore: false, busy: false })
  assert.equal(go.hidden, true)
  service.sync({ receipt: { ...second, vote: -1 }, canExplore: true, busy: false })
  assert.equal(go.disabled, false)
  go.click()
  service.sync({ receipt: { ...second, vote: -1 }, canExplore: false, notice: 'No picks left.' })
  assert.equal(go.hidden, true)
  go.click()
  assert.deepEqual(ids, ['first', 'second'])
})

test('mobile offers installation but does not create an iframe viewer', async () => {
  const iphone = harness({ desktop: false, userAgent: 'iPhone' })
  assert.equal(iphone.service.canView, false)
  assert.equal(iphone.controls['#install'].hidden, false)
  await iphone.controls['#install'].click()
  assert.equal(iphone.controls['#install-dialog'].open, true)
  assert.match(iphone.controls['#install-steps'].textContent, /Safari/)
  const android = harness({ desktop: false })
  let prompted = 0
  android.events.beforeinstallprompt({ preventDefault() {}, prompt() { prompted++ } })
  await android.controls['#install'].click()
  assert.equal(prompted, 1)
  assert.equal(android.controls['#install-dialog'].open, undefined)
  const installed = harness({ desktop: false, installed: true })
  assert.equal(installed.service.canView, false)
  assert.equal(harness({ desktop: false, installed: true, sandbox: false }).service.canView, false)
  assert.equal(installed.controls['#viewer-content'], undefined)
  assert.equal(installed.controls['#install'], undefined)
})

test('installed mobile flow uses browser return without a viewer or pin controls', () => {
  const { service, controls } = harness({ desktop: false, installed: true })
  service.sync({ receipt: { id: 'first', host: 'art.org' } })
  assert.equal(service.showPick, undefined)
  assert.equal(controls['#pin-option'], undefined)
  assert.equal(controls['#viewer-enabled'], undefined)
  assert.match(controls['#return-tip'].textContent, /go back/i)
})

test('install manifest uses the homepage and correctly sized PNGs', async () => {
  const manifest = JSON.parse(await asset('manifest.webmanifest'))
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.scope, '/')
  for (const icon of manifest.icons) {
    const file = await asset(icon.src.slice(1))
    assert.equal(file.toString('ascii', 1, 4), 'PNG')
    assert.equal(icon.sizes, file.readUInt32BE(16) + 'x' + file.readUInt32BE(20))
  }
})

test('offline retry page handles only anonymous homepage navigation', async () => {
  let handle
  const self = { location: { origin }, addEventListener(name, fn) { handle = fn } }
  runInNewContext(String(await asset('sw.js')), {
    self, Response, fetch: async () => { throw new Error('offline') }
  })
  function visit(url, method = 'GET', mode = 'navigate') {
    let reply
    handle({ request: { url, method, mode }, respondWith(promise) { reply = promise } })
    return reply
  }
  const response = await visit(origin + '/')
  assert.match(await response.text(), /Reconnect/)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  for (const path of ['/api/vote', '/?twclid=private', '/queue/', '/how-to/swap.mp4']) {
    assert.equal(visit(origin + path), undefined)
  }
  assert.equal(visit(origin + '/', 'POST'), undefined)
  assert.equal(visit('https://example.org/'), undefined)
  assert.equal(visit(origin + '/', 'GET', 'cors'), undefined)
})

test('the guide has a local MP4 and text alternative for each topic and loads nothing up front', async () => {
  const list = DomUtils.getElementById('how-to', html)
  const clips = DomUtils.getElementsByTagName('button', list)
  const video = DomUtils.getElementsByTagName('video', html)[0]
  assert.equal(video.attribs.preload, 'none')
  assert.equal(video.attribs.src, undefined)
  assert.deepEqual(clips.map(c => c.attribs['data-clip']),
    ['swap', 'vote', 'pin', 'explore', 'iphone', 'android', 'recover', 'report', 'feedback'])
  for (const clip of clips) {
    assert.ok(clip.attribs['data-steps'])
    const file = await asset('how-to/' + clip.attribs['data-clip'] + '.mp4')
    assert.equal(file.toString('ascii', 4, 8), 'ftyp')
    assert.ok(file.indexOf('moov') < file.indexOf('mdat'))
  }
})
