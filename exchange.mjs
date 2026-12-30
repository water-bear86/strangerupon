import { moderate, normalizeUrl, ReviewError, withinDeadline } from './moderation.mjs'
import ranking from './top500.json' with { type: 'json' }
export { visitorHash } from './receipt-request.mjs'

// First 500 entries of Tranco's 2026-12-12 daily top-1m.csv, https://tranco-list.eu/.
const popular = new Set(ranking)
const starterSites = ['https://www.firstsounds.org/', 'https://www.gutenberg.org/', 'https://www.fourmilab.ch/earthview/']
const waitingMessage = 'Your site is still waiting for the next stranger. Come back after they swap.'
const recoveredMessage = 'The quarantined waiting link was removed. Your site is waiting for the next stranger.'
const unavailable = () => new ReviewError(503, 'We couldn’t finish the swap just now. Please try again.')
const reportedLink = () => new ReviewError(422, 'That link was reported and is blocked. Try another page.')
const blockedReceipt = status => new ReviewError(status, 'The link from your earlier swap was reported. Try a new swap.')
const suppressedWaiting = () => new ReviewError(409, 'The waiting link is one you reported. Try again after another stranger swaps.')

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

export function exchange(sql, data, review = moderate) {
  return withReviews(data, review, (inspect, signal) => swap(sql, data, inspect, signal))
}

async function withReviews({ apiKey, signal: caller }, review, run) {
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
    return await run(inspect, signal)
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

// The last voted receipt doubles as the retry key. The server chooses every
// destination and never takes a link from the live exchange for a discovery.
export function elsewhere(sql, data, review = moderate) {
  const { visitor, requestId } = data
  const options = reviewed => sql`
    SELECT * FROM next_discovery(${visitor}, ${requestId}, ${reviewed})`

  return withReviews(data, review, async (inspect, signal) => {
    const rows = await options(null)
    if (!rows.length) return { empty: true }
    if (rows[0].outcome !== 'candidate') return discoveryResult(rows[0])

    // Request one extra row to distinguish an exhausted collection from a
    // partial search. Review at most two candidates, each with at most two model calls.
    for (const row of rows.slice(0, 2)) {
      if (!(await canHandOff(row.pick_url, inspect))) continue
      if (signal.aborted) throw unavailable()
      const [claimed] = await options(row.pick_url)
      if (claimed) return discoveryResult(claimed)
    }
    if (rows.length > 2) throw new ReviewError(503, 'Those picks didn’t check out. Try again.')
    return { empty: true }
  })
}

function discoveryResult({ outcome, pick_id: id, pick_url: url, issued_at: created }) {
  if (outcome === 'expired') throw new ReviewError(404, 'This vote has expired. Swap a new link.')
  if (outcome === 'stale') throw new ReviewError(409, 'Use your latest vote or swap a new link.')
  const time = new Date(created).getTime()
  if (outcome === 'pending') {
    const error = blockedReceipt(409)
    error.receipt = { id, host: new URL(url).hostname, time }
    throw error
  }
  if (outcome !== 'ok') throw unavailable()
  checkDomain(url)
  return { id, url, time }
}

async function swap(sql, { visitor, requestId, url }, inspect, signal) {
  // A browser that lost the response can recover only its own outstanding
  // handoff. This path cannot submit a new link, even if the receipt expired.
  if (url === null) {
    const [receipt] = await sql`
      SELECT destination, created_at FROM receipts r
      WHERE visitor = ${visitor} AND request_id = ${requestId} AND vote IS NULL
        AND created_at > now() - interval '1 day'
        AND NOT site_suppressed(${visitor}, r.destination)`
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
             site_quarantined(w.url) AS flagged,
             site_suppressed(${visitor}, w.url) AND NOT site_quarantined(w.url) AS suppressed,
             site_suppressed(${visitor}, ${submitted}) AS blocked,
             r.destination, site_suppressed(${visitor}, r.destination) AS reported,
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
    if (state.suppressed) throw suppressedWaiting()
    incoming ??= await inspect(submitted)

    // An older link may have changed while waiting. Do not pass on a changed
    // redirect or a quarantined page. Provider outages leave the exchange untouched.
    const replace = state.flagged || (state.stale && !(await canHandOff(state.url, inspect)))
    let replacement = null
    if (replace) {
      const flagged = await sql`
        SELECT url FROM jsonb_array_elements_text(${JSON.stringify(starterSites)}::jsonb) AS candidates(url)
        WHERE site_suppressed(${visitor}, url)`
      for (const candidate of starterSites) {
        if (candidate === incoming || candidate === state.url || flagged.some(row => row.url === candidate)) continue
        if (await canHandOff(candidate, inspect)) {
          replacement = candidate
          break
        }
      }
      if (!replacement) {
        if (!state.flagged) throw unavailable()
        // Passing the reviewed incoming URL as its own replacement asks the
        // database to advance the queue without handing off the flagged URL.
        replacement = incoming
      }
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
      CROSS JOIN LATERAL exchange_site(${visitor}, ${requestId}, ${incoming}, w.reviewed, ${replacement}) e`
    switch (result.outcome) {
      case 'ok': return { url: result.destination, committed: result.committed }
      case 'vote': // Another tab swapped during review. Re-read its pending receipt.
      case 'retry': continue
      case 'wait': throw new ReviewError(409, waitingMessage)
      case 'duplicate': throw new ReviewError(409, 'Someone just left that very link. Try a different one.')
      case 'rejected': throw reportedLink()
      case 'unavailable': throw blockedReceipt(503)
      case 'suppressed': throw suppressedWaiting()
      case 'advanced': throw new ReviewError(409, recoveredMessage)
      default: throw unavailable()
    }
  }
  throw unavailable()
}
