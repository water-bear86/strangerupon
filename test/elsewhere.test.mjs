import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import test, { after, afterEach, before, beforeEach } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { ReviewError } from '../moderation.mjs'
import { visitorHash } from '../receipt-request.mjs'
import { config, handleElsewhere } from '../netlify/functions/elsewhere.mjs'

const db = new PGlite()
const sql = async (...args) => (await db.sql(...args)).rows
const origin = 'https://strangerupon.test'
const headers = { origin, 'content-type': 'application/json' }
const home = 'https://gallery.org/'
const legacy = home + 'exhibit'
const maps = 'https://museum.org/maps'
const art = 'https://museum.org/art'
const game = 'https://puzzles.org/'
const approve = async url => url
const vote = ({ visitor, requestId }, choice) =>
  sql`SELECT * FROM vote_site(${visitorHash(visitor)}, ${requestId}, ${choice}::smallint)`
const waiting = async () => (await sql`SELECT revision, visitor, url, checked_at::text FROM waiting`)[0]
const history = ({ visitor }) => sql`SELECT destination, vote FROM receipts WHERE visitor = ${visitorHash(visitor)}`

async function receipt(url, choice) {
  const ids = { visitor: randomUUID(), requestId: randomUUID() }
  await sql`INSERT INTO receipts (visitor, request_id, destination, created_at)
    VALUES (${visitorHash(ids.visitor)}, ${ids.requestId}, ${url}, now() - interval '1 hour')`
  if (choice) await vote(ids, choice)
  return ids
}

async function pick(data, review = assert.fail, options = {}) {
  const req = new Request(origin + '/api/elsewhere', {
    method: 'POST', headers, body: JSON.stringify(data), ...options
  })
  const response = await handleElsewhere(req, () => ({ sql }), review)
  assert.match(response.headers.get('cache-control'), /no-store/)
  return { status: response.status, body: await response.json() }
}

before(async () => {
  const migrations = new URL('../netlify/database/migrations/', import.meta.url)
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    if (name.endsWith('_discoveries.sql')) await receipt(legacy, 1)
    await db.exec(await readFile(new URL(name, migrations), 'utf8'))
  }
})
beforeEach(() => db.exec('BEGIN'))
afterEach(() => db.exec('ROLLBACK'))
after(() => db.close())

test('an active upvote from before the migration is available to another browser', async () => {
  const viewer = await receipt(maps, -1)
  assert.equal((await pick(viewer, approve)).body.url, legacy)
})

test('only the owner of a recent voted receipt can request another site', async () => {
  assert.equal(config.path, '/api/elsewhere')
  assert.equal(config.method, 'POST')
  const viewer = await receipt(home)
  await receipt(maps, 1)
  assert.equal((await pick(viewer, assert.fail, { headers: { ...headers, origin: 'https://other.test' } })).status, 403)
  assert.equal((await pick({ ...viewer, requestId: 'invalid' })).status, 400)
  assert.equal((await pick({ ...viewer, visitor: randomUUID() })).status, 404)
  assert.equal((await pick(viewer)).status, 409)
  await vote(viewer, 1)
  await sql`UPDATE receipts SET created_at = now() - interval '1 day' WHERE request_id = ${viewer.requestId}`
  assert.equal((await pick(viewer)).status, 404)
})

test('a positive pick survives voter history expiry and skips seen hosts and the waiting link', async t => {
  const network = t.mock.method(globalThis, 'fetch', assert.fail)
  const viewer = await receipt(home, 1)
  await receipt(game, 1)
  await sql`UPDATE waiting SET visitor = ${visitorHash(viewer.visitor)}, url = ${game}`
  const original = await waiting()
  assert.deepEqual(await pick(viewer), { status: 200, body: { empty: true } })
  const stranger = await receipt(maps, 1)
  await sql`DELETE FROM receipts WHERE request_id = ${stranger.requestId}`
  const result = await pick({ ...viewer, twclid: 'ad-click' }, approve)
  assert.equal(result.status, 200)
  assert.equal(result.body.url, maps)
  assert.equal(network.mock.callCount(), 0)
  assert.deepEqual(await waiting(), original)
})

test('someone taking and liking my submission cannot send its host right back to me', async () => {
  const swap = async (url, revision) => {
    const ids = { visitor: randomUUID(), requestId: randomUUID() }
    const [result] = await sql`SELECT * FROM exchange_site(${visitorHash(ids.visitor)}, ${ids.requestId},
      ${url}, ${revision}, NULL)`
    assert.equal(result.outcome, 'ok')
    await vote(ids, 1)
    return ids
  }
  await sql`UPDATE waiting SET url = ${home}`
  const viewer = await swap(maps, 1)
  await swap(game, 2)
  await receipt(art, 1)
  assert.deepEqual(await pick(viewer), { status: 200, body: { empty: true } })
})

test('global quarantine blocks recommendations while one visitor report does not', async () => {
  const viewer = await receipt(home, -1)
  const first = await receipt(maps, 1)
  const second = await receipt(art, -1)
  const empty = { status: 200, body: { empty: true } }
  assert.deepEqual(await pick(viewer), empty) // The host is tied.
  await vote(second, 1)
  await receipt(art, -1)
  await receipt(maps, 1)
  await sql`INSERT INTO quarantine (url) VALUES (${maps})`
  assert.deepEqual(await pick(viewer), empty) // Positive host, but the remaining URL is tied.
  await sql`DELETE FROM quarantine WHERE url = ${maps}`
  const reviewed = []
  const result = await pick(viewer, async url => {
    reviewed.push(url)
    await sql`SELECT report_site(${visitorHash(first.visitor)}, ${first.requestId})`
    return url
  })
  assert.deepEqual(reviewed, [maps])
  assert.equal(result.body.url, maps)
  assert.equal((await history(viewer)).length, 2)
})

test('overlapping taps and retries share one receipt, then either vote unlocks a fresh host', async () => {
  const viewer = await receipt(home, -1)
  await receipt(maps, 1)
  await receipt(game, 1)
  const original = await waiting()
  const [first, second] = await Promise.all([pick(viewer, approve), pick(viewer, approve)])
  assert.equal(first.status, 200)
  assert.deepEqual(second, first)
  assert.deepEqual(await pick(viewer), first)
  assert.ok([maps, game].includes(first.body.url))
  assert.ok(Number.isFinite(first.body.time))
  assert.equal((await history(viewer)).length, 2)
  const child = { visitor: viewer.visitor, requestId: first.body.id }
  assert.equal((await pick(child)).status, 409)
  await vote(child, 1)
  assert.equal((await pick(viewer)).status, 409)
  const next = await pick(child, approve)
  assert.equal(next.body.url, first.body.url === maps ? game : maps)
  assert.notEqual(next.body.id, child.requestId)
  assert.deepEqual(await waiting(), original)
})

test('a regular swap winning during review prevents a second open vote', async () => {
  const viewer = await receipt(home, 1)
  await receipt(maps, 1)
  const result = await pick(viewer, async url => {
    const [swap] = await sql`SELECT * FROM exchange_site(${visitorHash(viewer.visitor)},
      ${randomUUID()}, ${game}, 1, NULL)`
    assert.equal(swap.outcome, 'ok')
    return url
  })
  assert.equal(result.status, 409)
  assert.equal((await waiting()).url, game)
  assert.equal((await history(viewer)).filter(row => row.vote === null).length, 1)
})

test('three eligible picks allow at most two reviews on one deadline before asking to retry', async () => {
  const viewer = await receipt(home, 1)
  for (const url of [maps, game, 'https://archive.org.au/']) await receipt(url, 1)
  const seen = []
  const result = await pick(viewer, async (url, { signal }) => {
    seen.push({ url, signal })
    throw new ReviewError(422, 'unsafe')
  })
  assert.equal(result.status, 503)
  assert.equal(seen.length, 2)
  assert.notEqual(seen[0].url, seen[1].url)
  assert.ok(seen[0].signal instanceof AbortSignal)
  assert.equal(seen[0].signal, seen[1].signal)
  assert.deepEqual(await history(viewer), [{ destination: home, vote: 1 }])
})

test('redirects, denied pages and review failures never consume a vote or change the queue', async () => {
  const viewer = await receipt(home, 1)
  await receipt(maps, 1)
  const original = await waiting()
  const controller = new AbortController()
  const aborted = await pick(viewer, async url => {
    controller.abort()
    return url
  }, { signal: controller.signal })
  assert.equal(aborted.status, 503)
  const outage = await pick(viewer, async () => { throw new ReviewError(503, 'private details') })
  assert.equal(outage.status, 503)
  assert.doesNotMatch(outage.body.error, /private details/)
  for (const reject of [async () => art, async () => { throw new ReviewError(422, 'unsafe') }]) {
    assert.deepEqual(await pick(viewer, reject), { status: 200, body: { empty: true } })
  }
  assert.deepEqual(await history(viewer), [{ destination: home, vote: 1 }])
  assert.deepEqual(await waiting(), original)
})
