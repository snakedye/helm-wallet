import type { Hex32, OutputEntry, OutputId } from '../helm/types'
import {
  ZERO_ADDRESS_DATA,
  parsePaymentAddress,
} from '../helm/address'
import { decodeEnvelope, envelopeIdentity } from '../vault/crypto'
import type { VaultEnvelope } from '../vault/types'
import {
  ACCOUNTS_STORE,
  ACTIVITY_NETWORK_INDEX,
  ACTIVITY_STORE,
  BALANCE_EPOCH_STORE,
  CACHE_STORE,
  MIGRATIONS,
  RECIPIENTS_STORE,
  SETTINGS_STORE,
  VAULT_STORE,
  applyMigrations,
  type Migration,
} from './migrations'

export {
  ACCOUNTS_STORE,
  ACTIVITY_STORE,
  BALANCE_EPOCH_STORE,
  CACHE_STORE,
  RECIPIENTS_STORE,
  SETTINGS_STORE,
  VAULT_STORE,
  WALLET_STORE_NAMES,
} from './migrations'
export type { Migration } from './migrations'

export const WALLET_DB_NAME = 'helm-wallet'
export const WALLET_DB_VERSION = 5
export const CURRENT_VAULT_KEY = 'current'
export const BACKUP_REMINDER_KEY = 'helm.backupReminder.v1'
export const INCOMING_ACTIVITY_KEY = 'helm.incomingActivity.v1'
export const REVISED_INCOMING_ACTIVITY_KEY = 'helm.incomingActivity.v2'

export type ActivityStatus =
  | 'submitting'
  | 'submitted'
  | 'confirmed'
  | 'orphaned'
  | 'submission_unknown'
  | 'rejected'

export interface AccountAddressRecord {
  id: string
  /** 32-byte derivation data. The primary address uses 32 zero bytes. */
  data: Hex32
  address: Hex32
  /** One-based derivation index when generated from the account seed. */
  index?: number
  createdAt: string
}

export interface AccountRecord {
  id: string
  name: string
  publicKeyHex: Hex32
  address: Hex32
  createdAt: string
  /** Addresses derived from the same key with non-zero data. */
  additionalAddresses?: AccountAddressRecord[]
}

export interface ActivityRecord {
  id: string
  planFingerprint: Hex32
  transactionHash: Hex32
  accountId: string
  nodeProfileId: string
  /** Absent on payments recorded before the wallet tracked network identity. */
  networkId?: Hex32
  recipient: Hex32
  /** Output data when the recipient was a data-tagged address. */
  recipientData?: Hex32
  amount: string
  fee: string
  status: ActivityStatus
  confirmations: string
  /** Typed definitive rejection code, persisted only for `rejected`. */
  failureCode?: string
  /** Sanitized definitive rejection text, persisted only for `rejected`. */
  failureMessage?: string
  createdAt: string
  updatedAt: string
}

export interface CachedBalance {
  accountId: string
  nodeProfileId: string
  /** Absent on balances fetched before the wallet tracked network identity. */
  networkId?: Hex32
  /** Balance: every owned output, whether currently spendable or not. */
  amount: string
  spendableAmount: string
  mempoolSpentAmount: string
  unsupportedAmount: string
  /** False only for migrated pre-v4 records; never present partial data as complete. */
  componentsKnown: boolean
  /** Spendable V1 outputs only. */
  utxos: OutputEntry[]
  /** V1 outputs observed for this account, including those spent in the mempool. */
  ownedV1Outpoints?: OutputId[]
  fetchedAt: string
  stale: boolean
  epoch: number
}

export type BalanceInvalidationReason =
  | 'submission'
  | 'outcome'
  | 'confirmation'
  | 'recovery'
  | 'profile'

export interface BalanceEpoch {
  accountId: string
  nodeProfileId: string
  epoch: number
  updatedAt: string
  reason: BalanceInvalidationReason
}

export interface BackupReminder {
  version: 1
  vaultRevision: Hex32
  acknowledgedAt: string
}

export interface RecipientRecord {
  id: string
  label: string
  address: Hex32
  /** Output data when the saved address is data-tagged. */
  data?: Hex32
  revision: number
  createdAt: string
  updatedAt: string
}

export type RecipientErrorCode =
  | 'INVALID_LABEL'
  | 'INVALID_ADDRESS'
  | 'DUPLICATE_ADDRESS'
  | 'CONFLICT'
  | 'STORAGE_FAILURE'

export class RecipientError extends Error {
  readonly code: RecipientErrorCode

  constructor(message: string, code: RecipientErrorCode) {
    super(message)
    this.name = 'RecipientError'
    this.code = code
  }
}

export type StorageErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'DB_OPEN_FAILED'
  | 'VAULT_EXISTS'
  | 'VAULT_CONFLICT'
  | 'INVALID_ACCOUNT_RECORD'

export class StorageError extends Error {
  readonly code: StorageErrorCode

  constructor(message: string, code: StorageErrorCode) {
    super(message)
    this.name = 'StorageError'
    this.code = code
  }
}

export interface OpenDatabaseOptions {
  name?: string
  version?: number
  migrations?: readonly Migration[]
  factory?: IDBFactory
}

function getIndexedDb(factory?: IDBFactory): IDBFactory {
  const resolved = factory ?? globalThis.indexedDB
  if (!resolved) {
    throw new StorageError('IndexedDB is unavailable.', 'STORAGE_UNAVAILABLE')
  }
  return resolved
}

export function openWalletDatabase(options: OpenDatabaseOptions = {}): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let factory: IDBFactory
    try {
      factory = getIndexedDb(options.factory)
    } catch (error) {
      reject(error)
      return
    }

    const name = options.name ?? WALLET_DB_NAME
    const version = options.version ?? WALLET_DB_VERSION
    const migrations = options.migrations ?? MIGRATIONS
    const request = factory.open(name, version)
    let upgradeError: unknown
    let settled = false

    request.onupgradeneeded = (event) => {
      try {
        applyMigrations(request.result, request.transaction!, event.oldVersion, migrations)
      } catch (error) {
        upgradeError = error
        throw error
      }
    }

    request.onblocked = () => {
      settled = true
      reject(
        new StorageError(
          'The wallet database is open in another tab.',
          'DB_OPEN_FAILED',
        ),
      )
    }

    request.onsuccess = () => {
      if (settled) {
        request.result.close()
        return
      }
      settled = true
      const db = request.result
      db.onversionchange = () => {
        db.close()
      }
      resolve(db)
    }

    request.onerror = () => {
      if (settled) {
        return
      }
      settled = true
      if (upgradeError instanceof Error) {
        reject(upgradeError)
        return
      }
      reject(new StorageError('Could not open the wallet database.', 'DB_OPEN_FAILED'))
    }
  })
}

export function deleteWalletDatabase(
  name: string = WALLET_DB_NAME,
  factory?: IDBFactory,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let resolved: IDBFactory
    try {
      resolved = getIndexedDb(factory)
    } catch (error) {
      reject(error)
      return
    }

    const request = resolved.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => {
      reject(new StorageError('Could not delete the wallet database.', 'DB_OPEN_FAILED'))
    }
  })
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

function abortQuietly(transaction: IDBTransaction): void {
  try {
    transaction.abort()
  } catch {
    // The transaction may already have completed or aborted.
  }
}

const HEX_32 = /^[0-9a-f]{64}$/
const ACCOUNT_KEYS = ['id', 'name', 'publicKeyHex', 'address', 'createdAt']
const ADDRESS_KEYS = ['id', 'data', 'address', 'createdAt']

function assertPublicAddress(
  value: unknown,
  primary: { id: string; address: string },
): AccountAddressRecord {
  if (typeof value !== 'object' || value === null) {
    throw new StorageError('Invalid public account address record.', 'INVALID_ACCOUNT_RECORD')
  }
  const hasIndex = Object.hasOwn(value, 'index')
  const keys = hasIndex
    ? [...ADDRESS_KEYS, 'index']
    : [...ADDRESS_KEYS]
  if (
    Object.keys(value).sort().join(',') !== keys.sort().join(',') ||
    typeof (value as { id?: unknown }).id !== 'string' ||
    (value as { id: string }).id.length === 0 ||
    typeof (value as { data?: unknown }).data !== 'string' ||
    typeof (value as { address?: unknown }).address !== 'string' ||
    typeof (value as { createdAt?: unknown }).createdAt !== 'string' ||
    !HEX_32.test((value as { data: string }).data) ||
    !HEX_32.test((value as { address: string }).address) ||
    (hasIndex &&
      (!Number.isInteger((value as { index?: unknown }).index) ||
        ((value as { index: number }).index < 1 ||
          (value as { index: number }).index > 0xffffffff)))
  ) {
    throw new StorageError('Invalid public account address record.', 'INVALID_ACCOUNT_RECORD')
  }
  const address: AccountAddressRecord = {
    id: (value as { id: string }).id,
    data: (value as { data: string }).data,
    address: (value as { address: string }).address,
    createdAt: (value as { createdAt: string }).createdAt,
  }
  if (hasIndex) {
    address.index = (value as { index: number }).index
  }
  if (
    address.data === ZERO_ADDRESS_DATA ||
    address.id === primary.id ||
    address.address === primary.address
  ) {
    throw new StorageError('Invalid public account address record.', 'INVALID_ACCOUNT_RECORD')
  }
  return address
}

function assertPublicAccount(account: AccountRecord): AccountRecord {
  if (
    typeof account !== 'object' ||
    account === null ||
    ![
      [...ACCOUNT_KEYS].sort().join(','),
      [...ACCOUNT_KEYS, 'additionalAddresses'].sort().join(','),
    ].includes(Object.keys(account).sort().join(',')) ||
    typeof account.id !== 'string' ||
    typeof account.name !== 'string' ||
    typeof account.publicKeyHex !== 'string' ||
    typeof account.address !== 'string' ||
    typeof account.createdAt !== 'string' ||
    !HEX_32.test(account.publicKeyHex) ||
    !HEX_32.test(account.address)
  ) {
    throw new StorageError('Invalid public account record.', 'INVALID_ACCOUNT_RECORD')
  }
  const normalized: AccountRecord = {
    id: account.id,
    name: account.name,
    publicKeyHex: account.publicKeyHex,
    address: account.address,
    createdAt: account.createdAt,
  }
  if (account.additionalAddresses !== undefined) {
    if (!Array.isArray(account.additionalAddresses) || account.additionalAddresses.length === 0) {
      throw new StorageError('Invalid public account record.', 'INVALID_ACCOUNT_RECORD')
    }
    const addresses = account.additionalAddresses.map((value) =>
      assertPublicAddress(value, { id: account.id, address: account.address }),
    )
    const seenIds = new Set<string>([account.id])
    const seenAddresses = new Set<string>([account.address])
    for (const address of addresses) {
      if (seenIds.has(address.id) || seenAddresses.has(address.address)) {
        throw new StorageError('Invalid public account record.', 'INVALID_ACCOUNT_RECORD')
      }
      seenIds.add(address.id)
      seenAddresses.add(address.address)
    }
    normalized.additionalAddresses = addresses
  }
  return normalized
}

/** Every address owned by an account, with the standard address first. */
export function accountAddresses(
  account: Pick<AccountRecord, 'id' | 'address' | 'additionalAddresses'> & {
    createdAt?: string
  },
): AccountAddressRecord[] {
  return [
    {
      id: account.id,
      data: ZERO_ADDRESS_DATA,
      address: account.address,
      createdAt: account.createdAt ?? '',
    },
    ...(account.additionalAddresses ?? []),
  ]
}

/**
 * Validates and canonicalizes an envelope with a single decode pass. The old
 * implementation serialized and re-parsed, which meant two full base64
 * round-trips of up to 1 MiB of ciphertext per commit.
 */
function normalizeEnvelope(envelope: VaultEnvelope): VaultEnvelope {
  return decodeEnvelope(envelope)
}

async function getAll<T>(db: IDBDatabase, store: string): Promise<T[]> {
  const transaction = db.transaction(store, 'readonly')
  const request = transaction.objectStore(store).getAll()
  const result = await requestResult(request)
  await transactionComplete(transaction)
  return result as T[]
}

export interface VaultRepository {
  get(): Promise<VaultEnvelope | undefined>
  create(envelope: VaultEnvelope, accounts: AccountRecord[]): Promise<void>
  replace(
    expected: VaultEnvelope,
    envelope: VaultEnvelope,
    accounts: AccountRecord[],
  ): Promise<boolean>
  clear(): Promise<void>
}

export interface AccountRepository {
  list(): Promise<AccountRecord[]>
  get(id: string): Promise<AccountRecord | undefined>
}

export interface ActivityInvalidationContext {
  reason: BalanceInvalidationReason
  now: () => number
}

export interface ActivityRepository {
  list(): Promise<ActivityRecord[]>
  /** Scoped read through the accountId index. */
  listByAccount(accountId: string): Promise<ActivityRecord[]>
  listByNetwork(nodeProfileId: string, networkId: Hex32): Promise<ActivityRecord[]>
  listByFingerprint(planFingerprint: Hex32): Promise<ActivityRecord[]>
  get(id: string): Promise<ActivityRecord | undefined>
  create(record: ActivityRecord): Promise<void>
  createWithBalanceInvalidation(
    record: ActivityRecord,
    context: ActivityInvalidationContext,
  ): Promise<void>
  compareAndPut(expected: ActivityRecord, next: ActivityRecord): Promise<boolean>
  compareAndPutWithBalanceInvalidation(
    expected: ActivityRecord,
    next: ActivityRecord,
    context: ActivityInvalidationContext,
  ): Promise<boolean>
  put(record: ActivityRecord): Promise<void>
  putWithBalanceInvalidation(
    record: ActivityRecord,
    context: ActivityInvalidationContext,
  ): Promise<void>
  clear(): Promise<void>
}

export interface CacheRepository {
  list(): Promise<CachedBalance[]>
  listByNetwork(nodeProfileId: string, networkId: Hex32): Promise<CachedBalance[]>
  get(
    accountId: string,
    nodeProfileId: string,
    networkId?: Hex32,
  ): Promise<CachedBalance | undefined>
  put(balance: CachedBalance): Promise<void>
  markStaleForNode(nodeProfileId: string): Promise<void>
  clear(): Promise<void>
}

export interface BalanceReconciliationRepository {
  get(
    accountId: string,
    nodeProfileId: string,
  ): Promise<BalanceEpoch | undefined>
  bump(
    accountId: string,
    nodeProfileId: string,
    reason: BalanceInvalidationReason,
    now: () => number,
  ): Promise<BalanceEpoch>
  bumpForNode(
    nodeProfileId: string,
    reason: BalanceInvalidationReason,
    now: () => number,
  ): Promise<void>
}

export interface SettingsRepository {
  get(key: string): Promise<unknown>
  put(key: string, value: unknown): Promise<void>
  /** Read and replace a setting in one transaction using a synchronous callback. */
  update<T>(key: string, change: (current: unknown) => T): Promise<T>
  clear(): Promise<void>
}

export interface RecipientInput {
  label: string
  address: string
}

export interface RecipientsRepository {
  list(): Promise<RecipientRecord[]>
  get(id: string): Promise<RecipientRecord | undefined>
  create(input: RecipientInput): Promise<RecipientRecord>
  update(
    id: string,
    expectedRevision: number,
    input: RecipientInput,
  ): Promise<RecipientRecord>
  remove(id: string, expectedRevision: number): Promise<boolean>
  clear(): Promise<void>
}

export interface WalletRepositories {
  vault: VaultRepository
  accounts: AccountRepository
  activity: ActivityRepository
  cache: CacheRepository
  reconciliation: BalanceReconciliationRepository
  recipients: RecipientsRepository
  settings: SettingsRepository
}

function createVaultRepository(db: IDBDatabase): VaultRepository {
  return {
    async get() {
      const transaction = db.transaction(VAULT_STORE, 'readonly')
      const request = transaction.objectStore(VAULT_STORE).get(CURRENT_VAULT_KEY)
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return result as VaultEnvelope | undefined
    },

    async create(envelope, accounts) {
      const normalized = normalizeEnvelope(envelope)
      const publicAccounts = accounts.map(assertPublicAccount)
      const transaction = db.transaction([VAULT_STORE, ACCOUNTS_STORE], 'readwrite')
      const vault = transaction.objectStore(VAULT_STORE)
      const accountStore = transaction.objectStore(ACCOUNTS_STORE)

      try {
        const existing = await requestResult(vault.get(CURRENT_VAULT_KEY))
        if (existing !== undefined) {
          abortQuietly(transaction)
          throw new StorageError('A vault already exists.', 'VAULT_EXISTS')
        }
        vault.put(normalized, CURRENT_VAULT_KEY)
        for (const account of publicAccounts) {
          accountStore.put(account)
        }
        await transactionComplete(transaction)
      } catch (error) {
        abortQuietly(transaction)
        throw error
      }
    },

    async replace(expected, envelope, accounts) {
      const expectedIdentity = envelopeIdentity(expected)
      const normalized = normalizeEnvelope(envelope)
      const publicAccounts = accounts.map(assertPublicAccount)
      const transaction = db.transaction([VAULT_STORE, ACCOUNTS_STORE], 'readwrite')
      const vault = transaction.objectStore(VAULT_STORE)
      const accountStore = transaction.objectStore(ACCOUNTS_STORE)

      try {
        const existing = await requestResult(vault.get(CURRENT_VAULT_KEY))
        if (existing === undefined) {
          abortQuietly(transaction)
          return false
        }
        if (envelopeIdentity(existing as VaultEnvelope) !== expectedIdentity) {
          abortQuietly(transaction)
          return false
        }
        vault.put(normalized, CURRENT_VAULT_KEY)
        accountStore.clear()
        for (const account of publicAccounts) {
          accountStore.put(account)
        }
        await transactionComplete(transaction)
        return true
      } catch (error) {
        abortQuietly(transaction)
        throw error
      }
    },

    async clear() {
      const transaction = db.transaction([VAULT_STORE, ACCOUNTS_STORE], 'readwrite')
      transaction.objectStore(VAULT_STORE).clear()
      transaction.objectStore(ACCOUNTS_STORE).clear()
      await transactionComplete(transaction)
    },
  }
}

function createAccountRepository(db: IDBDatabase): AccountRepository {
  return {
    async list() {
      const records = await getAll<AccountRecord>(db, ACCOUNTS_STORE)
      return records.sort((left, right) => {
        if (left.createdAt === right.createdAt) {
          return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
        }
        return left.createdAt < right.createdAt ? -1 : 1
      })
    },

    async get(id) {
      const transaction = db.transaction(ACCOUNTS_STORE, 'readonly')
      const request = transaction.objectStore(ACCOUNTS_STORE).get(id)
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return result as AccountRecord | undefined
    },
  }
}

function bumpEpochInTransaction(
  transaction: IDBTransaction,
  accountId: string,
  nodeProfileId: string,
  reason: BalanceInvalidationReason,
  now: () => number,
): void {
  const store = transaction.objectStore(BALANCE_EPOCH_STORE)
  const request = store.get([accountId, nodeProfileId])
  request.onsuccess = () => {
    const current = request.result as BalanceEpoch | undefined
    store.put({
      accountId,
      nodeProfileId,
      epoch: (current?.epoch ?? 0) + 1,
      updatedAt: new Date(now()).toISOString(),
      reason,
    })
  }
}

function createActivityRepository(db: IDBDatabase): ActivityRepository {
  return {
    list() {
      return getAll<ActivityRecord>(db, ACTIVITY_STORE)
    },

    /** Scoped read through the accountId index instead of a full store scan. */
    async listByAccount(accountId: string) {
      const transaction = db.transaction(ACTIVITY_STORE, 'readonly')
      const request = transaction
        .objectStore(ACTIVITY_STORE)
        .index('accountId')
        .getAll(accountId)
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return result as ActivityRecord[]
    },

    async listByNetwork(nodeProfileId, networkId) {
      const transaction = db.transaction(ACTIVITY_STORE, 'readonly')
      const request = transaction
        .objectStore(ACTIVITY_STORE)
        .index(ACTIVITY_NETWORK_INDEX)
        .getAll([nodeProfileId, networkId])
      const records = (await requestResult(request)) as ActivityRecord[]
      await transactionComplete(transaction)
      return records
    },

    async listByFingerprint(planFingerprint) {
      const transaction = db.transaction(ACTIVITY_STORE, 'readonly')
      const request = transaction
        .objectStore(ACTIVITY_STORE)
        .index('planFingerprint')
        .getAll(planFingerprint)
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return result as ActivityRecord[]
    },

    async get(id) {
      const transaction = db.transaction(ACTIVITY_STORE, 'readonly')
      const request = transaction.objectStore(ACTIVITY_STORE).get(id)
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return result as ActivityRecord | undefined
    },

    async create(record) {
      const transaction = db.transaction(ACTIVITY_STORE, 'readwrite')
      transaction.objectStore(ACTIVITY_STORE).add(record)
      await transactionComplete(transaction)
    },

    async createWithBalanceInvalidation(record, context) {
      const transaction = db.transaction(
        [ACTIVITY_STORE, BALANCE_EPOCH_STORE],
        'readwrite',
      )
      transaction.objectStore(ACTIVITY_STORE).add(record)
      bumpEpochInTransaction(
        transaction,
        record.accountId,
        record.nodeProfileId,
        context.reason,
        context.now,
      )
      await transactionComplete(transaction)
    },

    async compareAndPut(expected, next) {
      const transaction = db.transaction(ACTIVITY_STORE, 'readwrite')
      const store = transaction.objectStore(ACTIVITY_STORE)
      const current = (await requestResult(store.get(expected.id))) as
        | ActivityRecord
        | undefined
      if (
        current === undefined ||
        current.status !== expected.status ||
        current.confirmations !== expected.confirmations ||
        current.updatedAt !== expected.updatedAt
      ) {
        transaction.abort()
        return false
      }
      store.put(next)
      await transactionComplete(transaction)
      return true
    },

    async compareAndPutWithBalanceInvalidation(expected, next, context) {
      const transaction = db.transaction(
        [ACTIVITY_STORE, BALANCE_EPOCH_STORE],
        'readwrite',
      )
      const store = transaction.objectStore(ACTIVITY_STORE)
      const current = (await requestResult(store.get(expected.id))) as
        | ActivityRecord
        | undefined
      if (
        current === undefined ||
        current.status !== expected.status ||
        current.confirmations !== expected.confirmations ||
        current.updatedAt !== expected.updatedAt
      ) {
        transaction.abort()
        return false
      }
      store.put(next)
      bumpEpochInTransaction(
        transaction,
        next.accountId,
        next.nodeProfileId,
        context.reason,
        context.now,
      )
      await transactionComplete(transaction)
      return true
    },

    async put(record) {
      const transaction = db.transaction(ACTIVITY_STORE, 'readwrite')
      transaction.objectStore(ACTIVITY_STORE).put(record)
      await transactionComplete(transaction)
    },

    async putWithBalanceInvalidation(record, context) {
      const transaction = db.transaction(
        [ACTIVITY_STORE, BALANCE_EPOCH_STORE],
        'readwrite',
      )
      transaction.objectStore(ACTIVITY_STORE).put(record)
      bumpEpochInTransaction(
        transaction,
        record.accountId,
        record.nodeProfileId,
        context.reason,
        context.now,
      )
      await transactionComplete(transaction)
    },

    async clear() {
      const transaction = db.transaction(ACTIVITY_STORE, 'readwrite')
      transaction.objectStore(ACTIVITY_STORE).clear()
      await transactionComplete(transaction)
    },
  }
}

function createCacheRepository(db: IDBDatabase): CacheRepository {
  return {
    list() {
      return getAll<CachedBalance>(db, CACHE_STORE)
    },

    async listByNetwork(nodeProfileId, networkId) {
      const transaction = db.transaction(CACHE_STORE, 'readonly')
      const request = transaction.objectStore(CACHE_STORE).index('nodeProfileId').getAll(nodeProfileId)
      const balances = (await requestResult(request)) as CachedBalance[]
      await transactionComplete(transaction)
      return balances.filter((balance) => balance.networkId === networkId)
    },

    async get(accountId, nodeProfileId, networkId) {
      const transaction = db.transaction(CACHE_STORE, 'readonly')
      const request = transaction.objectStore(CACHE_STORE).get([accountId, nodeProfileId])
      const balance = (await requestResult(request)) as CachedBalance | undefined
      await transactionComplete(transaction)
      if (networkId !== undefined && balance?.networkId !== networkId) {
        return undefined
      }
      return balance
    },

    async put(balance) {
      const transaction = db.transaction(CACHE_STORE, 'readwrite')
      transaction.objectStore(CACHE_STORE).put(balance)
      await transactionComplete(transaction)
    },

    async markStaleForNode(nodeProfileId) {
      const transaction = db.transaction(CACHE_STORE, 'readwrite')
      const index = transaction.objectStore(CACHE_STORE).index('nodeProfileId')
      const cursorRequest = index.openCursor(nodeProfileId)
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result
        if (cursor === null) {
          return
        }
        cursor.update({ ...(cursor.value as CachedBalance), stale: true })
        cursor.continue()
      }
      await transactionComplete(transaction)
    },

    async clear() {
      const transaction = db.transaction(CACHE_STORE, 'readwrite')
      transaction.objectStore(CACHE_STORE).clear()
      await transactionComplete(transaction)
    },
  }
}

function createSettingsRepository(db: IDBDatabase): SettingsRepository {
  return {
    async get(key) {
      const transaction = db.transaction(SETTINGS_STORE, 'readonly')
      const request = transaction.objectStore(SETTINGS_STORE).get(key)
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return (result as { key: string; value: unknown } | undefined)?.value
    },

    async put(key, value) {
      const transaction = db.transaction(SETTINGS_STORE, 'readwrite')
      transaction.objectStore(SETTINGS_STORE).put({ key, value })
      await transactionComplete(transaction)
    },

    update<T>(key: string, change: (current: unknown) => T): Promise<T> {
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(SETTINGS_STORE, 'readwrite')
        const store = transaction.objectStore(SETTINGS_STORE)
        const request = store.get(key)
        let next: T

        transaction.oncomplete = () => resolve(next)
        transaction.onabort = () => reject(transaction.error)
        request.onsuccess = () => {
          try {
            const current = request.result as { key: string; value: unknown } | undefined
            next = change(current?.value)
            store.put({ key, value: next })
          } catch (error) {
            abortQuietly(transaction)
            reject(error)
          }
        }
      })
    },

    async clear() {
      const transaction = db.transaction(SETTINGS_STORE, 'readwrite')
      transaction.objectStore(SETTINGS_STORE).clear()
      await transactionComplete(transaction)
    },
  }
}

function createBalanceReconciliationRepository(
  db: IDBDatabase,
): BalanceReconciliationRepository {
  return {
    async get(accountId, nodeProfileId) {
      const transaction = db.transaction(BALANCE_EPOCH_STORE, 'readonly')
      const request = transaction
        .objectStore(BALANCE_EPOCH_STORE)
        .get([accountId, nodeProfileId])
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return result as BalanceEpoch | undefined
    },

    async bump(accountId, nodeProfileId, reason, now) {
      const transaction = db.transaction(BALANCE_EPOCH_STORE, 'readwrite')
      const store = transaction.objectStore(BALANCE_EPOCH_STORE)
      const request = store.get([accountId, nodeProfileId])
      let next: BalanceEpoch | undefined
      request.onsuccess = () => {
        const current = request.result as BalanceEpoch | undefined
        next = {
          accountId,
          nodeProfileId,
          epoch: (current?.epoch ?? 0) + 1,
          updatedAt: new Date(now()).toISOString(),
          reason,
        }
        store.put(next)
      }
      await transactionComplete(transaction)
      if (next === undefined) {
        throw new StorageError(
          'The balance epoch was not written.',
          'STORAGE_UNAVAILABLE',
        )
      }
      return next
    },

    async bumpForNode(nodeProfileId, reason, now) {
      const transaction = db.transaction(
        [BALANCE_EPOCH_STORE, ACCOUNTS_STORE],
        'readwrite',
      )
      const epochStore = transaction.objectStore(BALANCE_EPOCH_STORE)
      const accounts = (await requestResult(
        transaction.objectStore(ACCOUNTS_STORE).getAll(),
      )) as AccountRecord[]
      const updatedAt = new Date(now()).toISOString()
      for (const account of accounts) {
        const request = epochStore.get([account.id, nodeProfileId])
        const current = (await requestResult(request)) as BalanceEpoch | undefined
        epochStore.put({
          accountId: account.id,
          nodeProfileId,
          epoch: (current?.epoch ?? 0) + 1,
          updatedAt,
          reason,
        })
      }
      await transactionComplete(transaction)
    },
  }
}

function normalizeRecipientInput(input: RecipientInput): {
  label: string
  address: Hex32
  data?: Hex32
} {
  const label = typeof input.label === 'string' ? input.label.trim() : ''
  if (label.length === 0 || Array.from(label).length > 80) {
    throw new RecipientError(
      'Names need between 1 and 80 characters.',
      'INVALID_LABEL',
    )
  }
  let parsed: ReturnType<typeof parsePaymentAddress>
  try {
    parsed = parsePaymentAddress(
      typeof input.address === 'string' ? input.address : '',
      'recipient',
    )
  } catch {
    throw new RecipientError(
      'Enter a 64-character address or a 128-character data-tagged address.',
      'INVALID_ADDRESS',
    )
  }
  return {
    label,
    address: parsed.address as Hex32,
    ...(parsed.data === ZERO_ADDRESS_DATA ? {} : { data: parsed.data }),
  }
}

function newRecipientId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `recipient-${globalThis.crypto.randomUUID()}`
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
    return `recipient-${Array.from(bytes, (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')}`
  }
  throw new RecipientError(
    'Secure recipient IDs are unavailable.',
    'STORAGE_FAILURE',
  )
}

function createRecipientsRepository(db: IDBDatabase): RecipientsRepository {
  return {
    async list() {
      const records = await getAll<RecipientRecord>(db, RECIPIENTS_STORE)
      return records.sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt),
      )
    },

    async get(id) {
      const transaction = db.transaction(RECIPIENTS_STORE, 'readonly')
      const request = transaction.objectStore(RECIPIENTS_STORE).get(id)
      const result = await requestResult(request)
      await transactionComplete(transaction)
      return result as RecipientRecord | undefined
    },

    async create(input) {
      const { label, address, data } = normalizeRecipientInput(input)
      const timestamp = new Date().toISOString()
      const record: RecipientRecord = {
        id: newRecipientId(),
        label,
        address,
        ...(data === undefined ? {} : { data }),
        revision: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      }
      const transaction = db.transaction(RECIPIENTS_STORE, 'readwrite')
      try {
        transaction.objectStore(RECIPIENTS_STORE).add(record)
        await transactionComplete(transaction)
        return record
      } catch (error) {
        abortQuietly(transaction)
        if ((error as { name?: string } | null)?.name === 'ConstraintError') {
          throw new RecipientError(
            'That address is already saved.',
            'DUPLICATE_ADDRESS',
          )
        }
        throw new RecipientError(
          'The recipient could not be saved.',
          'STORAGE_FAILURE',
        )
      }
    },

    async update(id, expectedRevision, input) {
      const { label, address, data } = normalizeRecipientInput(input)
      const transaction = db.transaction(RECIPIENTS_STORE, 'readwrite')
      const store = transaction.objectStore(RECIPIENTS_STORE)
      try {
        const current = (await requestResult(store.get(id))) as
          | RecipientRecord
          | undefined
        if (current === undefined) {
          abortQuietly(transaction)
          throw new RecipientError(
            'That recipient no longer exists.',
            'CONFLICT',
          )
        }
        if (current.revision !== expectedRevision) {
          abortQuietly(transaction)
          throw new RecipientError(
            'That recipient changed in another tab. Try again.',
            'CONFLICT',
          )
        }
        if (current.address !== address) {
          const sameAddress = (await requestResult(
            store.index('address').get(address),
          )) as RecipientRecord | undefined
          if (sameAddress !== undefined && sameAddress.id !== id) {
            abortQuietly(transaction)
            throw new RecipientError(
              'That address is already saved.',
              'DUPLICATE_ADDRESS',
            )
          }
        }
        const next: RecipientRecord = {
          ...current,
          label,
          address,
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        }
        if (data === undefined) {
          delete next.data
        } else {
          next.data = data
        }
        store.put(next)
        await transactionComplete(transaction)
        return next
      } catch (error) {
        abortQuietly(transaction)
        if (error instanceof RecipientError) {
          throw error
        }
        if ((error as { name?: string } | null)?.name === 'ConstraintError') {
          throw new RecipientError(
            'That address is already saved.',
            'DUPLICATE_ADDRESS',
          )
        }
        throw new RecipientError(
          'The recipient could not be updated.',
          'STORAGE_FAILURE',
        )
      }
    },

    async remove(id, expectedRevision) {
      const transaction = db.transaction(RECIPIENTS_STORE, 'readwrite')
      const store = transaction.objectStore(RECIPIENTS_STORE)
      try {
        const current = (await requestResult(store.get(id))) as
          | RecipientRecord
          | undefined
        if (current === undefined) {
          await transactionComplete(transaction)
          return false
        }
        if (current.revision !== expectedRevision) {
          abortQuietly(transaction)
          throw new RecipientError(
            'That recipient changed in another tab. Try again.',
            'CONFLICT',
          )
        }
        store.delete(id)
        await transactionComplete(transaction)
        return true
      } catch (error) {
        abortQuietly(transaction)
        if (error instanceof RecipientError) {
          throw error
        }
        throw new RecipientError(
          'The recipient could not be removed.',
          'STORAGE_FAILURE',
        )
      }
    },

    async clear() {
      const transaction = db.transaction(RECIPIENTS_STORE, 'readwrite')
      transaction.objectStore(RECIPIENTS_STORE).clear()
      await transactionComplete(transaction)
    },
  }
}

export function createRepositories(db: IDBDatabase): WalletRepositories {
  return {
    vault: createVaultRepository(db),
    accounts: createAccountRepository(db),
    activity: createActivityRepository(db),
    cache: createCacheRepository(db),
    reconciliation: createBalanceReconciliationRepository(db),
    recipients: createRecipientsRepository(db),
    settings: createSettingsRepository(db),
  }
}

/**
 * Removes the encrypted vault, public account metadata, financial metadata,
 * activity, cached node data, and the backup reminder in one transaction.
 * Unrelated preferences in the settings store are kept.
 */
export async function clearVaultData(db: IDBDatabase): Promise<void> {
  const transaction = db.transaction(
    [
      VAULT_STORE,
      ACCOUNTS_STORE,
      ACTIVITY_STORE,
      CACHE_STORE,
      BALANCE_EPOCH_STORE,
      RECIPIENTS_STORE,
      SETTINGS_STORE,
    ],
    'readwrite',
  )
  transaction.objectStore(VAULT_STORE).clear()
  transaction.objectStore(ACCOUNTS_STORE).clear()
  transaction.objectStore(ACTIVITY_STORE).clear()
  transaction.objectStore(CACHE_STORE).clear()
  transaction.objectStore(BALANCE_EPOCH_STORE).clear()
  transaction.objectStore(RECIPIENTS_STORE).clear()
  transaction.objectStore(SETTINGS_STORE).delete(BACKUP_REMINDER_KEY)
  transaction.objectStore(SETTINGS_STORE).delete(INCOMING_ACTIVITY_KEY)
  transaction.objectStore(SETTINGS_STORE).delete(REVISED_INCOMING_ACTIVITY_KEY)
  await transactionComplete(transaction)
}
