import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/NativeSelect'
import { ARRANGEMENTS, LEVELS } from '@/lib/constants'
import { toast } from '@/lib/toast'
import { useCan, useStore } from '@/store'
import type { Candidate, Position, WorkArrangement } from '@/types'
import { SelectCell } from './cells'

const NEW = '__new_position__'

/** Position picker for a candidate. People who may edit positions can create one right here. */
export function PositionCell({ candidate, positions, readOnly, placeholder = 'Select…' }: { candidate: Candidate; positions: Position[]; readOnly?: boolean; placeholder?: string }) {
  const { updateCandidate } = useStore()
  const canCreate = useCan()('positions.edit') && !readOnly
  const [open, setOpen] = useState(false)
  const options = [
    ...positions.map((p) => ({ value: p.id, label: p.title })),
    ...(canCreate ? [{ value: NEW, label: '+ New position…' }] : []),
  ]
  return (
    <>
      <SelectCell value={candidate.positionId} options={options} readOnly={readOnly} placeholder={placeholder}
        onChange={(v) => (v === NEW ? setOpen(true) : updateCandidate(candidate.id, { positionId: v }))} />
      {open && <NewPositionDialog projectId={candidate.projectId} onClose={() => setOpen(false)} onCreated={(id) => updateCandidate(candidate.id, { positionId: id })} />}
    </>
  )
}

export function NewPositionDialog({ projectId, onClose, onCreated }: { projectId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const { addPosition, updatePosition } = useStore()
  const [title, setTitle] = useState('')
  const [level, setLevel] = useState('Mid')
  const [arrangement, setArrangement] = useState<WorkArrangement>('Hybrid')
  const create = (e: React.FormEvent) => {
    e.preventDefault()
    const name = title.trim()
    if (!name) return
    const id = addPosition(projectId)
    updatePosition(id, { title: name, level, arrangement, status: 'open' })
    onCreated(id)
    toast(`Position “${name}” created`)
    onClose()
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={create} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New position</DialogTitle>
            <DialogDescription>Salary, description and test questions can be filled in later under Positions & Tests.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1"><Label htmlFor="np-title">Title</Label><Input id="np-title" autoFocus required maxLength={120} placeholder="e.g. Frontend Engineer" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Level</Label><NativeSelect className="w-full" value={level} onChange={setLevel} options={LEVELS.map((l) => ({ value: l, label: l }))} /></div>
            <div className="space-y-1"><Label>Working arrangement</Label><NativeSelect className="w-full" value={arrangement} onChange={(v) => setArrangement(v as WorkArrangement)} options={ARRANGEMENTS.map((a) => ({ value: a, label: a }))} /></div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!title.trim()}>Create & assign</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
