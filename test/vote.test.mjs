import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { castVote, config } from '../netlify/functions/vote.mjs'

const origin = 'https://strangerlinks.test'
const headers = { origin, 'content-type': 'application/json' }
const ids = { visitor: randomUUID(), requestId: randomUUID() }
const request = (changes = {}, options = {}) => new Request(origin + '/api/vote', {
  method: 'POST', headers, body: JSON.stringify({ ...ids, vote: 1, ...changes }), ...options
})

test('vote endpoint rejects cross-site requests, non-JSON bodies and invalid votes before querying', async () => {
  assert.equal(config.path, '/api/vote')
  assert.equal(config.method, 'POST')
  let connections = 0
  const status = async req => (await castVote(req, () => { connections++ })).status
  for (const options of [
    { method: 'GET', body: undefined }, { headers: { ...headers, origin: origin + '.other.test' } },
    { headers: { origin, 'content-type': 'text/plain' } }, { headers: { 'content-type': 'application/json' } }
  ]) assert.equal(await status(request({}, options)), 403)
  for (const vote of [undefined, null, 0, 2, -2, '1', '-1', true, [1]]) {
    assert.equal(await status(request({ vote })), 400)
  }
  assert.equal(await status(request({ visitor: 'bad-id' })), 400)
  assert.equal(await status(request({ requestId: 'bad-id' })), 400)
  assert.equal(await status(request({}, { body: '{' })), 400)
  assert.equal(await status(request({ oversized: 'x'.repeat(8192) })), 400)
  assert.equal(connections, 0)
})

test('missing receipts and failed writes produce distinct private errors', async () => {
  const missing = await castVote(request({ vote: -1 }), () => ({ sql: async () => [] }))
  assert.equal(missing.status, 404)
  assert.match(missing.headers.get('cache-control'), /no-store/)
  const failed = await castVote(request(), () => ({ sql: async () => { throw new Error('private details') } }))
  assert.equal(failed.status, 503)
  assert.doesNotMatch(await failed.text(), /private details/)
})
