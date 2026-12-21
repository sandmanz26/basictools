import { useRef, useState } from 'react'
import { ExternalLink, FileText, Link2, Loader2, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { openCvFile, storeCv } from '@/api/cv'
import { CV_ACCEPT, cvFileError } from '@/lib/cv'
import { safeUrl } from '@/lib/files'
import { toast } from '@/lib/toast'
import { useStore } from '@/store'

/** A talent's CV: uploaded file and/or link. Lives on the talent, so every project sees the same CV. */
export function CvField({ talentId, readOnly }: { talentId: string; readOnly?: boolean }) {
  const t = useStore((s) => s.talents.find((x) => x.id === talentId))
  const updateTalent = useStore((s) => s.updateTalent)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [editLink, setEditLink] = useState(false)
  const [link, setLink] = useState('')
  if (!t) return <p className="text-sm text-muted-foreground">Not linked to a Talent Pool entry.</p>

  const upload = async (f: File | undefined) => {
    if (!f) return
    const err = cvFileError(f)
    if (err) { toast(err, 'error', 5000); return }
    setBusy(true)
    try {
      const cv = await storeCv(f)
      updateTalent(t.id, { cvFileId: cv.id, cvFileName: cv.name })
      toast('CV uploaded')
    } catch (e) { toast(e instanceof Error ? e.message : 'Upload failed', 'error', 5000) } finally { setBusy(false) }
  }
  const open = () => openCvFile(t).catch((e: unknown) => toast(e instanceof Error ? e.message : 'Could not open the CV', 'error', 5000))
  const saveLink = () => {
    const v = link.trim()
    if (v && !safeUrl(v)) { toast('Use a link that starts with http:// or https://', 'error'); return }
    updateTalent(t.id, { cvUrl: v })
    setEditLink(false)
    toast(v ? 'CV link saved' : 'CV link removed')
  }
  const href = t.cvUrl ? safeUrl(t.cvUrl) : null

  return (
    <div className="space-y-2">
      {t.cvFileId && (
        <div className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
          <FileText className="size-4 shrink-0 text-muted-foreground" />
          <button type="button" className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => void open()}>{t.cvFileName || 'CV'}</button>
          {!readOnly && <Button variant="ghost" size="icon-xs" aria-label="Remove CV file" onClick={() => { if (confirm('Remove this CV file from the candidate?')) updateTalent(t.id, { cvFileId: undefined, cvFileName: undefined }) }}><X /></Button>}
        </div>
      )}
      {href && !editLink && (
        <div className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
          <Link2 className="size-4 shrink-0 text-muted-foreground" />
          <a href={href} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate font-medium hover:underline">{href.replace(/^https?:\/\//, '')}</a>
          <ExternalLink className="size-3.5 text-muted-foreground" />
          {!readOnly && <Button variant="ghost" size="icon-xs" aria-label="Edit CV link" onClick={() => { setLink(t.cvUrl ?? ''); setEditLink(true) }}><Link2 /></Button>}
        </div>
      )}
      {editLink && (
        <div className="flex gap-2">
          <Input autoFocus placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') saveLink(); if (e.key === 'Escape') setEditLink(false) }} />
          <Button size="sm" onClick={saveLink}>Save</Button>
          <Button size="sm" variant="ghost" onClick={() => setEditLink(false)}>Cancel</Button>
        </div>
      )}
      {!t.cvFileId && !href && !editLink && readOnly && <p className="text-sm text-muted-foreground">No CV yet.</p>}
      {!readOnly && !editLink && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Loader2 className="animate-spin" /> : <Upload />} {t.cvFileId ? 'Replace file' : 'Upload CV'}</Button>
          {!href && <Button size="sm" variant="outline" onClick={() => { setLink(''); setEditLink(true) }}><Link2 /> Add CV link</Button>}
        </div>
      )}
      <input ref={input} type="file" accept={CV_ACCEPT} className="hidden" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
    </div>
  )
}
