import { describe, expect, it } from 'vitest'
import { parseSalutation, salutationVars, splitNamePrefix } from './salutation'

describe('salutation', () => {
  it('parses common spellings', () => {
    for (const v of ['Bapak', 'bpk', 'Pak', 'Mr.', 'pria', 'L', 'Male']) expect(parseSalutation(v)).toBe('Bapak')
    for (const v of ['Ibu', 'bu', 'Mrs', 'Ms.', 'wanita', 'P', 'Female']) expect(parseSalutation(v)).toBe('Ibu')
    for (const v of ['', '  ', 'Dr.', 'unknown', undefined]) expect(parseSalutation(v)).toBe('')
  })
  it('reads a prefix typed into the name', () => {
    expect(splitNamePrefix('Bpk. Budi Santoso')).toEqual({ salutation: 'Bapak', name: 'Budi Santoso' })
    expect(splitNamePrefix('Ibu Sari')).toEqual({ salutation: 'Ibu', name: 'Sari' })
    expect(splitNamePrefix('Budiman')).toEqual({ salutation: '', name: 'Budiman' })
    expect(splitNamePrefix('Pakpahan Rudi').salutation).toBe('') // "Pak" must be a whole word
  })
  it('builds greeting values with a neutral fallback', () => {
    expect(salutationVars('Sari Dewi', 'Ibu')).toEqual({ firstName: 'Sari', salutation: 'Ibu', greeting: 'Ibu Sari' })
    expect(salutationVars('Budi', '')).toEqual({ firstName: 'Budi', salutation: 'Bapak/Ibu', greeting: 'Bapak/Ibu' })
    expect(salutationVars('Pak Joko Widodo', '')).toEqual({ firstName: 'Joko', salutation: 'Bapak', greeting: 'Bapak Joko' })
    expect(salutationVars('', 'Bapak').greeting).toBe('Bapak/Ibu')
  })
})
