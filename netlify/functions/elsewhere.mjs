import { getDatabase } from '@netlify/database'
import { elsewhere } from '../../exchange.mjs'
import { ReviewError } from '../../moderation.mjs'
import { reviewRenderer } from '../../render.mjs'
import { readReceipt, reply } from '../../receipt-request.mjs'

export const config = {
  path: '/api/elsewhere',
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 10 }
}

export async function handleElsewhere(req, connect, review) {
  const data = await readReceipt(req)
  if (data instanceof Response) return data
  try {
    const { visitor, requestId } = data
    const { sql } = connect()
    const result = await elsewhere(sql, {
      visitor, requestId, apiKey: process.env.OPENROUTER_API_KEY, signal: req.signal,
      renderPage: reviewRenderer(process.env)
    }, review)
    return reply(result)
  } catch (error) {
    if (error instanceof ReviewError) return reply({ error: error.message, receipt: error.receipt }, error.status)
    return reply({ error: 'We couldn’t find another site just now. Please try again.' }, 503)
  }
}

export default function handler(req) {
  return handleElsewhere(req, getDatabase)
}
