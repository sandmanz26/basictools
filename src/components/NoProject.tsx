import { Link } from 'react-router-dom'
import { FolderPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useCan } from '@/store'

/** Shown instead of pages that work on "the selected project" when there is no project at all (a fresh database). */
export function NoProject() {
  const can = useCan()
  const canCreate = can('projects.manage') || can('pm.edit')
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-md space-y-4 rounded-2xl border bg-card p-8 text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-full bg-muted"><FolderPlus className="size-6" /></div>
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">No project yet</h1>
          <p className="text-sm text-muted-foreground">
            {canCreate ? 'Create your first project. Hiring and project management pages open once a project exists.' : 'Ask an admin to create a project. These pages open once one exists.'}
          </p>
        </div>
        {canCreate && <Button render={<Link to="/company/projects" />}>Create a project</Button>}
      </div>
    </div>
  )
}
