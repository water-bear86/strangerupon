import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { DomUtils, parseDocument } from 'htmlparser2'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const html = await read('public/index.html')
const page = parseDocument(html)
const app = await read('public/app.js')

const footer = DomUtils.getElementsByTagName('footer', page)[0]
const mint = 'HxxVp5ym79MY2H9mnHtD47seybXoUw6VfvBimp4LpDR6'
const listing = `https://pump.fun/coin/${mint}`

test('the footer links to X, the StrangerUpon listing, GitHub and Discord', () => {
  const links = DomUtils.getElementsByTagName('a', footer)
  assert.deepEqual(links.map(node => node.attribs.href), [
    'https://x.com/strangerupon', listing, 'https://github.com/water-bear86/strangerupon',
    'https://discord.gg/5GF5yjuXBs'
  ])
  const discord = links.at(-1)
  assert.equal(DomUtils.textContent(discord).trim(), 'Discord')
  assert.equal(discord.attribs.target, '_blank')
  assert.equal(discord.attribs.rel, 'noopener noreferrer')
})

test('the support box links to pump.fun and exposes the same mint for copying', () => {
  const box = DomUtils.getElementById('support', footer)
  assert.ok(box)
  const link = DomUtils.getElementsByTagName('a', box)[0]
  assert.equal(link?.attribs.href, listing)
  assert.equal(DomUtils.textContent(link).trim(), 'Support the project at pump.fun')
  assert.equal(link.attribs.target, '_blank')
  assert.equal(link.attribs.rel, 'noopener noreferrer')
  const field = DomUtils.getElementById('token-address', box)
  assert.equal(field?.name, 'textarea')
  assert.ok(Object.hasOwn(field.attribs, 'readonly'))
  assert.equal(DomUtils.textContent(field), mint)
  const copy = DomUtils.getElementById('copy-token', box)
  assert.equal(copy?.name, 'button')
  assert.match(DomUtils.textContent(copy), /copy/i)
  assert.doesNotMatch(html, /Donate SOL|id="(?:donate|sol-address|copy-sol)"/i)
  assert.equal(DomUtils.getElementById('url', page)?.attribs.placeholder, 'Paste a URL')
  assert.doesNotMatch(app, /solana(?:-action)?:|dial\.to\//i)
})

test('the homepage no longer displays or records hits', async () => {
  assert.equal(DomUtils.getElementById('hits', page), null)
  assert.doesNotMatch(html + app, /\/api\/hits\b/)
  await assert.rejects(read('netlify/functions/hits.mjs'), { code: 'ENOENT' })
})
