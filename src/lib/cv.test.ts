import { describe, expect, it } from 'vitest'
import { cvFileError, parseCvText } from './cv'

const SAMPLE = `CURRICULUM VITAE
BUDI SANTOSO
Jakarta · budi.santoso@gmail.com · +62 812-3456-7890
linkedin.com/in/budisantoso
Summary
Frontend engineer with 5 years of experience building React and TypeScript apps.
Skills
React, TypeScript, Node.js, PostgreSQL, Docker, Figma
Experience
2019 – 2024 PT Contoh`

describe('parseCvText', () => {
  it('reads the basics', () => {
    const f = parseCvText(SAMPLE)
    expect(f.name).toBe('Budi Santoso')
    expect(f.email).toBe('budi.santoso@gmail.com')
    expect(f.phone.replace(/\D/g, '')).toBe('6281234567890')
    expect(f.portfolio).toBe('https://linkedin.com/in/budisantoso')
    expect(f.skills).toContain('React')
    expect(f.skills).toContain('TypeScript')
    expect(f.skills).toContain('Docker')
    expect(f.summary).toMatch(/5 years/)
    expect(f.summary).not.toMatch(/Skills/)
  })
  it('does not take a year range for a phone number', () => {
    expect(parseCvText('Jane Doe\n2019 2024 work').phone).toBe('')
  })
  it('returns empty fields for empty text', () => {
    expect(parseCvText('')).toEqual({ name: '', email: '', phone: '', skills: '', portfolio: '', summary: '' })
  })
  it('does not match "Go" inside other words', () => {
    expect(parseCvText('Good at Google Ads').skills).toBe('Google Ads')
  })
})

describe('cvFileError', () => {
  const file = (name: string, size: number) => new File([new Uint8Array(size)], name)
  it('accepts pdf/docx/txt', () => { expect(cvFileError(file('a.pdf', 10))).toBeNull(); expect(cvFileError(file('a.DOCX', 10))).toBeNull() })
  it('rejects other types, empty and large files', () => {
    expect(cvFileError(file('a.exe', 10))).toMatch(/PDF/)
    expect(cvFileError(file('a.pdf', 0))).toMatch(/empty/)
    expect(cvFileError(file('a.pdf', 3 * 1024 * 1024 + 1))).toMatch(/3 MB/)
  })
})
