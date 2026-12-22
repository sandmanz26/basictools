import type { Invoice, Project } from '@/types'

export const NONE = ''

export interface ClientRow {
  name: string // '' = projects without a client
  projects: Project[]
  invoices: Invoice[]
  contacts: string[]
}

/** Clients are the `client` field of projects; group projects (and their invoices) by it. */
export function groupClients(projects: Project[], invoices: Invoice[]): ClientRow[] {
  const map = new Map<string, ClientRow>()
  const key = (s: string) => s.trim().toLowerCase()
  for (const p of projects) {
    const k = key(p.info.client)
    const row = map.get(k) ?? { name: p.info.client.trim(), projects: [], invoices: [], contacts: [] }
    row.projects.push(p)
    row.invoices.push(...invoices.filter((i) => i.projectId === p.id))
    for (const s of p.info.stakeholders) if (s.contact.includes('@')) row.contacts.push(s.name ? `${s.name} <${s.contact}>` : s.contact)
    map.set(k, row)
  }
  for (const r of map.values()) {
    for (const i of r.invoices) if (i.clientEmail) r.contacts.push(i.clientEmail)
    r.contacts = [...new Set(r.contacts)]
  }
  return [...map.values()].sort((a, b) => (a.name === NONE ? 1 : b.name === NONE ? -1 : a.name.localeCompare(b.name)))
}
