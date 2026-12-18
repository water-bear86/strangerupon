import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { DomUtils, parseDocument } from 'htmlparser2'

const page = parseDocument(await readFile(new URL('../public/index.html', import.meta.url), 'utf8'))
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8')
const navigation = await readFile(new URL('../public/navigation.js', import.meta.url), 'utf8')
const byId = (id, root = page) => DomUtils.getElementById(id, root)

test('a private feedback form is available before a swap, separate from reporting a site', () => {
  const trigger = byId('problem', DomUtils.getElementsByTagName('header', page)[0])
  assert.equal(DomUtils.textContent(trigger).trim(), 'I think I found a problem')
  assert.equal(trigger.attribs.type, 'button')
  const dialog = byId(trigger.attribs['aria-controls'])
  assert.equal(dialog.name, 'dialog')
  assert.ok(byId(dialog.attribs['aria-labelledby'], dialog))
  assert.notEqual(dialog, byId(byId('help').attribs['aria-controls']))
  assert.ok(byId('report', byId('receipt')))
  const form = byId('problem-form', dialog)
  assert.equal(form.attribs.method, 'post')
  assert.equal(form.attribs.action, '/api/tickets')
  assert.equal(form.attribs['data-netlify'], undefined)
  const alert = DomUtils.getElementsByTagName('form', page).find(el => el.attribs.name === 'problem')
  assert.equal(alert.attribs['data-netlify'], 'true')
  assert.equal(alert.attribs['netlify-honeypot'], 'bot-field')
  assert.ok(Object.hasOwn(alert.attribs, 'hidden'))
  for (const report of [form, byId('site-form')]) {
    const checkbox = DomUtils.getElementsByTagName('input', report).find(el => el.attribs.name === 'followUp')
    assert.equal(checkbox.attribs.type, 'checkbox')
    assert.ok(Object.hasOwn(checkbox.parent.attribs, 'hidden'))
    assert.ok(Object.hasOwn(checkbox.attribs, 'disabled'))
    assert.equal(checkbox.attribs.checked, undefined)
    assert.equal(checkbox.attribs.required, undefined)
  }
  assert.equal(DomUtils.getElementsByTagName('textarea', byId('site-form')).length, 0)
  const message = byId('problem-message', form)
  assert.equal(message.attribs.name, 'message')
  assert.ok(Object.hasOwn(message.attribs, 'required'))
  assert.equal(message.attribs.maxlength, '1500')
  assert.equal(byId('problem-status', dialog).attribs.role, 'status')
})

// Exercise the actual submit handler with no browser, storage or network.
function feedback(fetch) {
  const elements = new Map()
  function querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      querySelector, querySelectorAll: () => [], focus() {},
      addEventListener(event, handler) { this[event] = handler }
    })
    return elements.get(selector)
  }
  const form = querySelector('#problem-form')
  const field = querySelector('#problem-message')
  field.maxLength = Number(byId('problem-message').attribs.maxlength)
  form.elements = { 'bot-field': { value: '' }, category: { value: 'problem' }, followUp: { checked: false } }
  form.reset = () => { field.value = '' }
  let id = 0
  querySelector('#ticket-dialog').showModal = () => { querySelector('#ticket-dialog').open = true }
  querySelector('#problem-dialog').close = () => {}
  runInNewContext(navigation + '\n;' + app, {
    document: { querySelector, querySelectorAll: () => [] },
    window: { location: { search: '?twclid=private-ad-id' }, addEventListener() {} },
    crypto: { randomUUID: () => id++ ? 'fresh-report-id' : 'private-visitor-id' },
    matchMedia: () => ({ matches: false }), fetch, AbortSignal, URLSearchParams
  })
  const submit = () => form.submit({ preventDefault() {} })
  return { submit, field, form, querySelector, status: querySelector('#problem-status'), button: form.querySelector('button') }
}

test('feedback uses a fresh ID independent of the visitor, with no duplicate submits', async () => {
  const reply = Promise.withResolvers()
  const calls = []
  const { submit, field, status, button } = feedback((...args) => {
    calls.push(args)
    return reply.promise
  })
  field.value = '  The link & vote = missing  '
  const pending = submit()
  assert.equal(button.disabled, true)
  await submit()
  assert.equal(calls.length, 1)
  const [[url, request]] = calls
  assert.equal(url, '/api/tickets')
  assert.equal(request.method, 'POST')
  assert.equal(request.credentials, 'omit')
  assert.equal(request.referrerPolicy, 'no-referrer')
  assert.equal(request.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(request.body), {
    action: 'create', requestId: 'fresh-report-id', category: 'problem', followUp: false,
    'bot-field': '', message: 'The link & vote = missing'
  })
  reply.resolve(Response.json({ reported: true }))
  await pending
  assert.match(status.textContent, /sent/)
  assert.equal(field.value, '')
  assert.equal(button.disabled, false)
})

test('an opted-in retry reuses the same request and closing the dialog clears the number', async () => {
  const calls = []
  const number = 'a'.repeat(32)
  const { submit, field, form, querySelector } = feedback(async (_, request) => {
    calls.push(JSON.parse(request.body))
    if (calls.length === 1) throw new Error('offline')
    return Response.json({ reported: true, number })
  })
  field.value = 'I have an idea.'
  form.elements.followUp.checked = true
  form.elements.category.value = 'suggestion'
  await submit()
  await submit()
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[0].followUp, true)
  assert.equal(querySelector('#ticket-dialog').open, true)
  assert.equal(querySelector('#ticket-number').textContent, number)
  querySelector('#ticket-dialog').close()
  assert.equal(querySelector('#ticket-number').textContent, '')
})

test('feedback rejects blank and long messages and keeps drafts after errors', async () => {
  let calls = 0
  const { submit, field, status, button } = feedback(async () => {
    if (++calls === 1) return new Response(null, { status: 503 })
    throw new Error('offline')
  })
  for (const value of ['    ', 'a'.repeat(1501)]) {
    field.value = value
    await submit()
    assert.equal(calls, 0)
  }
  field.value = 'The swap button on my phone stopped working.'
  for (const attempt of [1, 2]) {
    await submit()
    assert.equal(calls, attempt)
    assert.equal(field.value, 'The swap button on my phone stopped working.')
    assert.match(status.textContent, /try again/i)
    assert.equal(button.disabled, false)
    assert.equal(field.readOnly, false)
  }
})
