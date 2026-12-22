import { useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import { ChevronRight, ExternalLink, FilePlus2, FileText, Folder, FolderSearch, FolderUp, Link2, Loader2, Paperclip, Save, Trash2, TriangleAlert, Upload, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/NativeSelect'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Card } from '@/components/pm/ui'
import { mkId, useCurrentUser, useStore } from '@/store'
import { useMicrosoft } from '@/lib/useMicrosoft'
import { MAX_UPLOAD_BYTES, cleanName, listFolder, rootPath, uploadFile, type DriveFile } from '@/lib/sharepoint'
import { fmtSize, safeUrl } from '@/lib/files'
import { friendlyMsError } from '@/lib/microsoft'
import { fmtDate, today } from '@/lib/constants'
import type { FileCategory, FileRef } from '@/types'

export const FILE_CATEGORIES: { value: FileCategory; label: string }[] = [
  { value: 'nda', label: 'NDA' },
  { value: 'agreement', label: 'Agreement' },
  { value: 'sow', label: 'SOW' },
  { value: 'invoice', label: 'Invoice' },
  { value: 'tax', label: 'Tax document' },
  { value: 'other', label: 'Other' },
]
const label = (c: string) => FILE_CATEGORIES.find((x) => x.value === c)?.label ?? c

interface Props {
  title?: string
  files: FileRef[]
  onChange: (files: FileRef[]) => void
  /** Categories offered in the picker. */
  categories: FileCategory[]
  /** Folder path under the SharePoint root, e.g. ['Project X', 'Contracts']. */
  folder: string[]
  canEdit: boolean
  hint?: string
  bare?: boolean // no Card wrapper (used inside dialogs)
  /** Optional "create and upload": builds a file (e.g. the invoice PDF) and puts it in the upload list. */
  generate?: { label: string; build: () => Promise<{ blob: Blob; filename: string }>; category?: FileCategory }
}

/** A file picked or generated but not uploaded yet: the user reviews it and presses Save. */
interface Staged { key: string; file: File; name: string; category: FileCategory }
const extOf = (n: string) => (/\.[a-z0-9]{1,8}$/i.exec(n)?.[0] ?? '')

/** Documents for a project / invoice / bill: upload to SharePoint (or OneDrive), attach one already there, or paste any link. */
export function FilesCard({ title = 'Files', files, onChange, categories, folder, canEdit, hint, bare, generate }: Props) {
  const ms = useMicrosoft()
  const msConfig = useStore((s) => s.msConfig)
  const { user } = useCurrentUser()
  const input = useRef<HTMLInputElement>(null)
  const [category, setCategory] = useState<FileCategory>(categories[0] ?? 'other')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [linking, setLinking] = useState(false)
  const [link, setLink] = useState({ name: '', url: '' })
  const [picking, setPicking] = useState<{ path: string[]; items: DriveFile[] | null } | null>(null)
  const [staged, setStaged] = useState<Staged[]>([])

  const refs = (list: Omit<FileRef, 'id' | 'addedAt' | 'addedBy' | 'category'>[], cat = category): FileRef[] =>
    list.map((f) => ({ ...f, id: mkId(''), category: cat, addedAt: new Date().toISOString(), addedBy: user.name }))
  const add = (list: Omit<FileRef, 'id' | 'addedAt' | 'addedBy' | 'category'>[], cat = category) => onChange([...files, ...refs(list, cat)])

  const stage = (picked: File[], cat = category) => {
    setError('')
    const big = picked.find((f) => f.size > MAX_UPLOAD_BYTES)
    if (big) setError(`${big.name} is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB. Upload it in SharePoint directly and add the link instead.`)
    setStaged((s) => [...s, ...picked.filter((f) => f.size <= MAX_UPLOAD_BYTES).map((file) => ({ key: nanoid(6), file, name: file.name, category: cat }))])
  }

  /** Upload everything in the list, then attach it. Files that failed stay in the list to retry. */
  const save = async () => {
    setError('')
    const left: Staged[] = []
    let all = files // `files` is the list from when Save was pressed: keep adding to one copy, or each file would replace the last
    let firstError = ''
    for (const st of staged) {
      try {
        const name = cleanName(st.name.trim() || st.file.name)
        const fileName = extOf(name) ? name : name + extOf(st.file.name)
        const f = fileName === st.file.name ? st.file : new File([st.file], fileName, { type: st.file.type })
        setBusy(`Uploading ${fileName}…`)
        const r = await uploadFile(msConfig, f, folder, (pct) => setBusy(`Uploading ${fileName} ${pct}%`))
        all = [...all, ...refs([{ name: r.name, url: r.url, size: r.size, source: 'sharepoint' }], st.category)]
        onChange(all)
      } catch (e) {
        left.push(st)
        firstError ||= friendlyMsError(e instanceof Error ? e.message : String(e))
      }
    }
    setStaged(left)
    setError(firstError)
    setBusy('')
  }

  const create = async () => {
    if (!generate) return
    setError(''); setBusy('Creating the file…')
    try {
      const { blob, filename } = await generate.build()
      stage([new File([blob], filename, { type: blob.type || 'application/pdf' })], generate.category ?? category)
    } catch (e) { setError('Could not create the file: ' + (e instanceof Error ? e.message : String(e))) }
    setBusy('')
  }

  const open = async (path: string[]) => {
    setError('')
    setPicking({ path, items: null })
    try { setPicking({ path, items: await listFolder(msConfig, path) }) } catch (e) { setPicking(null); setError(friendlyMsError(e instanceof Error ? e.message : String(e))) }
  }
  const browse = () => void open(rootPath(msConfig, folder))

  const addLink = () => {
    const url = safeUrl(link.url)
    if (!url) { setError('That does not look like a web link. Paste the full address, e.g. https://…'); return }
    add([{ name: link.name.trim() || new URL(url).pathname.split('/').filter(Boolean).pop() || url, url, source: /sharepoint\.com|onedrive\.live\.com|1drv\.ms/i.test(url) ? 'sharepoint' : 'link' }])
    setLink({ name: '', url: '' }); setLinking(false); setError('')
  }

  const blocked = !ms.configured ? 'config' : !ms.account ? 'signin' : null
  const body = (
    <div className="space-y-3">
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          {categories.length > 1 && <NativeSelect className="w-40" value={category} onChange={(v) => setCategory(v as FileCategory)} options={categories.map((c) => ({ value: c, label: label(c) }))} />}
          <input ref={input} type="file" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) stage(f) }} />
          {generate && <Button size="sm" disabled={!!blocked || !!busy} onClick={() => void create()}><FilePlus2 /> {generate.label}</Button>}
          <Button size="sm" variant={generate ? 'outline' : 'default'} disabled={!!blocked || !!busy} onClick={() => input.current?.click()}><Upload /> Upload to SharePoint</Button>
          <Button size="sm" variant="outline" disabled={!!blocked || !!busy} onClick={browse}><FolderSearch /> Pick from SharePoint</Button>
          <Button size="sm" variant="outline" onClick={() => setLinking((v) => !v)}><Link2 /> Add link</Button>
          {busy && <span aria-live="polite" className="text-xs text-muted-foreground">{busy}</span>}
        </div>
      )}
      {canEdit && blocked && (
        <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{blocked === 'config' ? 'Microsoft is not set up yet.' : 'Connect Microsoft to upload to SharePoint.'}{' '}
            {blocked === 'signin' ? <button className="font-medium underline" onClick={ms.connect}>Connect now</button> : <Link to="/pm/settings" className="font-medium underline">Open settings</Link>}
            {' '}You can still add links.</span>
        </div>
      )}
      {linking && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/30 p-2">
          <Input className="h-8 w-44" placeholder="Name (optional)" value={link.name} onChange={(e) => setLink({ ...link, name: e.target.value })} />
          <Input className="h-8 min-w-56 flex-1" placeholder="https://contoso.sharepoint.com/…" value={link.url} onChange={(e) => setLink({ ...link, url: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && addLink()} />
          <Button size="sm" disabled={!link.url.trim()} onClick={addLink}>Add</Button>
        </div>
      )}
      {staged.length > 0 && (
        <div className="space-y-2 rounded-lg border border-primary/30 bg-muted/30 p-2">
          <div className="text-xs font-medium">Ready to upload to <code className="rounded bg-muted px-1">{rootPath(msConfig, folder).join(' / ')}</code>. Check the names, then Save.</div>
          {staged.map((st) => (
            <div key={st.key} className="flex flex-wrap items-center gap-2">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <Input aria-label="File name" className="h-8 min-w-40 flex-1" value={st.name} disabled={!!busy} onChange={(e) => setStaged((s) => s.map((x) => (x.key === st.key ? { ...x, name: e.target.value } : x)))} />
              <span className="text-xs text-muted-foreground">{fmtSize(st.file.size)}</span>
              {categories.length > 1 && <NativeSelect className="w-36" disabled={!!busy} value={st.category} onChange={(v) => setStaged((s) => s.map((x) => (x.key === st.key ? { ...x, category: v as FileCategory } : x)))} options={categories.map((c) => ({ value: c, label: label(c) }))} />}
              <Button variant="ghost" size="icon-xs" aria-label={`Remove ${st.name} from the upload list`} disabled={!!busy} onClick={() => setStaged((s) => s.filter((x) => x.key !== st.key))}><X /></Button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={!!busy || staged.some((x) => !x.name.trim())} onClick={() => void save()}>{busy ? <Loader2 className="animate-spin" /> : <Save />} Save {staged.length > 1 ? `${staged.length} files` : 'file'}</Button>
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setStaged([])}>Cancel</Button>
          </div>
        </div>
      )}
      {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs whitespace-pre-line text-red-700 dark:bg-red-950 dark:text-red-300">{error}</div>}

      {files.length === 0 ? <div className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">No files yet.</div> : (
        <ul className="divide-y rounded-lg border">
          {files.map((f) => {
            const href = safeUrl(f.url)
            return (
              <li key={f.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 truncate font-medium hover:underline">{f.name}<ExternalLink className="size-3 shrink-0 text-muted-foreground" /></a> : <span className="font-medium">{f.name}</span>}
                  <div className="text-xs text-muted-foreground">{[f.source === 'sharepoint' ? 'SharePoint' : 'Link', f.size ? fmtSize(f.size) : '', `${f.addedBy || 'someone'} · ${fmtDate(f.addedAt.slice(0, 10) || today())}`].filter(Boolean).join(' · ')}</div>
                </div>
                {categories.length > 1 && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium">{label(f.category)}</span>}
                {canEdit && <Button variant="ghost" size="icon-xs" title="Remove from the list (the file stays in SharePoint)" onClick={() => onChange(files.filter((x) => x.id !== f.id))}><Trash2 className="text-destructive" /></Button>}
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-[11px] text-muted-foreground">Only the name and link are saved in Ainz Internal Tool. Access follows SharePoint’s own permissions. Uploads up to {MAX_UPLOAD_BYTES / 1024 / 1024} MB.</p>

      <Dialog open={!!picking} onOpenChange={(o) => !o && setPicking(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Pick from SharePoint</DialogTitle>
            <DialogDescription>Open folders to find the file, then attach it.</DialogDescription>
          </DialogHeader>
          {picking && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1 text-xs">
                <Button size="xs" variant="outline" disabled={picking.path.length === 0} onClick={() => void open(picking.path.slice(0, -1))}><FolderUp /> Up</Button>
                <button className="rounded px-1 py-0.5 hover:bg-muted" onClick={() => void open([])}>{msConfig.sharepoint?.siteUrl ? 'Library' : 'OneDrive'}</button>
                {picking.path.map((p, i) => (
                  <span key={i} className="flex items-center gap-1">
                    <ChevronRight className="size-3 text-muted-foreground" />
                    <button className={i === picking.path.length - 1 ? 'rounded px-1 py-0.5 font-medium' : 'rounded px-1 py-0.5 hover:bg-muted'} onClick={() => void open(picking.path.slice(0, i + 1))}>{p}</button>
                  </span>
                ))}
                {JSON.stringify(picking.path) !== JSON.stringify(rootPath(msConfig, folder)) && <button className="ml-auto text-primary underline-offset-2 hover:underline" onClick={browse}>Back to this item’s folder</button>}
              </div>
              <div className="max-h-80 space-y-1 overflow-y-auto">
                {!picking.items && <div className="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</div>}
                {picking.items?.length === 0 && <div className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">This folder is empty. Go up to look elsewhere, or upload a file first.</div>}
                {picking.items?.map((d) => {
                  if (d.isFolder) return (
                    <button key={d.id} className="flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => void open([...picking.path, d.name])}>
                      <Folder className="size-4 text-amber-500" />
                      <span className="min-w-0 flex-1 truncate font-medium">{d.name}</span>
                      <ChevronRight className="size-3.5 text-muted-foreground" />
                    </button>
                  )
                  const used = files.some((f) => f.url === d.url)
                  return (
                    <div key={d.id} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
                      <Paperclip className="size-3.5 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{d.name}</span>
                      <span className="text-xs text-muted-foreground">{fmtSize(d.size)}</span>
                      <Button size="xs" variant="outline" disabled={used} onClick={() => add([{ name: d.name, url: d.url, size: d.size, source: 'sharepoint' }])}>{used ? 'Added' : 'Attach'}</Button>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
  return bare ? body : <Card title={<span className="flex items-center gap-2"><Paperclip className="size-4" /> {title}{files.length > 0 && <span className="font-normal text-muted-foreground">({files.length})</span>}</span>}>{body}</Card>
}
