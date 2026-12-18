import { CodedError } from '../CodedError'
import { isRecord } from '../isRecord'
import type { RevisedNodeInfo } from './schemas'
import { tryWireHex } from './hex'
import type {
  BoundNodeProfile,
  Hex32,
  NetworkBinding,
  NodeProfile,
} from './types'
/** Every failure raised while normalizing a profile or planning a payment. */
export type PaymentErrorCode =
  | 'INVALID_PLAN'
  | 'INVALID_PROFILE'
  | 'INVALID_ACCOUNT_ID'
  | 'INVALID_ADDRESS'
  | 'INVALID_AMOUNT'
  | 'INVALID_UTXOS'
  | 'INVALID_UTXO'
  | 'DUPLICATE_UTXO'
  | 'UNSUPPORTED_OUTPUT_VERSION'
  | 'NON_OWNED_UTXO'
  | 'TOO_MANY_INPUTS'
  | 'INSUFFICIENT_FUNDS'
  | 'AGGREGATE_OVERFLOW'
  | 'INVALID_FINGERPRINT'
  | 'CRYPTO_UNAVAILABLE'
export class PaymentError extends CodedError<PaymentErrorCode> {
  override name = 'PaymentError'
}
function fail(message: string): never {
  throw new PaymentError(message, 'INVALID_PROFILE')
}
function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0)
    fail(`node profile ${label} must be a non-empty string`)
  return value
}
function normalizeNetworkHex(value: unknown, label: string): Hex32 {
  const normalized = tryWireHex(value, 32, `node profile ${label}`)
  if (normalized === undefined) {
    fail(
      typeof value !== 'string'
        ? `node profile ${label} must be 32 bytes of hexadecimal`
        : `node profile ${label} must be exactly 64 lowercase hexadecimal characters`,
    )
  }
  return normalized
}
function normalizeNetworkBinding(value: unknown): NetworkBinding | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) fail('node profile network binding must be an object')
  const keys = Object.keys(value).sort()
  if (
    keys.length !== 2 ||
    keys[0] !== 'genesisHash' ||
    keys[1] !== 'networkId'
  ) {
    fail(
      'node profile network binding must contain only networkId and genesisHash',
    )
  }
  return {
    networkId: normalizeNetworkHex(value.networkId, 'networkId'),
    genesisHash: normalizeNetworkHex(value.genesisHash, 'genesisHash'),
  }
}
/**
 * Returns a fresh profile with the display fields normalized for planning and
 * fingerprinting. The generated id and the dedicated flag are preserved.
 */
export function normalizeNodeProfile(profile: NodeProfile): NodeProfile {
  if (!isRecord(profile)) fail('node profile must be an object')
  const id = requiredString(profile.id, 'id')
  if (typeof profile.dedicated !== 'boolean')
    fail('node profile dedicated must be a boolean')
  const name = requiredString(profile.name, 'name').trim().normalize('NFC')
  const networkLabel = requiredString(profile.networkLabel, 'network label')
    .trim()
    .normalize('NFC')
  const baseUrl = requiredString(profile.baseUrl, 'base URL')
    .trim()
    .normalize('NFC')
    .replace(/\/+$/, '')
  if (baseUrl.length === 0)
    fail('node profile base URL must not be empty after trimming')
  const network = normalizeNetworkBinding(profile.network)
  return {
    id,
    name,
    baseUrl,
    networkLabel,
    dedicated: profile.dedicated,
    ...(network ? { network } : {}),
  }
}
/** Returns a canonical 64-character network ID, or undefined when malformed. */
export const canonicalNetworkId = (value: unknown): Hex32 | undefined =>
  tryWireHex(value, 32, 'network ID')
export const networkBindingFromInfo = (
  info: Pick<RevisedNodeInfo, 'network_id' | 'genesis_hash'>,
): NetworkBinding => ({
  networkId: info.network_id,
  genesisHash: info.genesis_hash,
})
export function connectionState(
  expected: NetworkBinding | undefined,
  info: RevisedNodeInfo,
) {
  if (!expected) return 'unbound'
  if (!networkBindingsEqual(expected, networkBindingFromInfo(info)))
    return 'mismatch'
  return info.syncing ? 'syncing' : 'ready'
}
export function networkBindingsEqual(
  left: NetworkBinding | undefined,
  right: NetworkBinding | undefined,
): boolean {
  if (left === undefined || right === undefined)
    return left === undefined && right === undefined
  return (
    left.networkId === right.networkId && left.genesisHash === right.genesisHash
  )
}
export const nodeProfilesEqual = (
  left: NodeProfile,
  right: NodeProfile,
): boolean =>
  left.id === right.id &&
  left.name === right.name &&
  left.baseUrl === right.baseUrl &&
  left.networkLabel === right.networkLabel &&
  left.dedicated === right.dedicated &&
  networkBindingsEqual(left.network, right.network)
/**
 * Resolves a saved bound profile for a record's originating network. Missing,
 * unbound, malformed, or rebound profiles never match.
 */
export function resolveBoundProfileForNetwork(
  profileId: string | null | undefined,
  networkId: unknown,
  profiles: readonly NodeProfile[],
): BoundNodeProfile | undefined {
  if (profileId === null || profileId === undefined) return undefined
  const canonical = canonicalNetworkId(networkId)
  if (canonical === undefined) return undefined
  const candidate = profiles.find((profile) => profile.id === profileId)
  if (candidate === undefined) return undefined
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(candidate)
  } catch {
    return undefined
  }
  if (
    normalized.network === undefined ||
    normalized.network.networkId !== canonical
  )
    return undefined
  return { ...normalized, network: normalized.network }
}
