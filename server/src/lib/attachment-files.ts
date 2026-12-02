import { AppError, badRequest } from './errors.js'

/** Graph's sendMail takes ~4 MB of JSON and base64 adds a third, so raw files stay under 3 MB per email. */
export const MAX_ATTACH_BYTES = 3 * 1024 * 1024
export const ALLOWED_EXT = ['pdf', 'docx', 'xlsx', 'pptx', 'png', 'jpg', 'jpeg', 'zip', 'txt', 'csv'] as const
export const BLOCKED_EXT = [
  'exe', 'bat', 'cmd', 'com', 'scr', 'msi', 'msp', 'pif', 'cpl', 'dll', 'sys', 'js', 'jse', 'mjs', 'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1',
  'sh', 'bash', 'zsh', 'jar', 'lnk', 'hta', 'reg', 'app', 'dmg', 'apk', 'bin', 'iso', 'docm', 'xlsm', 'pptm', 'py', 'rb', 'pl', 'php',
]
export const SHAREPOINT_HINT = 'For larger files, upload to SharePoint or OneDrive and send the link instead.'

const OOXML = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
/** MIME types a client may declare for each extension. application/octet-stream is always tolerated (the magic bytes decide). */
const MIME_FOR: Record<(typeof ALLOWED_EXT)[number], string[]> = {
  pdf: ['application/pdf'],
  docx: [OOXML.docx],
  xlsx: [OOXML.xlsx],
  pptx: [OOXML.pptx],
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/jpg'],
  jpeg: ['image/jpeg', 'image/jpg'],
  zip: ['application/zip', 'application/x-zip-compressed'],
  txt: ['text/plain'],
  csv: ['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain'],
}
/** The content type stored (and served back) per extension, never the client's raw string. */
const CANONICAL: Record<(typeof ALLOWED_EXT)[number], string> = {
  pdf: 'application/pdf', docx: OOXML.docx, xlsx: OOXML.xlsx, pptx: OOXML.pptx, png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  zip: 'application/zip', txt: 'text/plain', csv: 'text/csv',
}

export const extOf = (name: string) => {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

/** A safe display / download name: no path, no control or reserved characters, at most 255 chars with the extension kept. */
export function sanitizeFileName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  let n = (raw.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069<>:"|?*]/g, '').replace(/\s+/g, ' ').trim()
  n = n.replace(/^\.+/, '').replace(/[. ]+$/, '')
  if (n.length > 255) {
    const ext = extOf(n)
    n = ext ? `${n.slice(0, 254 - ext.length)}.${ext}` : n.slice(0, 255)
  }
  return n
}

const startsWith = (b: Buffer, sig: number[]) => b.length >= sig.length && sig.every((v, i) => b[i] === v)

/** Throws a 400 naming the problem, or returns the canonical content type. */
export function validateAttachment(file: { name: string; contentType: string; data: Buffer }): { name: string; contentType: string } {
  const name = sanitizeFileName(file.name)
  if (!name) throw badRequest('The file needs a name.')
  const ext = extOf(name)
  if (BLOCKED_EXT.includes(ext)) throw badRequest(`"${name}" is a program or script file type (.${ext}) and cannot be attached.`, { code: 'BLOCKED_TYPE' })
  if (!(ALLOWED_EXT as readonly string[]).includes(ext)) throw badRequest(`"${name}" cannot be attached. Allowed: PDF, Word, Excel, PowerPoint, PNG, JPG, ZIP, TXT, CSV.`, { code: 'TYPE_NOT_ALLOWED' })
  const e = ext as (typeof ALLOWED_EXT)[number]
  const declared = file.contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (declared && declared !== 'application/octet-stream' && !MIME_FOR[e].includes(declared)) {
    throw badRequest(`"${name}" is declared as ${declared}, which does not match its .${ext} extension.`, { code: 'MIME_MISMATCH' })
  }
  const d = file.data
  if (d.length === 0) throw badRequest(`"${name}" is empty.`)
  // Programs and scripts disguised under an allowed extension.
  if (startsWith(d, [0x4d, 0x5a]) || startsWith(d, [0x7f, 0x45, 0x4c, 0x46]) || startsWith(d, [0x23, 0x21]) || startsWith(d, [0xca, 0xfe, 0xba, 0xbe])) {
    throw badRequest(`"${name}" looks like a program, not a .${ext} file.`, { code: 'MAGIC_MISMATCH' })
  }
  const bad = () => badRequest(`The content of "${name}" is not a valid .${ext} file.`, { code: 'MAGIC_MISMATCH' })
  switch (e) {
    case 'pdf':
      if (d.subarray(0, 1024).indexOf('%PDF-') < 0) throw bad()
      break
    case 'png':
      if (!startsWith(d, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) throw bad()
      break
    case 'jpg':
    case 'jpeg':
      if (!startsWith(d, [0xff, 0xd8, 0xff])) throw bad()
      break
    case 'zip':
      if (!startsWith(d, [0x50, 0x4b, 0x03, 0x04]) && !startsWith(d, [0x50, 0x4b, 0x05, 0x06])) throw bad()
      break
    case 'docx':
    case 'xlsx':
    case 'pptx':
      if (!startsWith(d, [0x50, 0x4b, 0x03, 0x04]) || d.indexOf('[Content_Types].xml') < 0) throw bad()
      break
    case 'txt':
    case 'csv':
      if (d.subarray(0, 8000).includes(0)) throw bad()
      break
  }
  return { name, contentType: CANONICAL[e] }
}

/** Decoded size of a base64 string without decoding it. */
export const base64Size = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)

/** Strictly decode base64 (whitespace tolerated). Oversized input is refused with 413 before any decoding. */
export function decodeBase64(raw: string): Buffer {
  const b64 = raw.replace(/\s+/g, '')
  if (base64Size(b64) > MAX_ATTACH_BYTES) throw tooLarge(`This file is larger than ${MAX_ATTACH_BYTES / 1024 / 1024} MB. ${SHAREPOINT_HINT}`)
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 === 1) throw badRequest('The file is not valid base64.')
  return Buffer.from(b64, 'base64')
}

export const tooLarge = (message: string) => new AppError(413, 'PAYLOAD_TOO_LARGE', message)
