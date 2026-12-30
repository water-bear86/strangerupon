import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import test, { after, afterEach, before, beforeEach, describe } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { checkDomain, checkUrl, exchange, report, visitorHash } from '../exchange.mjs'
import { castVote } from '../netlify/functions/vote.mjs'
import { moderate, ReviewError } from '../moderation.mjs'
import ranking from '../top500.json' with { type: 'json' }

test('excludes all 500 domains and their subdomains on label boundaries', () => {
  assert.equal(new Set(ranking).size, 500)
  for (const host of ranking) {
    assert.throws(() => checkDomain('https://' + host), { status: 422, message: /top 500/ })
    assert.throws(() => checkDomain('https://one.two.' + host + '/a'), { status: 422 })
  }
  checkDomain('https://notgoogle.com/')
  checkDomain('https://google.com.museum.org/')
})

test('excludes the site, its subdomains and Netlify aliases on label boundaries', () => {
  for (const host of [
    'strangerupon.online', 'www.strangerupon.online', 'a.b.STRANGERUPON.online.',
    'strangerupon.netlify.app', 'deploy-preview-1--strangerupon.netlify.app'
  ]) assert.throws(() => checkDomain('https://' + host + '/path'), { status: 422, message: /StrangerUpon/ })
  checkDomain('https://notstrangerupon.online/')
  checkDomain('https://strangerupon.online.museum.org/')
})

test('family DNS rejects blocked domains and fails closed if filtering is unavailable', async () => {
  const url = 'https://museum.org/archive?id=1'
  await assert.rejects(checkUrl(url, async () => Response.json({ Status: 3 })), {
    status: 422, message: /couldn’t find that domain/
  })
  for (const data of ['0.0.0.0', '::']) {
    const blocked = async () => Response.json({ Status: 0, Answer: [{ type: 1, data }] })
    await assert.rejects(checkUrl(url, blocked), { status: 422, message: /safety filter/ })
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

test('family DNS observes cancellation before and during the lookup', async () => {
  const url = 'https://museum.org/'
  const controller = new AbortController()
  let forwarded
  await assert.rejects(checkUrl(url, async (_, { signal }) => {
    forwarded = signal
    controller.abort()
    return Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] })
  }, controller.signal), { status: 503 })
  assert.equal(forwarded.aborted, true)
  let called = false
  await assert.rejects(checkUrl(url, () => { called = true }, controller.signal), { status: 503 })
  assert.equal(called, false)
})

describe('Postgres exchange', () => {
  const db = new PGlite()
  const sql = async (...args) => (await db.sql(...args)).rows
  // Keep the seed's '-infinity' timestamp intact instead of comparing invalid JS dates.
  const pending = async () => (await sql`
    SELECT singleton, revision, visitor, url, checked_at::text AS checked_at FROM waiting`)[0]
  const approve = async url => url
  const swap = (request, review = approve) => exchange(sql, request, review)
  const request = (name, url) => ({ visitor: visitorHash(name), requestId: randomUUID(), url })
  const a = 'https://museum.org/maps'
  const b = 'https://museum.org/photos'
  const c = 'https://museum.org/sculpture'
  let seed

  before(async () => {
    const migrations = new URL('../netlify/database/migrations/', import.meta.url)
    for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(new URL(name, migrations), 'utf8'))
    }
    seed = (await pending()).url
  })
  beforeEach(() => db.exec('BEGIN'))
  afterEach(() => db.exec('ROLLBACK'))
  after(() => db.close())

  test('each visitor receives the previous approved site and retries do not consume another link', async () => {
    const visitor = randomUUID()
    const first = request(visitor, a)
    const checked = []
    const initial = await swap(first, async url => {
      checked.push(url)
      return url
    })
    assert.equal(initial.url, seed)
    assert.ok(checked.includes(seed) && checked.includes(a))
    assert.equal((await swap(first, assert.fail)).url, seed)
    await assert.rejects(swap(request(visitor, b), assert.fail), { status: 409, message: /Vote/ })
    const response = await castVote(new Request('https://strangerupon.test/api/vote', {
      method: 'POST', headers: { origin: 'https://strangerupon.test', 'content-type': 'application/json' },
      body: JSON.stringify({ visitor, requestId: first.requestId, vote: 1, host: 'forged.org' })
    }), () => ({ sql }))
    assert.deepEqual(await response.json(), { host: new URL(seed).hostname, vote: 1, score: '1' })
    await assert.rejects(swap(request(visitor, b), assert.fail), { status: 409, message: /still waiting/ })
    await assert.rejects(swap(request('second', a)), { status: 409 })
    assert.equal((await swap(request('second', b))).url, a)
    assert.equal((await swap(first, assert.fail)).url, seed)
    assert.equal((await swap(request(visitor, c))).url, b)
    assert.equal((await pending()).url, c)
  })

  test('a lost response can be recovered without resubmitting a URL or consuming a second link', async () => {
    const first = request('first', a)
    const recover = { ...first, url: null }
    await assert.rejects(swap(recover, assert.fail), { status: 404 })
    const { url } = await swap(first)
    const before = await pending()
    const result = await swap(recover, assert.fail)
    assert.equal(result.url, url)
    assert.ok(Number.isFinite(result.time))
    assert.deepEqual(await swap(recover, assert.fail), result)
    await assert.rejects(swap({ ...recover, visitor: visitorHash('second') }, assert.fail), { status: 404 })
    await assert.rejects(swap({ ...recover, requestId: randomUUID() }, assert.fail), { status: 404 })
    await sql`INSERT INTO quarantine (url) VALUES (${url})`
    await assert.rejects(swap(recover, assert.fail), { status: 404 })
    await sql`DELETE FROM quarantine WHERE url = ${url}`
    await sql`SELECT * FROM vote_site(${first.visitor}, ${first.requestId}, 1::smallint)`
    await assert.rejects(swap(recover, assert.fail), { status: 404 })
    await sql`UPDATE receipts SET vote = NULL, created_at = now() - interval '1 day'`
    await assert.rejects(swap(recover, assert.fail), { status: 404, message: /No open swap/ })
    assert.deepEqual(await pending(), before)
    assert.equal((await sql`SELECT * FROM receipts`).length, 1)
  })

  test('another tab winning during review restores the outstanding receipt before any further review', async () => {
    await swap(request('other', a))
    const winner = request('same', b)
    const loser = request('same', c)
    const needsVote = error => {
      assert.equal(error.status, 409)
      assert.ok(Number.isFinite(error.receipt.time))
      assert.deepEqual(error.receipt, { id: winner.requestId, host: 'museum.org', time: error.receipt.time })
      return true
    }
    await assert.rejects(swap(loser, async url => {
      assert.equal((await swap(winner)).url, a)
      return url
    }), needsVote)
    assert.equal((await pending()).url, b)
    assert.equal((await swap(winner, assert.fail)).url, a)
    await swap(request('next', a))
    await assert.rejects(swap(loser, assert.fail), needsVote)
    await report(sql, winner.visitor, winner.requestId)
    await assert.rejects(swap(loser, assert.fail), {
      status: 409, message: /waiting link is one you reported/
    })
    assert.equal((await swap(request('stranger', b))).url, a)
    assert.equal((await swap(loser)).url, b)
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

  test('a promotion explains the rejection to its submitter and leaves the queue intact', async () => {
    const before = await pending()
    const message = 'This looks like an app promotion. Try a page people can explore here.'
    const reject = async () => { throw new ReviewError(422, message) }
    await assert.rejects(swap(request('first', a), reject), { status: 422, message })
    assert.deepEqual(await pending(), before)
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])
  })

  test('an older promotion quietly gives way to a reviewed backup', async () => {
    await swap(request('first', a))
    await db.exec("UPDATE waiting SET checked_at = now() - interval '1 hour'")
    const checked = []
    const result = await swap(request('second', b), async url => {
      checked.push(url)
      if (url === a) throw new ReviewError(422, 'Promotion')
      return url
    })
    assert.deepEqual(checked, [b, a, seed])
    assert.deepEqual(result, { url: seed, committed: true })
    assert.equal((await pending()).url, b)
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
      if (url === a) throw new ReviewError(503, 'Error checking ' + a)
      return url
    }), { status: 503, message: 'We couldn’t finish the swap just now. Please try again.' })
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

  test('failed device or content checks cannot commit a swap or create a receipt', async () => {
    const original = await pending()
    const next = request('first', a)
    for (const failure of ['unsafe', 'cant_tell', 'outage', 'offensive']) {
      const calls = []
      await assert.rejects(swap(next, (url, { signal }) => moderate(url, {
        apiKey: 'fixture', signal, checkUrl: checkDomain,
        resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
        request(config, resolve) {
          const response = Readable.from([Buffer.from('<p>Explore historic maps.</p>')])
          response.statusCode = 200
          response.headers = { 'content-type': 'text/html' }
          resolve(response)
          return response
        },
        fetchModel: async endpoint => {
          calls.push(endpoint)
          if (endpoint.endsWith('/decisions')) {
            if (failure === 'outage') return new Response(null, { status: 503 })
            const choice = failure === 'offensive' ? 'safe' : failure
            return Response.json({ answers: { device: { type: 'choice', choice } } })
          }
          const content = JSON.stringify({ activity: 'other_public_content', verdict: 'not_pg', reason: 'offensive' })
          return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
        }
      })), { status: failure === 'outage' ? 503 : 422 })
      assert.equal(calls.length, failure === 'offensive' ? 2 : 1)
      assert.deepEqual(await pending(), original)
      assert.deepEqual(await sql`SELECT * FROM receipts`, [])
    }
  })

  test('a stalled waiting page uses a reviewed backup within the shared swap deadline', async t => {
    await swap(request('first', a))
    await db.exec("UPDATE waiting SET checked_at = now() - interval '1 hour'")
    const pageDeadline = new AbortController()
    const timeout = AbortSignal.timeout
    t.mock.method(AbortSignal, 'timeout', ms => ms === 7000 ? pageDeadline.signal : timeout(ms))
    const reviewed = []
    const result = await swap(request('second', b), async (url, { signal }) => {
      reviewed.push(url)
      if (url !== a) return url
      return moderate(url, {
        apiKey: 'fixture', signal, checkUrl: checkDomain, fetchModel: assert.fail,
        resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
        request() {
          // No response arrives before the per-page timer expires.
          pageDeadline.abort(new DOMException('Page timeout', 'TimeoutError'))
          return new EventEmitter()
        }
      })
    })
    assert.equal(pageDeadline.signal.aborted, true)
    assert.deepEqual(reviewed, [b, a, result.url])
    assert.ok(![a, b].includes(result.url))
    assert.equal((await pending()).url, b)
  })

  test('unsafe outgoing sites require an approved backup before any handoff', async () => {
    const original = await pending()
    const next = request('first', a)
    for (const status of [422, 503]) {
      const candidates = []
      await assert.rejects(swap(next, async url => {
        if (url === a) return url
        if (url === seed) throw new ReviewError(422, 'unsafe')
        candidates.push(url)
        throw new ReviewError(status, 'backup rejected')
      }), { status: 503 })
      assert.ok(candidates.length > 0)
      if (status === 503) assert.equal(candidates.length, 1)
      assert.deepEqual(await pending(), original)
      assert.deepEqual(await sql`SELECT * FROM receipts`, [])
    }

    const result = await swap(next, async url => {
      if (url === seed) throw new ReviewError(422, 'unsafe')
      return url
    })
    assert.ok(![seed, a].includes(result.url))
    assert.equal((await pending()).url, a)
  })

  test('an exhausted recovery pool advances past a quarantined link without handing it off', async () => {
    await sql`INSERT INTO quarantine (url) VALUES
      (${seed}), ('https://www.gutenberg.org/'), ('https://www.fourmilab.ch/earthview/')`
    const next = request('first', a)
    await assert.rejects(swap(next), {
      status: 409, message: /quarantined waiting link was removed/
    })
    assert.equal((await pending()).url, a)
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])

    assert.equal((await swap(request('second', b))).url, a)
    assert.equal((await pending()).url, b)
  })

  test('cancellation overrides late approval or rejection at any review stage', async () => {
    const original = await pending()
    const next = request('first', a)
    for (const stopAt of ['incoming', 'stale', 'backup']) {
      const controller = new AbortController()
      const seen = []
      await assert.rejects(swap({ ...next, signal: controller.signal }, async url => {
        const stage = url === a ? 'incoming' : url === seed ? 'stale' : 'backup'
        seen.push(stage)
        if (stage === stopAt) controller.abort()
        if (stage === 'stale') throw new ReviewError(422, 'unsafe')
        return url
      }), { status: 503 })
      assert.equal(seen.at(-1), stopAt)
      assert.deepEqual(await pending(), original)
      assert.deepEqual(await sql`SELECT * FROM receipts`, [])
    }
    assert.equal((await swap(next)).url, seed)
  })

  test('one 40-second deadline bounds a stalled backup even after a revision retry', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const next = request('first', a)
    const signals = []
    const started = Promise.withResolvers()
    const late = Promise.withResolvers()
    const slow = swap(next, async (url, { signal }) => {
      signals.push(signal)
      if (url === a) {
        t.mock.timers.tick(30_000)
        // A different exchange wins, and the new outgoing site now needs a review.
        await swap(request('second', b))
        await db.exec("UPDATE waiting SET checked_at = now() - interval '1 hour'")
        return url
      }
      if (url === seed && signals.length === 2) return url
      if (url === b) throw new ReviewError(422, 'unsafe')
      started.resolve()
      return late.promise
    })
    await Promise.race([started.promise, slow])
    const current = await pending()
    const receipts = await sql`SELECT * FROM receipts`
    assert.equal(current.url, b)
    assert.equal(signals.length, 4)
    assert.equal(new Set(signals).size, 1)
    t.mock.timers.tick(9_999)
    assert.equal(signals[0].aborted, false)
    t.mock.timers.tick(1)
    assert.equal(signals[0].aborted, true)
    await assert.rejects(slow, { status: 503 })
    late.resolve(seed)
    assert.deepEqual(await pending(), current)
    assert.deepEqual(await sql`SELECT * FROM receipts`, receipts)
    assert.equal((await swap(next)).url, b)
  })

  test('cancellation after the atomic write starts still returns its receipt', async () => {
    const controller = new AbortController()
    const next = request('first', a)
    const delayed = async (parts, ...values) => {
      const result = await sql(parts, ...values)
      if (parts[0].includes('exchange_site')) controller.abort()
      return result
    }
    const result = await exchange(delayed, { ...next, signal: controller.signal }, approve)
    assert.equal(controller.signal.aborted, true)
    assert.equal(result.url, seed)
    assert.equal((await swap(next, assert.fail)).url, seed)
    assert.equal((await sql`SELECT * FROM receipts`).length, 1)
  })

  test('only the recipient is suppressed while another visitor can still receive the reported site', async () => {
    const first = request('first', a)
    await swap(first)
    await report(sql, first.visitor, first.requestId)
    const second = request('second', b)
    assert.equal((await swap(second)).url, a)
    await swap(request('third', a))
    await assert.rejects(report(sql, visitorHash('first'), second.requestId), { status: 404 })
    assert.deepEqual(await report(sql, second.visitor, second.requestId), { reported: true })
    await assert.rejects(swap(second), { status: 422, message: /earlier swap was reported/ })
    await assert.rejects(swap(request('second', a), assert.fail), {
      status: 422, message: /reported and is blocked/
    })
    const before = await pending()
    await assert.rejects(swap(request('second', c), assert.fail), {
      status: 409, message: /waiting link is one you reported/
    })
    assert.deepEqual(await pending(), before)
    assert.equal((await swap(request('fourth', c))).url, a)
    await assert.rejects(swap(request('second', b), async () => a), {
      status: 422, message: /reported and is blocked/
    })
    assert.equal((await pending()).url, c)
  })

  test('a report during review blocks its replay without blocking another visitor redirect', async () => {
    await swap(request('first', a))
    const second = request('second', b)
    await assert.rejects(swap(second, async url => {
      if (url === b) {
        await swap(second)
        await report(sql, second.visitor, second.requestId)
      }
      return url
    }), { status: 503, message: /earlier swap was reported/ })
    assert.equal((await swap(request('third', c), async () => a)).url, b)
    assert.equal((await pending()).url, a)
  })
})
