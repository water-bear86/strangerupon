import { createHash } from 'node:crypto'
import { ReviewError } from './moderation.mjs'
import { isRequestId } from './receipt-request.mjs'

const ticketLabels = {
  problem: 'Website problem', rejection: 'Review question', suggestion: 'Suggestion',
  unsafe: 'Unsafe site', scam: 'Scam or malware', adult: 'Inappropriate content', child_safety: 'Child safety'
}
const digest = text => createHash('sha256').update(text).digest('hex')
const validReference = ref => typeof ref === 'string' && /^SU-[A-F0-9]{12}$/.test(ref)
const invalid = () => new ReviewError(400, 'Check the report details and try again.')

// Only offer new claims once the owner has connected and enabled /claim.
// Existing numbers can still be redeemed while new claims are paused.
export function discordAvailable(env) {
  return env.DISCORD_CLAIMS_ENABLED === 'true' &&
    /^[a-f0-9]{64}$/i.test(env.DISCORD_PUBLIC_KEY) &&
    [env.DISCORD_APPLICATION_ID, env.DISCORD_GUILD_ID, env.DISCORD_TICKET_CHANNEL_ID]
      .every(id => /^\d{17,20}$/.test(id))
}

// Reproduce the same private number on a lost response, without keeping it in
// the queue. The input contains a random UUID independent of the ticket label.
function credentials(key, followUp = false, env) {
  if (typeof followUp !== 'boolean') throw invalid()
  const request = digest('request:' + key)
  if (!followUp || !discordAvailable(env)) return { request, proof: null }
  const number = digest('follow-up:' + key).slice(0, 32)
  return { request, proof: digest(number), number }
}

export async function fileProblem(sql, data, env = {}) {
  const category = data.category ?? 'problem'
  const message = typeof data.message === 'string' ? data.message.trim() : ''
  if (!isRequestId(data.requestId) || !['problem', 'rejection', 'suggestion'].includes(category) || data['bot-field'] ||
      !message || message.length > 1500 || message.includes('\0')) throw invalid()
  const { request, proof, number } = credentials('problem:' + data.requestId.toLowerCase(), data.followUp, env)
  const [created] = await sql`
    INSERT INTO support_tickets (request_hash, followup_hash, category, message)
    VALUES (${request}, ${proof}, ${category}, ${message})
    ON CONFLICT (request_hash) DO NOTHING RETURNING reference`
  if (created) return { number, created: true }
  const [existing] = await sql`SELECT followup_hash IS NOT NULL AND discord_user IS NULL
      AND created_at > now() - interval '7 days' AS claimable
    FROM support_tickets WHERE request_hash = ${request}`
  return { number: existing.claimable ? number : undefined, created: false }
}

export async function fileSiteReport(sql, visitor, requestId, category = 'unsafe', followUp = false, env = {}) {
  if (!['unsafe', 'scam', 'adult', 'child_safety'].includes(category)) throw invalid()
  const { request, proof, number } = credentials('site:' + visitor + ':' + requestId.toLowerCase(), followUp, env)
  const [result] = await sql`SELECT * FROM file_site_ticket(${visitor}, ${requestId}, ${category}, ${request}, ${proof})`
  if (!result) throw new ReviewError(404, 'This swap has expired.')
  return { number: result.claimable ? number : undefined, created: result.is_new }
}

export async function linkDiscord(sql, number, user) {
  if (typeof number !== 'string' || !/^[a-f0-9]{32}$/.test(number) ||
      typeof user?.id !== 'string' || !/^\d{17,20}$/.test(user.id) ||
      typeof user.username !== 'string' || !user.username || user.username.length > 64) return false
  const [linked] = await sql`
    UPDATE support_tickets SET discord_user = ${user.id}, discord_username = ${user.username},
      discord_linked_at = now(), updated_at = now(), status = 'open'
    WHERE followup_hash = ${digest(number)} AND discord_user IS NULL AND created_at > now() - interval '7 days'
    RETURNING reference`
  if (linked) return 'linked'
  // A retry after a lost Discord response confirms the original claim without
  // changing the assignee, reopening the ticket or sending a second alert.
  const [prior] = await sql`SELECT 1 FROM support_tickets WHERE followup_hash = ${digest(number)}
    AND discord_user = ${user.id} AND created_at > now() - interval '7 days'`
  return prior ? 'confirmed' : false
}

export async function ownerAuthorized(req, connect, lock = false) {
  const supplied = /^Bearer ([a-f0-9]{64})$/i.exec(req.headers.get('authorization') || '')
  if (!supplied) return false
  const { sql } = connect()
  const hash = digest(supplied[1])
  const [session] = await sql`UPDATE ticket_owner SET
      session_hash = CASE WHEN ${lock} THEN NULL ELSE session_hash END,
      session_until = CASE WHEN ${lock} THEN NULL ELSE now() + interval '15 minutes' END
    WHERE session_hash = ${hash} AND session_until > now() RETURNING singleton`
  return !!session
}

export async function queue(sql, data) {
  if (data.action === 'status') {
    if (!validReference(data.reference) || !['open', 'reviewing', 'resolved'].includes(data.status)) throw invalid()
    const [changed] = await sql`UPDATE support_tickets SET status = ${data.status}, updated_at = now()
      WHERE reference = ${data.reference} RETURNING reference, status`
    if (!changed) throw new ReviewError(404, 'Ticket not found.')
    return changed
  }
  if (data.action !== 'list') throw invalid()
  const page = data.page ?? 0
  const ref = data.reference || null
  if (!Number.isSafeInteger(page) || page < 0 || page > 100000 || (ref && !validReference(ref))) throw invalid()
  const rows = await sql`
    SELECT reference, category, status, message, created_at, updated_at, discord_user, discord_username,
           discord_linked_at, (followup_hash IS NOT NULL AND created_at > now() - interval '7 days') AS opted_in,
           (link_hash IS NOT NULL) AS site_report, replace(site_host, '.', '[.]') AS host
    FROM support_tickets
    WHERE (CASE WHEN ${ref}::text IS NULL THEN (status = 'resolved') = ${data.resolved === true}
                ELSE reference = ${ref} END)
    ORDER BY (category = 'child_safety') DESC, (link_hash IS NOT NULL) DESC,
             (status = 'open') DESC, created_at ASC, reference ASC
    LIMIT 31 OFFSET ${page * 30}`
  return { tickets: rows.slice(0, 30).map(row => ({ ...row, label: ticketLabels[row.category] })), more: rows.length > 30 }
}

// Send generic notifications independently. Never put
// report content, destinations, identifiers or claim numbers in the alert.
export function alertOwner(context, claimed = false, env = {}) {
  if (context?.deploy?.context !== 'production' || !context.waitUntil || !context.site?.url) return
  const message = claimed ? 'A reporter claimed a ticket. Check your private queue.'
    : 'A new report is waiting in your private queue.'
  const notify = async (url, options) => {
    try {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2500), ...options
      })
      if (!response.ok) throw new Error()
    } catch {
      console.warn('Ticket saved. Owner notification failed.')
    }
  }
  const endpoint = new URL('/', context.site.url)
  if (endpoint.protocol !== 'https:') return
  context.waitUntil(notify(endpoint.href, {
    body: new URLSearchParams({ 'form-name': 'problem', 'bot-field': '', message })
  }))
  const webhook = env.DISCORD_ALERT_WEBHOOK
  if (/^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/\d{17,20}\/[\w.-]{32,160}$/.test(webhook)) {
    context.waitUntil(notify(webhook + '?wait=true', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: message + ' <https://strangerupon.online/queue/>', allowed_mentions: { parse: [] } })
    }))
  }
}

export function ticketReceipt(ticket, context, env) {
  if (ticket.created) alertOwner(context, false, env)
  return ticket.number ? { reported: true, number: ticket.number } : { reported: true }
}
