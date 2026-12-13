import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { after, afterEach, before, beforeEach, describe } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import handler, { config, recordHit } from '../netlify/functions/hits.mjs'

const origin = 'https://strangerupon.test'
const request = (options = {}, query = '') => new Request(origin + '/api/hits' + query, {
  method: 'POST', headers: { origin }, ...options
})

test('the counter has an independent POST route and rate limit', () => {
  assert.equal(config.path, '/api/hits')
  assert.equal(config.method, 'POST')
  assert.deepEqual(config.rateLimit, {
    action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 30
  })
})

test('rejects other methods, missing or foreign origins, and client-supplied values', async () => {
  const get = await handler(request({ method: 'GET' }))
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  for (const headers of [{}, { origin: 'null' }, { origin: origin + '.other.test' }]) {
    const response = await handler(request({ headers }))
    assert.equal(response.status, 403)
    assert.match(response.headers.get('cache-control'), /no-store/)
  }
  assert.equal((await handler(request({}, '?hits=50'))).status, 400)
  assert.equal((await handler(request({ body: '{"hits":50}' }))).status, 400)
})

test('database failures return a generic error without a fabricated count', async () => {
  const response = await recordHit(request(), () => { throw new Error('private connection details') })
  assert.equal(response.status, 503)
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.deepEqual(await response.json(), { error: 'The counter is unavailable.' })
})

describe('Postgres page hits', () => {
  const db = new PGlite()
  const sql = async (...args) => (await db.sql(...args)).rows
  const hit = () => recordHit(request(), () => ({ sql }))
  const swapState = async () => ({
    waiting: await sql`SELECT singleton, revision, visitor, url, checked_at::text FROM waiting`,
    receipts: await sql`SELECT * FROM receipts`,
    quarantine: await sql`SELECT * FROM quarantine`
  })

  before(async () => {
    for (const file of ['20261213110600_exchange.sql', '20261213161500_hits.sql']) {
      const migration = new URL('../netlify/database/migrations/' + file, import.meta.url)
      await db.exec(await readFile(migration, 'utf8'))
    }
  })
  beforeEach(() => db.exec('BEGIN'))
  afterEach(() => db.exec('ROLLBACK'))
  after(() => db.close())

  test('starts at zero and concurrent hits return consecutive strings without changing swaps', async () => {
    assert.deepEqual(await sql`SELECT hits::text FROM page_hits`, [{ hits: '0' }])
    const before = await swapState()
    const responses = await Promise.all(Array.from({ length: 20 }, hit))
    const values = await Promise.all(responses.map(async response => {
      assert.equal(response.status, 200)
      assert.match(response.headers.get('cache-control'), /no-store/)
      return response.json()
    }))
    values.sort((a, b) => Number(a.hits) - Number(b.hits))
    assert.deepEqual(values, Array.from({ length: 20 }, (_, i) => ({ hits: String(i + 1) })))
    assert.deepEqual(await sql`SELECT hits::text FROM page_hits`, [{ hits: '20' }])
    assert.deepEqual(await swapState(), before)
  })

  test('returns exact digits above the JavaScript safe-integer range', async () => {
    await sql`UPDATE page_hits SET hits = 9007199254740992`
    assert.deepEqual(await (await hit()).json(), { hits: '9007199254740993' })
  })

  test('a missing counter row does not return success or reinitialize the total', async () => {
    await sql`DELETE FROM page_hits`
    assert.equal((await hit()).status, 503)
    assert.deepEqual(await sql`SELECT * FROM page_hits`, [])
  })
})
