export const imageTypes = ['image/gif', 'image/jpeg', 'image/png', 'image/webp']
export const maxFrames = 3

// Reject mislabeled images before invoking a decoder. In particular never load SVG.
function matchesHeader(bytes, type) {
  switch (type) {
    case 'image/gif':
      return /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))
    case 'image/jpeg':
      return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    case 'image/png':
      // The PNG decoder only exposes one frame. Decline animated PNGs.
      return bytes.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n' && !bytes.includes('acTL')
    case 'image/webp':
      return bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
    default:
      return false
  }
}

export async function sampleImage({ bytes, type }, signal, { supplemental = false, remaining = maxFrames } = {}) {
  if (!matchesHeader(bytes, type)) return []
  // Keep the native decoder out of the normal text-only path.
  const { default: sharp } = await import('sharp')
  signal.throwIfAborted()
  // A bad file supplies no evidence. A missing decoder must instead surface
  // as an outage, so a deployment problem cannot displace a waiting site.
  return renderFrames(sharp, bytes, type, signal, supplemental, remaining).catch(() => [])
}

async function renderFrames(sharp, bytes, type, signal, supplemental, remaining) {
  const limits = { limitInputPixels: 4_000_000, failOn: 'warning', ignoreIcc: true }
  const { format, autoOrient: { width, height }, pages = 1 } = await sharp(bytes, limits).metadata()
  if (type !== 'image/' + format || width < 16 || height < 16) return []
  const pixels = width * height * pages
  const posterOnly = pages > 120 || pixels > 24_000_000
  // Never seek through a long animation. A GIF's opening frame may supplement
  // an existing text review, but cannot qualify an image-only page for review.
  if (posterOnly && (!supplemental || format !== 'gif' || pages > 360 || pixels > 64_000_000)) return []

  // Jev rejects the entire request if either side is below 280px. Preserve
  // the aspect ratio and pad panoramic images instead of cropping the edges.
  const scale = Math.min(512 / Math.max(width, height), Math.max(1, 280 / Math.min(width, height)))
  const targetWidth = Math.max(280, Math.round(width * scale))
  const targetHeight = Math.max(280, Math.round(height * scale))

  // Use complete, composited frames. Re-encoding strips metadata and avoids
  // forwarding any site-supplied file or remote fetch URL to the model.
  const frames = []
  const samples = posterOnly || remaining === 1 ? [0]
    : remaining === 2 ? [0, pages - 1] : [0, Math.floor(pages / 2), pages - 1]
  for (const page of new Set(samples)) {
    signal.throwIfAborted()
    const frame = await sharp(bytes, { ...limits, page, pages: 1 })
      .autoOrient()
      .resize(targetWidth, targetHeight, { fit: 'contain', background: 'white' })
      .flatten({ background: 'white' })
      .jpeg({ quality: 80 })
      .timeout({ seconds: 2 })
      .toBuffer()
    if (frame.length > 256 * 1024) return []
    frames.push('data:image/jpeg;base64,' + frame.toString('base64'))
  }
  return frames
}
