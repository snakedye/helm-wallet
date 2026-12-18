import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ZERO_ADDRESS_DATA,
  deriveAddressData,
  deriveAddressDataFromSeed,
  deriveAddressSeed,
} from '../../src/lib/helm/address'
import { toBytes } from '../../src/lib/helm/hex'
import { newAccountRecord } from '../../src/lib/vault/accounts'
import { encryptVault, serializeVault } from '../../src/lib/vault/crypto'
import { VaultService } from '../../src/lib/vault/service'
import type { VaultAccountSecretRecord } from '../../src/lib/vault/types'
import { openTestStorage, type TestStorage } from '../workflows/fixtures'

const PASSWORD = 'correct horse battery'
const CREATED_AT = '2026-12-01T00:00:00.000Z'
const storages: TestStorage[] = []
const services: VaultService[] = []
async function openVault(storage: TestStorage): Promise<VaultService> {
  const vault = await VaultService.open({ db: storage.db })
  services.push(vault)
  return vault
}
async function newStorage(): Promise<TestStorage> {
  const storage = await openTestStorage('helm-derived-addresses')
  storages.push(storage)
  return storage
}
const account = (): Promise<VaultAccountSecretRecord> =>
  newAccountRecord('Primary', { id: 'account-1', createdAt: CREATED_AT })
async function unlockedVault() {
  const storage = await newStorage()
  const vault = await openVault(storage)
  const record = await account()
  await vault.create({ password: PASSWORD, account: record })
  await vault.unlock(PASSWORD)
  return { storage, vault, record }
}
afterEach(async () => {
  for (const vault of services.splice(0)) await vault.close()
  for (const storage of storages.splice(0)) await storage.close()
})

describe('derived account addresses', () => {
  it('adds another address with the same key and persists it', async () => {
    const { storage, vault, record } = await unlockedVault()
    const updated = await vault.addAccountAddress(record.id)
    const derived = updated.additionalAddresses?.[0]
    const seed = deriveAddressSeed(toBytes(record.secretKeyHex))
    expect(record.addressSeedHex).toBe(seed)
    expect(updated).toMatchObject({
      publicKeyHex: record.publicKeyHex,
      address: record.address,
    })
    expect(updated.additionalAddresses).toHaveLength(1)
    expect(derived?.index).toBe(1)
    expect(derived?.data).toBe(deriveAddressDataFromSeed(seed, 1))
    expect(derived?.data).not.toBe(ZERO_ADDRESS_DATA)
    expect(derived?.address).toBe(
      deriveAddressData(record.publicKeyHex, derived!.data),
    )
    expect(derived?.address).not.toBe(record.address)
    const second = await vault.addAccountAddress(record.id)
    expect(second.additionalAddresses?.map((item) => item.index)).toEqual([
      1, 2,
    ])
    expect(second.additionalAddresses?.[1]?.data).toBe(
      deriveAddressDataFromSeed(seed, 2),
    )
    await vault.close()
    services.splice(services.indexOf(vault), 1)
    const reopened = await openVault(storage)
    await reopened.unlock(PASSWORD)
    expect((await reopened.listAccounts())[0]?.additionalAddresses).toEqual(
      second.additionalAddresses,
    )
  })
  it('restores derived addresses from an encrypted backup', async () => {
    const { vault, record } = await unlockedVault()
    const updated = await vault.addAccountAddress(record.id)
    const restored = await openVault(await newStorage())
    await restored.restoreBackup({
      serialized: await vault.exportBackup(),
      password: PASSWORD,
    })
    await restored.unlock(PASSWORD)
    const [listed] = await restored.listAccounts()
    expect(listed).toMatchObject({
      publicKeyHex: record.publicKeyHex,
      address: record.address,
      additionalAddresses: updated.additionalAddresses,
    })
    const seed = deriveAddressSeed(toBytes(record.secretKeyHex))
    for (const address of listed?.additionalAddresses ?? []) {
      expect(address.index).toBeDefined()
      expect(address.data).toBe(deriveAddressDataFromSeed(seed, address.index!))
    }
  })
  it('refuses duplicate or invalid address indexes', async () => {
    const { vault, record } = await unlockedVault()
    const derived = (await vault.addAccountAddress(record.id))
      .additionalAddresses![0]!
    await expect(
      vault.addAccountAddress(record.id, derived.index),
    ).rejects.toMatchObject({ code: 'ACCOUNT_EXISTS' })
    await expect(vault.addAccountAddress(record.id, 0)).rejects.toMatchObject({
      code: 'INVALID_ACCOUNT',
    })
  })
  it.each([
    [
      'derived address metadata was changed',
      (record: VaultAccountSecretRecord) => ({
        ...record,
        additionalAddresses: [
          {
            id: 'address-tampered',
            data: '01'.repeat(32),
            address: 'ff'.repeat(32),
            createdAt: CREATED_AT,
          },
        ],
      }),
    ],
    [
      'address seed was changed',
      (record: VaultAccountSecretRecord) => ({
        ...record,
        addressSeedHex: 'ff'.repeat(32),
      }),
    ],
  ])('rejects a backup whose %s', async (_description, tamper) => {
    const envelope = await encryptVault(
      { version: 1, accounts: [tamper(await account())] },
      PASSWORD,
    )
    const vault = await openVault(await newStorage())
    await expect(
      vault.restoreBackup({
        serialized: serializeVault(envelope),
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' })
  })
})
