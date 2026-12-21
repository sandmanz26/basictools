/**
 * Indonesian business salutation ("Bapak" / "Ibu") for emails.
 * Unknown stays empty and is written as the polite neutral "Bapak/Ibu" — never guessed from the name.
 */
export type Salutation = '' | 'Bapak' | 'Ibu'
export const SALUTATIONS: Salutation[] = ['Bapak', 'Ibu']
export const NEUTRAL = 'Bapak/Ibu'

const MALE = ['bapak', 'bpk', 'bpk.', 'bp', 'bp.', 'pak', 'pak.', 'mr', 'mr.', 'sir', 'tuan', 'male', 'm', 'l', 'laki-laki', 'laki laki', 'pria']
const FEMALE = ['ibu', 'ibu.', 'bu', 'bu.', 'ms', 'ms.', 'mrs', 'mrs.', 'miss', 'nyonya', 'ny', 'ny.', 'nona', 'female', 'f', 'p', 'perempuan', 'wanita']

/** "Bpk", "Mr.", "Perempuan", "F"… → Bapak / Ibu / '' */
export function parseSalutation(raw: string | undefined | null): Salutation {
  const t = (raw ?? '').trim().toLowerCase()
  if (!t) return ''
  if (MALE.includes(t)) return 'Bapak'
  if (FEMALE.includes(t)) return 'Ibu'
  return ''
}

const PREFIX = /^(bapak|bpk\.?|bp\.?|pak|mr\.?|ibu|bu|mrs\.?|ms\.?|miss|ny\.?)\s+/i

/** A name typed as "Bpk. Budi Santoso" gives salutation Bapak and the bare name "Budi Santoso". */
export function splitNamePrefix(name: string): { salutation: Salutation; name: string } {
  const m = name.trim().match(PREFIX)
  if (!m) return { salutation: '', name: name.trim() }
  return { salutation: parseSalutation(m[1]), name: name.trim().slice(m[0].length).trim() }
}

/** Merge values for one contact: {{salutation}} → "Ibu", {{greeting}} → "Ibu Sari" (or "Bapak/Ibu" when unknown). */
export function salutationVars(name: string, salutation: Salutation | string | undefined) {
  const split = splitNamePrefix(name ?? '')
  const s = parseSalutation(salutation) || split.salutation
  const firstName = split.name.split(/\s+/)[0] ?? ''
  return {
    firstName,
    salutation: s || NEUTRAL,
    greeting: s && firstName ? `${s} ${firstName}` : NEUTRAL,
  }
}
