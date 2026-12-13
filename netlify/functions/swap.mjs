import { getDatabase } from '@netlify/database'
import { exchange, report } from '../../exchange.mjs'
import { ReviewError } from '../../moderation.mjs'
import { readReceipt, reply } from '../../receipt-request.mjs'

export const config = {
  path: ['/api/swap', '/api/report'],
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 10 }
}

export default async function handler(req) {
  const data = await readReceipt(req)
  if (data instanceof Response) return data
  try {
    const { visitor, requestId, url } = data
    const { sql } = getDatabase()
    if (new URL(req.url).pathname === '/api/report') return reply(await report(sql, visitor, requestId))
    const apiKey = process.env.OPENROUTER_API_KEY
    return reply(await exchange(sql, { visitor, requestId, url, apiKey }))
  } catch (error) {
    if (error instanceof ReviewError) return reply({ error: error.message, receipt: error.receipt }, error.status)
    // Never log site URLs, submitted data, connection details, or credentials.
    console.error('Swap failed', error.name, error.code)
    return reply({ error: 'The swap couldn’t finish. Please try again.' }, 503)
  }
}
