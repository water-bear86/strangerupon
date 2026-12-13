import { getDatabase } from '@netlify/database'

export const config = {
  path: '/api/hits',
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 30 }
}

const reply = (data, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
})

export async function recordHit(req, connect) {
  if (req.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } })
  }
  const url = new URL(req.url)
  if (req.headers.get('origin') !== url.origin) return reply({ error: 'Invalid origin.' }, 403)

  try {
    if (url.search || Number(req.headers.get('content-length')) > 0 || (req.body && await req.text())) {
      return reply({ error: 'Send an empty request.' }, 400)
    }
    const { sql } = connect()
    // Increment and return in the same statement so concurrent views cannot lose a hit.
    const [{ hits }] = await sql`
      UPDATE page_hits SET hits = hits + 1 WHERE singleton RETURNING hits::text AS hits`
    return reply({ hits })
  } catch {
    return reply({ error: 'The counter is unavailable.' }, 503)
  }
}

export default function handler(req) {
  return recordHit(req, getDatabase)
}
