import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

/** What we trust from a Microsoft sign-in, after the token's signature, audience and issuer are checked. */
export interface MsIdentity { email: string; name: string; tenantId: string; objectId: string }

export type MsIdTokenVerifier = (idToken: string) => Promise<MsIdentity>

const MS_KEYS = 'https://login.microsoftonline.com/common/discovery/v2.0/keys'

/**
 * Checks an ID token from Microsoft Entra (MSAL in the browser): signed by Microsoft, made for our app
 * (audience = MS_LOGIN_CLIENT_ID), issued by the tenant named inside it, and from an allowed tenant when
 * MS_LOGIN_TENANTS is set. `keys` is only overridden by tests.
 */
export function createMsIdTokenVerifier(opts: { clientId: string; tenants: string[]; keys?: JWTVerifyGetKey }): MsIdTokenVerifier {
  const keys = opts.keys ?? createRemoteJWKSet(new URL(MS_KEYS))
  const allowed = new Set(opts.tenants.map((t) => t.toLowerCase()))
  return async (idToken) => {
    const { payload } = await jwtVerify(idToken, keys, { audience: opts.clientId, algorithms: ['RS256'], clockTolerance: 60 })
    const tid = String(payload.tid ?? '').toLowerCase()
    if (!tid || payload.iss !== `https://login.microsoftonline.com/${tid}/v2.0`) throw new Error('issuer does not match tenant')
    if (allowed.size && !allowed.has(tid)) throw new Error('tenant not allowed')
    // preferred_username is the work account's sign-in name (UPN); a tenant can only use domains it has verified.
    const email = String(payload.preferred_username ?? payload.email ?? '').trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('no email in token')
    return { email, name: String(payload.name ?? '').trim() || email.split('@')[0]!, tenantId: tid, objectId: String(payload.oid ?? '') }
  }
}
