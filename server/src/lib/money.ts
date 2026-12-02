/**
 * Money rules shared by every module (the web app sends and expects the same numbers):
 *  - JSON amounts are in the currency's normal unit: 1500000 rupiah, 33.33 dollars, 15000 yen.
 *  - Database columns hold the smallest unit as a bigint: rupiah, cents, yen.
 * Nothing is ever summed across currencies.
 */
export const CURRENCIES = ['IDR', 'USD', 'JPY'] as const
export type Currency = (typeof CURRENCIES)[number]

export const DECIMALS: Record<Currency, number> = { IDR: 0, USD: 2, JPY: 0 }
export const isCurrency = (c: string): c is Currency => (CURRENCIES as readonly string[]).includes(c)
export const decimalsOf = (c: string) => (isCurrency(c) ? DECIMALS[c] : 0)

/** 33.33 USD -> 3333. Rounds half away from zero, so 0.1 + 0.2 style input cannot drift. */
export const toMinor = (amount: number, currency: string): number => Math.round((amount + Number.EPSILON * Math.sign(amount)) * 10 ** decimalsOf(currency))
/** 3333 USD -> 33.33 */
export const fromMinor = (minor: number, currency: string): number => Math.round(minor) / 10 ** decimalsOf(currency)
/** Round a major-unit amount to the currency's smallest unit. */
export const roundCur = (amount: number, currency: string): number => fromMinor(toMinor(amount, currency), currency)
