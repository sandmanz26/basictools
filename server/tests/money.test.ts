import { describe, expect, it } from 'vitest'
import { fromMinor, roundCur, toMinor } from '../src/lib/money.js'

describe('money units', () => {
  it('stores cents for USD and whole units for IDR/JPY', () => {
    expect(toMinor(33.33, 'USD')).toBe(3333)
    expect(toMinor(1500000, 'IDR')).toBe(1500000)
    expect(toMinor(15000, 'JPY')).toBe(15000)
  })
  it('round-trips and does not drift', () => {
    expect(fromMinor(toMinor(0.1 + 0.2, 'USD'), 'USD')).toBe(0.3)
    expect(roundCur(10.4, 'JPY')).toBe(10)
    expect(fromMinor(3333, 'USD')).toBe(33.33)
  })
})
