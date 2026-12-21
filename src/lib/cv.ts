/** Read a CV (PDF / DOCX / TXT) in the browser and pull out the basics to pre-fill a candidate. */

export interface CvFields {
  name: string
  email: string
  phone: string
  skills: string
  portfolio: string
  /** Short summary / latest role, goes into notes. */
  summary: string
}

export const CV_ACCEPT = '.pdf,.docx,.txt'
export const MAX_CV_BYTES = 3 * 1024 * 1024

const ext = (n: string) => n.slice(n.lastIndexOf('.') + 1).toLowerCase()

export function cvFileError(file: File): string | null {
  if (!['pdf', 'docx', 'txt'].includes(ext(file.name))) return 'Use a PDF, DOCX or TXT file.'
  if (file.size > MAX_CV_BYTES) return 'The CV is larger than 3 MB. Upload it to SharePoint/Drive and paste the link instead.'
  if (file.size === 0) return 'The file is empty.'
  return null
}

/** Plain text of the file. Libraries are loaded only when a CV is actually read. */
export async function extractCvText(file: File): Promise<string> {
  const e = ext(file.name)
  if (e === 'txt') return file.text()
  if (e === 'docx') {
    const mammoth = await import('mammoth')
    const r = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })
    return r.value
  }
  const pdfjs = await import('pdfjs-dist')
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const pages: string[] = []
  for (let i = 1; i <= Math.min(doc.numPages, 10); i++) {
    const page = await doc.getPage(i)
    const content = await page.getTextContent()
    let line = ''
    const lines: string[] = []
    let lastY: number | null = null
    for (const it of content.items) {
      if (!('str' in it)) continue
      const y = it.transform[5]
      if (lastY !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = '' }
      line += (line && !line.endsWith(' ') && it.str && !it.str.startsWith(' ') ? ' ' : '') + it.str
      lastY = y
      if (it.hasEOL) { lines.push(line); line = ''; lastY = null }
    }
    if (line) lines.push(line)
    pages.push(lines.join('\n'))
  }
  return pages.join('\n')
}

const SKILLS = [
  'JavaScript', 'TypeScript', 'React', 'Next.js', 'Vue', 'Angular', 'Svelte', 'Node.js', 'Express', 'NestJS', 'Python', 'Django', 'Flask',
  'FastAPI', 'Java', 'Spring', 'Kotlin', 'Swift', 'Flutter', 'Dart', 'React Native', 'Go', 'Golang', 'Rust', 'C#', '.NET', 'PHP', 'Laravel',
  'Ruby', 'Rails', 'SQL', 'PostgreSQL', 'MySQL', 'MongoDB', 'Redis', 'GraphQL', 'Docker', 'Kubernetes', 'AWS', 'GCP', 'Azure', 'Terraform',
  'Git', 'CI/CD', 'Linux', 'HTML', 'CSS', 'Tailwind', 'Figma', 'Sketch', 'Adobe XD', 'Photoshop', 'Illustrator', 'UI/UX', 'Jira', 'Scrum',
  'Agile', 'Selenium', 'Cypress', 'Playwright', 'Jest', 'QA', 'Machine Learning', 'TensorFlow', 'PyTorch', 'Pandas', 'Power BI', 'Tableau',
  'Excel', 'SEO', 'Google Ads', 'Salesforce', 'SAP', 'Product Management', 'Project Management',
]

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Best-effort heuristics. Always shown to the user for review before saving. */
export function parseCvText(text: string): CvFields {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ')
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean)

  const email = clean.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? ''

  // Phone: +62 / 08 style or any 9–15 digit run with separators.
  const phoneRaw = clean.match(/(\+?\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,5}/g)?.find((p) => {
    const d = p.replace(/\D/g, '')
    return d.length >= 9 && d.length <= 15 && !/^(19|20)\d{2}(19|20)\d{2}$/.test(d)
  }) ?? ''
  const phone = phoneRaw.trim()

  const urls = clean.match(/(https?:\/\/)?(www\.)?(linkedin\.com|github\.com|behance\.net|dribbble\.com|gitlab\.com)\/[^\s,;)]+/gi) ?? []
  const portfolio = urls[0] ? (urls[0].startsWith('http') ? urls[0] : 'https://' + urls[0]) : ''

  // Name: first short line that looks like a person's name (letters only, 2–5 words), not a heading.
  const HEAD = /^(curriculum vitae|cv|resume|résumé|profile|profil|contact|summary|ringkasan|about me|data diri)$/i
  const name = lines.slice(0, 8).find((l) => {
    if (HEAD.test(l) || l.includes('@') || /\d/.test(l)) return false
    const words = l.split(' ')
    return words.length >= 2 && words.length <= 5 && /^[\p{L}.' -]+$/u.test(l) && l.length <= 60
  }) ?? ''
  const nameTitle = name && name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()) : name

  const found = SKILLS.filter((s) => new RegExp(`(^|[^\\p{L}])${esc(s)}($|[^\\p{L}])`, 'iu').test(clean))
  const skills = [...new Set(found.map((s) => (s === 'Golang' ? 'Go' : s)))].join(', ')

  // Summary: the paragraph after a summary/profile heading, else the first long line.
  const idx = lines.findIndex((l) => /^(summary|profile|profil|about me|tentang saya|ringkasan|objective)\b/i.test(l))
  const NEXT = /^(skills?|keahlian|experience|work experience|pengalaman|education|pendidikan|projects?|certifications?|languages?)\b/i
  const after = idx >= 0 ? lines.slice(idx + 1, idx + 5) : []
  const stop = after.findIndex((l) => NEXT.test(l))
  const summary = (idx >= 0 ? after.slice(0, stop < 0 ? undefined : stop).join(' ') : lines.find((l) => l.length > 80) ?? '').slice(0, 500)

  return { name: nameTitle, email, phone, skills, portfolio, summary }
}
