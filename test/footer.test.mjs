import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { DomUtils, parseDocument } from 'htmlparser2'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const html = await read('public/index.html')
const page = parseDocument(html)
const app = await read('public/app.js')

test('the footer contains only the X and GitHub links', () => {
  const footer = DomUtils.getElementsByTagName('footer', page)[0]
  const items = DomUtils.getChildren(footer).filter(node => node.type === 'tag')
  assert.deepEqual(items.map(node => node.attribs.href), [
    'https://x.com/strangerupon', 'https://github.com/water-bear86/strangerupon'
  ])
  assert.doesNotMatch(html + app, /Donate SOL|copy-sol|sol-address/i)
})

test('the homepage no longer displays or records hits', async () => {
  assert.equal(DomUtils.getElementById('hits', page), null)
  assert.doesNotMatch(html + app, /\/api\/hits\b/)
  await assert.rejects(read('netlify/functions/hits.mjs'), { code: 'ENOENT' })
})
