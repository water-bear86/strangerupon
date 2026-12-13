import { getDatabase } from '@netlify/database'
import { exchange, report, visitorHash } from '../../exchange.mjs'
import { ReviewError } from '../../moderation.mjs'

export const config = {
  path: ['/api/swap', '/api/report'],
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 10 }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const reply = (data, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
})

export default async function handler(req) {
  const { origin, pathname } = new URL(req.url)
  if (req.method !== 'POST' || req.headers.get('origin') !== origin ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return reply({ error: 'Please swap from StrangerUpon.' }, 403)
  }
  const invalid = () => reply({ error: 'Please refresh and try again.' }, 400)
  if (Number(req.headers.get('content-length')) > 8192) return invalid()
  let data
  try {
    const body = await req.text()
    if (body.length > 8192) return invalid()
    data = JSON.parse(body)
    if (typeof data?.visitor !== 'string' || typeof data.requestId !== 'string' ||
        !uuid.test(data.visitor) || !uuid.test(data.requestId)) return invalid()
  } catch {
    return invalid()
  }
  try {
    const visitor = visitorHash(data.visitor)
    const { requestId, url } = data
    const { sql } = getDatabase()
    if (pathname === '/api/report') return reply(await report(sql, visitor, requestId))
    const apiKey = process.env.OPENROUTER_API_KEY
    return reply(await exchange(sql, { visitor, requestId, url, apiKey }))
  } catch (error) {
    if (error instanceof ReviewError) return reply({ error: error.message }, error.status)
    // Never log site URLs, submitted data, connection details, or credentials.
    console.error('Swap failed', error.name, error.code)
    return reply({ error: 'The swap couldn’t finish. Please try again.' }, 503)
  }
}
