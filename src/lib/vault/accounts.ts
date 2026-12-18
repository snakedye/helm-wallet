import { secureId } from '../secureId'
import {
  accountFromSecretKey,
  deriveAddressData,
  deriveAddressDataFromSeed,
  deriveAddressSeed,
  generateSecretKey,
  importAccountSecret,
} from '../helm/address'
import { toHex } from '../helm/hex'
import type {
  VaultAccountAddressRecord,
  VaultAccountSecretRecord,
} from './types'
export interface AccountRecordOptions {
  id?: string
  createdAt?: string
}
const newId = (prefix: 'account' | 'address'): string =>
  secureId(
    prefix,
    () => new Error('Secure account ID generation is unavailable.'),
  )
function normalizeName(name: string): string {
  if (typeof name !== 'string' || name.trim().length === 0)
    throw new Error('Enter an account name.')
  return name.trim()
}
/** Generates a brand-new independent Ed25519 account and derives its address. */
export async function newAccountRecord(
  name: string,
  options: AccountRecordOptions = {},
): Promise<VaultAccountSecretRecord> {
  const accountName = normalizeName(name)
  const secretKey = generateSecretKey()
  try {
    return accountRecord(
      accountName,
      await accountFromSecretKey(secretKey),
      options,
    )
  } finally {
    secretKey.fill(0)
  }
}
/** Imports a raw 32-byte secret and derives its public metadata locally. */
export async function importAccountRecord(
  name: string,
  secretKeyHex: string,
  options: AccountRecordOptions = {},
): Promise<VaultAccountSecretRecord> {
  return accountRecord(
    normalizeName(name),
    await importAccountSecret(secretKeyHex),
    options,
  )
}
function accountRecord(
  accountName: string,
  material: Awaited<ReturnType<typeof accountFromSecretKey>>,
  options: AccountRecordOptions,
): VaultAccountSecretRecord {
  try {
    return {
      id: options.id ?? newId('account'),
      name: accountName,
      secretKeyHex: toHex(material.secretKey),
      publicKeyHex: material.publicKeyHex,
      address: material.address,
      addressSeedHex: deriveAddressSeed(material.secretKey),
      createdAt: options.createdAt ?? new Date().toISOString(),
    }
  } finally {
    material.secretKey.fill(0)
  }
}
/** Removes secret material from an in-memory record after it is stored. */
export function clearAccountSecret(account: VaultAccountSecretRecord): void {
  account.secretKeyHex = ''
  account.addressSeedHex = ''
}
/**
 * Adds another address derived from the same key and address seed. Only the
 * one-based `index` differs; the account secret and public key stay unchanged.
 */
export function newAccountAddressRecord(
  publicKeyHex: string,
  seedHex: string,
  index: number,
  options: AccountRecordOptions = {},
): VaultAccountAddressRecord {
  const data = deriveAddressDataFromSeed(seedHex, index)
  return {
    id: options.id ?? newId('address'),
    data,
    address: deriveAddressData(publicKeyHex, data),
    index,
    createdAt: options.createdAt ?? new Date().toISOString(),
  }
}
