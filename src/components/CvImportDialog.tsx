import { useRef, useState } from 'react'
import { FileText, Link2, Loader2, Sparkles, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { NativeSelect } from '@/components/NativeSelect'
import { readCv, storeCv } from '@/api/cv'
import { SOURCES } from '@/lib/constants'
import { CV_ACCEPT, cvFileError, type CvFields } from '@/lib/cv'
import { safeUrl } from '@/lib/files'
import { toast } from '@/lib/toast'
import { useStore } from '@/store'
import { digits as norm } from '@/lib/talent'
import type { Position, Talent } from '@/types'

const EMPTY: CvFields = { name: '', email: '', phone: '', skills: '', portfolio: '', summary: '' }

/**
 * Add a candidate from a CV: upload a file (PDF/DOCX/TXT) and the details are read automatically,
 * or paste a CV link. Everything is shown for review before anything is saved.
 * With projectId it also adds the person to that project's pipeline; without it, only to the Talent Pool.
 */
export function CvImportDialog({ projectId, positions = [], onClose }: { projectId?: string; positions?: Position[]; onClose: () => void }) {
  const { talents, addTalent, updateTalent, addTalentsToProject } = useStore()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [link, setLink] = useState('')
  const [f, setF] = useState<CvFields>(EMPTY)
  const [source, setSource] = useState(SOURCES[0])
  const [positionId, setPositionId] = useState(positions[0]?.id ?? '')
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [info, setInfo] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null)
  const set = (p: Partial<CvFields>) => setF((x) => ({ ...x, ...p }))

  const pick = async (fl: File | undefined) => {
    if (!fl) return
    const err = cvFileError(fl)
    if (err) { setInfo({ tone: 'err', text: err }); return }
    setFile(fl); setReading(true); setInfo(null)
    try {
      const r = await readCv(fl)
      // Never overwrite what the user already typed.
      setF((cur) => Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k, cur[k as keyof CvFields] || v])) as unknown as CvFields)
      setInfo(r.note ? { tone: 'warn', text: r.note } : { tone: 'ok', text: r.engine === 'ai' ? 'Read with AI. Please check the details below.' : 'Details filled in from the CV. Please check them below.' })
    } catch {
      setInfo({ tone: 'warn', text: 'This file could not be read. You can still attach it and fill in the details by hand.' })
    } finally { setReading(false) }
  }

  const existing = (): Talent | undefined => {
    const email = f.email.trim().toLowerCase()
    const phone = norm(f.phone)
    return talents.find((t) => (email && t.email.toLowerCase() === email) || (phone.length >= 9 && norm(t.phone) === phone))
  }
  const dup = existing()
  const linkOk = !link.trim() || !!safeUrl(link.trim())
  const canSave = !!f.name.trim() && linkOk && !reading && !saving && (!!file || !!link.trim() || !!f.email || !!f.phone)

  const save = async () => {
    setSaving(true)
    try {
      const cv = file ? await storeCv(file) : null
      const cvPatch: Partial<Talent> = {
        ...(cv ? { cvFileId: cv.id, cvFileName: cv.name } : {}),
        ...(link.trim() ? { cvUrl: link.trim() } : {}),
      }
      const notes = f.summary.trim()
      let talentId: string
      if (dup) {
        // Known person: attach the CV and fill only blank fields.
        talentId = dup.id
        updateTalent(dup.id, {
          ...cvPatch,
          ...(!dup.phone && f.phone ? { phone: f.phone.trim() } : {}),
          ...(!dup.email && f.email ? { email: f.email.trim() } : {}),
          ...(!dup.skills && f.skills ? { skills: f.skills } : {}),
          ...(!dup.portfolio && safeUrl(f.portfolio) ? { portfolio: f.portfolio } : {}),
          ...(!dup.notes && notes ? { notes } : {}),
        })
      } else {
        talentId = addTalent({
          name: f.name.trim(), email: f.email.trim(), phone: f.phone.trim(), skills: f.skills, notes, source,
          ...(safeUrl(f.portfolio) ? { portfolio: f.portfolio } : {}), ...cvPatch,
        })
      }
      if (projectId) {
        const added = addTalentsToProject(projectId, [talentId], positionId)
        toast(added ? `${f.name.trim()} added to the pipeline` : `${f.name.trim()} is already in this project. CV updated.`, added ? 'success' : 'info')
      } else {
        toast(dup ? `CV added to ${dup.name}` : `${f.name.trim()} added to the Talent Pool`)
      }
      onClose()
    } catch (e) {
      setInfo({ tone: 'err', text: e instanceof Error ? e.message : 'Could not save. Please try again.' })
    } finally { setSaving(false) }
  }

  const tone = { ok: 'bg-emerald-50 text-emerald-800', warn: 'bg-amber-50 text-amber-900', err: 'bg-red-50 text-red-800' }

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add from CV</DialogTitle>
          <DialogDescription>Upload a CV and the details are filled in automatically, or paste a link to the CV. Check everything before saving.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Source: file and/or link */}
          {file ? (
            <div className="flex items-center gap-3 rounded-lg border px-3 py-2.5">
              {reading ? <Loader2 className="size-5 animate-spin text-muted-foreground" /> : <FileText className="size-5 text-muted-foreground" />}
              <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{file.name}</div><div className="text-xs text-muted-foreground">{reading ? 'Reading the CV…' : `${Math.ceil(file.size / 1024)} KB`}</div></div>
              <Button variant="ghost" size="icon" aria-label="Remove file" disabled={reading} onClick={() => { setFile(null); setInfo(null) }}><X /></Button>
            </div>
          ) : (
            <button type="button" onClick={() => input.current?.click()}
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files[0]) }}
              className="flex w-full flex-col items-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-sm text-muted-foreground hover:border-foreground/30 hover:bg-muted/40">
              <Upload className="size-5" />
              <span className="font-medium text-foreground">Drop a CV here or click to choose</span>
              <span className="text-xs">PDF, DOCX or TXT · max 3 MB</span>
            </button>
          )}
          <input ref={input} type="file" accept={CV_ACCEPT} className="hidden" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = '' }} />

          <div className="space-y-1">
            <Label htmlFor="cv-link" className="flex items-center gap-1.5"><Link2 className="size-3.5" /> CV link <span className="font-normal text-muted-foreground">(optional: Drive, LinkedIn, SharePoint…)</span></Label>
            <Input id="cv-link" placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} aria-invalid={!linkOk} />
            {!linkOk && <p className="text-xs text-destructive">Use a link that starts with http:// or https://</p>}
          </div>

          {info && <div role="status" className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm ${tone[info.tone]}`}>{info.tone === 'ok' && <Sparkles className="mt-0.5 size-4 shrink-0" />}{info.text}</div>}

          {/* Review */}
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1"><Label htmlFor="cv-name">Full name *</Label><Input id="cv-name" maxLength={200} value={f.name} onChange={(e) => set({ name: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="cv-email">Email</Label><Input id="cv-email" type="email" maxLength={320} value={f.email} onChange={(e) => set({ email: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="cv-phone">Phone</Label><Input id="cv-phone" maxLength={60} value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></div>
            {projectId && (
              <div className="space-y-1"><Label>Position</Label><NativeSelect className="w-full" value={positionId} onChange={setPositionId} placeholder="No position" options={positions.map((p) => ({ value: p.id, label: p.title }))} /></div>
            )}
            <div className={projectId ? 'space-y-1' : 'col-span-2 space-y-1'}><Label htmlFor="cv-portfolio">LinkedIn / portfolio</Label><Input id="cv-portfolio" maxLength={500} value={f.portfolio} onChange={(e) => set({ portfolio: e.target.value })} /></div>
            <div className="col-span-2 space-y-1"><Label>Source</Label><NativeSelect className="w-full" value={source} onChange={setSource} options={SOURCES.map((x) => ({ value: x, label: x }))} /></div>
            <div className="col-span-2 space-y-1"><Label htmlFor="cv-skills">Skills</Label><Input id="cv-skills" maxLength={5000} value={f.skills} onChange={(e) => set({ skills: e.target.value })} /></div>
            <div className="col-span-2 space-y-1"><Label htmlFor="cv-notes">Summary</Label><Textarea id="cv-notes" rows={2} maxLength={2000} value={f.summary} onChange={(e) => set({ summary: e.target.value })} /></div>
          </div>
          {dup && <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900"><strong>{dup.name}</strong> is already in the Talent Pool (same email or phone). The CV will be attached to that person and only empty fields filled in.</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button disabled={!canSave} onClick={() => void save()}>{saving ? <><Loader2 className="animate-spin" /> Saving…</> : projectId ? 'Add to pipeline' : 'Add to Talent Pool'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
