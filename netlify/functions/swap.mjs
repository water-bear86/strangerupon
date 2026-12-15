import { getDatabase } from '@netlify/database'
import { exchange, report } from '../../exchange.mjs'
import { ReviewError } from '../../moderation.mjs'
import { readReceipt, reply } from '../../receipt-request.mjs'
import { trackSwap } from '../../x-conversions.mjs'

export const config = {
  path: ['/api/swap', '/api/report'],
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 10 }
}

export async function handleSwap(req, context, connect, review) {
  const data = await readReceipt(req)
  if (data instanceof Response) return data
  try {
    const { visitor, requestId, url } = data
    const { sql } = connect()
    if (new URL(req.url).pathname === '/api/report') return reply(await report(sql, visitor, requestId))
    const apiKey = process.env.OPENROUTER_API_KEY
    const { committed, ...result } = await exchange(sql, { visitor, requestId, url, apiKey }, review)
    if (committed && data.twclid) trackSwap(context, { visitor, requestId, twclid: data.twclid })
    return reply(result)
  } catch (error) {
    if (error instanceof ReviewError) return reply({ error: error.message, receipt: error.receipt }, error.status)
    // Never log site URLs, submitted data, connection details, or credentials.
    console.error('Swap failed', error.name, error.code)
    return reply({ error: 'The swap couldn’t finish. Please try again.' }, 503)
  }
}

export default function handler(req, context) {
  return handleSwap(req, context, getDatabase)
}
