import { moderate, normalizeUrl, ReviewError, withinDeadline } from './moderation.mjs'
import ranking from './top500.json' with { type: 'json' }
export { visitorHash } from './receipt-request.mjs'

// First 500 entries of Tranco's 2026-12-12 daily top-1m.csv, https://tranco-list.eu/.
const popular = new Set(ranking)
const starterSites = ['https://www.firstsounds.org/', 'https://www.gutenberg.org/', 'https://www.fourmilab.ch/earthview/']
const waitingMessage = 'Your site is still waiting for the next stranger. Come back after they swap.'
const unavailable = () => new ReviewError(503, 'We couldn’t finish the swap just now. Please try again.')
const reportedLink = () => new ReviewError(422, 'That link was reported and is blocked. Try another page.')
const blockedReceipt = status => new ReviewError(status, 'The link from your earlier swap was reported. Try a new swap.')

export function checkDomain(url) {
  const host = new URL(url).hostname.replace(/\.$/, '')
  if (host === 'strangerupon.online' || host.endsWith('.strangerupon.online') ||
      host === 'strangerupon.netlify.app' || host.endsWith('--strangerupon.netlify.app')) {
    throw new ReviewError(422, 'StrangerUpon can’t swap itself. Try another site.')
  }
  const parts = host.split('.')
  for (let i = 0; i < parts.length - 1; i++) {
    if (popular.has(parts.slice(i).join('.'))) {
      throw new ReviewError(422, 'That’s a top 500 domain. Try a lesser-known corner of the web.')
    }
  }
}

export async function checkUrl(url, lookup = fetch, signal) {
  checkDomain(url)
  const name = new URL(url).hostname
  // Only send the hostname to the independent adult-content and malware filter.
  const endpoint = 'https://family.cloudflare-dns.com/dns-query?type=A&name=' + encodeURIComponent(name)
  let data
  try {
    const timeout = AbortSignal.timeout(2500)
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
    deadline.throwIfAborted()
    const res = await lookup(endpoint, {
      headers: { Accept: 'application/dns-json' }, redirect: 'error', signal: deadline
    })
    if (!res.ok) throw unavailable()
    data = await res.json()
    deadline.throwIfAborted()
  } catch {
    throw unavailable()
  }
  if (data.Status === 3) throw new ReviewError(422, 'We couldn’t find that domain. Check the spelling and try again.')
  if (data.Answer?.some(a => ['0.0.0.0', '::'].includes(a.data))) {
    throw new ReviewError(422, 'Our safety filter blocked that domain. Try a different site.')
  }
  if (data.Status !== 0 || !data.Answer?.some(a => a.type === 1)) throw unavailable()
}

export async function report(sql, visitor, requestId) {
  const [{ reported }] = await sql`SELECT report_site(${visitor}, ${requestId}) AS reported`
  if (!reported) throw new ReviewError(404, 'This swap has expired.')
  return { reported: true }
}

export async function exchange(sql, { visitor, requestId, url, apiKey, signal: caller }, review = moderate) {
  const budget = new AbortController()
  const signal = caller ? AbortSignal.any([caller, budget.signal]) : budget.signal
  const options = {
    apiKey, signal,
    checkUrl: (site, readSignal = signal) => checkUrl(site, fetch, readSignal)
  }

  // The budget spans every candidate and revision. Only race read-only
  // reviews, since timing out a database write would leave its outcome unknown.
  const timer = setTimeout(() => budget.abort(), 40_000)
  const inspect = site => withinDeadline(signal, () => review(site, options))

  try {
    return await swap(sql, { visitor, requestId, url }, inspect, signal)
  } finally {
    clearTimeout(timer)
  }
}

// A problem with a stranger’s link must never appear as a rejection of the submission.
async function canHandOff(site, inspect) {
  try {
    return (await inspect(site)) === site
  } catch (error) {
    if (!(error instanceof ReviewError)) throw error
    if (error.status === 503) throw unavailable()
    return false
  }
}

async function swap(sql, { visitor, requestId, url }, inspect, signal) {
  // A browser that lost the response can recover only its own outstanding
  // handoff. This path cannot submit a new link, even if the receipt expired.
  if (url === null) {
    const [receipt] = await sql`
      SELECT destination, created_at FROM receipts r
      WHERE visitor = ${visitor} AND request_id = ${requestId} AND vote IS NULL
        AND created_at > now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM quarantine WHERE url = r.destination)`
    if (!receipt) throw new ReviewError(404, 'No open swap found. Try submitting your link again.')
    checkDomain(receipt.destination)
    return { url: receipt.destination, time: new Date(receipt.created_at).getTime() }
  }
  const submitted = normalizeUrl(url)
  checkDomain(submitted)
  let incoming
  for (let attempt = 0; attempt < 4; attempt++) {
    if (signal.aborted) throw unavailable()
    const [state] = await sql`
      SELECT w.url, w.revision, w.visitor = ${visitor} AS waiting,
             w.checked_at < now() - interval '5 minutes' AS stale,
             EXISTS (SELECT 1 FROM quarantine WHERE url = w.url) AS flagged,
             EXISTS (SELECT 1 FROM quarantine WHERE url = ${submitted}) AS blocked,
             r.destination, EXISTS (SELECT 1 FROM quarantine WHERE url = r.destination) AS reported,
             p.request_id AS pending_id, p.destination AS pending_url, p.created_at AS pending_at
      FROM waiting w LEFT JOIN receipts r ON r.visitor = ${visitor}
           AND r.request_id = ${requestId} AND r.created_at > now() - interval '1 day'
      LEFT JOIN receipts p ON p.visitor = ${visitor} AND p.vote IS NULL
           AND p.created_at > now() - interval '1 day'
      WHERE w.singleton`
    if (state.destination) {
      if (state.reported) throw blockedReceipt(422)
      checkDomain(state.destination)
      return { url: state.destination }
    }
    // An older tab or a lost response may leave the browser without its receipt.
    // Restore only the hostname and the recipient's own voting credentials.
    if (state.pending_id) {
      const error = new ReviewError(409, 'Vote or report your last site before swapping again.')
      error.receipt = {
        id: state.pending_id, host: new URL(state.pending_url).hostname,
        time: new Date(state.pending_at).getTime()
      }
      throw error
    }
    if (state.waiting) throw new ReviewError(409, waitingMessage)
    if (state.blocked) throw reportedLink()
    incoming ??= await inspect(submitted)

    // An older link may have changed while waiting. Do not pass on a changed
    // redirect or a reported page. Provider outages leave the exchange untouched.
    const replace = state.flagged || (state.stale && !(await canHandOff(state.url, inspect)))
    let backup = null
    if (replace) {
      const flagged = await sql`SELECT url FROM quarantine
        WHERE url IN (SELECT jsonb_array_elements_text(${JSON.stringify(starterSites)}::jsonb))`
      for (const candidate of starterSites) {
        if (candidate === incoming || candidate === state.url || flagged.some(row => row.url === candidate)) continue
        if (await canHandOff(candidate, inspect)) {
          backup = candidate
          break
        }
      }
      if (!backup) throw unavailable()
    }
    if (signal.aborted) throw unavailable()
    // exchange_site returns 'ok' for both a new swap and an overlapping replay.
    // Read the revision under the same row lock it takes. Only a new swap
    // can succeed with the reviewed revision still current.
    const [result] = await sql`
      WITH exchange_site_input AS (
        SELECT revision, ${state.revision}::bigint AS reviewed FROM waiting WHERE singleton FOR UPDATE
      )
      SELECT e.*, w.revision = w.reviewed AS committed
      FROM exchange_site_input w
      CROSS JOIN LATERAL exchange_site(${visitor}, ${requestId}, ${incoming}, w.reviewed, ${backup}) e`
    switch (result.outcome) {
      case 'ok': return { url: result.destination, committed: result.committed }
      case 'vote': // Another tab swapped during review. Re-read its pending receipt.
      case 'retry': continue
      case 'wait': throw new ReviewError(409, waitingMessage)
      case 'duplicate': throw new ReviewError(409, 'Someone just left that very link. Try a different one.')
      case 'rejected': throw reportedLink()
      case 'unavailable': throw blockedReceipt(503)
      default: throw unavailable()
    }
  }
  throw unavailable()
}
