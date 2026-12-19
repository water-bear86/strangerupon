import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import test, { after, afterEach, before, beforeEach } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { handleSwap } from '../netlify/functions/swap.mjs'

const db = new PGlite()
const sql = async (...args) => (await db.sql(...args)).rows
const origin = 'https://strangerlinks.online'
const eventId = 'tw-rltx9-Test01'
const env = process.env
const submission = () => ({
  visitor: randomUUID(), requestId: randomUUID(), twclid: 'Ad_1-abc',
  url: 'https://museum.org/' + randomUUID()
})
let seed, post

before(async () => {
  const migrations = new URL('../netlify/database/migrations/', import.meta.url)
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(name, migrations), 'utf8'))
  }
  seed = (await sql`SELECT url FROM waiting`)[0].url
})
beforeEach(async t => {
  process.env = { ...env, X_PIXEL_TOKEN: 'test-token', X_SWAP_EVENT_ID: eventId, OPENROUTER_API_KEY: '' }
  post = t.mock.method(globalThis, 'fetch', async () => new Response('{}'))
  await db.exec('BEGIN')
})
afterEach(() => {
  process.env = env
  return db.exec('ROLLBACK')
})
after(() => db.close())

async function swap(data, path = '/api/swap', review = async url => url) {
  const req = new Request(origin + path, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(data)
  })
  const pending = []
  const res = await handleSwap(req, { waitUntil: task => pending.push(task) }, () => ({ sql }), review)
  await Promise.all(pending)
  return { status: res.status, body: await res.json(), scheduled: pending.length }
}

test('a new swap sends only click attribution and event metadata to X', async () => {
  const data = submission()
  const start = Date.now()
  assert.deepEqual(await swap(data), { status: 200, body: { url: seed, reward: { host: 'museum.org', number: 1 } }, scheduled: 1 })
  assert.equal(post.mock.callCount(), 1)
  const [url, options] = post.mock.calls[0].arguments
  assert.equal(url, 'https://ads-api.x.com/12/measurement/conversions/rltx9')
  assert.equal(options.method, 'POST')
  assert.equal(options.redirect, 'error')
  assert.equal(new Headers(options.headers).get('X-Pixel-Token'), 'test-token')
  const payload = JSON.parse(options.body)
  const { conversion_id, conversion_time } = payload.conversions[0]
  assert.match(conversion_id, /^[a-f0-9]{64}$/)
  assert.ok(Date.parse(conversion_time) >= start && Date.parse(conversion_time) <= Date.now())
  assert.deepEqual(payload, { conversions: [{
    conversion_id, conversion_time, event_id: eventId,
    event_source_url: origin + '/', identifiers: [{ twclid: data.twclid }]
  }] })
})

test('replays, lost response recovery, pending votes and reports never count again', async () => {
  const data = submission()
  assert.equal((await swap(data)).status, 200)
  assert.equal((await swap(data)).status, 200)
  assert.equal((await swap({ ...data, url: null })).body.url, seed)
  assert.equal((await swap({ ...data, requestId: randomUUID() })).status, 409)
  assert.equal((await swap(data, '/api/report')).body.reported, true)
  assert.equal(post.mock.callCount(), 1)
})

test('overlapping requests send once while separate swaps get distinct conversion IDs', async () => {
  const data = submission()
  // A retry wins while the first request is still reviewing the same submission.
  const first = await swap(data, '/api/swap', async url => {
    if (url === data.url) {
      const retry = await swap({ ...data, requestId: data.requestId.toUpperCase() })
      assert.equal(retry.body.url, seed)
      assert.equal(retry.scheduled, 1)
    }
    return url
  })
  assert.equal(first.body.url, seed)
  assert.equal(first.scheduled, 0)
  assert.equal(post.mock.callCount(), 1)
  const ids = () => post.mock.calls.map(call => JSON.parse(call.arguments[1].body).conversions[0].conversion_id)
  assert.equal(new Set(ids()).size, 1)
  assert.equal((await swap(submission())).body.url, data.url)
  assert.equal(new Set(ids()).size, 2)
})

test('rejected swaps and invalid attribution or configuration do not contact X', async () => {
  assert.equal((await swap({ ...submission(), url: origin })).status, 422)
  for (const twclid of [undefined, '', 'A B', 'a'.repeat(513), ['abc']]) {
    assert.equal((await swap({ ...submission(), twclid })).status, 200)
  }
  for (const id of ['', 'tw-otherpixel-Test01']) {
    process.env.X_SWAP_EVENT_ID = id
    assert.equal((await swap(submission())).status, 200)
  }
  process.env.X_SWAP_EVENT_ID = eventId
  delete process.env.X_PIXEL_TOKEN
  assert.equal((await swap(submission())).status, 200)
  assert.equal(post.mock.callCount(), 0)
})

test('X failures cannot interrupt the handoff or undo the exchange', async () => {
  post.mock.mockImplementation(async () => { throw new Error('offline') })
  const data = submission()
  assert.deepEqual(await swap(data), { status: 200, body: { url: seed, reward: { host: 'museum.org', number: 1 } }, scheduled: 1 })
  post.mock.mockImplementation(async () => new Response('', { status: 503 }))
  assert.equal((await swap(submission())).body.url, data.url)
  assert.equal(post.mock.callCount(), 2)
})

test('the homepage uses one X loader, configures each pixel once and matches the CSP hash', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
  const config = await readFile(new URL('../netlify.toml', import.meta.url), 'utf8')
  const tags = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].filter(([, code]) => code.includes('twq('))
  assert.equal(tags.length, 1)
  assert.ok(html.slice(0, html.indexOf('</head>')).includes(tags[0][0]))
  assert.equal(html.split('https://static.ads-twitter.com/uwt.js').length - 1, 1)
  const ids = [...tags[0][1].matchAll(/twq\('config','([^']+)'\)/g)].map(match => match[1])
  assert.deepEqual(ids.sort(), ['rltx9', 'rnqrs'])
  const hash = createHash('sha256').update(tags[0][1]).digest('base64')
  assert.ok(config.includes("'sha256-" + hash + "'"))
})
