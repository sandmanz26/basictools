// Per-account data kept on the server: the signed-in person's Microsoft settings, plus the admin
// screens for users and roles. Only used when VITE_API_URL is set.
import type { MsConfig, Permission, Role } from '@/types'
import { defaultMsConfig, onMsConfigSaved, useStore } from '@/store'
import { api, get, post, put, API_ON } from './client'
import { reportSyncError } from './status'

// ---------- my Microsoft settings ----------
const isEmpty = (c?: Partial<MsConfig>) => !c?.clientId && !c?.sharepoint?.siteUrl && !c?.sharepoint?.folder

/** After sign-in: take this account's saved settings from the server (or upload the ones this browser already had). */
export async function loadMyMsConfig() {
  const server = await get<MsConfig>('/me/microsoft')
  const s = useStore.getState()
  const local = s.msConfigs[s.currentUserId]
  if (isEmpty(server)) {
    if (local && !isEmpty(local)) await put('/me/microsoft', local)
    return
  }
  const cfg: MsConfig = { ...defaultMsConfig(), ...server, tenant: server.tenant || defaultMsConfig().tenant }
  useStore.setState({ msConfig: cfg, msConfigs: { ...s.msConfigs, [s.currentUserId]: cfg } })
}

let timer: ReturnType<typeof setTimeout> | undefined
if (API_ON) {
  onMsConfigSaved((cfg) => {
    clearTimeout(timer)
    timer = setTimeout(() => { void put('/me/microsoft', cfg).catch(reportSyncError) }, 600)
  })
}

// ---------- users & roles (needs roles.manage) ----------
export interface ApiUserRow { id: string; name: string; email: string; roleId: string; status: 'pending' | 'active' | 'disabled'; lastLoginAt: string | null; createdAt: string }
export interface ApiRole { id: string; key: string; name: string; description: string; isSystem: boolean; permissions: Record<Permission, boolean> }

export const listUsers = async () => (await get<{ data: ApiUserRow[] }>('/users', { pageSize: 200 })).data
export const createUser = (b: { name: string; email: string; password: string; roleId: string }) => post<ApiUserRow>('/users', b)
export const renameUser = (id: string, name: string) => api<ApiUserRow>('PATCH', `/users/${id}`, { name })
export const approveUser = (id: string, roleId?: string) => post<ApiUserRow>(`/users/${id}/approve`, roleId ? { roleId } : {})
export const disableUser = (id: string) => post<ApiUserRow>(`/users/${id}/disable`)
export const enableUser = (id: string) => post<ApiUserRow>(`/users/${id}/enable`)
export const setUserRole = (id: string, roleId: string) => put<ApiUserRow>(`/users/${id}/role`, { roleId })
export const removeUser = (id: string) => api('DELETE', `/users/${id}`)

export const listRoles = async () => (await get<{ data: ApiRole[] }>('/roles')).data
export const createRole = (name: string, description = '') => post<ApiRole>('/roles', { name, description })
export const updateRole = (id: string, patch: { name?: string; description?: string; permissions?: Partial<Record<Permission, boolean>> }) => api<ApiRole>('PATCH', `/roles/${id}`, patch)
export const removeRole = (id: string) => api('DELETE', `/roles/${id}`)

/** Keep the store's role list (used for permission checks) in step with the server. Store role ids are r-<key>. */
export function adoptRoles(roles: ApiRole[]) {
  const mapped: Role[] = roles.map((r) => ({ id: 'r-' + r.key, name: r.name, description: r.description, permissions: r.permissions }))
  useStore.setState((s) => ({ roles: [...mapped, ...s.roles.filter((x) => !mapped.some((m) => m.id === x.id) && !x.id.startsWith('r-custom-'))] }))
}
