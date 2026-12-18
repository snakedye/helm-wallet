import { CodedError } from '../CodedError'
import { readAccountAddress } from '../accountAddress'
import { exactKeys, isRecord } from '../isRecord'
import type {
  VaultAccountAddressRecord,
  VaultAccountSecretRecord,
  VaultEnvelope,
  VaultPlaintext,
} from './types'
export const MAX_VAULT_CIPHERTEXT_BYTES = 1_048_576
export const MAX_VAULT_CIPHERTEXT_BASE64_CHARACTERS =
  Math.ceil(MAX_VAULT_CIPHERTEXT_BYTES / 3) * 4
export const MAX_VAULT_ENVELOPE_CHARACTERS = 1_500_000
export const MIN_VAULT_PASSWORD_LENGTH = 12
export const PBKDF2_ITERATIONS = 600_000
const SALT_BYTES = 16
const IV_BYTES = 12
const AES_GCM_TAG_BYTES = 16
const SALT_BASE64_CHARACTERS = 24
const IV_BASE64_CHARACTERS = 16
const BASE64_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const WIRE_HEX_32 = /^[0-9a-f]{64}$/
const ACCOUNT_KEYS = [
  'id',
  'name',
  'secretKeyHex',
  'publicKeyHex',
  'address',
  'createdAt',
]
export type VaultErrorCode =
  | 'INVALID_ENVELOPE'
  | 'INVALID_PLAINTEXT'
  | 'DECRYPT_FAILED'
  | 'PASSWORD_TOO_SHORT'
  | 'TOO_LARGE'
  | 'CRYPTO_UNAVAILABLE'
export class VaultError extends CodedError<VaultErrorCode> {
  override name = 'VaultError'
}
function invalidEnvelope(): never {
  throw new VaultError('Invalid vault envelope.', 'INVALID_ENVELOPE')
}
function invalidPlaintext(): never {
  throw new VaultError('Invalid vault plaintext.', 'INVALID_PLAINTEXT')
}
const isHex32 = (value: unknown): value is string =>
  typeof value === 'string' && WIRE_HEX_32.test(value)
const isString = (value: unknown): value is string => typeof value === 'string'
function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
function decodeBase64(value: unknown): Uint8Array<ArrayBuffer> {
  if (!isString(value) || value.length % 4 !== 0 || !BASE64_REGEX.test(value))
    invalidEnvelope()
  try {
    return Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
  } catch {
    return invalidEnvelope()
  }
}
function decodeAddress(value: unknown): VaultAccountAddressRecord {
  const address = readAccountAddress(value, 'stored')
  if (!address) invalidPlaintext()
  return address
}
function decodeAccount(value: unknown): VaultAccountSecretRecord {
  if (!isRecord(value)) invalidPlaintext()
  const hasAdditional = Object.hasOwn(value, 'additionalAddresses')
  const hasSeed = Object.hasOwn(value, 'addressSeedHex')
  const keys = [
    ...ACCOUNT_KEYS,
    ...(hasSeed ? ['addressSeedHex'] : []),
    ...(hasAdditional ? ['additionalAddresses'] : []),
  ]
  const { id, name, createdAt, secretKeyHex, publicKeyHex, address } = value
  if (
    !exactKeys(value, keys) ||
    !isString(id) ||
    !isString(name) ||
    !isString(createdAt) ||
    !isHex32(secretKeyHex) ||
    !isHex32(publicKeyHex) ||
    !isHex32(address)
  )
    invalidPlaintext()
  const account: VaultAccountSecretRecord = {
    id,
    name,
    secretKeyHex,
    publicKeyHex,
    address,
    createdAt,
  }
  if (hasSeed) {
    const seed = value.addressSeedHex
    if (!isHex32(seed)) invalidPlaintext()
    account.addressSeedHex = seed
  }
  if (hasAdditional) {
    const additional = value.additionalAddresses
    if (!Array.isArray(additional) || additional.length === 0)
      invalidPlaintext()
    account.additionalAddresses = additional.map(decodeAddress)
  }
  return account
}
function decodePlaintext(value: unknown): VaultPlaintext {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['version', 'accounts']) ||
    value.version !== 1 ||
    !Array.isArray(value.accounts)
  ) {
    invalidPlaintext()
  }
  return { version: 1, accounts: value.accounts.map(decodeAccount) }
}
export function decodeEnvelope(value: unknown): VaultEnvelope {
  if (!isRecord(value) || !isRecord(value.kdf) || !isRecord(value.cipher))
    invalidEnvelope()
  const { kdf, cipher } = value
  if (
    !exactKeys(value, ['version', 'kdf', 'cipher']) ||
    value.version !== 1 ||
    !exactKeys(kdf, ['name', 'iterations', 'saltBase64']) ||
    !exactKeys(cipher, ['name', 'ivBase64', 'ciphertextBase64']) ||
    kdf.name !== 'PBKDF2-HMAC-SHA-256' ||
    kdf.iterations !== PBKDF2_ITERATIONS ||
    cipher.name !== 'AES-256-GCM' ||
    !isString(kdf.saltBase64) ||
    kdf.saltBase64.length !== SALT_BASE64_CHARACTERS ||
    !isString(cipher.ivBase64) ||
    cipher.ivBase64.length !== IV_BASE64_CHARACTERS ||
    !isString(cipher.ciphertextBase64) ||
    cipher.ciphertextBase64.length > MAX_VAULT_CIPHERTEXT_BASE64_CHARACTERS
  )
    invalidEnvelope()
  const salt = decodeBase64(kdf.saltBase64)
  const iv = decodeBase64(cipher.ivBase64)
  const ciphertext = decodeBase64(cipher.ciphertextBase64)
  if (
    salt.byteLength !== SALT_BYTES ||
    iv.byteLength !== IV_BYTES ||
    ciphertext.byteLength < AES_GCM_TAG_BYTES ||
    ciphertext.byteLength > MAX_VAULT_CIPHERTEXT_BYTES
  )
    invalidEnvelope()
  const normalizedKdf = {
    name: 'PBKDF2-HMAC-SHA-256' as const,
    iterations: PBKDF2_ITERATIONS,
    saltBase64: kdf.saltBase64,
  }
  return {
    version: 1,
    kdf: normalizedKdf,
    cipher: {
      name: 'AES-256-GCM',
      ivBase64: cipher.ivBase64,
      ciphertextBase64: cipher.ciphertextBase64,
    },
  }
}
function getCrypto(): Crypto {
  if (!globalThis.crypto?.subtle)
    throw new VaultError(
      'Browser cryptography is unavailable.',
      'CRYPTO_UNAVAILABLE',
    )
  return globalThis.crypto
}
async function deriveKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  usage: KeyUsage | readonly KeyUsage[],
): Promise<CryptoKey> {
  const crypto = getCrypto()
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ITERATIONS, salt },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    typeof usage === 'string' ? [usage] : [...usage],
  )
}
function assertPassword(password: string): void {
  if (
    typeof password !== 'string' ||
    password.length < MIN_VAULT_PASSWORD_LENGTH
  ) {
    throw new VaultError(
      `Vault password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`,
      'PASSWORD_TOO_SHORT',
    )
  }
}
function assertPlaintextSize(plaintextBytes: Uint8Array): void {
  if (
    plaintextBytes.byteLength + AES_GCM_TAG_BYTES >
    MAX_VAULT_CIPHERTEXT_BYTES
  ) {
    throw new VaultError(
      'Vault ciphertext exceeds the 1 MiB limit.',
      'TOO_LARGE',
    )
  }
}
/** Structural identity of a stored envelope, without a base64 round-trip. */
export function envelopeIdentity(envelope: VaultEnvelope): string {
  const { kdf, cipher } = envelope
  return [
    String(envelope.version),
    kdf.name,
    String(kdf.iterations),
    kdf.saltBase64,
    cipher.name,
    cipher.ivBase64,
    cipher.ciphertextBase64,
  ].join('|')
}
function encodePlaintextBytes(
  plaintext: VaultPlaintext,
): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(JSON.stringify(plaintext))
  assertPlaintextSize(bytes)
  return bytes
}
async function sealPlaintext(
  plaintextBytes: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
  saltBase64: string,
): Promise<VaultEnvelope> {
  const iv: Uint8Array<ArrayBuffer> = getCrypto().getRandomValues(
    new Uint8Array(IV_BYTES),
  )
  let encrypted: Uint8Array
  try {
    encrypted = new Uint8Array(
      await getCrypto().subtle.encrypt(
        { name: 'AES-GCM', iv, tagLength: 128 },
        key,
        plaintextBytes,
      ),
    )
  } finally {
    plaintextBytes.fill(0)
  }
  if (encrypted.byteLength > MAX_VAULT_CIPHERTEXT_BYTES)
    throw new VaultError(
      'Vault ciphertext exceeds the 1 MiB limit.',
      'TOO_LARGE',
    )
  const kdf = {
    name: 'PBKDF2-HMAC-SHA-256' as const,
    iterations: PBKDF2_ITERATIONS,
    saltBase64,
  }
  return {
    version: 1,
    kdf,
    cipher: {
      name: 'AES-256-GCM',
      ivBase64: encodeBase64(iv),
      ciphertextBase64: encodeBase64(encrypted),
    },
  }
}
export async function encryptVault(
  plaintext: VaultPlaintext,
  password: string,
): Promise<VaultEnvelope> {
  const validated = decodePlaintext(plaintext)
  assertPassword(password)
  // Size-check before deriving: an oversized vault must not pay PBKDF2 cost.
  const plaintextBytes = encodePlaintextBytes(validated)
  const salt: Uint8Array<ArrayBuffer> = getCrypto().getRandomValues(
    new Uint8Array(SALT_BYTES),
  )
  const key = await deriveKey(password, salt, 'encrypt')
  return sealPlaintext(plaintextBytes, key, encodeBase64(salt))
}
export const createVault = (
  plaintext: VaultPlaintext,
  password: string,
): Promise<VaultEnvelope> => encryptVault(plaintext, password)
/** Re-encrypts with an already-derived key and salt; a fresh IV is generated per call. */
export async function encryptVaultWithKey(
  plaintext: VaultPlaintext,
  key: CryptoKey,
  saltBase64: string,
): Promise<VaultEnvelope> {
  return sealPlaintext(
    encodePlaintextBytes(decodePlaintext(plaintext)),
    key,
    saltBase64,
  )
}
/** Unlocks in one pass, returning the plaintext and session key without re-running PBKDF2. */
export async function unlockVault(
  envelope: VaultEnvelope,
  password: string,
): Promise<{ plaintext: VaultPlaintext; key: CryptoKey; saltBase64: string }> {
  const validated = decodeEnvelope(envelope)
  const crypto = getCrypto()
  const salt = decodeBase64(validated.kdf.saltBase64)
  const iv = decodeBase64(validated.cipher.ivBase64)
  const ciphertext = decodeBase64(validated.cipher.ciphertextBase64)
  let decrypted: ArrayBuffer | undefined
  try {
    const key = await deriveKey(password, salt, ['encrypt', 'decrypt'])
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, tagLength: 128 },
      key,
      ciphertext,
    )
    const parsed: unknown = JSON.parse(new TextDecoder().decode(decrypted))
    return {
      plaintext: decodePlaintext(parsed),
      key,
      saltBase64: validated.kdf.saltBase64,
    }
  } catch {
    throw new VaultError('Vault decryption failed.', 'DECRYPT_FAILED')
  } finally {
    if (decrypted !== undefined) new Uint8Array(decrypted).fill(0)
  }
}
export const decryptVault = async (
  envelope: VaultEnvelope,
  password: string,
): Promise<VaultPlaintext> => (await unlockVault(envelope, password)).plaintext
export const serializeVault = (envelope: VaultEnvelope): string =>
  JSON.stringify(decodeEnvelope(envelope))
export function parseVault(text: string): VaultEnvelope {
  if (typeof text !== 'string' || text.length > MAX_VAULT_ENVELOPE_CHARACTERS)
    invalidEnvelope()
  try {
    return decodeEnvelope(JSON.parse(text) as unknown)
  } catch {
    return invalidEnvelope()
  }
}
