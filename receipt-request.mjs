import { createHash } from 'node:crypto'

export function visitorHash(id) {
  return createHash('sha256').update(id).digest('hex')
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const isRequestId = value => typeof value === 'string' && uuid.test(value)
export const reply = (data, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
})

export async function readJson(req) {
  const target = new URL(req.url).origin
  const origin = req.headers.get('origin')
  const bundledApp = target === 'https://strangerlinks.online' &&
    (origin === 'capacitor://localhost' || origin === 'https://localhost')
  if (req.method !== 'POST' || (origin !== target && !bundledApp) ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return reply({ error: 'Please use StrangerLinks to send this request.' }, 403)
  }
  const invalid = () => reply({ error: 'Please refresh and try again.' }, 400)
  if (Number(req.headers.get('content-length')) > 8192) return invalid()
  try {
    const body = await req.text()
    if (Buffer.byteLength(body) > 8192) return invalid()
    const data = JSON.parse(body)
    return data && typeof data === 'object' && !Array.isArray(data) ? data : invalid()
  } catch {
    return invalid()
  }
}

export async function readReceipt(req) {
  const data = await readJson(req)
  if (data instanceof Response) return data
  if (!isRequestId(data.visitor) || !isRequestId(data.requestId)) {
    return reply({ error: 'Please refresh and try again.' }, 400)
  }
  const twclid = typeof data.twclid === 'string' && /^[a-zA-Z0-9_-]{1,512}$/.test(data.twclid)
    ? data.twclid : undefined
  return { visitor: visitorHash(data.visitor), requestId: data.requestId, vote: data.vote, url: data.url, twclid,
    category: data.category, followUp: data.followUp }
}
