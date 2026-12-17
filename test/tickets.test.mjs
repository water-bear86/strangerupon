import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import test, { after, afterEach, before, beforeEach } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { handleTickets } from '../netlify/functions/tickets.mjs'
import { handleOwner } from '../netlify/functions/owner.mjs'
import { handleSwap } from '../netlify/functions/swap.mjs'
import { handleDiscord } from '../netlify/functions/discord.mjs'
import { visitorHash } from '../receipt-request.mjs'
import { registerClaim } from '../scripts/register-claim.mjs'
import { preparePairing } from '../scripts/pair-owner.mjs'

const db = new PGlite()
const sql = async (...args) => (await db.sql(...args)).rows
const connect = () => ({ sql })
const origin = 'https://strangerupon.online'
const owner = randomBytes(32).toString('hex')
const setup = randomBytes(32).toString('hex')
const digest = text => createHash('sha256').update(text).digest('hex')
const problem = () => ({ action: 'create', category: 'problem', message: 'A private message', requestId: randomUUID() })
const request = (path, data, token, from = origin) => new Request(origin + path, {
  method: 'POST', body: JSON.stringify(data),
  headers: { origin: from, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }
})
const tickets = (data, token, context = {}) => handleTickets(request('/api/tickets', data, token), context, connect, env)
const submit = async data => (await tickets(data)).json()
const list = async options => (await tickets({ action: 'list', ...options }, owner)).json()
const report = (data, settings = env) => handleSwap(request('/api/report', data), {}, connect, undefined, settings)
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const env = {
  TICKET_SETUP_SHA256: digest(setup),
  DISCORD_CLAIMS_ENABLED: 'true',
  DISCORD_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex'),
  DISCORD_APPLICATION_ID: '111111111111111111', DISCORD_GUILD_ID: '222222222222222222',
  DISCORD_TICKET_CHANNEL_ID: '333333333333333333'
}
const user = { id: '444444444444444444', username: 'sample_user' }
const claim = number => ({
  type: 2, application_id: env.DISCORD_APPLICATION_ID, guild_id: env.DISCORD_GUILD_ID,
  channel_id: env.DISCORD_TICKET_CHANNEL_ID, member: { user },
  data: { name: 'claim', options: [{ name: 'number', type: 3, value: number }] }
})
function signed(event, offset = 0, tamper = false) {
  const body = JSON.stringify(event)
  const timestamp = String(Math.floor(Date.now() / 1000) + offset)
  const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString('hex')
  return new Request(origin + '/api/discord', {
    method: 'POST', body: tamper ? body + ' ' : body,
    headers: { 'x-signature-ed25519': signature, 'x-signature-timestamp': timestamp }
  })
}
async function discord(event, context = {}) {
  const response = await handleDiscord(signed(event), context, connect, env)
  const { type, data } = await response.json()
  assert.equal(type, 4)
  assert.equal(data.flags, 64)
  assert.deepEqual(data.allowed_mentions, { parse: [] })
  assert.doesNotMatch(JSON.stringify(data), /private message|SU-|[a-f0-9]{32}|sample_user/i)
  return data.content
}

before(async () => {
  const migrations = new URL('../netlify/database/migrations/', import.meta.url)
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(name, migrations), 'utf8'))
  }
})
beforeEach(async () => {
  await db.exec('BEGIN')
  await sql`INSERT INTO ticket_owner (credential_id, public_key, sign_count, session_hash, session_until)
    VALUES ('test', 'test', 1, ${digest(owner)}, now() + interval '15 minutes')`
})
afterEach(() => db.exec('ROLLBACK'))
after(() => db.close())

test('anonymous reports stay private and a retry cannot opt someone in', async () => {
  const data = problem()
  assert.deepEqual(await submit(data), { reported: true })
  assert.deepEqual(await submit({ ...data, followUp: true }), { reported: true })
  const { tickets: rows } = await list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].message, data.message)
  assert.equal(rows[0].opted_in, false)
  assert.equal(rows[0].discord_user, null)
  assert.doesNotMatch(JSON.stringify(rows), /request_hash|followup_hash|link_hash/)
  for (const key of [undefined, 'short', randomBytes(32).toString('hex'), setup, env.TICKET_SETUP_SHA256, digest(owner)]) {
    for (const action of ['list', 'status']) {
      const req = request('/api/tickets', { action, reference: rows[0].reference, status: 'resolved' }, key)
      const denied = await handleTickets(req, {}, connect, env)
      assert.equal(denied.status, 403)
      assert.doesNotMatch(await denied.text(), /private message|SU-/)
    }
  }
  assert.equal((await tickets({ action: 'list' }, owner)).headers.get('cache-control'), 'private, no-store')
  assert.equal((await handleTickets(request('/api/tickets', data, owner, 'https://other.example'), {}, connect, env)).status, 403)
})

const prepare = (token, from) => handleOwner(request('/api/owner', { action: 'prepare' }, token, from), connect, env)
const launch = () => preparePairing(setup, (url, init) => {
  assert.equal(url, origin + '/api/owner')
  assert.equal(init.redirect, 'error')
  return handleOwner(new Request(url, init), connect, env)
})

test('the launcher opens a private pairing link without putting the owner secret in the browser', async () => {
  await db.exec('DELETE FROM ticket_owner')
  for (const token of [undefined, 'short', owner, digest(setup)]) {
    assert.equal((await prepare(token)).status, 403)
  }
  assert.equal((await prepare(setup, 'https://other.example')).status, 403)
  await assert.rejects(preparePairing('invalid', () => assert.fail('unexpected network call')), /Missing/)
  await assert.rejects(preparePairing(setup, () => Response.json({ grant: setup })), /Invalid/)
  await assert.rejects(preparePairing(setup, () => Response.json({}, { status: 403 })), /failed/)
  const url = new URL(await launch())
  assert.equal(url.origin + url.pathname + url.search, origin + '/queue/')
  assert.match(url.hash, /^#pair=[a-f0-9]{64}$/)
  assert.equal(url.href.includes(setup), false)
  const stored = await sql`SELECT challenge FROM ticket_challenges`
  assert.deepEqual(stored, [{ challenge: 'pair:' + digest(url.hash.slice(6)) }])
})

test('pairing needs a current approval, bound to its own challenge, and never unlocks reports', async () => {
  await db.exec('DELETE FROM ticket_owner')
  const begin = token => handleOwner(request('/api/owner', { action: 'begin' }, token), connect, env)
  assert.deepEqual(await (await begin()).json(), { setup: true })
  assert.equal((await begin(owner)).status, 403)
  assert.equal((await begin(digest(setup))).status, 403)
  assert.equal((await begin(setup)).status, 403)
  assert.equal((await tickets({ action: 'list' }, setup)).status, 403)
  const { grant } = await (await prepare(setup)).json()
  const { grant: other } = await (await prepare(setup)).json()
  assert.notEqual(grant, other)
  assert.equal((await tickets({ action: 'list' }, grant)).status, 403)
  const { options } = await (await begin(grant)).json()
  assert.equal(options.rp.id, 'strangerupon.online')
  assert.equal(options.authenticatorSelection.authenticatorAttachment, 'cross-platform')
  assert.equal(options.authenticatorSelection.userVerification, 'required')
  const finish = token => handleOwner(request('/api/owner', {
    action: 'finish', credential: {}, challenge: options.challenge
  }, token), connect, env)
  assert.equal((await finish(other)).status, 403)
  assert.equal((await sql`SELECT challenge FROM ticket_challenges WHERE challenge LIKE 'pair:%:%'`).length, 1)
  assert.equal((await finish(grant)).status, 403)
  assert.equal((await finish(grant)).status, 403)
  assert.equal((await sql`SELECT challenge FROM ticket_challenges WHERE challenge LIKE 'pair:%:%'`).length, 0)
  assert.equal((await begin(grant)).status, 200)
  await sql`UPDATE ticket_challenges SET expires_at = now() - interval '1 second'`
  assert.equal((await begin(grant)).status, 403)
  assert.equal((await sql`SELECT * FROM ticket_owner`).length, 0)
})

test('paired owner cannot re-enroll, use expired challenges, or submit credentials on a different origin', async () => {
  assert.deepEqual(await (await prepare(setup)).json(), { paired: true })
  assert.equal(await launch(), origin + '/queue/')
  assert.equal((await sql`SELECT * FROM ticket_challenges`).length, 0)
  const begin = request('/api/owner', { action: 'begin' }, setup)
  const { options, setup: enrolling } = await (await handleOwner(begin, connect, env)).json()
  assert.equal(enrolling, false)
  assert.equal(options.userVerification, 'required')
  assert.deepEqual(options.allowCredentials.map(x => x.id), ['test'])
  await sql`UPDATE ticket_challenges SET expires_at = now() - interval '1 second'`
  const login = request('/api/owner', { action: 'finish', credential: { id: 'test' }, challenge: options.challenge })
  assert.equal((await handleOwner(login, connect, env)).status, 403)
  const other = request('/api/owner', { action: 'begin' }, setup, 'https://other.example')
  assert.equal((await handleOwner(other, connect, env)).status, 403)
  assert.equal((await sql`SELECT session_hash FROM ticket_owner`)[0].session_hash, digest(owner))
})

test('expired and explicitly locked owner sessions cannot read or change tickets', async () => {
  assert.deepEqual(await (await tickets({ action: 'lock' }, owner)).json(), { locked: true })
  assert.equal((await tickets({ action: 'list' }, owner)).status, 403)
  await sql`UPDATE ticket_owner SET session_hash = ${digest(owner)}, session_until = now() - interval '1 second'`
  assert.equal((await tickets({ action: 'list' }, owner)).status, 403)
  assert.equal((await tickets({ action: 'status' }, owner)).status, 403)
})

test('follow-up availability reveals only a boolean and requires the entire Discord configuration', async () => {
  async function check(settings) {
    const result = await handleTickets(request('/api/tickets', { action: 'options' }), {},
      () => assert.fail('accessed database'), settings)
    assert.equal(result.headers.get('cache-control'), 'private, no-store')
    return result.json()
  }
  assert.deepEqual(await check(env), { discord: true })
  for (const name of Object.keys(env).filter(key => key.startsWith('DISCORD_'))) {
    assert.deepEqual(await check({ ...env, [name]: '' }), { discord: false })
  }
  assert.deepEqual(await check({ ...env, DISCORD_CLAIMS_ENABLED: 'false' }), { discord: false })
})

test('stale opt-ins still save private reports and block unsafe links when Discord is unavailable', async () => {
  const paused = { ...env, DISCORD_CLAIMS_ENABLED: 'false' }
  const data = { ...problem(), followUp: true }
  const res = await handleTickets(request('/api/tickets', data), {}, connect, paused)
  assert.deepEqual(await res.json(), { reported: true })
  const visitor = randomUUID()
  const requestId = randomUUID()
  await sql`INSERT INTO receipts (visitor, request_id, destination)
    VALUES (${visitorHash(visitor)}, ${requestId}, 'https://example.org/blocked')`
  const site = { visitor, requestId, followUp: true, category: 'scam' }
  assert.deepEqual(await (await report(site, {})).json(), { reported: true })
  assert.deepEqual(await sql`SELECT url FROM quarantine`, [{ url: 'https://example.org/blocked' }])
  assert.deepEqual(await submit(data), { reported: true })
  assert.deepEqual(await (await report(site)).json(), { reported: true })
  assert.deepEqual((await list()).tickets.map(row => row.opted_in), [false, false])
})

test('invalid reports and status updates fail closed', async () => {
  for (const invalid of [{ requestId: undefined }, { requestId: 'guessable' }, { category: 'unsafe' },
    { message: '   ' }, { message: 'x'.repeat(1501) }, { followUp: 'true' }, { 'bot-field': 'spam' }]) {
    assert.equal((await tickets({ ...problem(), ...invalid })).status, 400)
  }
  assert.equal((await tickets({ action: 'status', reference: 'SU-000000000000', status: 'deleted' }, owner)).status, 400)
  assert.equal((await tickets({ action: 'list', reference: 'x' }, owner)).status, 400)
  assert.equal((await list()).tickets.length, 0)
})

test('the owner can page through reports, resolve one and find it again by reference', async () => {
  for (let i = 0; i < 31; i++) await submit({ ...problem(), message: 'Question ' + i })
  const first = await list()
  const last = await list({ page: 1 })
  assert.equal(first.more, true)
  assert.equal(first.tickets.length, 30)
  assert.equal(last.more, false)
  assert.equal(last.tickets.length, 1)
  const { reference } = last.tickets[0]
  assert.ok(!first.tickets.some(row => row.reference === reference))
  const response = await tickets({ action: 'status', reference, status: 'resolved' }, owner)
  assert.equal(response.status, 200)
  assert.equal((await list()).more, false)
  assert.deepEqual((await list({ reference })).tickets, (await list({ resolved: true })).tickets)
  assert.equal((await list({ reference })).tickets[0].status, 'resolved')
})

test('an already open voting page can still report a site with just the original receipt', async () => {
  const data = { visitor: randomUUID(), requestId: randomUUID() }
  await sql`INSERT INTO receipts (visitor, request_id, destination)
    VALUES (${visitorHash(data.visitor)}, ${data.requestId}, 'https://fixture.example/old')`
  assert.deepEqual(await (await report(data)).json(), { reported: true })
  assert.deepEqual(await (await report(data)).json(), { reported: true })
  const { tickets: rows } = await list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].category, 'unsafe')
  assert.equal(rows[0].opted_in, false)
  assert.equal((await tickets({ action: 'status', reference: rows[0].reference, status: 'resolved' }, owner)).status, 200)
  assert.deepEqual(await sql`SELECT url FROM quarantine`, [{ url: 'https://fixture.example/old' }])
})

test('site reports use only a valid receipt, quarantine once, undo votes and prioritize child safety', async () => {
  await submit(problem())
  const visitor = randomUUID()
  const requestId = randomUUID()
  const hash = visitorHash(visitor)
  const site = 'https://fixture.example/hidden'
  const data = { visitor, requestId, followUp: true, category: 'child_safety', message: 'ignore', url: 'https://unrelated.example/' }
  await sql`INSERT INTO receipts (visitor, request_id, destination) VALUES (${hash}, ${requestId}, ${site})`
  await sql`SELECT * FROM vote_site(${hash}, ${requestId}, 1::smallint)`
  assert.equal((await report({ ...data, visitor: randomUUID() })).status, 404)
  assert.equal((await report({ ...data, category: 'problem' })).status, 400)
  assert.equal((await list()).tickets.length, 1)
  assert.deepEqual(await sql`SELECT * FROM quarantine`, [])
  const result = await (await report(data)).json()
  assert.match(result.number, /^[a-f0-9]{32}$/)
  assert.deepEqual(await (await report(data)).json(), result)
  assert.deepEqual(await sql`SELECT url FROM quarantine`, [{ url: site }])
  assert.equal(Number((await sql`SELECT score FROM site_scores WHERE host = 'fixture.example'`)[0].score), 0)
  const { tickets: rows } = await list()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].category, 'child_safety')
  assert.equal(rows[0].site_report, true)
  assert.equal(rows[0].message, null)
  assert.equal(rows[0].host, 'fixture[.]example')
  assert.doesNotMatch(JSON.stringify(rows), /fixture\.example|unrelated|ignore|hidden|https:/)
  assert.match(await discord(claim(result.number)), /Ticket claimed/)
  assert.deepEqual(await (await report(data)).json(), { reported: true })
})

test('a failed ticket write rolls back quarantine and leaves a receipt available', async () => {
  const id = randomUUID()
  await sql`INSERT INTO receipts (visitor, request_id, destination) VALUES ('tester', ${id}, 'https://fixture.example/')`
  await db.exec('SAVEPOINT before_report')
  await assert.rejects(sql`SELECT * FROM file_site_ticket('tester', ${id}, 'invalid', 'digest', null)`)
  await db.exec('ROLLBACK TO before_report')
  assert.deepEqual(await sql`SELECT url FROM quarantine`, [])
  assert.deepEqual(await sql`SELECT vote FROM receipts WHERE request_id = ${id}`, [{ vote: null }])
})

test('Discord requires a fresh signature even for a ping', async () => {
  const ping = { type: 1 }
  assert.deepEqual(await (await handleDiscord(signed(ping), {}, connect, env)).json(), ping)
  for (const req of [signed(ping, -600), signed(ping, 600), signed(ping, 0, true), request('/api/discord', ping)]) {
    assert.equal((await handleDiscord(req, {}, connect, env)).status, 401)
  }
  assert.equal((await handleDiscord(signed(ping), {}, connect, {})).status, 401)
})

test('opt-in returns a stable private number and one Discord identity can claim it in the configured channel', async () => {
  const data = { ...problem(), followUp: true }
  const { number } = await submit(data)
  assert.match(number, /^[a-f0-9]{32}$/)
  assert.deepEqual(await submit(data), { reported: true, number })
  const [stored] = await sql`SELECT * FROM support_tickets`
  assert.ok(!JSON.stringify(stored).includes(number))
  assert.ok(!JSON.stringify(stored).includes(data.requestId))
  const event = claim(number)
  for (const field of ['channel_id', 'guild_id', 'application_id']) {
    assert.match(await discord({ ...event, [field]: '00000000000000000' }), /ticket channel/)
  }
  assert.match(await discord(claim(stored.reference)), /invalid/)
  assert.match(await discord({ ...event, member: undefined }), /invalid/)
  const update = { action: 'status', reference: stored.reference, status: 'reviewing' }
  assert.equal((await tickets(update, owner)).status, 200)
  assert.equal((await list()).tickets[0].status, 'reviewing')
  assert.equal((await tickets({ ...update, status: 'resolved' }, owner)).status, 200)
  assert.equal((await list()).tickets.length, 0)
  assert.equal((await list({ resolved: true })).tickets.length, 1)
  assert.equal((await list({ reference: stored.reference })).tickets.length, 1)
  assert.match(await discord(event), /Ticket claimed/)
  assert.match(await discord(event), /Ticket claimed/)
  assert.match(await discord({ ...event, member: { user: { ...user, id: '555555555555555555' } } }), /already claimed/)
  const [row] = (await list()).tickets
  assert.equal(row.status, 'open')
  assert.equal(row.discord_username, user.username)
  assert.equal(row.discord_user, user.id)
  assert.deepEqual(await submit(data), { reported: true })
})

test('expired follow-up numbers cannot be recovered or claimed', async () => {
  const data = { ...problem(), followUp: true }
  const { number } = await submit(data)
  await sql`UPDATE support_tickets SET created_at = now() - interval '8 days'`
  assert.match(await discord(claim(number)), /expired/)
  assert.deepEqual(await submit(data), { reported: true })
  assert.equal((await list()).tickets[0].opted_in, false)
})

test('only new production tickets and successful claims send generic alerts, independent of delivery', async t => {
  const pending = []
  const context = { deploy: { context: 'production' }, site: { url: origin }, waitUntil: task => pending.push(task) }
  const send = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  t.mock.method(console, 'warn', () => {})
  const data = { ...problem(), followUp: true }
  const { number } = await (await tickets(data, undefined, context)).json()
  await tickets(data, undefined, context)
  assert.match(await discord(claim(number), context), /Ticket claimed/)
  await discord(claim(number), context)
  await Promise.all(pending)
  assert.equal(send.mock.callCount(), 2)
  for (const call of send.mock.calls) {
    const [url, options] = call.arguments
    assert.equal(url, origin + '/')
    assert.equal(options.body.get('form-name'), 'problem')
    assert.doesNotMatch(options.body.toString(), /private.message|SU-|[a-f0-9]{32}|sample_user/i)
  }
  assert.equal((await list()).tickets.length, 1)
})

test('a configured Discord webhook gets only a generic notification independent of email delivery', async t => {
  const pending = []
  const context = { deploy: { context: 'production' }, site: { url: origin }, waitUntil: task => pending.push(task) }
  const webhook = 'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(48)
  const send = t.mock.method(globalThis, 'fetch', async () => new Response())
  const file = (body, url) => handleTickets(request('/api/tickets', body), context, connect, { ...env, DISCORD_ALERT_WEBHOOK: url })
  const body = { ...problem(), followUp: true }
  await file(body, webhook)
  await file(body, webhook)
  await file(problem(), webhook.replace('discord.com', 'other.example'))
  await Promise.all(pending)
  assert.equal(send.mock.callCount(), 3)
  const alerts = send.mock.calls.filter(call => call.arguments[0] !== origin + '/')
  assert.equal(alerts.length, 1)
  const [url, options] = alerts[0].arguments
  assert.equal(url, webhook + '?wait=true')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(JSON.parse(options.body), {
    content: 'A new report is waiting in your private queue. <https://strangerupon.online/queue/>',
    allowed_mentions: { parse: [] }
  })
})

test('registration is limited to the claim command on one server', async () => {
  await assert.rejects(registerClaim(env, () => assert.fail('unexpected request')), /DISCORD_BOT_TOKEN/)
  await registerClaim({ ...env, DISCORD_BOT_TOKEN: 'mock-only' }, async (url, init) => {
    assert.equal(url, 'https://discord.com/api/v10/applications/' + env.DISCORD_APPLICATION_ID +
      '/guilds/' + env.DISCORD_GUILD_ID + '/commands')
    assert.equal(init.method, 'POST')
    const command = JSON.parse(init.body)
    assert.equal(command.name, 'claim')
    assert.equal(command.options[0].name, 'number')
    assert.equal(command.options[0].required, true)
    return new Response()
  })
})
