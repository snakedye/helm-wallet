import {
  deriveAddressSeed,
  importAccountSecret,
} from '../../src/lib/helm/address'
import {
  CACHE_STORE,
  WALLET_DB_VERSION,
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
  type AccountRecord,
  type ActivityRecord,
  type CachedBalance,
} from '../../src/lib/storage/db'
import { MIGRATIONS, type Migration } from '../../src/lib/storage/migrations'
import { newAccountAddressRecord } from '../../src/lib/vault/accounts'
import { createVault } from '../../src/lib/vault/crypto'
import { VaultService } from '../../src/lib/vault/service'
import type {
  VaultAccountSecretRecord,
  VaultEnvelope,
  VaultPlaintext,
} from '../../src/lib/vault/types'

export const PASSWORD = '123456789012'
export const WRONG_PASSWORD = '123456789013'
export const SECRET = '01'.repeat(32)
export const CREATED_AT = '2026-12-01T00:00:00.000Z'
export async function makeAccount(
  secretByte: string,
  id: string,
  name = 'Primary',
  createdAt = CREATED_AT,
): Promise<VaultAccountSecretRecord> {
  const secretKeyHex = secretByte.repeat(32)
  const material = await importAccountSecret(secretKeyHex)
  return {
    id,
    name,
    secretKeyHex,
    publicKeyHex: material.publicKeyHex,
    address: material.address,
    addressSeedHex: deriveAddressSeed(material.secretKey),
    createdAt,
  }
}
export function publicFields(account: VaultAccountSecretRecord): AccountRecord {
  const { id, name, publicKeyHex, address, createdAt } = account
  return { id, name, publicKeyHex, address, createdAt }
}
export function waitForRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
export async function putStoreRecords(
  db: IDBDatabase,
  store: string,
  rows: unknown[],
): Promise<void> {
  const transaction = db.transaction(store, 'readwrite')
  for (const row of rows) transaction.objectStore(store).put(row)
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
  })
}
export async function readStoreRecords<T>(
  db: IDBDatabase,
  store: string,
): Promise<T[]> {
  return waitForRequest(
    db.transaction(store, 'readonly').objectStore(store).getAll() as IDBRequest<
      T[]
    >,
  )
}
export function tamperCiphertext(serialized: string): string {
  const parsed = JSON.parse(serialized) as {
    cipher: { ciphertextBase64: string }
  }
  const bytes = Uint8Array.from(
    atob(parsed.cipher.ciphertextBase64),
    (character) => character.charCodeAt(0),
  )
  bytes[0] ^= 1
  parsed.cipher.ciphertextBase64 = btoa(String.fromCharCode(...bytes))
  return JSON.stringify(parsed)
}
export function activityRecord(
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id: 'activity-1',
    planFingerprint: 'aa'.repeat(32),
    transactionHash: 'bb'.repeat(32),
    accountId: 'account-1',
    nodeProfileId: 'node-1',
    recipient: 'cc'.repeat(32),
    amount: '100',
    fee: '0',
    status: 'submitting',
    confirmations: '0',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  }
}
export function cacheRecord(
  overrides: Partial<CachedBalance> = {},
): CachedBalance {
  return {
    accountId: 'account-1',
    nodeProfileId: 'node-1',
    amount: '100',
    spendableAmount: '100',
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [],
    fetchedAt: CREATED_AT,
    stale: false,
    epoch: 0,
    ...overrides,
  }
}
export function legacyCacheRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    accountId: 'account-1',
    nodeProfileId: 'node-1',
    amount: '100',
    utxos: [],
    fetchedAt: CREATED_AT,
    stale: false,
    ...overrides,
  }
}
export async function makeEnvelope(): Promise<{
  envelope: VaultEnvelope
  account: AccountRecord
}> {
  const material = await importAccountSecret(SECRET)
  const account: AccountRecord = {
    id: 'account-1',
    name: 'Primary',
    publicKeyHex: material.publicKeyHex,
    address: material.address,
    createdAt: CREATED_AT,
  }
  const envelope = await createVault(
    { version: 1, accounts: [{ ...account, secretKeyHex: SECRET }] },
    PASSWORD,
  )
  return { envelope, account }
}
export async function seedCacheDatabase(
  name: string,
  version: number,
  rows: Record<string, unknown>[],
): Promise<void> {
  const db = await openWalletDatabase({ name, version, migrations: MIGRATIONS })
  try {
    await putStoreRecords(db, CACHE_STORE, rows)
  } finally {
    db.close()
  }
}
export async function seedLegacyV4Wallet(name: string) {
  const db = await openWalletDatabase({
    name,
    version: 4,
    migrations: MIGRATIONS,
  })
  try {
    const { secretKeyHex, addressSeedHex, ...publicAccount } =
      await makeAccount('01', 'account-1')
    if (addressSeedHex === undefined)
      throw new Error(
        'The imported fixture account is missing its address seed',
      )
    const derivedAddress = newAccountAddressRecord(
      publicAccount.publicKeyHex,
      addressSeedHex,
      1,
      { id: 'derived-1', createdAt: publicAccount.createdAt },
    )
    const account = { ...publicAccount, additionalAddresses: [derivedAddress] }
    const plaintext: VaultPlaintext = {
      version: 1,
      accounts: [{ ...account, secretKeyHex, addressSeedHex }],
    }
    const envelope = await createVault(plaintext, PASSWORD)
    const nodeProfileId = 'profile-1'
    const networkId = 'aa'.repeat(32)
    const otherNetworkId = 'bb'.repeat(32)
    const record = activityRecord({
      id: 'legacy',
      nodeProfileId,
      planFingerprint: 'cc'.repeat(32),
      transactionHash: 'dd'.repeat(32),
      recipient: derivedAddress.address,
      createdAt: account.createdAt,
      updatedAt: account.createdAt,
    })
    const cache = cacheRecord({ nodeProfileId, fetchedAt: account.createdAt })
    const legacy = createRepositories(db)
    await legacy.vault.create(envelope, [account])
    const contact = await legacy.recipients.create({
      label: 'Alice',
      address: account.address,
    })
    await legacy.activity.create(record)
    await legacy.cache.put(cache)
    return {
      envelope,
      plaintext,
      account,
      nodeProfileId,
      networkId,
      otherNetworkId,
      record,
      cache,
      contact,
    }
  } finally {
    db.close()
  }
}
export function createStorageHarness(prefix: string) {
  let counter = 0
  const openDatabases: IDBDatabase[] = []
  const databaseNames: string[] = []
  const services: VaultService[] = []
  function nextDatabaseName(): string {
    const name = `${prefix}-${++counter}`
    databaseNames.push(name)
    return name
  }
  async function open(
    name: string,
    version = WALLET_DB_VERSION,
    migrations: readonly Migration[] = MIGRATIONS,
  ) {
    const db = await openWalletDatabase({ name, version, migrations })
    openDatabases.push(db)
    return db
  }
  async function setup(
    version = WALLET_DB_VERSION,
    migrations: readonly Migration[] = MIGRATIONS,
  ) {
    const name = nextDatabaseName()
    const db = await open(name, version, migrations)
    return { name, db, repos: createRepositories(db) }
  }
  async function setupWithVault() {
    const context = await setup()
    const fixture = await makeEnvelope()
    await context.repos.vault.create(fixture.envelope, [fixture.account])
    return { ...context, ...fixture }
  }
  async function openService(
    options: { name?: string; createId?: () => string } = {},
  ) {
    const name = options.name ?? nextDatabaseName()
    const service = await VaultService.open({
      databaseName: name,
      createId: options.createId,
    })
    services.push(service)
    return { service, name }
  }
  async function openCreated(
    options: {
      account?: VaultAccountSecretRecord
      unlock?: boolean
      createId?: () => string
    } = {},
  ) {
    const account = options.account ?? (await makeAccount('01', 'account-1'))
    const { service, name } = await openService({ createId: options.createId })
    await service.create({ password: PASSWORD, account })
    if (options.unlock) await service.unlock(PASSWORD)
    return { service, name, account }
  }
  function closeDatabase(db: IDBDatabase): void {
    db.close()
    if (openDatabases.includes(db))
      openDatabases.splice(openDatabases.indexOf(db), 1)
  }
  async function cleanup(): Promise<void> {
    for (const service of services.splice(0)) await service.close()
    for (const db of openDatabases.splice(0)) db.close()
    for (const name of databaseNames.splice(0)) await deleteWalletDatabase(name)
  }
  return {
    nextDatabaseName,
    open,
    setup,
    setupWithVault,
    openService,
    openCreated,
    closeDatabase,
    cleanup,
    services,
  }
}
