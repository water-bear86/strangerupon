import { getDatabase } from '@netlify/database'
import { exchange, report } from '../../exchange.mjs'
import { ReviewError } from '../../moderation.mjs'
import { reviewRenderer } from '../../render.mjs'
import { readReceipt, reply } from '../../receipt-request.mjs'
import { trackSwap } from '../../x-conversions.mjs'

export const config = {
  path: ['/api/swap', '/api/report'],
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 10 }
}

export async function handleSwap(req, context, connect, review, env = process.env) {
  const data = await readReceipt(req)
  if (data instanceof Response) return data
  try {
    const { visitor, requestId, url } = data
    const { sql } = connect()
    if (new URL(req.url).pathname === '/api/report') return reply(await report(sql, visitor, requestId, data, context, env))
    const apiKey = env.OPENROUTER_API_KEY
    const { committed, ...result } = await exchange(sql, {
      visitor, requestId, url, apiKey, signal: req.signal, renderPage: reviewRenderer(env)
    }, review)
    if (committed && data.twclid) trackSwap(context, { visitor, requestId, twclid: data.twclid })
    return reply(result)
  } catch (error) {
    if (error instanceof ReviewError) {
      // Only fixed categories. Never include an input, browser ID or model response.
      if (error.status < 500) console.info('Swap declined', error.status, error.code || 'other')
      return reply({ error: error.message, receipt: error.receipt, reward: error.reward }, error.status)
    }
    // Never log site URLs, submitted data, connection details, or credentials.
    console.error('Swap failed', error.name, error.code)
    return reply({ error: 'The swap couldn’t finish. Please try again.' }, 503)
  }
}

export default function handler(req, context) {
  return handleSwap(req, context, getDatabase)
}
