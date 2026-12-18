import { CodedError } from '../CodedError'
import * as ed from '@noble/ed25519'
import { blake2s } from '@noble/hashes/blake2.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { concatBytes } from '@noble/hashes/utils.js'

import { toBytes, toHex } from './hex'
import type { Hex32 } from './types'

// Noble signs deterministically only after an explicit SHA-512 implementation is configured.
// Browsers do not provide a synchronous Web Crypto digest, so the bundled JavaScript hash is used.
ed.hashes.sha512 = sha512
ed.hashes.sha512Async = (message) => Promise.resolve(sha512(message))

export const SECRET_KEY_BYTES = 32
export const PUBLIC_KEY_BYTES = 32
export const ADDRESS_BYTES = 32
const ZERO32 = new Uint8Array(ADDRESS_BYTES)
export const ZERO_ADDRESS_DATA: Hex32 = '00'.repeat(ADDRESS_BYTES)
const ADDRESS_SEED_LABEL = new TextEncoder().encode(
  'helm-wallet/address-seed/v1',
)
const ADDRESS_DATA_LABEL = new TextEncoder().encode(
  'helm-wallet/address-data/v1',
)

export interface PaymentAddress {
  /** 32-byte derivation data carried by the output. Zero for a standard address. */
  data: Hex32
  /** 32-byte Helm address: BLAKE2s(publicKey || data). */
  address: Hex32
}
export type AddressErrorCode =
  | 'INVALID_SECRET_KEY'
  | 'INVALID_PUBLIC_KEY'
  | 'INVALID_ADDRESS_DATA'
  | 'INVALID_ADDRESS'
  | 'CRYPTO_UNAVAILABLE'
export class AddressError extends CodedError<AddressErrorCode> {
  override name = 'AddressError'
}
export interface AccountKeyMaterial {
  secretKey: Uint8Array
  publicKey: Uint8Array
  publicKeyHex: Hex32
  address: Hex32
}
function fail(message: string, code: AddressErrorCode): never {
  throw new AddressError(message, code)
}
const u32be = (value: number): Uint8Array =>
  Uint8Array.of(
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  )

export function assertSecretKey(secretKey: Uint8Array): Uint8Array {
  if (
    !(secretKey instanceof Uint8Array) ||
    secretKey.length !== SECRET_KEY_BYTES
  ) {
    fail(
      `secret key must be exactly ${SECRET_KEY_BYTES} bytes`,
      'INVALID_SECRET_KEY',
    )
  }
  return secretKey
}
export function generateSecretKey(): Uint8Array {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    fail('Web Crypto random generation is unavailable', 'CRYPTO_UNAVAILABLE')
  }
  const secretKey = new Uint8Array(SECRET_KEY_BYTES)
  globalThis.crypto.getRandomValues(secretKey)
  return secretKey
}
export async function derivePublicKey(
  secretKey: Uint8Array,
): Promise<Uint8Array> {
  assertSecretKey(secretKey)
  return new Uint8Array(await ed.getPublicKeyAsync(secretKey))
}
export function deriveAddress(
  publicKey: Uint8Array,
  data: Uint8Array = ZERO32,
): Hex32 {
  if (
    !(publicKey instanceof Uint8Array) ||
    publicKey.length !== PUBLIC_KEY_BYTES
  ) {
    fail(
      `public key must be exactly ${PUBLIC_KEY_BYTES} bytes`,
      'INVALID_PUBLIC_KEY',
    )
  }
  if (!(data instanceof Uint8Array) || data.length !== ADDRESS_BYTES) {
    fail(
      `address data must be exactly ${ADDRESS_BYTES} bytes`,
      'INVALID_ADDRESS_DATA',
    )
  }
  return toHex(blake2s(concatBytes(publicKey, data), { dkLen: ADDRESS_BYTES }))
}
/** Derives the commitment for one of an account's data-tagged addresses. */
export const deriveAddressData = (publicKeyHex: Hex32, dataHex: Hex32): Hex32 =>
  deriveAddress(
    toBytes(publicKeyHex, PUBLIC_KEY_BYTES, 'public key'),
    toBytes(dataHex, ADDRESS_BYTES, 'address data'),
  )
/**
 * Deterministically derives the per-account address seed from its secret. The
 * seed is also stored in the encrypted vault so all data tags can be recovered
 * without keeping the raw secret in memory.
 */
export function deriveAddressSeed(secretKey: Uint8Array): Hex32 {
  assertSecretKey(secretKey)
  return toHex(
    blake2s(concatBytes(ADDRESS_SEED_LABEL, secretKey), { dkLen: 32 }),
  )
}
/** Derives the non-zero data tag for address `index` (one-based). */
export function deriveAddressDataFromSeed(
  seedHex: Hex32,
  index: number,
): Hex32 {
  if (!Number.isInteger(index) || index < 1 || index > 0xffffffff) {
    fail(
      'address index must be an integer between 1 and 4294967295',
      'INVALID_ADDRESS_DATA',
    )
  }
  let seed: Uint8Array
  try {
    seed = toBytes(seedHex, ADDRESS_BYTES, 'address seed')
  } catch {
    fail(
      `address seed must be exactly ${ADDRESS_BYTES * 2} hexadecimal characters`,
      'INVALID_ADDRESS_DATA',
    )
  }
  return toHex(
    blake2s(concatBytes(ADDRESS_DATA_LABEL, seed, u32be(index)), {
      dkLen: ADDRESS_BYTES,
    }),
  )
}
/**
 * Parses the user-facing address payload. A standard address is 64 hexadecimal
 * characters and implies zero output data. A data-tagged address is 128
 * characters: 32 bytes of data followed by the 32-byte commitment.
 */
export function parsePaymentAddress(
  value: string,
  label = 'address',
): PaymentAddress {
  if (typeof value !== 'string')
    fail(`${label} must be hexadecimal`, 'INVALID_ADDRESS')
  const normalized = value.trim().replace(/^0x/iu, '').toLowerCase()
  if (
    !/^[0-9a-f]+$/u.test(normalized) ||
    (normalized.length !== 64 && normalized.length !== 128)
  ) {
    fail(
      `${label} must be 64 hexadecimal characters, or 128 for a data-tagged address`,
      'INVALID_ADDRESS',
    )
  }
  return normalized.length === 64
    ? { data: ZERO_ADDRESS_DATA, address: normalized }
    : { data: normalized.slice(0, 64), address: normalized.slice(64) }
}
/** Formats a payment address without any prefix or checksum. */
export const formatPaymentAddress = (address: PaymentAddress): Hex32 =>
  address.data === ZERO_ADDRESS_DATA
    ? address.address
    : `${address.data}${address.address}`
export async function accountFromSecretKey(
  secretKey: Uint8Array,
): Promise<AccountKeyMaterial> {
  assertSecretKey(secretKey)
  const secretKeyCopy = new Uint8Array(secretKey)
  const publicKey = await derivePublicKey(secretKeyCopy)
  return {
    secretKey: secretKeyCopy,
    publicKey,
    publicKeyHex: toHex(publicKey),
    address: deriveAddress(publicKey),
  }
}
export async function importAccountSecret(
  secretKeyHex: string,
): Promise<AccountKeyMaterial> {
  let secretKey: Uint8Array
  try {
    secretKey = toBytes(secretKeyHex, SECRET_KEY_BYTES, 'secret key')
  } catch {
    fail(
      `secret key must be exactly ${SECRET_KEY_BYTES * 2} hexadecimal characters`,
      'INVALID_SECRET_KEY',
    )
  }
  return accountFromSecretKey(secretKey)
}
