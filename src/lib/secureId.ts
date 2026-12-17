import { toHex } from './helm/hex'
/** Some existing account and activity IDs use bare UUIDs but prefixed random bytes. */
export function secureId(
  prefix: string,
  unavailable: () => Error,
  bareUuid = false,
): string {
  const crypto = globalThis.crypto
  if (typeof crypto?.randomUUID === 'function') {
    const id = crypto.randomUUID()
    return bareUuid ? id : `${prefix}-${id}`
  }
  if (typeof crypto?.getRandomValues !== 'function') throw unavailable()
  return `${prefix}-${toHex(crypto.getRandomValues(new Uint8Array(16)))}`
}
