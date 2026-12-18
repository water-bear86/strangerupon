import { moderate, normalizeUrl, ReviewError, withinDeadline } from './moderation.mjs'
import ranking from './top500.json' with { type: 'json' }
import { fileSiteReport, ticketReceipt } from './tickets.mjs'
export { visitorHash } from './receipt-request.mjs'

// First 500 entries of Tranco's 2026-12-12 daily top-1m.csv, https://tranco-list.eu/.
const popular = new Set(ranking.slice(0, 100))
const starterSites = ['https://www.firstsounds.org/', 'https://www.gutenberg.org/', 'https://www.fourmilab.ch/earthview/']
const recoveredMessage = 'The reported waiting link was removed. Your site is waiting for the next stranger.'
const duplicate = () => new ReviewError(409, 'That link is already waiting for a stranger. Try a different one.', 'duplicate')
const unavailable = () => new ReviewError(503, 'We couldn’t finish the swap just now. Please try again.')
const reportedLink = () => new ReviewError(422, 'That link was reported and is blocked. Try another page.')
const blockedReceipt = status => new ReviewError(status, 'The link from your earlier swap was reported. Try a new swap.')

export function checkDomain(url) {
  const { hostname } = new URL(url)
  const host = hostname.replace(/\.$/, '')
  if (['strangerlinks.online', 'strangerupon.online', 'strangerupon.xyz'].some(domain =>
    host === domain || host.endsWith('.' + domain)) ||
      host === 'strangerupon.netlify.app' || host.endsWith('--strangerupon.netlify.app')) {
    throw new ReviewError(422, 'StrangerLinks can’t swap itself. Try another site.')
  }
  const parts = host.split('.')
  for (let i = 0; i < parts.length - 1; i++) {
    const domain = parts.slice(i).join('.')
    if (popular.has(domain)) {
      throw new ReviewError(422, 'That’s a top 100 domain. Try a lesser-known corner of the web.', 'popular')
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
    console.warn('Review unavailable', 'domain', 'lookup_failed')
    throw unavailable()
  }
  if (data.Status === 3) throw new ReviewError(422, 'We couldn’t find that domain. Check the spelling and try again.')
  if (data.Answer?.some(a => ['0.0.0.0', '::'].includes(a.data))) {
    throw new ReviewError(422, 'Our safety filter blocked that domain. Try a different site.')
  }
  if (data.Status !== 0 || !data.Answer?.some(a => a.type === 1)) {
    console.warn('Review unavailable', 'domain', 'no_answer')
    throw unavailable()
  }
}

export async function report(sql, visitor, requestId, { category, followUp } = {}, context, env) {
  return ticketReceipt(await fileSiteReport(sql, visitor, requestId, category, followUp, env), context, env)
}

export function exchange(sql, data, review = moderate) {
  return withReviews(sql, data, review, (inspect, signal) => swap(sql, data, inspect, signal))
}

async function withReviews(sql, { apiKey, signal: caller, renderPage }, review, run) {
  const budget = new AbortController()
  const signal = caller ? AbortSignal.any([caller, budget.signal]) : budget.signal

  // The budget spans every candidate and revision. Only race read-only
  // reviews, since timing out a database write would leave its outcome unknown.
  const timer = setTimeout(() => budget.abort(), 40_000)
  // Only use the policy of the final pick, never the submission or a rejected candidate.
  const directOnly = new Set()
  const inspect = site => withinDeadline(signal, () => review(site, {
    apiKey, signal, renderPage,
    onFrameBlocked: url => directOnly.add(url),
    checkUrl: async (target, readSignal = signal) => {
      // The initial URL was checked when selected. Redirects and sampled images
      // can lead back to a reported URL before the final handoff check.
      if (target !== site) {
        let blocked
        try {
          [blocked] = await sql`SELECT 1 FROM quarantine WHERE url = ${target}`
        } catch {
          throw unavailable()
        }
        if (blocked) throw reportedLink()
      }
      return checkUrl(target, fetch, readSignal)
    }
  }))

  try {
    const result = await run(inspect, signal)
    return directOnly.has(result.url) ? { ...result, frameBlocked: true } : result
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

  return withReviews(sql, data, review, async (inspect, signal) => {
    const rows = await options(null)
    if (!rows.length) return { empty: true }
    if (rows[0].outcome !== 'candidate') return discoveryResult(rows[0])

    // Request one extra row to distinguish an exhausted collection from a
    // partial search. Review at most two candidates under the same deadline.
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

// A repeat visitor can be the only person with a link in the queue. Give
// them a reviewed discovery without consuming a link they submitted.
async function alternate(sql, visitor, incoming, alone, inspect) {
  const host = new URL(incoming).hostname
  const tried = new Set()
  if (alone) {
    const picks = await sql`SELECT url FROM collection_picks(${visitor})
      WHERE host <> ${host} ORDER BY random() LIMIT 2`
    for (const { url } of picks) {
      tried.add(url)
      if (await canHandOff(url, inspect)) return { url, fromCollection: true }
    }
  }
  // Prefer an unseen starter, then the least recently visited one. A repeat
  // is better than a dead end when the collection is empty.
  const starters = await sql`
    WITH choices AS (
      SELECT url, substring(url FROM '^https://([^/?#]+)') AS host
      FROM jsonb_array_elements_text(${JSON.stringify(starterSites)}::jsonb) AS sites(url)
    )
    SELECT c.url FROM choices c
    WHERE c.host <> ${host}
      AND NOT EXISTS (SELECT 1 FROM quarantine q WHERE q.url = c.url)
      AND NOT EXISTS (SELECT 1 FROM swap_queue q WHERE q.url = c.url)
      AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.visitor = ${visitor}
        AND r.created_at > now() - interval '1 day'
        AND r.submitted_host_hash = sha256(convert_to(c.host, 'UTF8')))
    ORDER BY (SELECT max(r.created_at) FROM receipts r WHERE r.visitor = ${visitor}
      AND r.destination = c.url) ASC NULLS FIRST, c.url`
  for (const { url } of starters) {
    if (tried.has(url)) continue
    if (tried.size >= 3) break
    tried.add(url)
    if (await canHandOff(url, inspect)) return { url, fromCollection: false }
  }
  return null
}

const earnedReward = (host, number) => host && Number.isSafeInteger(number) && number > 0 ? { host, number } : null
const recoveredReward = (host, number) => {
  const reward = earnedReward(host, number)
  return reward ? { reward: { ...reward, recovered: true } } : {}
}

async function swap(sql, { visitor, requestId, url }, inspect, signal) {
  // A browser that lost the response can recover only its own outstanding
  // handoff. This path cannot submit a new link, even if the receipt expired.
  if (url === null) {
    const [receipt] = await sql`
      SELECT destination, created_at, first_find_host, first_find_number FROM receipts r
      WHERE visitor = ${visitor} AND request_id = ${requestId} AND vote IS NULL
        AND created_at > now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM quarantine WHERE url = r.destination)`
    if (!receipt) throw new ReviewError(404, 'No open swap found. Try submitting your link again.')
    checkDomain(receipt.destination)
    return { url: receipt.destination, time: new Date(receipt.created_at).getTime(),
      ...recoveredReward(receipt.first_find_host, receipt.first_find_number) }
  }
  const submitted = normalizeUrl(url)
  checkDomain(submitted)
  let incoming
  for (let attempt = 0; attempt < 4; attempt++) {
    if (signal.aborted) throw unavailable()
    const [state] = await sql`
      SELECT q.url, w.revision,
             q.checked_at < now() - interval '5 minutes' AS stale,
             EXISTS (SELECT 1 FROM quarantine WHERE url = q.url) AS flagged,
             EXISTS (SELECT 1 FROM swap_queue WHERE url = ${submitted}) AS duplicate,
             EXISTS (SELECT 1 FROM quarantine WHERE url = ${submitted}) AS blocked,
             r.destination, r.first_find_host, r.first_find_number, EXISTS (SELECT 1 FROM quarantine WHERE url = r.destination) AS reported,
             p.request_id AS pending_id, p.destination AS pending_url, p.created_at AS pending_at
      FROM waiting w LEFT JOIN next_queued(${visitor}) q ON true
      LEFT JOIN receipts r ON r.visitor = ${visitor}
           AND r.request_id = ${requestId} AND r.created_at > now() - interval '1 day'
      LEFT JOIN receipts p ON p.visitor = ${visitor} AND p.vote IS NULL
           AND p.created_at > now() - interval '1 day'
      WHERE w.singleton`
    if (state.destination) {
      if (state.reported) throw blockedReceipt(422)
      checkDomain(state.destination)
      return { url: state.destination, ...recoveredReward(state.first_find_host, state.first_find_number) }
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
    if (state.blocked) throw reportedLink()
    if (state.duplicate) throw duplicate()
    incoming ??= await inspect(submitted)

    // An older link may have changed while waiting. Do not pass on a changed
    // redirect or a reported page. Provider outages leave the exchange untouched.
    const replace = !state.url || state.flagged || (state.stale && !(await canHandOff(state.url, inspect)))
    const backup = replace ? await alternate(sql, visitor, incoming, !state.url, inspect) : null
    if (replace && !backup && !state.flagged) {
      throw new ReviewError(503, 'We couldn’t find another site that passed review. Your link wasn’t added. Try again later.')
    }
    // Only a reported pick with no eligible backup can advance without delivery.
    // Provider failures throw before this point. SQL rechecks under the queue lock.
    const replacement = backup?.url ?? (state.flagged ? incoming : null)
    if (signal.aborted) throw unavailable()
    const [result] = await sql`
      SELECT * FROM exchange_site_reward(${visitor}, ${requestId}, ${incoming}, ${state.revision},
        ${replacement}, ${backup?.fromCollection ?? false})`
    const reward = earnedReward(result.first_find_host, result.discovery_number)
    switch (result.outcome) {
      case 'ok': return { url: result.destination, committed: result.committed,
        ...(result.committed ? reward && { reward } : recoveredReward(result.first_find_host, result.discovery_number)) }
      case 'vote': // Another tab swapped during review. Re-read its pending receipt.
      case 'retry': continue
      case 'duplicate': throw duplicate()
      case 'rejected': throw reportedLink()
      case 'unavailable': throw blockedReceipt(503)
      case 'advanced': {
        const error = new ReviewError(409, recoveredMessage, 'advanced')
        if (reward) error.reward = reward
        throw error
      }
      default: throw unavailable()
    }
  }
  throw unavailable()
}
