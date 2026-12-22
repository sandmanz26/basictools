import { useEffect, useMemo, useState } from 'react'
import { nanoid } from 'nanoid'
import { useSearchParams } from 'react-router-dom'
import { Ban, BadgeCheck, Download, Inbox, Plus, Search, Trash2, TriangleAlert, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { NumberInput } from '@/components/NumberInput'
import { NativeSelect } from '@/components/NativeSelect'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Card, Empty, PageHeader, pageCls } from '@/components/pm/ui'
import { FilesCard } from '@/components/FilesCard'
import { CalendarReminderButton } from '@/components/pm/CalendarReminderButton'
import { useCan, useCurrentUser, useStore } from '@/store'
import { BILL_CATEGORIES, BILL_STATE_META, billBalance, billNetPayable, billPaid, billTax, billTotal, billWithholding, billsDueWithin, billsOutstanding, billsOverdue, effectiveBillStatus, findDuplicateBill, type BillState } from '@/lib/bills'
import { reminderFromBill } from '@/lib/calendarReminder'
import { addDays, localToday } from '@/lib/billing'
import { currencyOptions, curOf, decimalsOf, fmtMoney, fmtTotals, sumBy } from '@/lib/money'
import { fmtDate } from '@/lib/constants'
import { downloadCsv } from '@/lib/csv'
import { exportName } from '@/lib/importExport'
import { cn } from '@/lib/utils'
import type { Bill, Currency } from '@/types'

type Draft = Omit<Bill, 'id' | 'createdAt' | 'createdBy'> & { id?: string }
const NEW_TERM_DAYS = 30
const blank = (today: string): Draft => ({
  projectId: '', vendor: '', number: '', description: '', category: BILL_CATEGORIES[0], issueDate: today, receivedDate: today,
  dueDate: addDays(today, NEW_TERM_DAYS), currency: 'IDR', subtotal: 0, taxPct: 11, whtPct: 0, status: 'received',
  approvedBy: '', approvedAt: '', payments: [], notes: '', attachments: [],
})
const STATUS_FILTERS = [
  { value: 'open', label: 'To pay' }, { value: 'overdue', label: 'Overdue' }, { value: 'received', label: 'Waiting approval' },
  { value: 'paid', label: 'Paid' }, { value: 'void', label: 'Void' }, { value: 'all', label: 'All' },
]

function StateBadge({ state }: { state: BillState }) {
  const m = BILL_STATE_META[state]
  return <span className={cn('rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap', m.tone)}>{m.label}</span>
}

/**
 * Incoming invoices (invoice masuk): what vendors bill us. Record them when they arrive, approve, pay (in parts if
 * needed) and keep the vendor's PDF and the transfer proof with them. Outgoing invoices to clients live per project.
 */
export default function PmBills() {
  const { bills, projects, schedules, addBill, updateBill, deleteBill, addBillPayment, removeBillPayment } = useStore()
  const canEdit = useCan()('pm.invoice')
  const { user } = useCurrentUser()
  const today = localToday()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('open')
  const [projectFilter, setProjectFilter] = useState('*')
  const [category, setCategory] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [pay, setPay] = useState<{ date: string; amount: number | null; note: string }>({ date: today, amount: null, note: '' })

  // Deep links: ?open=<id> (calendar reminder, Billing) and ?from=<scheduleId>:<date> (a payable schedule occurrence in Billing).
  useEffect(() => {
    const id = params.get('open'), from = params.get('from')
    if (!id && !from) return
    const b = id && bills.find((x) => x.id === id)
    if (b) setDraft({ ...b })
    if (from) {
      const date = from.slice(-10), sch = schedules.find((x) => x.id === from.slice(0, -11) && x.kind === 'payable')
      const existing = bills.find((x) => x.scheduleKey === from && x.status !== 'void')
      if (existing) setDraft({ ...existing })
      else if (sch) setDraft({
        // A past (overdue) occurrence: date the invoice no later than its due date, or the form would refuse it.
        ...blank(today), issueDate: date < today ? date : today, receivedDate: date < today ? date : today, scheduleKey: from, vendor: sch.party, projectId: sch.projectId, description: [sch.title, date].filter(Boolean).join(', '),
        currency: sch.currency ?? 'IDR', subtotal: sch.amount ?? 0, taxPct: 0, dueDate: date, payTo: sch.payTo, notes: sch.notes,
      })
    }
    setParams((p) => { const n = new URLSearchParams(p); n.delete('open'); n.delete('from'); return n }, { replace: true })
  }, [params, bills, schedules, setParams, today])

  const projectName = (id: string) => (id ? projects.find((p) => p.id === id)?.name ?? '(deleted project)' : 'Company-wide')
  const vendors = useMemo(() => [...new Set([...bills.map((b) => b.vendor), ...schedules.filter((s) => s.kind === 'payable').map((s) => s.party)].map((v) => v.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [bills, schedules])
  const rows = useMemo(() => bills
    .filter((b) => {
      const st = effectiveBillStatus(b, today)
      const okStatus = status === 'all' || (status === 'open' ? st !== 'paid' && st !== 'void' : status === st)
      return okStatus && (projectFilter === '*' || b.projectId === projectFilter) && (!category || b.category === category) &&
        (!q || `${b.vendor} ${b.number} ${b.description} ${projectName(b.projectId)}`.toLowerCase().includes(q.toLowerCase()))
    })
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || b.createdAt.localeCompare(a.createdAt)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [bills, status, projectFilter, category, q, today, projects])

  const overdue = billsOverdue(bills, today)
  const dueSoon = billsDueWithin(bills, today, 30)
  const monthStart = today.slice(0, 8) + '01'
  const paidThisMonth = sumBy(bills.flatMap((b) => (b.payments ?? []).filter((p) => p.date >= monthStart && p.date <= today).map((p) => ({ c: curOf(b), a: p.amount }))), (x) => x.c, (x) => x.a)
  const waiting = bills.filter((b) => b.status === 'received').length

  const saved = draft?.id ? bills.find((b) => b.id === draft.id) : undefined
  const dup = draft ? findDuplicateBill(bills, draft.vendor, draft.number, draft.id ?? '') : undefined
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d))
  const valid = !!draft && !!draft.vendor.trim() && draft.subtotal > 0 && (!draft.dueDate || !draft.issueDate || draft.dueDate >= draft.issueDate)

  const save = () => {
    if (!draft || !valid) return
    const clean = { ...draft, vendor: draft.vendor.trim(), number: draft.number.trim() }
    if (clean.id) {
      const { id, ...patch } = clean
      updateBill(id, patch)
    } else setDraft({ ...clean, id: addBill(clean) })
  }
  const setStatusOf = (b: Bill, s: Bill['status']) => {
    const patch: Partial<Bill> = s === 'approved' ? { status: s, approvedBy: user.name, approvedAt: new Date().toISOString() } : { status: s }
    updateBill(b.id, patch)
    setDraft((d) => (d?.id === b.id ? { ...d, ...patch } : d))
  }
  const recordPayment = (b: Bill) => {
    const amount = pay.amount ?? billBalance(b)
    if (!(amount > 0)) return
    addBillPayment(b.id, { id: nanoid(6), date: pay.date, amount, withheld: 0, note: pay.note.trim() })
    setPay({ date: today, amount: null, note: '' })
  }

  const exportRows = () => downloadCsv(exportName('invoices-in'), [
    ['Vendor', 'Vendor invoice no.', 'Project', 'Category', 'Description', 'Issued', 'Received', 'Due', 'Currency', 'Subtotal', 'PPN', 'Total', 'PPh withheld', 'To transfer', 'Paid', 'Balance', 'Status', 'Approved by'],
    ...rows.map((b) => [b.vendor, b.number, projectName(b.projectId), b.category, b.description, b.issueDate, b.receivedDate, b.dueDate, curOf(b), b.subtotal, billTax(b), billTotal(b), billWithholding(b), billNetPayable(b), billPaid(b), billBalance(b), BILL_STATE_META[effectiveBillStatus(b, today)].label, b.approvedBy]),
  ])

  const tile = (icon: React.ReactNode, label: string, value: string, sub: string, tone = '') => (
    <Card><div className="flex items-center gap-2 text-xs text-muted-foreground">{icon} {label}</div><div className={cn('mt-1 text-xl font-semibold tabular-nums', tone)}>{value}</div><div className="mt-1 text-xs text-muted-foreground">{sub}</div></Card>
  )

  return (
    <div className={pageCls}>
      <div className="mx-auto max-w-7xl space-y-5">
        <PageHeader
          title="Invoices in"
          desc="Invoices vendors send us (invoice masuk): record, approve, pay and keep the PDF. Invoices we send to clients (invoice keluar) are under each project → Invoices out."
          actions={<>
            <Button variant="outline" disabled={rows.length === 0} onClick={exportRows}><Download /> Export ({rows.length})</Button>
            {canEdit && <Button onClick={() => setDraft(blank(today))}><Plus /> Record invoice in</Button>}
          </>}
        />

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {tile(<Wallet className="size-4" />, 'To pay vendors', fmtTotals(billsOutstanding(bills), true), `${bills.filter((b) => !['paid', 'void'].includes(effectiveBillStatus(b, today))).length} open`)}
          {tile(<TriangleAlert className="size-4" />, 'Overdue', overdue.length ? fmtTotals(billsOutstanding(overdue), true) : '—', overdue.length ? `${overdue.length} past due` : 'none past due', overdue.length ? 'text-red-600' : '')}
          {tile(<Inbox className="size-4" />, 'Due in the next 30 days', dueSoon.length ? fmtTotals(billsOutstanding(dueSoon), true) : '—', `${dueSoon.length} invoices · ${waiting} waiting approval`)}
          {tile(<BadgeCheck className="size-4" />, 'Paid this month', fmtTotals(paidThisMonth, true), 'transferred to vendors')}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-8 w-60 pl-8" placeholder="Search vendor, number, project…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <NativeSelect value={status} onChange={setStatus} options={STATUS_FILTERS} ariaLabel="Status" />
          <NativeSelect value={projectFilter} onChange={setProjectFilter} ariaLabel="Project" options={[{ value: '*', label: 'Any project' }, { value: '', label: 'Company-wide' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
          <NativeSelect value={category} onChange={setCategory} ariaLabel="Category" options={[{ value: '', label: 'Any category' }, ...BILL_CATEGORIES.map((c) => ({ value: c, label: c }))]} />
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{rows.length} of {bills.length}</span>
        </div>

        {rows.length === 0 ? <Empty>{bills.length ? 'No invoices in match.' : 'No invoices in yet. Record one when a vendor sends you an invoice.'}</Empty> : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[52rem] text-sm">
              <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                <tr><th className="px-3 py-2">Vendor</th><th className="px-3 py-2">Project</th><th className="px-3 py-2">Issued</th><th className="px-3 py-2">Due</th><th className="px-3 py-2 text-right">To transfer</th><th className="px-3 py-2 text-right">Balance</th><th className="px-3 py-2">Status</th><th className="w-16" /></tr>
              </thead>
              <tbody>
                {rows.map((b) => {
                  const st = effectiveBillStatus(b, today)
                  return (
                    <tr key={b.id} className="cursor-pointer border-t hover:bg-muted/30" onClick={() => setDraft({ ...b })}>
                      <td className="px-3 py-2.5"><div className="font-medium">{b.vendor}</div><div className="text-xs text-muted-foreground">{b.number || 'no number'} · {b.category}</div></td>
                      <td className="px-3 py-2.5 text-muted-foreground">{projectName(b.projectId)}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{fmtDate(b.issueDate)}</td>
                      <td className={cn('px-3 py-2.5', st === 'overdue' ? 'font-medium text-red-600' : 'text-muted-foreground')}>{b.dueDate ? fmtDate(b.dueDate) : '—'}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtMoney(billNetPayable(b), curOf(b))}{billWithholding(b) > 0 && <div className="text-[11px] text-muted-foreground">PPh {fmtMoney(billWithholding(b), curOf(b))} withheld</div>}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{st === 'void' ? '—' : fmtMoney(billBalance(b), curOf(b))}</td>
                      <td className="px-3 py-2.5"><StateBadge state={st} /></td>
                      <td className="px-1 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {b.dueDate && st !== 'paid' && st !== 'void' && <CalendarReminderButton label="" size="icon-xs" variant="ghost" reminder={reminderFromBill(b, b.projectId ? projectName(b.projectId) : '', 3, window.location.origin)} />}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Sheet open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {draft && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">{saved ? `${saved.vendor} ${saved.number}` : 'New invoice in'}{saved && <StateBadge state={effectiveBillStatus(saved, today)} />}</SheetTitle>
                <SheetDescription>Copy the figures from the vendor’s invoice. PPN is added on top; PPh is what we withhold and pay to the tax office ourselves.</SheetDescription>
              </SheetHeader>
              <fieldset disabled={!canEdit} className="space-y-4 px-4 pb-6">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1"><Label htmlFor="bl-vendor">Vendor *</Label><Input id="bl-vendor" list="bill-vendors" value={draft.vendor} onChange={(e) => set({ vendor: e.target.value })} /></div>
                  <div className="space-y-1"><Label htmlFor="bl-no">Vendor invoice no.</Label><Input id="bl-no" value={draft.number} onChange={(e) => set({ number: e.target.value })} /></div>
                </div>
                {dup && <div role="alert" className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"><TriangleAlert className="mt-0.5 size-4 shrink-0" />Already recorded: {dup.vendor} {dup.number}, {fmtMoney(billTotal(dup), curOf(dup))} ({BILL_STATE_META[effectiveBillStatus(dup, today)].label.toLowerCase()}). Check it is not the same invoice twice.</div>}
                <datalist id="bill-vendors">{vendors.map((v) => <option key={v} value={v} />)}</datalist>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1"><Label>Project</Label><NativeSelect value={draft.projectId} onChange={(v) => set({ projectId: v })} options={[{ value: '', label: 'Company-wide (no project)' }, ...projects.filter((p) => p.status === 'active' || p.id === draft.projectId).map((p) => ({ value: p.id, label: p.name }))]} /></div>
                  <div className="space-y-1"><Label>Category</Label><NativeSelect value={draft.category} onChange={(v) => set({ category: v })} options={BILL_CATEGORIES.map((c) => ({ value: c, label: c }))} /></div>
                </div>
                <div className="space-y-1"><Label htmlFor="bl-desc">What is it for?</Label><Input id="bl-desc" value={draft.description} onChange={(e) => set({ description: e.target.value })} /></div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1"><Label htmlFor="bl-issue">Invoice date</Label><Input id="bl-issue" type="date" value={draft.issueDate} onChange={(e) => set({ issueDate: e.target.value })} /></div>
                  <div className="space-y-1"><Label htmlFor="bl-recv">Received</Label><Input id="bl-recv" type="date" value={draft.receivedDate} onChange={(e) => set({ receivedDate: e.target.value })} /></div>
                  <div className="space-y-1"><Label htmlFor="bl-due">Due</Label><Input id="bl-due" type="date" value={draft.dueDate} onChange={(e) => set({ dueDate: e.target.value })} /></div>
                </div>
                {draft.dueDate && draft.issueDate && draft.dueDate < draft.issueDate && <p className="text-xs text-red-600">The due date is before the invoice date.</p>}
                <div className="grid gap-3 sm:grid-cols-4">
                  <div className="space-y-1"><Label>Currency</Label><NativeSelect value={curOf(draft)} onChange={(v) => set({ currency: v as Currency })} options={currencyOptions} /></div>
                  <div className="space-y-1 sm:col-span-3"><Label htmlFor="bl-sub">Subtotal (before PPN) *</Label><NumberInput id="bl-sub" value={draft.subtotal || null} decimals={decimalsOf(curOf(draft))} min={0} onValueChange={(v) => set({ subtotal: v ?? 0 })} /></div>
                  <div className="space-y-1 sm:col-span-2"><Label htmlFor="bl-ppn">PPN %</Label><NumberInput id="bl-ppn" value={draft.taxPct} decimals={2} min={0} max={100} onValueChange={(v) => set({ taxPct: v ?? 0 })} /></div>
                  <div className="space-y-1 sm:col-span-2"><Label htmlFor="bl-pph">PPh withheld %</Label><NumberInput id="bl-pph" value={draft.whtPct} decimals={2} min={0} max={100} onValueChange={(v) => set({ whtPct: v ?? 0 })} /></div>
                </div>
                <div className="space-y-1 rounded-lg bg-muted/40 p-3 text-sm">
                  {[
                    ['Subtotal', draft.subtotal], ['+ PPN', billTax(draft as Bill)], ['Invoice total', billTotal(draft as Bill)], ['− PPh we withhold', billWithholding(draft as Bill)],
                  ].map(([l, v]) => <div key={l as string} className="flex justify-between"><span className="text-muted-foreground">{l}</span><span className="tabular-nums">{fmtMoney(v as number, curOf(draft))}</span></div>)}
                  <div className="flex justify-between border-t pt-1 font-semibold"><span>To transfer to the vendor</span><span className="tabular-nums">{fmtMoney(billNetPayable(draft as Bill), curOf(draft))}</span></div>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  {(['bank', 'account', 'holder'] as const).map((k) => (
                    <div key={k} className="space-y-1"><Label htmlFor={`bl-${k}`}>{k === 'bank' ? 'Vendor bank' : k === 'account' ? 'Account no.' : 'Account holder'}</Label>
                      <Input id={`bl-${k}`} value={draft.payTo?.[k] ?? ''} onChange={(e) => set({ payTo: { bank: '', account: '', holder: '', ...draft.payTo, [k]: e.target.value } })} /></div>
                  ))}
                </div>
                <div className="space-y-1"><Label htmlFor="bl-notes">Notes</Label><Textarea id="bl-notes" rows={2} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} /></div>

                <div className="flex flex-wrap gap-2">
                  <Button disabled={!valid} onClick={save}>{draft.id ? 'Save changes' : 'Record invoice'}</Button>
                  {saved && saved.status === 'received' && <Button variant="outline" onClick={() => setStatusOf(saved, 'approved')}><BadgeCheck /> Approve for payment</Button>}
                  {saved && saved.status !== 'void' && billPaid(saved) === 0 && <Button variant="outline" onClick={() => { if (confirm('Mark this invoice as void? It stays in the list but is no longer counted.')) setStatusOf(saved, 'void') }}><Ban /> Void</Button>}
                  {saved && saved.status === 'void' && <Button variant="outline" onClick={() => setStatusOf(saved, saved.approvedAt ? 'approved' : 'received')}>Restore</Button>}
                  {saved && <Button variant="ghost" className="ml-auto text-red-600" onClick={() => { if (confirm(`Delete ${saved.vendor} ${saved.number}? This cannot be undone.`)) { deleteBill(saved.id); setDraft(null) } }}><Trash2 /> Delete</Button>}
                </div>
                {saved?.approvedBy && <p className="text-xs text-muted-foreground">Approved by {saved.approvedBy} on {fmtDate(saved.approvedAt.slice(0, 10))}.</p>}
                {!draft.id && draft.scheduleKey && <p className="text-xs text-muted-foreground">Filled from the bill schedule (expected amount, PPN 0%). Copy the real figures from the vendor’s invoice. Paying it here also marks the schedule paid.</p>}
                {!draft.id && <p className="text-xs text-muted-foreground">Payments and files can be added after the invoice is recorded.</p>}
              </fieldset>

              {saved && saved.status !== 'void' && (
                <div className="space-y-3 border-t px-4 py-4">
                  <div className="flex items-center justify-between text-sm"><b>Payments</b><span className="text-muted-foreground">Paid {fmtMoney(billPaid(saved), curOf(saved))} · left {fmtMoney(billBalance(saved), curOf(saved))}</span></div>
                  {(saved.payments ?? []).map((p) => (
                    <div key={p.id} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                      <span className="w-24 text-muted-foreground">{fmtDate(p.date)}</span><span className="flex-1 tabular-nums">{fmtMoney(p.amount, curOf(saved))}{p.note && <span className="text-muted-foreground"> · {p.note}</span>}</span>
                      {canEdit && <Button size="icon-xs" variant="ghost" aria-label="Remove payment" onClick={() => { if (confirm('Remove this payment?')) { removeBillPayment(saved.id, p.id); setDraft((d) => d && { ...d, payments: (d.payments ?? []).filter((x) => x.id !== p.id) }) } }}><Trash2 /></Button>}
                    </div>
                  ))}
                  {canEdit && billBalance(saved) > 0 && (
                    <div className="grid gap-2 sm:grid-cols-3">
                      <div className="space-y-1"><Label htmlFor="bp-date">Paid on</Label><Input id="bp-date" type="date" max={today} value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></div>
                      <div className="space-y-1"><Label htmlFor="bp-amt">Amount</Label><NumberInput id="bp-amt" value={pay.amount ?? billBalance(saved)} decimals={decimalsOf(curOf(saved))} min={0} onValueChange={(v) => setPay({ ...pay, amount: v })} /></div>
                      <div className="space-y-1"><Label htmlFor="bp-note">Note</Label><Input id="bp-note" placeholder="e.g. BCA transfer" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></div>
                      <Button className="sm:col-span-3 sm:justify-self-start" onClick={() => { recordPayment(saved); setDraft((d) => d && { ...d, ...useStore.getState().bills.find((x) => x.id === saved.id) }) }}>Record payment</Button>
                    </div>
                  )}
                  {saved.status === 'received' && billBalance(saved) > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">Not approved yet. You can still record a payment, but get it approved first if your process needs that.</p>}
                </div>
              )}

              {saved && (
                <div className="border-t px-4 py-4">
                  <FilesCard bare title="Vendor invoice & proof" files={saved.attachments ?? []} canEdit={canEdit}
                    onChange={(attachments) => { updateBill(saved.id, { attachments }); setDraft((d) => d && { ...d, attachments }) }}
                    categories={['invoice', 'tax', 'other']} folder={[saved.projectId ? projectName(saved.projectId) : 'Company', 'Incoming invoices']}
                    hint="The vendor’s PDF, the tax invoice (faktur pajak) and the transfer proof." />
                </div>
              )}
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
