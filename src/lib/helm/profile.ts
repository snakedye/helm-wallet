import { assertWireHex } from './hex'
import type { Hex32, NetworkBinding, NodeProfile } from './types'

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

export class PaymentError extends Error {
  readonly code: PaymentErrorCode

  constructor(message: string, code: PaymentErrorCode) {
    super(message)
    this.name = 'PaymentError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function profileError(message: string): PaymentError {
  return new PaymentError(message, 'INVALID_PROFILE')
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw profileError(`node profile ${label} must be a non-empty string`)
  }
  return value
}

function normalizeNetworkHex(value: unknown, label: string): Hex32 {
  if (typeof value !== 'string') {
    throw profileError(`node profile ${label} must be 32 bytes of hexadecimal`)
  }
  try {
    return assertWireHex(value, 32, `node profile ${label}`)
  } catch {
    throw profileError(
      `node profile ${label} must be exactly 64 lowercase hexadecimal characters`,
    )
  }
}

function normalizeNetworkBinding(value: unknown): NetworkBinding | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isRecord(value)) {
    throw profileError('node profile network binding must be an object')
  }
  const keys = Object.keys(value).sort()
  if (
    keys.length !== 2 ||
    keys[0] !== 'genesisHash' ||
    keys[1] !== 'networkId'
  ) {
    throw profileError(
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
  if (!isRecord(profile)) {
    throw profileError('node profile must be an object')
  }

  const id = requiredString(profile.id, 'id')
  if (typeof profile.dedicated !== 'boolean') {
    throw profileError('node profile dedicated must be a boolean')
  }

  const name = requiredString(profile.name, 'name').trim().normalize('NFC')
  const networkLabel = requiredString(profile.networkLabel, 'network label')
    .trim()
    .normalize('NFC')
  const baseUrl = requiredString(profile.baseUrl, 'base URL')
    .trim()
    .normalize('NFC')
    .replace(/\/+$/, '')

  if (baseUrl.length === 0) {
    throw profileError('node profile base URL must not be empty after trimming')
  }

  const network = normalizeNetworkBinding(profile.network)
  return {
    id,
    name,
    baseUrl,
    networkLabel,
    dedicated: profile.dedicated,
    ...(network === undefined ? {} : { network }),
  }
}

/** Convenience alias for callers that already know the value is a node profile. */
export const normalizeProfile = normalizeNodeProfile
