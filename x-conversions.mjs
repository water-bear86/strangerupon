import { createHash } from 'node:crypto'

const endpoint = 'https://ads-api.x.com/12/measurement/conversions/rltx9'

// Only the server sends Swap completed. The browser pixel counts visits separately.
export function trackSwap(context, { visitor, requestId, twclid }) {
  const token = process.env.X_PIXEL_TOKEN?.trim()
  const eventId = process.env.X_SWAP_EVENT_ID?.trim()
  if (!token || !/^tw-rltx9-[a-zA-Z0-9]+$/.test(eventId ?? '') || !twclid) return

  try {
    // Give X a stable deduplication ID without disclosing voting credentials.
    const conversionId = createHash('sha256')
      .update(`swap:${visitor}:${requestId.toLowerCase()}`).digest('hex')
    context.waitUntil(sendConversion(token, {
      conversion_time: new Date().toISOString(),
      event_id: eventId,
      event_source_url: 'https://strangerlinks.online/',
      conversion_id: conversionId,
      identifiers: [{ twclid }]
    }))
  } catch {
    // A completed swap must still be delivered if scheduling fails.
    console.warn('X swap conversion could not be scheduled')
  }
}

async function sendConversion(token, conversion) {
  try {
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2500),
      headers: { 'Content-Type': 'application/json', 'X-Pixel-Token': token },
      body: JSON.stringify({ conversions: [conversion] })
    })
    // Log only the status, never click IDs, tokens, URLs or response bodies.
    console.info('X swap conversion HTTP status', response.status)
  } catch {
    console.warn('X swap conversion request failed')
  }
}
