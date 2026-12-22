import { salutationVars } from '@/lib/salutation'
import { PublicClientApplication, InteractionRequiredAuthError, type AccountInfo } from '@azure/msal-browser'
import type { Lead, MsConfig } from '@/types'

/** Delegated scopes: sign-in profile + send mail as the signed-in user. */
export const MS_SCOPES = ['User.Read', 'Mail.Send']
/** Only the inbox test asks for this (read-only). Needs its own permission in Azure. */
export const MS_READ_SCOPES = ['Mail.Read']
/** Only the Meetings page asks for this (read-only calendar). */
export const MS_CAL_SCOPES = ['Calendars.Read']
/** Scheduling a meeting from a project creates an Outlook event (and sends the invitations). */
export const MS_CAL_WRITE_SCOPES = ['Calendars.ReadWrite']
/** Uploading/listing project documents in SharePoint or OneDrive. */
export const MS_FILES_SCOPES = ['Files.ReadWrite.All']

let cached: { key: string; app: PublicClientApplication } | null = null

async function getApp(cfg: MsConfig) {
  const key = `${cfg.clientId}|${cfg.tenant}`
  if (cached?.key === key) return cached.app
  const app = new PublicClientApplication({
    auth: {
      clientId: cfg.clientId,
      authority: `https://login.microsoftonline.com/${cfg.tenant || 'common'}`,
      redirectUri: window.location.origin,
    },
    cache: { cacheLocation: 'sessionStorage' }, // tokens never touch the app store or localStorage
  })
  await app.initialize()
  cached = { key, app }
  return app
}

/** Drop this tab's Microsoft sign-in (used when the app user changes, so the next person never inherits it). */
export function forgetMicrosoft() {
  cached = null
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith('msal.') || k.includes('login.windows.net') || k.includes('login.microsoftonline.com')) sessionStorage.removeItem(k)
  } catch { /* storage blocked: nothing cached either */ }
}

export async function currentAccount(cfg: MsConfig): Promise<AccountInfo | null> {
  if (!cfg.clientId) return null
  const app = await getApp(cfg)
  return app.getActiveAccount() ?? app.getAllAccounts()[0] ?? null
}

/** "Sign in with Microsoft" for the app itself: a popup, then the ID token the server checks. */
export async function microsoftIdToken(clientId: string): Promise<string> {
  const app = await getApp({ clientId, tenant: 'organizations' })
  const res = await app.loginPopup({ scopes: ['openid', 'profile', 'email'], prompt: 'select_account' })
  if (!res.idToken) throw new Error('Microsoft did not return a sign-in token. Try again.')
  return res.idToken
}

export async function signIn(cfg: MsConfig): Promise<AccountInfo> {
  const app = await getApp(cfg)
  const res = await app.loginPopup({ scopes: MS_SCOPES, prompt: 'select_account' })
  app.setActiveAccount(res.account)
  return res.account
}

export async function signOut(cfg: MsConfig) {
  const app = await getApp(cfg)
  const account = app.getActiveAccount() ?? app.getAllAccounts()[0]
  if (account) await app.logoutPopup({ account, postLogoutRedirectUri: window.location.origin })
}

export async function token(cfg: MsConfig, scopes: string[] = MS_SCOPES): Promise<string> {
  const app = await getApp(cfg)
  const account = app.getActiveAccount() ?? app.getAllAccounts()[0]
  if (!account) throw new Error('Not signed in to Microsoft.')
  try {
    return (await app.acquireTokenSilent({ scopes, account })).accessToken
  } catch (e) {
    if (e instanceof InteractionRequiredAuthError) return (await app.acquireTokenPopup({ scopes, account })).accessToken
    throw e
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const toHtml = (text: string) => `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5">${esc(text).replace(/\r?\n/g, '<br>')}</div>`

/** Send one email as the signed-in user via Microsoft Graph. It also lands in the user's Sent Items. */
export interface MailAttachment { name: string; contentType: string; base64: string }

export async function sendMail(cfg: MsConfig, to: string, subject: string, body: string, attachments: MailAttachment[] = []): Promise<void> {
  const accessToken = await token(cfg)
  const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject, body: { contentType: 'HTML', content: toHtml(body) }, toRecipients: [{ emailAddress: { address: to } }],
        ...(attachments.length ? { attachments: attachments.map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.contentType, contentBytes: a.base64 })) } : {}),
      },
      saveToSentItems: true,
    }),
  })
  if (res.status === 202) return
  let msg = `Graph error ${res.status}`
  try { msg = (await res.json()).error?.message ?? msg } catch { /* ignore */ }
  throw new Error(friendlyMsError(`${res.status} ${msg}`))
}

/** Confirms the token works and the mailbox can be reached. */
export async function testConnection(cfg: MsConfig): Promise<{ name: string; mail: string }> {
  const accessToken = await token(cfg)
  const res = await fetch('https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName', { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!res.ok) throw new Error(friendlyMsError(`${res.status} ${await res.text().catch(() => '')}`))
  const me = await res.json()
  return { name: me.displayName ?? '', mail: me.mail ?? me.userPrincipalName ?? '' }
}

/** Turn raw Microsoft error text into what went wrong and the exact place to fix it. */
export function friendlyMsError(raw: string): string {
  const m = raw || ''
  if (m.includes('\n\nDetails:')) return m // already translated
  const rules: [RegExp, string][] = [
    [/AADSTS50011|redirect_uri_mismatch|redirect uri/i, `Redirect URI mismatch. In Entra: App registrations → your app → Authentication → Single-page application → Add URI → ${window.location.origin} → Save.`],
    [/AADSTS9002326|cross-origin token redemption/i, 'The redirect URI is registered as "Web". In Entra: App registrations → your app → Authentication → remove it from "Web" and add it under "Single-page application".'],
    [/AADSTS700016|application with identifier .* was not found/i, 'Microsoft does not know this client ID in that directory. Re-copy "Application (client) ID" from the app Overview page, and check "Who can sign in" matches how the app was registered.'],
    [/AADSTS90002|tenant .* not found|AADSTS900023/i, 'Tenant not found. Use "Directory (tenant) ID" from the app Overview page, or pick "Work or school accounts only".'],
    [/AADSTS50020|does not exist in tenant|AADSTS50034/i, 'This account is not in the directory the app allows. Use a company account, or change "Supported account types" under Authentication → Supported accounts.'],
    [/AADSTS65001|consent_required|admin_consent|AADSTS90094|AADSTS650056/i, 'Permission not approved yet. In Entra: App registrations → your app → API permissions → "Grant admin consent for …" (needs an admin). Mail.Send must show a green tick.'],
    [/AADSTS53003|AADSTS530003|conditional access/i, 'A conditional-access policy blocks this sign-in. Ask your IT admin to allow it for this app or this device.'],
    [/AADSTS50105|AADSTS50177|assignment required/i, 'You are not assigned to this app. Ask an admin to add you under Enterprise applications → your app → Users and groups.'],
    [/popup_window_error|empty_window_error|popup/i, 'The Microsoft sign-in popup was blocked. Allow popups for this site in the browser address bar, then click Connect again.'],
    [/timed_out|monitor_window_timeout/i, 'The sign-in window did not report back in time. Close any open Microsoft popup, refresh this page (Cmd+Shift+R) and click Connect again. If it repeats, check that the exact address in your browser bar is listed under Authentication → Single-page application.'],
    [/user_cancelled|user cancelled/i, 'Sign-in was cancelled.'],
    [/MailboxNotEnabledForRESTAPI|mailbox.*(not|inactive|soft)|ErrorInvalidUser|REST API is not yet supported/i, 'This account has no Exchange Online mailbox (no Microsoft 365 license with email), so it cannot send. Ask your admin to assign a license that includes Exchange Online.'],
    [/^401|InvalidAuthenticationToken|token.*expired/i, 'Microsoft rejected the sign-in token. Click Disconnect, then Connect Microsoft again.'],
    [/^403|ErrorAccessDenied|Access is denied|Authorization_RequestDenied/i, 'Microsoft denied the request. Check the permission (Mail.Send to send, Mail.Read for the inbox, Calendars.Read / Calendars.ReadWrite for meetings, Files.ReadWrite.All for SharePoint documents) is added under API permissions as Delegated and approved, then Disconnect and Connect again.'],
    [/^429|throttl|TooManyRequests|ApplicationThrottled/i, 'Microsoft is rate-limiting this mailbox (about 30 messages per minute). Wait a minute and retry with a slower pace.'],
    [/Failed to fetch|NetworkError|network/i, 'Could not reach Microsoft. Check your internet connection or whether a firewall or VPN blocks graph.microsoft.com.'],
  ]
  for (const [re, text] of rules) if (re.test(m)) return `${text}\n\nDetails: ${m.slice(0, 220)}`
  return m
}

/** Fill {{name}}, {{firstName}}, {{company}}, {{title}}, {{owner}} from a lead. Unknown variables are left visible. */
export function merge(text: string, l: Lead): string {
  return fill(text, { name: l.name, ...salutationVars(l.name, l.salutation), company: l.company, title: l.title, owner: l.owner })
}

/** Replace {{variables}} from a plain map. Unknown variables are left visible. */
export function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => (k in vars ? vars[k] : m))
}

/** {{greeting}} = "Bapak Budi" / "Ibu Sari" ("Bapak/Ibu" when unknown); {{salutation}} = "Bapak" / "Ibu" / "Bapak/Ibu". */
export const MERGE_FIELDS = ['greeting', 'salutation', 'name', 'firstName', 'company', 'title', 'owner']


// ---------- Test tools: parallel sending and reading the inbox ----------

export interface BurstRow { n: number; to?: string; status: 'queued' | 'sending' | 'sent' | 'failed'; ms?: number; tries: number; error?: string }

/** Send one message and report how many attempts it took. Retries on 429/503 using Retry-After (max 3 tries). */
async function sendWithRetry(cfg: MsConfig, to: string, subject: string, body: string): Promise<{ tries: number }> {
  const accessToken = await token(cfg)
  for (let tries = 1; ; tries++) {
    const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { subject, body: { contentType: 'HTML', content: toHtml(body) }, toRecipients: [{ emailAddress: { address: to } }] }, saveToSentItems: true }),
    })
    if (res.status === 202) return { tries }
    if ((res.status === 429 || res.status === 503) && tries < 3) {
      const wait = Math.min(Number(res.headers.get('Retry-After')) || 5, 30)
      await new Promise((r) => setTimeout(r, wait * 1000))
      continue
    }
    let msg = `Graph error ${res.status}`
    try { msg = (await res.json()).error?.message ?? msg } catch { /* ignore */ }
    throw Object.assign(new Error(friendlyMsError(`${res.status} ${msg}`)), { tries })
  }
}

export interface BurstItem { to: string; subject: string; body: string }

/** Send the items with at most `concurrency` in flight at once. Reports each row as it changes. */
export async function burstSend(cfg: MsConfig, items: BurstItem[], concurrency: number, onRow: (row: BurstRow) => void): Promise<void> {
  await token(cfg) // fail fast (and prompt for sign-in once) before starting
  const count = items.length
  let next = 0
  const worker = async () => {
    while (next < count) {
      const i = next++
      const n = i + 1
      const { to, subject, body } = items[i]
      const t0 = performance.now()
      onRow({ n, to, status: 'sending', tries: 1 })
      try {
        const { tries } = await sendWithRetry(cfg, to, subject, body)
        onRow({ n, to, status: 'sent', ms: Math.round(performance.now() - t0), tries })
      } catch (e) {
        onRow({ n, to, status: 'failed', ms: Math.round(performance.now() - t0), tries: (e as { tries?: number }).tries ?? 1, error: e instanceof Error ? e.message : String(e) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, count)) }, worker))
}

export interface InboxMessage { id: string; subject: string; from: string; fromName: string; received: string; read: boolean; preview: string }

/** Read-only look at the newest inbox messages. Nothing is stored; it lives in the page only. */
export async function listInbox(cfg: MsConfig, top = 15, search = ''): Promise<InboxMessage[]> {
  const accessToken = await token(cfg, MS_READ_SCOPES)
  const q = new URLSearchParams({ $top: String(Math.min(Math.max(top, 1), 50)), $select: 'id,subject,from,receivedDateTime,isRead,bodyPreview' })
  const term = search.trim().replace(/"/g, '')
  // Graph does not allow $orderby together with $search; search results come back relevance-ordered.
  if (term) q.set('$search', `"${term}"`); else q.set('$orderby', 'receivedDateTime desc')
  const res = await fetch(`https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?${q}`, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!res.ok) {
    let msg = ''
    try { msg = (await res.json()).error?.message ?? '' } catch { /* ignore */ }
    throw new Error(friendlyMsError(`${res.status} ${msg}`))
  }
  const data = (await res.json()) as { value: { id: string; subject?: string; from?: { emailAddress?: { address?: string; name?: string } }; receivedDateTime: string; isRead: boolean; bodyPreview?: string }[] }
  return data.value.map((m) => ({
    id: m.id, subject: m.subject || '(no subject)', from: m.from?.emailAddress?.address ?? '', fromName: m.from?.emailAddress?.name ?? '',
    received: m.receivedDateTime, read: m.isRead, preview: m.bodyPreview ?? '',
  }))
}

// ---------- Meetings (calendar, read-only) ----------

export interface MeetingPerson { name: string; address: string; type: 'required' | 'optional' | 'resource'; response: string }
export interface Meeting {
  id: string; subject: string; start: string; end: string // ISO, UTC
  organizer: { name: string; address: string }
  attendees: MeetingPerson[]
  online: boolean; joinUrl: string; location: string; cancelled: boolean; preview: string
}

interface RawEvent {
  id: string; subject?: string; isCancelled?: boolean; isAllDay?: boolean; isOnlineMeeting?: boolean; bodyPreview?: string
  start: { dateTime: string }; end: { dateTime: string }
  organizer?: { emailAddress?: { name?: string; address?: string } }
  attendees?: { type?: string; status?: { response?: string }; emailAddress?: { name?: string; address?: string } }[]
  onlineMeeting?: { joinUrl?: string } | null; location?: { displayName?: string }
}

const utc = (d: string) => new Date(d.endsWith('Z') ? d : d + 'Z').toISOString()

/** Read calendar events between two dates (timed events only; all-day events are skipped). Nothing is stored. */
export async function listMeetings(cfg: MsConfig, fromIso: string, toIso: string): Promise<Meeting[]> {
  const accessToken = await token(cfg, MS_CAL_SCOPES)
  const q = new URLSearchParams({
    startDateTime: fromIso, endDateTime: toIso, $top: '100', $orderby: 'start/dateTime',
    $select: 'id,subject,start,end,organizer,attendees,isOnlineMeeting,onlineMeeting,isCancelled,isAllDay,bodyPreview,location',
  })
  let url: string | undefined = `https://graph.microsoft.com/v1.0/me/calendarView?${q}`
  const out: Meeting[] = []
  for (let page = 0; url && page < 4; page++) {
    const res: Response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, Prefer: 'outlook.timezone="UTC"' } })
    if (!res.ok) {
      let msg = ''
      try { msg = (await res.json()).error?.message ?? '' } catch { /* ignore */ }
      throw new Error(friendlyMsError(`${res.status} ${msg}`))
    }
    const data = (await res.json()) as { value: RawEvent[]; '@odata.nextLink'?: string }
    for (const e of data.value) {
      if (e.isAllDay) continue
      out.push({
        id: e.id, subject: e.subject || '(no title)', start: utc(e.start.dateTime), end: utc(e.end.dateTime),
        organizer: { name: e.organizer?.emailAddress?.name ?? '', address: (e.organizer?.emailAddress?.address ?? '').toLowerCase() },
        attendees: (e.attendees ?? []).map((a) => ({
          name: a.emailAddress?.name ?? '', address: (a.emailAddress?.address ?? '').toLowerCase(),
          type: (a.type as MeetingPerson['type']) ?? 'required', response: a.status?.response ?? 'none',
        })).filter((a) => a.address),
        online: !!e.isOnlineMeeting, joinUrl: e.onlineMeeting?.joinUrl ?? '', location: e.location?.displayName ?? '',
        cancelled: !!e.isCancelled, preview: e.bodyPreview ?? '',
      })
    }
    url = data['@odata.nextLink']
  }
  return out
}


// ---------- Meetings (calendar, create) ----------

export interface NewMeeting {
  subject: string
  startIso: string // UTC ISO
  endIso: string
  attendees: string[] // email addresses; Outlook sends them the invitation
  body: string
  location: string
  online: boolean // add a Teams link
}

/** Create an Outlook event (and, with attendees, send the invitations). Needs Calendars.ReadWrite. */
export async function createMeeting(cfg: MsConfig, m: NewMeeting): Promise<{ id: string; joinUrl: string; webLink: string }> {
  const accessToken = await token(cfg, MS_CAL_WRITE_SCOPES)
  const clean = (iso: string) => iso.replace(/Z$/, '').replace(/\.\d+$/, '')
  const res = await fetch('https://graph.microsoft.com/v1.0/me/events', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subject: m.subject,
      body: { contentType: 'HTML', content: toHtml(m.body) },
      start: { dateTime: clean(m.startIso), timeZone: 'UTC' },
      end: { dateTime: clean(m.endIso), timeZone: 'UTC' },
      ...(m.location ? { location: { displayName: m.location } } : {}),
      attendees: m.attendees.map((a) => ({ emailAddress: { address: a }, type: 'required' })),
      ...(m.online ? { isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness' } : {}),
    }),
  })
  if (!res.ok) {
    let msg = ''
    try { msg = (await res.json()).error?.message ?? '' } catch { /* ignore */ }
    throw new Error(friendlyMsError(`${res.status} ${msg}`))
  }
  const ev = (await res.json()) as { id: string; webLink?: string; onlineMeeting?: { joinUrl?: string } | null }
  return { id: ev.id, joinUrl: ev.onlineMeeting?.joinUrl ?? '', webLink: ev.webLink ?? '' }
}

/** Cancel an event you organise (attendees get a cancellation). */
export async function cancelMeeting(cfg: MsConfig, eventId: string, comment = ''): Promise<void> {
  const accessToken = await token(cfg, MS_CAL_WRITE_SCOPES)
  const res = await fetch(`https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(eventId)}/cancel`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ comment }),
  })
  if (res.ok) return
  let msg = ''
  try { msg = (await res.json()).error?.message ?? '' } catch { /* ignore */ }
  throw new Error(friendlyMsError(`${res.status} ${msg}`))
}

/**
 * Put a private reminder in the signed-in user's own calendar (it shows in Teams and Outlook).
 * No attendees and no Teams meeting, so nobody else is notified. Needs Calendars.ReadWrite.
 * `body` is a Graph event, see reminderToGraphEvent() in calendarReminder.ts.
 */
export async function createReminderEvent(cfg: MsConfig, body: object): Promise<{ id: string; webLink: string }> {
  const accessToken = await token(cfg, MS_CAL_WRITE_SCOPES)
  const res = await fetch('https://graph.microsoft.com/v1.0/me/events', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let msg = ''
    try { msg = (await res.json()).error?.message ?? '' } catch { /* ignore */ }
    throw new Error(friendlyMsError(`${res.status} ${msg}`))
  }
  const ev = (await res.json()) as { id: string; webLink?: string }
  return { id: ev.id, webLink: ev.webLink ?? '' }
}
