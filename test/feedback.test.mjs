import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { DomUtils, parseDocument } from 'htmlparser2'

const page = parseDocument(await readFile(new URL('../public/index.html', import.meta.url), 'utf8'))
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8')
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
  assert.equal(form.attribs.name, 'problem')
  assert.equal(form.attribs.method, 'post')
  assert.equal(form.attribs['data-netlify'], 'true')
  assert.equal(form.attribs['netlify-honeypot'], 'bot-field')
  const fields = DomUtils.getElementsByTagName('input', form)
  assert.deepEqual(fields.map(field => field.attribs.name), ['form-name', 'bot-field'])
  assert.equal(fields[0].attribs.value, form.attribs.name)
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
  form.name = byId('problem-form').attribs.name
  form.elements = { 'bot-field': { value: '' } }
  form.reset = () => { field.value = '' }
  runInNewContext(app, {
    document: { querySelector, querySelectorAll: () => [] },
    window: { location: { search: '?twclid=private-ad-id' }, addEventListener() {} },
    crypto: { randomUUID: () => 'private-visitor-id' },
    fetch, AbortSignal, URLSearchParams
  })
  const submit = () => form.submit({ preventDefault() {} })
  return { submit, field, status: querySelector('#problem-status'), button: form.querySelector('button') }
}

test('feedback sends only the message and Netlify fields, with no duplicate submits', async () => {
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
  assert.equal(url, '/')
  assert.equal(request.method, 'POST')
  assert.equal(request.credentials, 'omit')
  assert.equal(request.referrerPolicy, 'no-referrer')
  assert.equal(request.headers['Content-Type'], 'application/x-www-form-urlencoded')
  assert.deepEqual(Object.fromEntries(request.body), {
    'form-name': 'problem', 'bot-field': '', message: 'The link & vote = missing'
  })
  reply.resolve(new Response())
  await pending
  assert.match(status.textContent, /sent/)
  assert.equal(field.value, '')
  assert.equal(button.disabled, false)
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
