import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test, { after, afterEach, before, beforeEach } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const sql = async (...args) => (await db.sql(...args)).rows
const migration = name => readFile(new URL('../netlify/database/migrations/' + name + '.sql', import.meta.url), 'utf8')
const vote = (visitor, id, choice) => sql`SELECT * FROM vote_site(${visitor}, ${id}, ${choice}::smallint)`
const report = async (visitor, id) => (await sql`SELECT report_site(${visitor}, ${id}) AS ok`)[0].ok
const swap = async (visitor, id, url, revision) =>
  (await sql`SELECT * FROM exchange_site(${visitor}, ${id}, ${url}, ${revision}, NULL)`)[0]
const a = 'https://museum.org/paintings?a=1'
const b = 'https://museum.org/sculpture'
const c = 'https://other.org/maps'

before(async () => {
  await db.exec(await migration('20261213110600_exchange'))
  await db.exec(await migration('20261213161500_hits'))
  // Simulate an existing site with multiple swaps before the upgrade.
  await sql`INSERT INTO receipts (visitor, request_id, destination, created_at) VALUES
    ('returning', gen_random_uuid(), ${a}, now() - interval '2 hours'),
    ('returning', gen_random_uuid(), ${b}, now() - interval '1 hour'),
    ('reported', gen_random_uuid(), ${a}, now() - interval '2 hours'),
    ('reported', gen_random_uuid(), 'https://blocked.org/', now() - interval '1 hour'),
    ('expired', gen_random_uuid(), ${c}, now() - interval '2 days')`
  await sql`INSERT INTO quarantine (url) VALUES ('https://blocked.org/')`
  await db.exec(await migration('20261213162500_votes'))
  await db.exec(await migration('20261215130000_discoveries'))
  await db.exec(await migration('20261216190000_quarantine_recovery'))
  await db.exec(await migration('20261216193000_report_review'))
})
beforeEach(() => db.exec('BEGIN'))
afterEach(() => db.exec('ROLLBACK'))
after(() => db.close())

test('the migration requires only a current, unreported last swap', async () => {
  assert.deepEqual(await sql`SELECT visitor, destination FROM receipts WHERE vote IS NULL`,
    [{ visitor: 'returning', destination: b }])
  assert.deepEqual(await sql`SELECT * FROM site_scores`, [])
})

test('the database gate preserves replay and the waiting link until a vote clears it', async () => {
  const first = randomUUID()
  const next = randomUUID()
  const initial = await swap('one', first, a, 1)
  assert.equal(initial.outcome, 'ok')
  assert.deepEqual(await swap('one', first, a, 1), initial)
  assert.equal((await swap('one', next, c, 2)).outcome, 'vote')
  assert.deepEqual(await swap('two', randomUUID(), b, 2), { outcome: 'ok', destination: a })
  assert.deepEqual(await swap('one', next, c, 3), { outcome: 'vote', destination: null })
  assert.deepEqual(await sql`SELECT url, revision FROM waiting`, [{ url: b, revision: 3 }])
  assert.deepEqual(await sql`SELECT * FROM receipts WHERE request_id = ${next}`, [])
  await vote('one', first, -1)
  assert.deepEqual(await swap('one', next, c, 3), { outcome: 'ok', destination: b })
})

test('one contribution per receipt, grouped by host, with signed edits and durable totals', async () => {
  const id = randomUUID()
  const other = randomUUID()
  await sql`INSERT INTO receipts (visitor, request_id, destination) VALUES
    ('one', ${id}, ${a}), ('two', ${other}, ${b})`
  const repeated = await Promise.all(Array.from({ length: 5 }, () => vote('one', id, 1)))
  for (const result of repeated) assert.deepEqual(result, [{ host: 'museum.org', vote: 1, score: '1' }])
  assert.equal((await vote('one', id, -1))[0].score, '-1')
  assert.equal((await vote('two', other, 1))[0].score, '0')
  assert.equal((await vote('one', id, 1))[0].score, '2')
  await sql`UPDATE receipts SET created_at = now() - interval '1 day' WHERE visitor IN ('one', 'two')`
  assert.deepEqual(await vote('one', id, -1), [])
  assert.equal(await report('two', other), false)
  await sql`DELETE FROM receipts WHERE visitor IN ('one', 'two')`
  assert.deepEqual(await sql`SELECT * FROM site_scores`, [{ host: 'museum.org', score: 2 }])
})

test('invalid choices, forged and expired receipts cannot change scores or create reports', async () => {
  const id = randomUUID()
  await sql`INSERT INTO receipts (visitor, request_id, destination) VALUES ('one', ${id}, ${c})`
  for (const choice of [null, 0, 2, -2]) assert.deepEqual(await vote('one', id, choice), [])
  assert.deepEqual(await vote('two', id, 1), [])
  assert.deepEqual(await vote('one', randomUUID(), 1), [])
  assert.equal(await report('two', id), false)
  assert.deepEqual(await sql`SELECT * FROM site_scores`, [])
  assert.deepEqual(await sql`SELECT * FROM quarantine WHERE url = ${c}`, [])
  assert.deepEqual(await sql`SELECT * FROM site_reports WHERE url = ${c}`, [])
  assert.equal((await swap('one', randomUUID(), b, 1)).outcome, 'vote')
  await sql`UPDATE receipts SET created_at = now() - interval '2 days' WHERE visitor = 'one'`
  assert.equal((await swap('one', randomUUID(), b, 1)).outcome, 'ok')
})

test('a report suppresses only its visitor, expires, and never creates global quarantine', async () => {
  for (const rating of [null, 1, -1]) {
    const visitor = 'user' + rating
    const id = randomUUID()
    const url = a + '&test=' + rating
    await sql`INSERT INTO receipts (visitor, request_id, destination) VALUES (${visitor}, ${id}, ${url})`
    if (rating) await vote(visitor, id, rating)
    assert.equal(await report(visitor, id), true)
    assert.equal(await report(visitor, id), true)
    assert.deepEqual(await vote(visitor, id, 1), [])
    assert.deepEqual(await sql`SELECT url, request_id, status FROM site_reports WHERE visitor = ${visitor}`,
      [{ url, request_id: id, status: 'pending' }])
    assert.equal((await sql`SELECT site_suppressed(${visitor}, ${url}) AS blocked`)[0].blocked, true)
    assert.equal((await sql`SELECT site_suppressed('another', ${url}) AS blocked`)[0].blocked, false)
    assert.deepEqual(await sql`SELECT url FROM quarantine WHERE url = ${url}`, [])
    assert.deepEqual(await sql`SELECT vote FROM receipts WHERE request_id = ${id}`, [{ vote: 0 }])
    assert.deepEqual(await sql`SELECT * FROM site_scores WHERE score <> 0`, [])
  }
  const reported = a + '&test=null'
  await sql`UPDATE site_reports
    SET reported_at = now() - interval '31 days', expires_at = now() - interval '1 day'
    WHERE visitor = 'usernull' AND url = ${reported}`
  assert.equal((await sql`SELECT site_suppressed('usernull', ${reported}) AS blocked`)[0].blocked, false)
  assert.equal((await swap('usernull', randomUUID(), b, 1)).outcome, 'ok')
})

test('legacy global quarantine is bounded by its expiry', async () => {
  await sql`INSERT INTO quarantine (url) VALUES (${c})`
  assert.equal((await sql`SELECT site_quarantined(${c}) AS blocked`)[0].blocked, true)
  await sql`UPDATE quarantine SET expires_at = now() - interval '1 second' WHERE url = ${c}`
  assert.equal((await sql`SELECT site_quarantined(${c}) AS blocked`)[0].blocked, false)
})
