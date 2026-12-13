export const imageTypes = ['image/gif', 'image/jpeg', 'image/png', 'image/webp']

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

export async function sampleImage({ bytes, type }, signal) {
  if (!matchesHeader(bytes, type)) return []
  // Keep the native decoder out of the normal text-only path.
  const { default: sharp } = await import('sharp')
  signal.throwIfAborted()
  // A bad file supplies no evidence. A missing decoder must instead surface
  // as an outage, so a deployment problem cannot displace a waiting site.
  return renderFrames(sharp, bytes, type, signal).catch(() => [])
}

async function renderFrames(sharp, bytes, type, signal) {
  const limits = { limitInputPixels: 4_000_000, failOn: 'warning', ignoreIcc: true }
  const { format, width, height, pages = 1 } = await sharp(bytes, limits).metadata()
  if (type !== 'image/' + format || width < 16 || height < 16 || pages > 120 ||
      width * height * pages > 24_000_000) return []

  // Use complete, composited frames. Re-encoding strips metadata and avoids
  // forwarding any site-supplied file or remote fetch URL to the model.
  const frames = []
  for (const page of new Set([0, Math.floor(pages / 2), pages - 1])) {
    signal.throwIfAborted()
    const frame = await sharp(bytes, { ...limits, page, pages: 1 })
      .autoOrient()
      .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' })
      .jpeg({ quality: 80 })
      .timeout({ seconds: 2 })
      .toBuffer()
    if (frame.length > 256 * 1024) return []
    frames.push('data:image/jpeg;base64,' + frame.toString('base64'))
  }
  return frames
}
