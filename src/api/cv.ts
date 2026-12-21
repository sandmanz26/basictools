import { API_ON, getBlob, get, post } from './client'
import { getFile, putFile } from '@/lib/files'
import { extractCvText, parseCvText, type CvFields } from '@/lib/cv'
import type { Talent } from '@/types'

export interface ReadCv { fields: CvFields; engine: 'ai' | 'basic'; note?: string }

/** Read a CV file: text in the browser, then AI on the server when configured, else the built-in heuristics. */
export async function readCv(file: File): Promise<ReadCv> {
  const text = await extractCvText(file)
  const basic = parseCvText(text)
  if (text.trim().length < 20) return { fields: basic, engine: 'basic', note: 'No text was found in this file (is it a scanned image?). Please fill in the details by hand.' }
  if (!API_ON) return { fields: basic, engine: 'basic' }
  try {
    const { ai } = await get<{ ai: boolean }>('/talents/cv/config')
    if (!ai) return { fields: basic, engine: 'basic' }
    const f = await post<CvFields>('/talents/cv/extract', { text: text.slice(0, 60_000) })
    // Keep anything the AI left blank that the basic reader found.
    const merged = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v || basic[k as keyof CvFields]])) as unknown as CvFields
    return { fields: merged, engine: 'ai' }
  } catch {
    return { fields: basic, engine: 'basic', note: 'AI reading is unavailable right now, so the basic reader was used.' }
  }
}

const toBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
  r.onerror = () => reject(r.error)
  r.readAsDataURL(file)
})

/** Store the CV file: on the server in API mode, in this browser (IndexedDB) otherwise. */
export async function storeCv(file: File): Promise<{ id: string; name: string }> {
  if (API_ON) {
    const r = await post<{ id: string; name: string }>('/talents/cv', { name: file.name, contentType: file.type || 'application/octet-stream', base64: await toBase64(file) })
    return { id: r.id, name: r.name }
  }
  const id = 'cv-' + crypto.randomUUID()
  await putFile(id, file)
  return { id, name: file.name }
}

/** Open the talent's CV file in a new tab. */
export async function openCvFile(t: Pick<Talent, 'cvFileId' | 'cvFileName'>) {
  if (!t.cvFileId) return
  const blob = API_ON && !t.cvFileId.startsWith('cv-') ? await getBlob(`/talents/cv/${t.cvFileId}/content`) : await getFile(t.cvFileId)
  if (!blob) throw new Error('This CV file is only stored on the computer it was uploaded from.')
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
