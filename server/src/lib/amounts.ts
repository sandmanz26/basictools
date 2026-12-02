import { z } from 'zod'
import { badRequest } from './errors.js'
import { CURRENCIES, decimalsOf, fromMinor, toMinor } from './money.js'

/** Currency code accepted on the wire. */
export const currencyEnum = z.enum(CURRENCIES)

/** A money amount in the currency's normal unit (rupiah, dollars with cents, yen). Decimal places are checked against the currency in `minorOf`. */
export const moneyIn = z.number().min(0).max(90_000_000_000_000)

/**
 * JSON amount -> smallest unit for the DB (33.33 USD -> 3333). Rejects more decimals than the currency has
 * (1.5 IDR, 0.005 USD) so a client bug is an error instead of a silent rounding.
 */
export function minorOf(amount: number, currency: string, field = 'amount'): number {
  const minor = toMinor(amount, currency)
  if (Math.abs(fromMinor(minor, currency) - amount) > 1e-9) {
    const d = decimalsOf(currency)
    throw badRequest(`${field} must have at most ${d} decimal place${d === 1 ? '' : 's'} in ${currency}.`)
  }
  if (!Number.isSafeInteger(minor)) throw badRequest(`${field} is too large.`)
  return minor
}

/** Keep the face value when a record's currency label changes (smallest unit of `from` -> smallest unit of `to`). */
export const convertMinor = (minor: number, from: string, to: string): number => toMinor(fromMinor(minor, from), to)
