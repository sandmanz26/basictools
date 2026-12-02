import { badRequest } from '../../lib/errors.js'

export const MAX_LOGO_BYTES = 300 * 1024

/** Real image type from the first bytes. The declared type in the data URL is never trusted. */
export function sniffImage(b: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

/** '' clears the logo. Otherwise returns the normalised data URL (mime from the bytes) or throws 400. */
export function parseLogo(input: string): string {
  if (input === '') return ''
  const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(input)
  if (!m?.[1] || m[1].length % 4 !== 0) throw badRequest('logo must be a base64 image data URL.')
  const bytes = Buffer.from(m[1], 'base64')
  if (bytes.length > MAX_LOGO_BYTES) throw badRequest('logo is larger than 300 KB. Resize it first.')
  const mime = sniffImage(bytes)
  if (!mime) throw badRequest('logo must be a png, jpeg or webp image.')
  return `data:${mime};base64,${m[1]}`
}
