import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { DomUtils, parseDocument } from 'htmlparser2'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const html = await read('public/index.html')
const app = await read('public/app.js')
const page = parseDocument(html)

test('the handoff identifies an untrusted destination before any navigation', () => {
  const dialog = DomUtils.getElementById('handoff-dialog', page)
  assert.equal(dialog?.name, 'dialog')
  assert.match(DomUtils.textContent(dialog), /submitted by a stranger/i)
  assert.match(DomUtils.textContent(dialog), /untrusted website/i)
  assert.match(DomUtils.textContent(dialog), /can change after it is checked/i)

  const link = DomUtils.getElementById('handoff-open', dialog)
  assert.equal(link?.name, 'a')
  assert.equal(link.attribs.href, undefined)
  assert.equal(link.attribs.target, '_blank')
  assert.equal(link.attribs.rel, 'noopener noreferrer')
  assert.equal(link.attribs.referrerpolicy, 'no-referrer')
})

test('the fallback only appears when direct navigation is unavailable', () => {
  const start = app.indexOf('function openSite')
  const end = app.indexOf("form.addEventListener('submit'", start)
  const openSite = app.slice(start, end)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  assert.match(openSite, /await navigation\.open/ )
  assert.match(openSite, /handoffOpen\.href = destination\.href/)
  assert.match(openSite, /handoff\.showModal\(\)/)
  assert.match(openSite, /handoffOpen\.addEventListener\('click'/)
  assert.doesNotMatch(app, /window\.(?:location\.(?:assign|replace)|open)\s*\(/)
  assert.equal(app.match(/openSite\(/g)?.length, 3)
})

test('a dismissed warning leaves the handoff recoverable', () => {
  assert.match(app, /storage\('su-pending', id\)/)
  assert.match(app, /sendSwap\(\{ requestId: id, url: null \}, navigation\.reserve\(\)\)/)
  assert.match(app, /handoffClose\.addEventListener\('click', \(\) => handoff\.close\(\)\)/)
  assert.match(app, /handoffOpen\.addEventListener\('click',[\s\S]*clearPending\(handoffId\)/)
})
