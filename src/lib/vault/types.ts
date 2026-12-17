import type { AccountAddressRecord } from '../accountAddress'
export type VaultAccountAddressRecord = AccountAddressRecord
export interface VaultAccountSecretRecord {
  id: string
  name: string
  secretKeyHex: string
  publicKeyHex: string
  address: string
  /** Deterministic seed for deriving extra address data tags. */
  addressSeedHex?: string
  createdAt: string
  /** Additional addresses from the same key with non-zero data; `address` stays the standard zero-data address. */
  additionalAddresses?: VaultAccountAddressRecord[]
}
export interface VaultPlaintext {
  version: 1
  accounts: VaultAccountSecretRecord[]
}
export interface VaultEnvelope {
  version: 1
  kdf: { name: 'PBKDF2-HMAC-SHA-256'; iterations: number; saltBase64: string }
  cipher: { name: 'AES-256-GCM'; ivBase64: string; ciphertextBase64: string }
}
