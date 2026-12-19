import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { DomUtils, parseDocument } from 'htmlparser2'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const html = await read('public/index.html')
const page = parseDocument(html)
const app = await read('public/app.js')

const footer = DomUtils.getElementsByTagName('footer', page)[0]

test('the footer links only to X, GitHub and Discord', () => {
  const links = DomUtils.getElementsByTagName('a', footer)
  assert.deepEqual(links.map(node => node.attribs.href), [
    'https://x.com/stranger_links', 'https://github.com/water-bear86/strangerupon',
    'https://discord.gg/5GF5yjuXBs'
  ])
  assert.equal(DomUtils.textContent(links[0]).trim(), '@stranger_links')
  assert.equal(links[0].attribs['aria-label'], '@stranger_links on X')
  const account = DomUtils.getElementsByTagName('meta', page).find(node => node.attribs.name === 'twitter:site')
  assert.equal(account?.attribs.content, '@stranger_links')
  const discord = links.at(-1)
  assert.equal(DomUtils.textContent(discord).trim(), 'Discord')
  assert.equal(discord.attribs.target, '_blank')
  assert.equal(discord.attribs.rel, 'noopener noreferrer')
})

test('the support notice has no payment link, copy controls or token address', () => {
  const box = DomUtils.getElementById('support', footer)
  assert.ok(box)
  const [label, bar] = DomUtils.getChildren(box).filter(node => node.type === 'tag')
  assert.equal(DomUtils.textContent(label), 'Support the project')
  const [placeholder, stamp] = DomUtils.getChildren(bar).filter(node => node.type === 'tag')
  assert.equal(placeholder.attribs['aria-hidden'], 'true')
  assert.equal(DomUtils.textContent(stamp), 'COMING SOON')
  for (const tag of ['a', 'button', 'textarea', 'input']) {
    assert.equal(DomUtils.getElementsByTagName(tag, box).length, 0)
  }
  assert.doesNotMatch(html + app, /pump\.fun|token-address|copy-token|HxxVp5ym79MY2H9m/i)
  assert.doesNotMatch(html, /Donate SOL|id="(?:donate|sol-address|copy-sol)"/i)
  assert.equal(DomUtils.getElementById('url', page)?.attribs.placeholder, 'Paste a URL')
  assert.doesNotMatch(app, /solana(?:-action)?:|dial\.to\//i)
})

test('the homepage no longer displays or records hits', async () => {
  assert.equal(DomUtils.getElementById('hits', page), null)
  assert.doesNotMatch(html + app, /\/api\/hits\b/)
  await assert.rejects(read('netlify/functions/hits.mjs'), { code: 'ENOENT' })
})
