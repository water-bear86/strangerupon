import { createHash } from 'node:crypto'
import { moderate, normalizeUrl, ReviewError } from './moderation.mjs'
import ranking from './top500.json' with { type: 'json' }

// First 500 entries of Tranco's 2026-12-12 daily top-1m.csv, https://tranco-list.eu/.
const popular = new Set(ranking)
const starterSites = ['https://www.firstsounds.org/', 'https://www.gutenberg.org/', 'https://www.fourmilab.ch/earthview/']
const waitingMessage = 'Your site is still waiting for the next stranger. Come back after they swap.'
const unavailable = () => new ReviewError(503, 'We couldn’t check that website just now. Please try again.')
const declined = () => new ReviewError(422, 'That site didn’t pass review. Try another website.')

export function checkDomain(url) {
  const host = new URL(url).hostname
  if (host === 'strangerupon.netlify.app' || host.endsWith('--strangerupon.netlify.app')) throw declined()
  const parts = host.split('.')
  for (let i = 0; i < parts.length - 1; i++) {
    if (popular.has(parts.slice(i).join('.'))) {
      throw new ReviewError(422, 'That’s a top 500 domain. Try a lesser-known corner of the web.')
    }
  }
}

export async function checkUrl(url, lookup = fetch) {
  checkDomain(url)
  const name = new URL(url).hostname
  // Only send the hostname to the independent adult-content and malware filter.
  const endpoint = 'https://family.cloudflare-dns.com/dns-query?type=A&name=' + encodeURIComponent(name)
  let data
  try {
    const res = await lookup(endpoint, {
      headers: { Accept: 'application/dns-json' }, redirect: 'error', signal: AbortSignal.timeout(2500)
    })
    if (!res.ok) throw unavailable()
    data = await res.json()
  } catch {
    throw unavailable()
  }
  if (data.Status === 3 || data.Answer?.some(a => ['0.0.0.0', '::'].includes(a.data))) throw declined()
  if (data.Status !== 0 || !data.Answer?.some(a => a.type === 1)) throw unavailable()
}

export function visitorHash(id) {
  return createHash('sha256').update(id).digest('hex')
}

export async function report(sql, visitor, requestId) {
  const rows = await sql`
    INSERT INTO quarantine (url)
    SELECT destination FROM receipts
    WHERE visitor = ${visitor} AND request_id = ${requestId} AND created_at > now() - interval '1 day'
    ON CONFLICT (url) DO UPDATE SET reported_at = now()
    RETURNING true AS reported`
  if (!rows.length) throw new ReviewError(404, 'This swap has expired.')
  return { reported: true }
}

export async function exchange(sql, { visitor, requestId, url, apiKey }, review = moderate) {
  const submitted = normalizeUrl(url)
  checkDomain(submitted)
  const options = { apiKey, checkUrl }
  let incoming
  for (let attempt = 0; attempt < 4; attempt++) {
    const [state] = await sql`
      SELECT w.url, w.revision, w.visitor = ${visitor} AS waiting,
             w.checked_at < now() - interval '5 minutes' AS stale,
             EXISTS (SELECT 1 FROM quarantine WHERE url = w.url) AS flagged,
             EXISTS (SELECT 1 FROM quarantine WHERE url = ${submitted}) AS blocked,
             r.destination, EXISTS (SELECT 1 FROM quarantine WHERE url = r.destination) AS reported
      FROM waiting w LEFT JOIN receipts r ON r.visitor = ${visitor}
           AND r.request_id = ${requestId} AND r.created_at > now() - interval '1 day'
      WHERE w.singleton`
    if (state.destination) {
      if (state.reported) throw declined()
      return { url: state.destination }
    }
    if (state.waiting) throw new ReviewError(409, waitingMessage)
    if (state.blocked) throw declined()
    incoming ??= await review(submitted, options)

    // An older link may have changed while waiting. Do not pass on a changed
    // redirect or a reported page. Provider outages leave the exchange untouched.
    let replace = state.flagged
    if (!replace && state.stale) {
      try {
        replace = (await review(state.url, options)) !== state.url
      } catch (error) {
        if (!(error instanceof ReviewError) || error.status === 503) throw error
        replace = true
      }
    }
    let backup = null
    if (replace) {
      const flagged = await sql`SELECT url FROM quarantine
        WHERE url IN (SELECT jsonb_array_elements_text(${JSON.stringify(starterSites)}::jsonb))`
      for (const candidate of starterSites) {
        if (candidate === incoming || candidate === state.url || flagged.some(row => row.url === candidate)) continue
        try {
          if (await review(candidate, options) === candidate) {
            backup = candidate
            break
          }
        } catch (error) {
          if (!(error instanceof ReviewError) || error.status === 503) throw error
        }
      }
      if (!backup) throw unavailable()
    }
    const [result] = await sql`
      SELECT * FROM exchange_site(${visitor}, ${requestId}, ${incoming}, ${state.revision}, ${backup})`
    switch (result.outcome) {
      case 'ok': return { url: result.destination }
      case 'retry': continue
      case 'wait': throw new ReviewError(409, waitingMessage)
      case 'duplicate': throw new ReviewError(409, 'Someone just left that very link. Try a different one.')
      case 'rejected': throw declined()
      default: throw unavailable()
    }
  }
  throw unavailable()
}
