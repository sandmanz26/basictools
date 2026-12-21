import type { Talent } from '@/types'

const norm = (s: string) => s.trim().toLowerCase()
/** Digits only, with the Indonesian country code folded: +62 812… and 0812… are the same number. */
export const digits = (s: string) => { const d = s.replace(/\D/g, ''); return d.startsWith('62') && d.length > 9 ? '0' + d.slice(2) : d }

/** Find an existing pool entry for a person: email first, then phone, then same name when one side has no email. */
export function findTalent(talents: Talent[], p: { name: string; email: string; phone: string }): Talent | undefined {
  if (p.email) {
    const t = talents.find((x) => x.email && norm(x.email) === norm(p.email))
    if (t) return t
  }
  if (digits(p.phone).length >= 6) {
    const t = talents.find((x) => digits(x.phone) === digits(p.phone))
    if (t) return t
  }
  if (p.name) {
    return talents.find((x) => norm(x.name) === norm(p.name) && (!x.email || !p.email))
  }
  return undefined
}
