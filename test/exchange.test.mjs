import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test, { after, afterEach, before, beforeEach, describe } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { checkDomain, checkUrl, exchange, report, visitorHash } from '../exchange.mjs'
import { ReviewError } from '../moderation.mjs'
import ranking from '../top500.json' with { type: 'json' }

test('excludes all 500 domains and their subdomains on label boundaries', () => {
  assert.equal(new Set(ranking).size, 500)
  for (const host of ranking) {
    assert.throws(() => checkDomain('https://' + host), { status: 422 })
    assert.throws(() => checkDomain('https://one.two.' + host + '/a'), { status: 422 })
  }
  checkDomain('https://notgoogle.com/')
  checkDomain('https://google.com.museum.org/')
  assert.throws(() => checkDomain('https://strangerupon.netlify.app/'), { status: 422 })
})

test('family DNS rejects blocked domains and fails closed if filtering is unavailable', async () => {
  const url = 'https://museum.org/archive?id=1'
  for (const data of ['0.0.0.0', '::']) {
    const blocked = async () => Response.json({ Status: 0, Answer: [{ type: 1, data }] })
    await assert.rejects(checkUrl(url, blocked), { status: 422 })
  }
  for (const lookup of [
    async () => { throw new Error('timeout') },
    async () => new Response('', { status: 502 }),
    async () => Response.json({ Status: 2 }),
    async () => Response.json({ Status: 0, Answer: [] })
  ]) await assert.rejects(checkUrl(url, lookup), { status: 503 })

  await checkUrl(url, async endpoint => {
    const query = new URL(endpoint)
    assert.equal(query.hostname, 'family.cloudflare-dns.com')
    assert.equal(query.searchParams.get('name'), 'museum.org')
    assert.equal(query.href.includes('archive'), false)
    return Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] })
  })
})

describe('Postgres exchange', () => {
  const db = new PGlite()
  const sql = async (...args) => (await db.sql(...args)).rows
  const pending = async () => (await sql`SELECT * FROM waiting`)[0]
  const approve = async url => url
  const swap = (request, review = approve) => exchange(sql, request, review)
  const request = (name, url) => ({ visitor: visitorHash(name), requestId: randomUUID(), url })
  const a = 'https://museum.org/maps'
  const b = 'https://museum.org/photos'
  const c = 'https://museum.org/sculpture'
  let seed

  before(async () => {
    const migration = new URL('../netlify/database/migrations/20261213110600_exchange.sql', import.meta.url)
    await db.exec(await readFile(migration, 'utf8'))
    seed = (await pending()).url
  })
  beforeEach(() => db.exec('BEGIN'))
  afterEach(() => db.exec('ROLLBACK'))
  after(() => db.close())

  test('each visitor receives the previous approved site and retries do not consume another link', async () => {
    const first = request('first', a)
    const checked = []
    const initial = await swap(first, async url => {
      checked.push(url)
      return url
    })
    assert.equal(initial.url, seed)
    assert.ok(checked.includes(seed) && checked.includes(a))
    assert.equal((await swap(first, assert.fail)).url, seed)
    await assert.rejects(swap(request('first', b), assert.fail), { status: 409 })
    await assert.rejects(swap(request('second', a)), { status: 409 })
    assert.equal((await swap(request('second', b))).url, a)
    assert.equal((await swap(first, assert.fail)).url, seed)
    assert.equal((await swap(request('first', c))).url, b)
    assert.equal((await pending()).url, c)
  })

  test('rejection and failed review leave the link and receipts untouched', async () => {
    const original = await pending()
    for (const status of [422, 503]) {
      const deny = async () => { throw new ReviewError(status, 'denied') }
      await assert.rejects(swap(request('first', a), deny), { status })
    }
    await assert.rejects(swap(request('first', 'https://maps.google.com/'), assert.fail), { status: 422 })
    assert.deepEqual(await pending(), original)
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])
  })

  test('simultaneous reviews starting at the same revision cannot both claim the pending site', async () => {
    // Hold the first review open until the second visitor wins the transaction.
    const started = Promise.withResolvers()
    const resume = Promise.withResolvers()
    let count = 0
    const slow = swap(request('first', a), async url => {
      if (url === a) {
        count++
        started.resolve()
        await resume.promise
      }
      return url
    })
    await started.promise
    assert.equal((await swap(request('second', b))).url, seed)
    resume.resolve()
    assert.equal((await slow).url, b)
    assert.equal(count, 1)
    assert.equal((await pending()).url, a)
  })

  test('an overlapping duplicate submission creates one receipt and one handoff', async () => {
    const first = request('first', a)
    const results = await Promise.all([swap(first), swap(first)])
    assert.deepEqual(results.map(r => r.url), [seed, seed])
    assert.equal((await sql`SELECT * FROM receipts`).length, 1)
    assert.equal((await pending()).url, a)
  })

  test('rechecks an older outgoing site, preserving it on outage and replacing it on redirect', async () => {
    await swap(request('first', a))
    await db.exec("UPDATE waiting SET checked_at = now() - interval '1 hour'")
    const next = request('second', b)
    await assert.rejects(swap(next, async url => {
      if (url === a) throw new ReviewError(503, 'unavailable')
      return url
    }), { status: 503 })
    assert.equal((await pending()).url, a)
    const checked = []
    const result = await swap(next, async url => {
      checked.push(url)
      return url === a ? c : url
    })
    assert.ok(![a, b, c].includes(result.url))
    assert.ok(checked.includes(result.url))
    assert.equal((await pending()).url, b)
  })

  test('only the recipient can report a site and quarantine prevents delivery or resubmission', async () => {
    const first = request('first', a)
    await swap(first)
    await report(sql, first.visitor, first.requestId)
    const second = request('second', b)
    assert.equal((await swap(second)).url, a)
    await swap(request('third', a))
    await assert.rejects(report(sql, visitorHash('first'), second.requestId), { status: 404 })
    assert.deepEqual(await report(sql, second.visitor, second.requestId), { reported: true })
    await assert.rejects(swap(second), { status: 422 })
    await assert.rejects(swap(request('fourth', a), assert.fail), { status: 422 })
    const backup = await swap(request('fourth', c))
    assert.ok(![a, c, seed].includes(backup.url))
    assert.equal((await pending()).url, c)
  })
})
