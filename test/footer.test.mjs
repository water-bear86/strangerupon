import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { DomUtils, parseDocument } from 'htmlparser2'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const html = await read('public/index.html')
const page = parseDocument(html)
const app = await read('public/app.js')

test('the footer links to X and GitHub', () => {
  const footer = DomUtils.getElementsByTagName('footer', page)[0]
  const links = DomUtils.getElementsByTagName('a', footer)
  assert.deepEqual(links.map(node => node.attribs.href), [
    'https://x.com/strangerupon', 'https://github.com/water-bear86/strangerupon'
  ])
})

test('the donation box exposes only the public README Solana address and a copy button', async () => {
  const section = (await read('README.md')).split(/^## Donate$/m)[1]
  const address = section?.match(/^sol: ([1-9A-HJ-NP-Za-km-z]{32,44})$/m)?.[1]
  assert.ok(address, 'Missing Solana address under Donate')
  const box = DomUtils.getElementById('donate', page)
  assert.ok(box)
  const field = DomUtils.getElementById('sol-address', box)
  assert.equal(field?.name, 'textarea')
  assert.ok(Object.hasOwn(field.attribs, 'readonly'))
  assert.equal(DomUtils.textContent(field), address)
  const copy = DomUtils.getElementById('copy-sol', box)
  assert.equal(copy?.name, 'button')
  assert.match(DomUtils.textContent(copy), /copy/i)
  assert.equal(DomUtils.findOne(el => el.name === 'a' || el.name === 'form', box.children), null)
  assert.doesNotMatch(app, /solana(?:-action)?:|dial\.to\//i)
})

test('the homepage no longer displays or records hits', async () => {
  assert.equal(DomUtils.getElementById('hits', page), null)
  assert.doesNotMatch(html + app, /\/api\/hits\b/)
  await assert.rejects(read('netlify/functions/hits.mjs'), { code: 'ENOENT' })
})
