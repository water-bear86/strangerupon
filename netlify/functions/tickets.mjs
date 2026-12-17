import { getDatabase } from '@netlify/database'
import { readJson, reply } from '../../receipt-request.mjs'
import { ReviewError } from '../../moderation.mjs'
import { discordAvailable, fileProblem, ownerAuthorized, queue, ticketReceipt } from '../../tickets.mjs'

export const config = {
  path: '/api/tickets',
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 20 }
}

export async function handleTickets(req, context, connect, env = {}) {
  const data = await readJson(req)
  if (data instanceof Response) return data
  try {
    if (data.action === 'options') return reply({ discord: discordAvailable(env) })
    if (data.action === 'create') {
      return reply(ticketReceipt(await fileProblem(connect().sql, data, env), context, env))
    }
    const lock = data.action === 'lock'
    if (!await ownerAuthorized(req, connect, lock)) return reply({ error: 'Owner access required.' }, 403)
    if (lock) return reply({ locked: true })
    return reply(await queue(connect().sql, data))
  } catch (error) {
    if (error instanceof ReviewError) return reply({ error: error.message }, error.status)
    return reply({ error: 'Couldn’t reach the report queue. Try again.' }, 503)
  }
}

export default function handler(req, context) {
  return handleTickets(req, context, getDatabase, process.env)
}
