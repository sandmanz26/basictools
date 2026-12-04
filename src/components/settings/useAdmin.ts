// Users & roles for the Settings page. One shape for both modes: the server (VITE_API_URL) or this browser's store.
import { useCallback, useEffect, useState } from 'react'
import type { Permission, UserStatus } from '@/types'
import { API_ON, ApiError } from '@/api/client'
import * as acc from '@/api/account'
import { useAuth } from '@/auth'
import { useStore } from '@/store'
import { ROLES } from '@/data/mock'

export interface AdminUser { id: string; name: string; email: string; roleId: string; status: UserStatus; lastLoginAt?: string | null }
export interface AdminRole { id: string; name: string; description: string; isSystem: boolean; isAdmin: boolean; permissions: Record<Permission, boolean> }

export interface Admin {
  users: AdminUser[]
  roles: AdminRole[]
  loading: boolean
  /** Runs one change; resolves to an error message or '' when it worked. */
  createUser: (b: { name: string; email: string; password: string; roleId: string }) => Promise<string>
  renameUser: (id: string, name: string) => Promise<string>
  setRole: (id: string, roleId: string) => Promise<string>
  setStatus: (u: AdminUser, to: 'active' | 'disabled') => Promise<string>
  removeUser: (id: string) => Promise<string>
  createRole: (name: string, description: string) => Promise<string>
  editRole: (id: string, patch: { name: string; description: string }) => Promise<string>
  togglePermission: (role: AdminRole, p: Permission) => Promise<string>
  removeRole: (id: string) => Promise<string>
}

const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Something went wrong. Try again.')

function useServerAdmin(): Admin {
  const [users, setUsers] = useState<AdminUser[]>([])
  const [roles, setRoles] = useState<AdminRole[]>([])
  const [loading, setLoading] = useState(true)
  const reload = useCallback(async () => {
    const [us, rs] = await Promise.all([acc.listUsers(), acc.listRoles()])
    acc.adoptRoles(rs)
    setUsers(us.map((u) => ({ ...u })))
    setRoles(rs.map((r) => ({ id: r.id, name: r.name, description: r.description, isSystem: r.isSystem, isAdmin: r.key === 'admin', permissions: r.permissions })))
  }, [])
  useEffect(() => { reload().catch(() => undefined).finally(() => setLoading(false)) }, [reload])
  const run = (fn: () => Promise<unknown>) => async () => { try { await fn(); await reload(); return '' } catch (e) { return msg(e) } }
  return {
    users, roles, loading,
    createUser: (b) => run(() => acc.createUser(b))(),
    renameUser: (id, name) => run(() => acc.renameUser(id, name))(),
    setRole: (id, roleId) => run(() => acc.setUserRole(id, roleId))(),
    setStatus: (u, to) => run(() => (to === 'disabled' ? acc.disableUser(u.id) : u.status === 'pending' ? acc.approveUser(u.id) : acc.enableUser(u.id)))(),
    removeUser: (id) => run(() => acc.removeUser(id))(),
    createRole: (name, description) => run(() => acc.createRole(name, description))(),
    editRole: (id, patch) => run(() => acc.updateRole(id, patch))(),
    togglePermission: (role, p) => run(() => acc.updateRole(role.id, { permissions: { [p]: !role.permissions[p] } }))(),
    removeRole: (id) => run(() => acc.removeRole(id))(),
  }
}

function useLocalAdmin(): Admin {
  const s = useStore()
  const createAccount = useAuth((a) => a.createAccount)
  const ok = async (fn: () => void) => { fn(); return '' }
  const users: AdminUser[] = s.users.map((u) => ({ ...u, status: u.status ?? 'active' }))
  const roles: AdminRole[] = s.roles.map((r) => ({ ...r, isSystem: ROLES.some((x) => x.id === r.id), isAdmin: r.id === 'r-admin' }))
  return {
    users, roles, loading: false,
    createUser: async (b) => { const r = await createAccount(b.name, b.email, b.password, b.roleId); return r.ok ? '' : r.error },
    renameUser: (id, name) => ok(() => s.updateUser(id, { name })),
    setRole: (id, roleId) => ok(() => s.updateUser(id, { roleId })),
    setStatus: (u, to) => ok(() => s.updateUser(u.id, { status: to })),
    removeUser: async (id) => {
      s.deleteUser(id)
      return useStore.getState().users.some((u) => u.id === id) ? 'You cannot remove yourself or the last active admin.' : ''
    },
    createRole: (name, description) => ok(() => { s.addRole(name); const r = useStore.getState().roles.at(-1); if (r) s.updateRole(r.id, { description }) }),
    editRole: (id, patch) => ok(() => s.updateRole(id, patch)),
    togglePermission: (role, p) => ok(() => s.togglePermission(role.id, p)),
    removeRole: async (id) => {
      if (s.users.some((u) => u.roleId === id)) return 'Move the users on this role to another role first.'
      s.deleteRole(id)
      return ''
    },
  }
}

export const useAdmin: () => Admin = API_ON ? useServerAdmin : useLocalAdmin
