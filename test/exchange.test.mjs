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

test('ranked sites, hosted blogs and shared image hosts can enter the normal review', async () => {
  for (const host of ['google.com', 'en.wikipedia.org', 'github.com', 'art.blogspot.com', 'images.cloudfront.net']) {
    const url = 'https://' + host + '/collection'
    await checkUrl(url, async () => Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }))
    await assert.rejects(checkUrl(url, async () => Response.json({
      Status: 0, Answer: [{ type: 1, data: '0.0.0.0' }]
    })), { code: 'domain_blocked' })
  }
})

test('a direct publication post is still subject to the DNS filter, redirects and both reviewers', async () => {
  const post = 'https://examplewriter.substack.com/p/first-article'
  checkDomain(post)
  for (const path of ['substack.com/p/article', 'www.substack.com/p/article', 'examplewriter.substack.com/',
    'examplewriter.substack.com/subscribe', 'a.b.substack.com/p/article']) {
    checkDomain('https://' + path)
  }
  await assert.rejects(checkUrl(post, async () => Response.json({
    Status: 0, Answer: [{ type: 1, data: '0.0.0.0' }]
  })), { status: 422, message: /safety filter/ })
  const calls = []
  const options = {
    apiKey: 'fixture', checkUrl: checkDomain,
    resolveHost: async () => [{ family: 4, address: '93.184.216.34' }],
    request(config, resolve) {
      const response = Readable.from([Buffer.from('<main>A long read about ancient maps and navigation.</main>')])
      response.statusCode = 200
      response.headers = { 'content-type': 'text/html' }
      resolve(response)
      return response
    },
    fetchModel: async endpoint => {
      calls.push(endpoint)
      if (endpoint.endsWith('/decisions')) return Response.json({ answers: { device: { type: 'choice', choice: 'safe' } } })
      const content = JSON.stringify({ assessment: { activity: 'no_public_content', verdict: 'not_pg', reason: 'restricted' } })
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    }
  }
  await assert.rejects(moderate(post, options), { status: 422, message: /gated/ })
  assert.equal(calls.length, 2)
  const serve = options.request
  options.request = (config, resolve) => {
    if (config.servername === 'news.google.com') return serve(config, resolve)
    const response = Readable.from([])
    response.statusCode = 302
    response.headers = { location: 'https://news.google.com/p/article' }
    resolve(response)
    return response
  }
  await assert.rejects(moderate(post, options), { status: 422, message: /gated/ })
  assert.equal(calls.length, 4)
})

test('excludes the site, its subdomains and Netlify aliases on label boundaries', () => {
  for (const host of [
    'strangerlinks.online', 'www.strangerlinks.online', 'a.b.STRANGERLINKS.online.',
    'strangerupon.xyz', 'www.strangerupon.xyz',
    'strangerupon.online', 'www.strangerupon.online', 'a.b.STRANGERUPON.online.',
    'strangerupon.netlify.app', 'deploy-preview-1--strangerupon.netlify.app'
  ]) assert.throws(() => checkDomain('https://' + host + '/path'), { status: 422, message: /StrangerLinks/ })
  checkDomain('https://notstrangerlinks.online/')
  checkDomain('https://strangerlinks.online.museum.org/')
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
  const queued = async () => (await sql`SELECT url FROM swap_queue ORDER BY revision`).map(row => row.url)
  const vote = ({ visitor, requestId }, choice = 1) =>
    sql`SELECT * FROM vote_site(${visitor}, ${requestId}, ${choice}::smallint)`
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

  test('first find is won once by reviewed host, not by page, request, or visitor', async () => {
    const first = request('one', 'https://link-demo.net/start')
    const result = await swap(first, async url => url === first.url ? 'https://www.museum.org/maps' : url)
    assert.deepEqual(result.reward, { host: 'www.museum.org', number: 1 })
    const recoveredReward = { host: 'www.museum.org', number: 1, recovered: true }
    assert.deepEqual((await swap(first, assert.fail)).reward, recoveredReward)
    assert.deepEqual((await swap({ ...first, url: null }, assert.fail)).reward, recoveredReward)
    const next = await swap(request('two', b))
    assert.equal(next.url, 'https://www.museum.org/maps')
    assert.equal(next.reward, undefined)
    assert.deepEqual((await swap(request('three', 'https://new-gallery.net/'))).reward, { host: 'new-gallery.net', number: 2 })
    await sql`DELETE FROM receipts`
    assert.equal((await swap(request('four', c))).reward, undefined)
  })

  test('existing starter hosts and rejected reviews do not create a first find', async () => {
    const rejected = request('one', 'https://not-reviewed.net/')
    await assert.rejects(swap(rejected, async () => { throw new ReviewError(422, 'Rejected') }), { status: 422 })
    assert.deepEqual(await sql`SELECT site_key FROM rewarded_site_history
      WHERE site_key = reward_site_key('not-reviewed.net')`, [])
    const known = await swap(request('two', 'https://gutenberg.org/example'))
    assert.equal(known.reward, undefined)
  })

  test('same-host submissions racing through review get one reward', async () => {
    // Use a rendezvous so both requests observe the same queue revision before
    // the SQL recheck. The losing request retries against the updated queue.
    const rendezvous = Promise.withResolvers()
    let arrivals = 0
    const review = async url => {
      if (url === a || url === b) {
        if (++arrivals === 2) rendezvous.resolve()
        await rendezvous.promise
      }
      return url
    }
    const results = await Promise.all([swap(request('one', a), review), swap(request('two', b), review)])
    assert.equal(results.filter(r => r.reward?.host === 'museum.org').length, 1)
  })

  test('only the destination framing policy can disable the mobile viewer', async () => {
    const first = await swap(request('one', a), async (url, options) => {
      if (url === seed) options.onFrameBlocked(url)
      return url
    })
    assert.equal(first.frameBlocked, true)
    const second = await swap(request('two', b), async (url, options) => {
      if (url === b) options.onFrameBlocked(url)
      return url
    })
    assert.equal(second.url, a)
    assert.equal(second.frameBlocked, undefined)
  })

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
    await assert.rejects(swap(request('second', a)), { status: 409 })
    assert.equal((await swap(request('second', b))).url, a)
    const update = await castVote(new Request('https://strangerupon.test/api/vote', {
      method: 'POST', headers: { origin: 'https://strangerupon.test', 'content-type': 'application/json' },
      body: JSON.stringify({ visitor, requestId: first.requestId, vote: -1 })
    }), () => ({ sql }))
    assert.equal((await update.json()).vote, -1)
    assert.equal((await swap(first, assert.fail)).url, seed)
    assert.equal((await swap(request(visitor, c))).url, b)
    assert.equal((await pending()).url, c)
  })

  test('either vote allows an immediate repeat, with FIFO for strangers and no self-swaps', async () => {
    const first = request('one', a)
    const second = request('one', b)
    const third = request('one', c)
    await swap(first)
    await assert.rejects(swap(second, assert.fail), { status: 409, message: /Vote/ })
    await vote(first)
    const checked = []
    const repeat = await swap(second, async url => { checked.push(url); return url })
    assert.ok(repeat.committed)
    assert.ok(![a, b, seed].includes(repeat.url))
    assert.deepEqual(checked, [b, repeat.url])
    assert.deepEqual(await queued(), [a, b])
    assert.equal((await swap(second, assert.fail)).url, repeat.url)
    assert.equal((await swap({ ...second, url: null }, assert.fail)).url, repeat.url)
    await assert.rejects(swap(third, assert.fail), { status: 409, message: /Vote/ })
    await vote(second, -1)
    const more = await swap(third)
    assert.ok(![a, b, c, seed, repeat.url].includes(more.url))
    assert.deepEqual(await queued(), [a, b, c])
    const other = request('two', 'https://newcomer.org/')
    assert.equal((await swap(other)).url, a)
    await vote(third)
    // Skip both my earlier links and take the next stranger's submission.
    const fourth = request('one', 'https://drawings.org/')
    assert.equal((await swap(fourth)).url, other.url)
    assert.deepEqual(await queued(), [b, c, fourth.url])
    assert.equal((await swap(request('three', 'https://stars.org/'))).url, b)
    assert.equal((await swap(request('four', 'https://birds.org/'))).url, c)
  })

  test('an immediate swap prefers a reviewed community pick and preserves vote history', async () => {
    const first = request('one', a)
    await swap(first)
    await vote(first, -1)
    const liked = 'https://drawings.org/'
    const other = request('two', liked)
    await sql`INSERT INTO receipts (visitor, request_id, destination)
      VALUES (${other.visitor}, ${other.requestId}, ${liked})`
    await vote(other)
    const reviewed = []
    const second = request('one', b)
    const result = await swap(second, async (url, { signal }) => {
      reviewed.push({ url, signal })
      return url
    })
    assert.equal(result.url, liked)
    assert.deepEqual(reviewed.map(r => r.url), [b, liked])
    assert.equal(reviewed[0].signal, reviewed[1].signal)
    assert.deepEqual(await queued(), [a, b])
    await report(sql, second.visitor, second.requestId)
    assert.ok(![liked, a, b].includes((await swap(request('one', c))).url))
    assert.deepEqual(await queued(), [a, b, c])
    await assert.rejects(swap(request('else', b), assert.fail), { status: 409, code: 'duplicate' })
    await assert.rejects(swap(request('else', 'https://redirect.org/'), async () => b), { status: 409, code: 'duplicate' })
    assert.deepEqual(await queued(), [a, b, c])
  })

  test('a community pick reported during review is skipped without consuming anyone’s previous submission', async () => {
    const first = request('one', a)
    await swap(first)
    await vote(first, -1)
    const liked = 'https://drawings.org/'
    const other = request('two', liked)
    await sql`INSERT INTO receipts (visitor, request_id, destination)
      VALUES (${other.visitor}, ${other.requestId}, ${liked})`
    await vote(other)
    let inspected = 0
    const result = await swap(request('one', b), async url => {
      if (url === liked) {
        inspected++
        await report(sql, other.visitor, other.requestId)
      }
      return url
    })
    assert.equal(inspected, 1)
    assert.ok(![a, b, liked].includes(result.url))
    assert.deepEqual(await queued(), [a, b])
  })

  test('repeat retries, parallel tabs and moderation failures cannot add duplicate links or votes', async () => {
    const first = request('one', a)
    await swap(first)
    await vote(first)
    const second = request('one', b)
    for (const status of [422, 503]) {
      await assert.rejects(swap(second, async url => {
        if (url === b) return url
        throw new ReviewError(status, 'unavailable')
      }), { status: 503 })
      assert.deepEqual(await queued(), [a])
      assert.equal((await sql`SELECT * FROM receipts WHERE vote IS NULL`).length, 0)
    }
    const [r1, r2] = await Promise.all([swap(second), swap(second)])
    assert.equal(r1.url, r2.url)
    assert.equal([r1, r2].filter(r => r.committed).length, 1)
    await vote(second)
    const third = request('one', c)
    const winner = request('one', 'https://other.org/')
    await assert.rejects(swap(third, async url => {
      if (url === c) await swap(winner)
      return url
    }), error => error.status === 409 && error.receipt?.id === winner.requestId)
    assert.deepEqual(await queued(), [a, b, winner.url])
    assert.equal((await sql`SELECT * FROM receipts WHERE vote IS NULL`).length, 1)
  })

  test('a stranger arriving during fallback review takes the earlier link and supplies the new handoff', async () => {
    const first = request('one', a)
    await swap(first)
    await vote(first)
    const checked = []
    const result = await swap(request('one', b), async url => {
      checked.push(url)
      if (url !== b) assert.equal((await swap(request('two', c))).url, a)
      return url
    })
    assert.equal(result.url, c)
    assert.equal(checked.length, 2)
    assert.deepEqual(await queued(), [b])
  })

  test('earlier submissions keep their review time and are excluded from independent discoveries', async () => {
    const first = request('one', a)
    await swap(first)
    await vote(first)
    await db.exec("UPDATE waiting SET checked_at = now() - interval '1 hour'")
    await swap(request('one', b))
    const viewer = request('viewer', c)
    const another = request('another', a)
    await sql`INSERT INTO receipts (visitor, request_id, destination) VALUES
      (${viewer.visitor}, ${viewer.requestId}, ${seed}), (${another.visitor}, ${another.requestId}, ${a})`
    await vote(viewer, -1)
    await vote(another)
    assert.deepEqual(await sql`SELECT * FROM next_discovery(${viewer.visitor}, ${viewer.requestId}, NULL)`, [])
    const checked = []
    const result = await swap(request('two', c), async url => { checked.push(url); return url })
    assert.deepEqual(checked, [c, a])
    assert.equal(result.url, a)
    assert.deepEqual(await queued(), [b, c])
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
    const backup = await swap(loser)
    assert.ok(![a, b, c].includes(backup.url))
    assert.equal((await pending()).url, c)
  })

  test('rejection and failed review leave the link and receipts untouched', async () => {
    const original = await pending()
    for (const status of [422, 503]) {
      const deny = async () => { throw new ReviewError(status, 'denied') }
      await assert.rejects(swap(request('first', a), deny), { status })
    }
    await assert.rejects(swap(request('first', 'https://strangerlinks.online/'), assert.fail), { code: 'self_link' })
    assert.deepEqual(await pending(), original)
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])
  })

  test('a previously excluded domain reaches review and can enter the queue on approval', async () => {
    const link = 'https://maps.google.com/'
    const checked = []
    const result = await swap(request('first', link), async url => {
      checked.push(url)
      return url
    })
    assert.equal(checked[0], link)
    assert.equal(result.url, seed)
    assert.equal((await pending()).url, link)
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

  test('a reported URL is stopped before a redirect or sampled image is fetched', async t => {
    const original = await pending()
    await sql`INSERT INTO quarantine (url) VALUES (${b})`
    const dns = t.mock.method(globalThis, 'fetch', async () => Response.json({
      Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }]
    }))
    for (const via of ['redirect', 'image', 'image redirect']) {
      const paths = []
      const review = (url, options) => moderate(url, {
        ...options, apiKey: 'fixture', fetchModel: assert.fail,
        resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
        request(config, resolve) {
          paths.push(config.path)
          const redirect = via === 'redirect' || config.path === '/art.gif'
          const src = via === 'image' ? b : '/art.gif'
          const response = Readable.from([Buffer.from('<img src="' + src + '">')])
          response.statusCode = redirect ? 302 : 200
          response.headers = redirect ? { location: b + '?utm_source=share' } : { 'content-type': 'text/html' }
          resolve(response)
          return response
        }
      })
      await assert.rejects(swap(request('first', a), review), { status: 422, message: /reported/ })
      assert.deepEqual(paths, via === 'image redirect' ? ['/maps', '/art.gif'] : ['/maps'])
      assert.deepEqual(await pending(), original)
    }
    assert.equal(dns.mock.callCount(), 4)
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])
  })

  test('an unavailable quarantine check stops the review before fetching a second URL', async t => {
    const original = await pending()
    const dns = t.mock.method(globalThis, 'fetch', assert.fail)
    const failLookup = (strings, ...values) => {
      if (strings[0].startsWith('SELECT 1 FROM quarantine')) throw new Error('database offline')
      return sql(strings, ...values)
    }
    await assert.rejects(exchange(failLookup, request('first', a), async (url, options) => {
      await options.checkUrl(b)
      return url
    }), { status: 503, message: 'We couldn’t finish the swap just now. Please try again.' })
    assert.equal(dns.mock.callCount(), 0)
    assert.deepEqual(await pending(), original)
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])
  })

  test('failed device, content or discovery checks cannot commit a swap or create a receipt', async () => {
    const original = await pending()
    const next = request('first', a)
    for (const failure of ['unsafe', 'cant_tell', 'outage', 'offensive', 'routine_info']) {
      const calls = []
      const reachesGPT = failure === 'offensive' || failure === 'routine_info'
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
            const choice = reachesGPT ? 'safe' : failure
            return Response.json({ answers: { device: { type: 'choice', choice } } })
          }
          const content = JSON.stringify({ assessment: failure === 'routine_info'
            ? { activity: 'routine_info', verdict: 'pg', reason: 'none' }
            : { activity: 'collection', verdict: 'not_pg', reason: 'offensive' } })
          return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
        }
      })), { status: failure === 'outage' ? 503 : 422 })
      assert.equal(calls.length, reachesGPT ? 2 : 1)
      assert.deepEqual(await pending(), original)
      assert.deepEqual(await sql`SELECT * FROM receipts`, [])
    }
  })

  test('a rendered submission still requires two approvals before any database write', async () => {
    const original = await pending()
    const before = await queued()
    const { default: sharp } = await import('sharp')
    const screenshot = await sharp({ create: { width: 800, height: 600, channels: 3, background: 'white' } })
      .jpeg().toBuffer()
    for (const failure of ['unsafe', 'uncertain', 'browser']) {
      const next = { ...request('visitor', a), apiKey: 'fixture', renderPage: async () => {
        if (failure === 'browser') throw new Error('Disconnected')
        return { screenshot, text: 'This is an atlas of our world.', html: '<main>An atlas</main>' }
      } }
      await assert.rejects(swap(next, (url, options) => moderate(url, {
        ...options, checkUrl: checkDomain,
        resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
        request(config, resolve) {
          const response = Readable.from([Buffer.from('<main></main>')])
          response.statusCode = 200
          response.headers = { 'content-type': 'text/html' }
          resolve(response)
          return response
        },
        fetchModel: async endpoint => {
          if (endpoint.endsWith('/decisions')) {
            const choice = failure === 'unsafe' ? 'unsafe' : 'safe'
            return Response.json({ answers: { device: { type: 'choice', choice } } })
          }
          const content = JSON.stringify({ assessment: { activity: 'unclear', verdict: 'cant_tell', reason: 'insufficient' } })
          return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
        }
      })), { status: failure === 'browser' ? 503 : 422 })
      assert.deepEqual(await pending(), original)
      assert.deepEqual(await queued(), before)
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

  test('an exhausted recovery pool advances past a reported link without handing it off', async () => {
    await sql`INSERT INTO quarantine (url) VALUES
      (${seed}), ('https://www.gutenberg.org/'), ('https://www.fourmilab.ch/earthview/')`
    const next = request('first', a)
    await assert.rejects(swap(next), {
      status: 409, message: /reported waiting link was removed/
    })
    assert.equal((await pending()).url, a)
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])

    assert.equal((await swap(request('second', b))).url, a)
    assert.equal((await pending()).url, b)
  })

  test('recovery consumes just the reported oldest pick and preserves newer submissions', async () => {
    const first = request('one', a)
    await swap(first)
    await vote(first, -1)
    await swap(request('one', b))
    assert.deepEqual(await queued(), [a, b])
    const next = request('two', c)
    await sql`INSERT INTO quarantine (url) VALUES (${a})`
    await assert.rejects(swap(next, async url => {
      if (url === c) return url
      throw new ReviewError(503, 'reviewer unavailable')
    }), { status: 503 })
    assert.deepEqual(await queued(), [a, b])
    await sql`INSERT INTO quarantine (url) VALUES
      ('https://www.firstsounds.org/'), ('https://www.gutenberg.org/'), ('https://www.fourmilab.ch/earthview/')`
    await assert.rejects(swap(next), { status: 409, code: 'advanced' })
    assert.deepEqual(await queued(), [b, c])
    assert.deepEqual(await sql`SELECT * FROM receipts WHERE visitor = ${next.visitor}`, [])
  })

  test('a first contribution accepted during quarantine recovery earns a card without a handoff', async () => {
    const first = request('one', a)
    await swap(first)
    await vote(first, -1)
    await swap(request('one', b))
    const next = request('recovery', 'https://recovery-gallery.net/')
    await sql`INSERT INTO quarantine (url) VALUES
      (${a}), ('https://www.firstsounds.org/'), ('https://www.gutenberg.org/'), ('https://www.fourmilab.ch/earthview/'), (${seed})
      ON CONFLICT DO NOTHING`
    await assert.rejects(swap(next), { status: 409, code: 'advanced', reward: { host: 'recovery-gallery.net', number: 2 } })
    await assert.rejects(swap(next), error => error.code === 'duplicate' && !error.reward)
    assert.deepEqual(await sql`SELECT * FROM receipts WHERE visitor = ${next.visitor}`, [])
  })

  test('the locked recovery check refuses stale revisions or a pick with no report', async () => {
    const next = request('one', a)
    const { revision } = await pending()
    const recover = expected => sql`SELECT * FROM exchange_site(${next.visitor}, ${next.requestId},
      ${a}, ${expected}, ${a}, false)`
    assert.equal((await recover(revision))[0].outcome, 'retry')
    await sql`INSERT INTO quarantine (url) VALUES (${seed})`
    assert.equal((await recover(Number(revision) + 1))[0].outcome, 'retry')
    assert.deepEqual(await queued(), [seed])
    assert.deepEqual(await sql`SELECT * FROM receipts`, [])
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

  test('only the recipient can report a site and quarantine prevents delivery or resubmission', async () => {
    const first = request('first', a)
    await swap(first)
    await report(sql, first.visitor, first.requestId)
    const second = request('second', b)
    assert.equal((await swap(second)).url, a)
    await swap(request('third', a))
    await assert.rejects(report(sql, visitorHash('first'), second.requestId), { status: 404 })
    assert.deepEqual(await report(sql, second.visitor, second.requestId), { reported: true })
    await assert.rejects(swap(second), { status: 422, message: /earlier swap was reported/ })
    await assert.rejects(swap(request('fourth', a), assert.fail), { status: 422, message: /reported and is blocked/ })
    const backup = await swap(request('fourth', c))
    assert.ok(![a, c, seed].includes(backup.url))
    assert.equal((await pending()).url, c)
  })

  test('a report during review distinguishes a blocked redirect from a blocked replay', async () => {
    await swap(request('first', a))
    const second = request('second', b)
    await assert.rejects(swap(second, async url => {
      if (url === b) {
        await swap(second)
        await report(sql, second.visitor, second.requestId)
      }
      return url
    }), { status: 503, message: /earlier swap was reported/ })
    const before = await pending()
    await assert.rejects(swap(request('third', c), async () => a), {
      status: 422, message: /reported and is blocked/
    })
    assert.deepEqual(await pending(), before)
  })
})
