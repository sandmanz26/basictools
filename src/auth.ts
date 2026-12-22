import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { nanoid } from 'nanoid'
import { clearDemoOnce, useStore } from '@/store'
import { USERS } from '@/data/mock'
import type { Permission, User } from '@/types'
import { loadMyMsConfig } from '@/api/account'
import { forgetMicrosoft, friendlyMsError, microsoftIdToken } from '@/lib/microsoft'
import { PERMISSIONS } from '@/lib/constants'
import { hydrateAll, clearAll } from '@/api/hydrate'
import { reportSyncError } from '@/api/status'
import { API_ON, ApiError, api, post, refreshSession, setAccessToken, setOnUnauthorized } from '@/api/client'
import {
  DEMO_MODE, DEMO_PASSWORD, LOCK_MS, MAX_LOGIN_FAILS, MAX_RESET_TRIES, RESET_TTL_MS, SESSION_LONG_MS, SESSION_SHORT_MS, SHOW_RESET_CODE,
  hashSecret, normEmail, passwordOk, randomCode, randomHex, safeEqual, validEmail,
} from '@/lib/auth'

interface Cred { userId: string; email: string; salt: string; hash: string }
interface Session { userId: string; expiresAt: number }
interface ResetReq { salt: string; hash: string; expiresAt: number; tries: number }
type Result = { ok: true } | { ok: false; error: string }

interface AuthState {
  creds: Cred[]
  session: Session | null
  resets: Record<string, ResetReq>
  fails: Record<string, { count: number; until: number }>
  seeded: boolean

  login: (email: string, password: string, remember: boolean) => Promise<Result>
  register: (name: string, email: string, password: string) => Promise<Result>
  /** API mode only: sign in with a Microsoft work account. `pending` = new account waiting for an admin. */
  loginMicrosoft: (remember: boolean) => Promise<Result | { ok: false; pending: true; error: string }>
  /** Browser-only mode: an admin creates an active account with a starting password. */
  createAccount: (name: string, email: string, password: string, roleId: string) => Promise<Result>
  logout: () => void
  changePassword: (current: string, next: string) => Promise<Result>
  requestReset: (email: string) => Promise<{ code?: string }>
  confirmReset: (email: string, code: string, next: string) => Promise<Result>
}

const BAD = 'Incorrect email or password.'
const bad = (error: string): Result => ({ ok: false, error })

// ---- API mode (VITE_API_URL set): the server owns accounts, passwords and sessions ----
interface ApiUser { id: string; name: string; email: string; roleKey: string; status: 'pending' | 'active' | 'disabled'; permissions?: Permission[] }
interface ApiSession { accessToken: string; user: ApiUser }
const API_SESSION_MS = 365 * 24 * 60 * 60 * 1000 // the real expiry is the server's refresh cookie
const fail = (e: unknown): Result => ({ ok: false, error: e instanceof ApiError ? e.message : 'Something went wrong. Try again.' })
/** Put the signed-in API user into the store so permissions and "owner" fields keep working. Role ids are r-<roleKey>. */
function adopt(u: ApiUser) {
  const user: User = { id: u.id, name: u.name, email: u.email, roleId: 'r-' + u.roleKey, status: u.status }
  // The server is the source of truth for what this role may do (custom roles included).
  if (u.permissions) {
    const granted = new Set(u.permissions)
    const permissions = Object.fromEntries(PERMISSIONS.map((p) => [p.id, granted.has(p.id)])) as Record<Permission, boolean>
    useStore.setState((st) => {
      const old = st.roles.find((r) => r.id === user.roleId)
      const role = { id: user.roleId, name: old?.name ?? u.roleKey, description: old?.description ?? '', permissions }
      return { roles: old ? st.roles.map((r) => (r.id === role.id ? role : r)) : [...st.roles, role] }
    })
  }
  useStore.setState((st) => ({ users: [...st.users.filter((x) => x.id !== user.id && normEmail(x.email) !== normEmail(user.email)), user], currentUserId: user.id }))
  return user
}

/** After the server accepted a sign-in: keep the token, load this account's data. */
function startApiSession(r: ApiSession) {
  setAccessToken(r.accessToken)
  const user = adopt(r.user)
  clearDemoOnce() // first: demo rows must not be mistaken for this browser's own unsaved records
  clearAll() // never show a previous account's cached data
  void hydrateAll().catch(reportSyncError)
  void loadMyMsConfig().catch(reportSyncError)
  return { userId: user.id, expiresAt: Date.now() + API_SESSION_MS }
}

let msCfg: Promise<{ enabled: boolean; clientId: string }> | null = null
/** Whether the server has "Sign in with Microsoft" on (asked once per page load). */
export function msLoginConfig() {
  if (!API_ON) return Promise.resolve({ enabled: false, clientId: '' })
  msCfg ??= api<{ enabled: boolean; clientId: string }>('GET', '/auth/microsoft/config', undefined, { auth: false }).catch(() => { msCfg = null; return { enabled: false, clientId: '' } })
  return msCfg
}

export const useAuth = create<AuthState>()(
  persist(
    (set, get) => ({
      creds: [],
      session: null,
      resets: {},
      fails: {},
      seeded: false,

      login: async (rawEmail, password, remember) => {
        if (API_ON) {
          try {
            const r = await post<ApiSession>('/auth/login', { email: normEmail(rawEmail), password, remember })
            set({ session: startApiSession(r) })
            return { ok: true }
          } catch (e) { return fail(e) }
        }
        await ready
        const email = normEmail(rawEmail)
        const f = get().fails[email]
        if (f && f.until > Date.now()) return bad(`Too many attempts. Try again in ${Math.ceil((f.until - Date.now()) / 1000)}s.`)

        const cred = get().creds.find((c) => c.email === email)
        // Always hash so a missing account takes as long as a wrong password.
        const hash = await hashSecret(password, cred?.salt ?? 'x'.repeat(32))
        const user = cred && useStore.getState().users.find((u) => u.id === cred.userId)
        if (!cred || !user || !safeEqual(hash, cred.hash)) {
          const count = (f?.count ?? 0) + 1
          set((s) => ({ fails: { ...s.fails, [email]: count >= MAX_LOGIN_FAILS ? { count: 0, until: Date.now() + LOCK_MS } : { count, until: 0 } } }))
          return bad(BAD)
        }
        if (user.status === 'pending') return bad('Your account is waiting for an admin to approve it.')
        if (user.status === 'disabled') return bad('This account is disabled. Ask an admin to re-enable it.')

        set((s) => {
          const fails = { ...s.fails }
          delete fails[email]
          return { fails, session: { userId: user.id, expiresAt: Date.now() + (remember ? SESSION_LONG_MS : SESSION_SHORT_MS) } }
        })
        return { ok: true }
      },

      register: async (rawName, rawEmail, password) => {
        if (API_ON) {
          try { await post('/auth/register', { name: rawName.trim(), email: normEmail(rawEmail), password }); return { ok: true } } catch (e) { return fail(e) }
        }
        await ready
        const name = rawName.trim()
        const email = normEmail(rawEmail)
        if (!name) return bad('Enter your name.')
        if (!validEmail(email)) return bad('Enter a valid email address.')
        if (!passwordOk(password)) return bad('Password needs 8+ characters with a letter and a number.')
        const taken = get().creds.some((c) => c.email === email) || useStore.getState().users.some((u) => normEmail(u.email) === email)
        if (taken) return bad('An account with this email already exists. Try signing in instead.')

        const salt = randomHex()
        const hash = await hashSecret(password, salt)
        const user: User = { id: 'u-' + nanoid(6), name, email, roleId: 'r-viewer', status: 'pending' }
        useStore.getState().addUser(user)
        set((s) => ({ creds: [...s.creds, { userId: user.id, email, salt, hash }] }))
        return { ok: true }
      },

      createAccount: async (rawName, rawEmail, password, roleId) => {
        await ready
        const name = rawName.trim()
        const email = normEmail(rawEmail)
        if (!name) return bad('Enter a name.')
        if (!validEmail(email)) return bad('Enter a valid email address.')
        if (!passwordOk(password)) return bad('Password needs 8+ characters with a letter and a number.')
        if (get().creds.some((c) => c.email === email) || useStore.getState().users.some((u) => normEmail(u.email) === email)) return bad('An account with this email already exists.')
        const salt = randomHex()
        const hash = await hashSecret(password, salt)
        const user: User = { id: 'u-' + nanoid(6), name, email, roleId, status: 'active' }
        useStore.getState().addUser(user)
        set((s) => ({ creds: [...s.creds, { userId: user.id, email, salt, hash }] }))
        return { ok: true }
      },

      loginMicrosoft: async (remember) => {
        if (!API_ON) return bad('Sign in with Microsoft needs the server.')
        try {
          const cfg = await msLoginConfig()
          if (!cfg.enabled || !cfg.clientId) return bad('Sign in with Microsoft is not set up yet.')
          const idToken = await microsoftIdToken(cfg.clientId)
          const r = await post<ApiSession | { message: string }>('/auth/microsoft', { idToken, remember })
          if (!('accessToken' in r)) return { ok: false, pending: true, error: r.message }
          set({ session: startApiSession(r) })
          return { ok: true }
        } catch (e) {
          if (e instanceof ApiError) return fail(e)
          const raw = e instanceof Error ? `${e.name} ${e.message}` : String(e)
          if (/user_cancelled|popup_window_error|cancel/i.test(raw)) return bad('Microsoft sign-in was closed before it finished.')
          return bad(friendlyMsError(raw))
        }
      },

      logout: () => {
        if (API_ON) void post('/auth/logout').catch(() => undefined)
        setAccessToken(null)
        if (API_ON) clearAll()
        forgetMicrosoft() // the next person on this browser must sign in to Microsoft themselves
        set({ session: null })
      },

      changePassword: async (current, next) => {
        if (API_ON) {
          try {
            const r = await post<ApiSession>('/auth/change-password', { currentPassword: current, newPassword: next })
            setAccessToken(r.accessToken)
            return { ok: true }
          } catch (e) { return fail(e) }
        }
        const uid = get().session?.userId
        const cred = get().creds.find((c) => c.userId === uid)
        if (!cred) return bad('You are not signed in.')
        if (!safeEqual(await hashSecret(current, cred.salt), cred.hash)) return bad('Current password is wrong.')
        if (!passwordOk(next)) return bad('Password needs 8+ characters with a letter and a number.')
        if (current === next) return bad('Choose a different password than the current one.')
        const salt = randomHex()
        const hash = await hashSecret(next, salt)
        set((s) => ({ creds: s.creds.map((c) => (c.userId === uid ? { ...c, salt, hash } : c)) }))
        return { ok: true }
      },

      requestReset: async (rawEmail) => {
        if (API_ON) { await post('/auth/forgot-password', { email: normEmail(rawEmail) }).catch(() => undefined); return {} }
        await ready
        const email = normEmail(rawEmail)
        if (!get().creds.some((c) => c.email === email)) return {}
        const code = randomCode()
        const salt = randomHex()
        const hash = await hashSecret(code, salt)
        set((s) => ({ resets: { ...s.resets, [email]: { salt, hash, expiresAt: Date.now() + RESET_TTL_MS, tries: 0 } } }))
        // TODO(backend): email the code instead of returning it.
        return SHOW_RESET_CODE ? { code } : {}
      },

      confirmReset: async (rawEmail, code, next) => {
        if (API_ON) {
          try { await post('/auth/reset-password', { token: code.trim(), password: next }); return { ok: true } } catch (e) { return fail(e) }
        }
        const email = normEmail(rawEmail)
        const r = get().resets[email]
        const dropReset = () => set((s) => { const resets = { ...s.resets }; delete resets[email]; return { resets } })
        const invalid = 'That code is not valid. Check it or request a new one.'
        if (!r) return bad(invalid)
        if (r.expiresAt < Date.now()) { dropReset(); return bad('That code has expired. Request a new one.') }
        if (!passwordOk(next)) return bad('Password needs 8+ characters with a letter and a number.')
        if (!safeEqual(await hashSecret(code.trim(), r.salt), r.hash)) {
          if (r.tries + 1 >= MAX_RESET_TRIES) { dropReset(); return bad('Too many wrong codes. Request a new one.') }
          set((s) => ({ resets: { ...s.resets, [email]: { ...r, tries: r.tries + 1 } } }))
          return bad(invalid)
        }
        const salt = randomHex()
        const hash = await hashSecret(next, salt)
        set((s) => {
          const resets = { ...s.resets }
          delete resets[email]
          const fails = { ...s.fails }
          delete fails[email]
          return { resets, fails, creds: s.creds.map((c) => (c.email === email ? { ...c, salt, hash } : c)) }
        })
        return { ok: true }
      },
    }),
    { name: 'hireflow-auth-v1' },
  ),
)

/** Give the demo accounts a known password the first time the app runs. */
const ready: Promise<void> = (async () => {
  if (API_ON || !DEMO_MODE || useAuth.getState().seeded) return
  const creds: Cred[] = []
  for (const u of USERS) {
    const salt = randomHex()
    creds.push({ userId: u.id, email: normEmail(u.email), salt, hash: await hashSecret(DEMO_PASSWORD, salt) })
  }
  useAuth.setState((s) => ({ seeded: true, creds: [...s.creds.filter((c) => !creds.some((d) => d.email === c.email)), ...creds] }))
})().catch(() => undefined)

/** The signed-in user, or null when there is no valid session. */
export function useSessionUser(): User | null {
  const session = useAuth((s) => s.session)
  const user = useStore((s) => (session ? s.users.find((u) => u.id === session.userId) : undefined))
  if (!session || session.expiresAt < Date.now() || !user || (user.status && user.status !== 'active')) return null
  return user
}

// Keep the rest of the app (permissions, "owner" fields) pointed at whoever is signed in.
const sync = () => {
  const id = useAuth.getState().session?.userId
  if (id && useStore.getState().currentUserId !== id) useStore.setState({ currentUserId: id })
}
useAuth.subscribe(sync)
sync()

// API mode: bring the session back after a page reload (the refresh cookie is the proof), or drop it.
if (API_ON) {
  setOnUnauthorized(() => useAuth.setState({ session: null }))
  if (useAuth.getState().session) {
    void refreshSession().then(async (ok) => {
      if (!ok) return useAuth.setState({ session: null })
      try { adopt(await api<ApiUser>('GET', '/auth/me')) } catch { return useAuth.setState({ session: null }) }
      clearDemoOnce()
      void hydrateAll().catch(reportSyncError)
      void loadMyMsConfig().catch(reportSyncError)
    })
  }
}
