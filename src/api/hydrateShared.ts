import { DEFAULT_MKT_STAGES } from '@/lib/constants'
import { useStore } from '@/store'
import type { LocalOnly } from '@/types'
import { ApiError, getAccessToken } from './client'
import { fetchEvents, fetchInvoices, fetchLeadFields, fetchLeads, fetchMktStages, fetchProfile, fetchSchedules, splitKey } from './shared'
import { isUuid, setSharedReady, settled, writeCount } from './sync'

type S = ReturnType<typeof useStore.getState>

/**
 * Before leads and billing were connected, they lived only in this browser (short ids). Server data is about to replace
 * the lists, so those records are moved to `localOnly` in the same store update: nothing is dropped, and a banner offers to upload them.
 */
export function setAside(s: Pick<S, 'localOnly' | 'leads' | 'mktStages' | 'mktFields' | 'invoices' | 'schedules' | 'scheduleEvents' | 'billingProfile'>): LocalOnly | null {
  const old = s.localOnly
  const local = <T extends { id: string }>(list: T[]) => list.filter((x) => !isUuid(x.id))
  const leads = local(s.leads), fields = local(s.mktFields), invoices = local(s.invoices), schedules = local(s.schedules)
  const events = Object.fromEntries(Object.entries(s.scheduleEvents).filter(([k]) => !isUuid(splitKey(k)[0])))
  // Stages and the template have no ids of their own: they are local only the first time, before anything came from the server.
  const first = !old
  const stages = first && JSON.stringify(s.mktStages) !== JSON.stringify(DEFAULT_MKT_STAGES()) ? s.mktStages : []
  const bp = s.billingProfile
  const profile = first && (bp.company || bp.logo || bp.banks?.length) ? bp : null
  const base: LocalOnly = old ?? { leads: [], stages: [], fields: [], invoices: [], schedules: [], events: {}, profile: null }
  if (old && !leads.length && !fields.length && !invoices.length && !schedules.length && !Object.keys(events).length) return old
  return {
    leads: [...base.leads, ...leads], stages: base.stages.length ? base.stages : stages, fields: [...base.fields, ...fields], invoices: [...base.invoices, ...invoices],
    schedules: [...base.schedules, ...schedules], events: { ...base.events, ...events }, profile: base.profile ?? profile,
  }
}

/** A role without access to a module gets 403: for them it is simply empty. */
const group = <T>(p: Promise<T>): Promise<T | null> => p.catch((e) => { if (e instanceof ApiError && e.status === 403) return null; throw e })

/** Replace leads, invoices, schedules and the invoice template in the store with what the server has. */
export async function hydrateShared(): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    await settled()
    const seq = writeCount()
    const [mkt, bill] = await Promise.all([
      group(Promise.all([fetchLeads(), fetchLeadFields(), fetchMktStages()])),
      group(Promise.all([fetchInvoices(), fetchSchedules(), fetchEvents(), fetchProfile()])),
    ])
    if (!getAccessToken()) return // signed out while loading
    if (writeCount() !== seq && attempt < 5) continue // someone typed while this was loading: do not put the old text back
    setSharedReady(true)
    useStore.setState((s) => ({
      localOnly: setAside(s),
      leads: mkt?.[0] ?? [],
      mktFields: mkt?.[1] ?? [],
      ...(mkt ? { mktStages: mkt[2] } : {}),
      invoices: bill?.[0] ?? [],
      schedules: bill?.[1] ?? [],
      scheduleEvents: bill?.[2] ?? {},
      billingProfile: bill?.[3] ?? EMPTY_PROFILE,
    }))
    return
  }
}

const EMPTY_PROFILE = { company: '', address: '', email: '', phone: '', taxId: '', paymentNote: '', banks: [], defaultTaxPct: 11, defaultTermDays: 14 }

/** Forget the previous account's leads and billing (sign-out, or before the first load). Records only this browser has are set aside, not deleted. */
export function clearShared() {
  setSharedReady(false)
  useStore.setState((s) => ({ localOnly: setAside(s), leads: [], mktFields: [], invoices: [], schedules: [], scheduleEvents: {}, billingProfile: EMPTY_PROFILE }))
}
