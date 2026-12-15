import { createHash } from 'node:crypto'

export function visitorHash(id) {
  return createHash('sha256').update(id).digest('hex')
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const reply = (data, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
})

export async function readReceipt(req) {
  if (req.method !== 'POST' || req.headers.get('origin') !== new URL(req.url).origin ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return reply({ error: 'Please swap from StrangerUpon.' }, 403)
  }
  const invalid = () => reply({ error: 'Please refresh and try again.' }, 400)
  if (Number(req.headers.get('content-length')) > 8192) return invalid()
  try {
    const body = await req.text()
    if (body.length > 8192) return invalid()
    const data = JSON.parse(body)
    if (typeof data?.visitor !== 'string' || typeof data.requestId !== 'string' ||
        !uuid.test(data.visitor) || !uuid.test(data.requestId)) return invalid()
    const twclid = typeof data.twclid === 'string' && /^[a-zA-Z0-9_-]{1,512}$/.test(data.twclid)
      ? data.twclid : undefined
    return { visitor: visitorHash(data.visitor), requestId: data.requestId, vote: data.vote, url: data.url, twclid }
  } catch {
    return invalid()
  }
}
