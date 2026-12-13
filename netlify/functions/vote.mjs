import { getDatabase } from '@netlify/database'
import { readReceipt, reply } from '../../receipt-request.mjs'

export const config = {
  path: '/api/vote',
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 20 }
}

export async function castVote(req, connect) {
  const data = await readReceipt(req)
  if (data instanceof Response) return data
  const { visitor, requestId, vote } = data
  if (vote !== 1 && vote !== -1) return reply({ error: 'Choose a thumbs up or thumbs down.' }, 400)

  try {
    const { sql } = connect()
    // Only the server's receipt determines which hostname receives this vote.
    const [result] = await sql`
      SELECT host, vote, score FROM vote_site(${visitor}, ${requestId}, ${vote}::smallint)`
    if (!result) return reply({ error: 'This swap is no longer available to vote on.' }, 404)
    return reply(result)
  } catch {
    return reply({ error: 'We couldn’t save your vote. Please try again.' }, 503)
  }
}

export default function handler(req) {
  return castVote(req, getDatabase)
}
