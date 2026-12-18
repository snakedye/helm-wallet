import { CodedError } from '../CodedError'
import {
  readAccountAddress,
  type AccountAddressRecord,
} from '../accountAddress'
import { exactKeys } from '../isRecord'
import { secureId } from '../secureId'
import type { Hex32, OutputEntry, OutputId } from '../helm/types'
import { ZERO_ADDRESS_DATA, parsePaymentAddress } from '../helm/address'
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
export type { AccountAddressRecord }
export interface AccountRecord {
  id: string
  name: string
  publicKeyHex: Hex32
  address: Hex32
  createdAt: string
  additionalAddresses?: AccountAddressRecord[]
}
export interface ActivityRecord {
  id: string
  planFingerprint: Hex32
  transactionHash: Hex32
  accountId: string
  nodeProfileId: string
  /** Absent on legacy records recorded before network identity tracking. */
  networkId?: Hex32
  recipient: Hex32
  recipientData?: Hex32
  amount: string
  fee: string
  status: ActivityStatus
  confirmations: string
  /** Persisted only for `rejected`. */
  failureCode?: string
  failureMessage?: string
  createdAt: string
  updatedAt: string
}
export interface CachedBalance {
  accountId: string
  nodeProfileId: string
  /** Absent on legacy balances fetched before network identity tracking. */
  networkId?: Hex32
  amount: string
  spendableAmount: string
  mempoolSpentAmount: string
  unsupportedAmount: string
  /** False for migrated pre-v4 rows; partial data is never presented as complete. */
  componentsKnown: boolean
  utxos: OutputEntry[]
  ownedV1Outpoints?: OutputId[]
  fetchedAt: string
  stale: boolean
  epoch: number
}
export type BalanceInvalidationReason =
  'submission' | 'outcome' | 'confirmation' | 'recovery' | 'profile'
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
export class RecipientError extends CodedError<RecipientErrorCode> {
  override name = 'RecipientError'
}
export type StorageErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'DB_OPEN_FAILED'
  | 'VAULT_EXISTS'
  | 'VAULT_CONFLICT'
  | 'INVALID_ACCOUNT_RECORD'
export class StorageError extends CodedError<StorageErrorCode> {
  override name = 'StorageError'
}
export interface OpenDatabaseOptions {
  name?: string
  version?: number
  migrations?: readonly Migration[]
  factory?: IDBFactory
}
const getIndexedDb = (factory?: IDBFactory): IDBFactory => {
  const resolved = factory ?? globalThis.indexedDB
  if (!resolved)
    throw new StorageError('IndexedDB is unavailable.', 'STORAGE_UNAVAILABLE')
  return resolved
}
export function openWalletDatabase(
  options: OpenDatabaseOptions = {},
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let factory: IDBFactory
    try {
      factory = getIndexedDb(options.factory)
    } catch (error) {
      reject(error)
      return
    }
    const request = factory.open(
      options.name ?? WALLET_DB_NAME,
      options.version ?? WALLET_DB_VERSION,
    )
    const migrations = options.migrations ?? MIGRATIONS
    let upgradeError: unknown
    let settled = false
    const fail = (error: unknown) => {
      settled = true
      reject(error)
    }
    request.onupgradeneeded = (event) => {
      try {
        applyMigrations(
          request.result,
          request.transaction!,
          event.oldVersion,
          migrations,
        )
      } catch (error) {
        upgradeError = error
        throw error
      }
    }
    request.onblocked = () =>
      fail(
        new StorageError(
          'The wallet database is open in another tab.',
          'DB_OPEN_FAILED',
        ),
      )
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
      if (!settled)
        fail(
          upgradeError instanceof Error
            ? upgradeError
            : new StorageError(
                'Could not open the wallet database.',
                'DB_OPEN_FAILED',
              ),
        )
    }
  })
}
export function deleteWalletDatabase(
  name = WALLET_DB_NAME,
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
    request.onerror = () =>
      reject(
        new StorageError(
          'Could not delete the wallet database.',
          'DB_OPEN_FAILED',
        ),
      )
  })
}
const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
const transactionComplete = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
function abortQuietly(transaction: IDBTransaction): void {
  try {
    transaction.abort()
  } catch {
    /* already completed or aborted */
  }
}
const HEX_32 = /^[0-9a-f]{64}$/
const ACCOUNT_KEYS = ['id', 'name', 'publicKeyHex', 'address', 'createdAt']
const invalidAccount = () =>
  new StorageError('Invalid public account record.', 'INVALID_ACCOUNT_RECORD')
const isString = (value: unknown): value is string => typeof value === 'string'
function assertPublicAddress(
  value: unknown,
  primary: AccountRecord,
): AccountAddressRecord {
  const address = readAccountAddress(value, 'stored')
  if (
    !address ||
    address.data === ZERO_ADDRESS_DATA ||
    address.id === primary.id ||
    address.address === primary.address
  ) {
    throw new StorageError(
      'Invalid public account address record.',
      'INVALID_ACCOUNT_RECORD',
    )
  }
  return address
}
function assertPublicAccount(account: AccountRecord): AccountRecord {
  if (
    typeof account !== 'object' ||
    account === null ||
    !exactKeys(
      account,
      Object.hasOwn(account, 'additionalAddresses')
        ? [...ACCOUNT_KEYS, 'additionalAddresses']
        : ACCOUNT_KEYS,
    ) ||
    !isString(account.id) ||
    !isString(account.name) ||
    !isString(account.publicKeyHex) ||
    !isString(account.address) ||
    !isString(account.createdAt) ||
    !HEX_32.test(account.publicKeyHex) ||
    !HEX_32.test(account.address)
  )
    throw invalidAccount()
  const normalized: AccountRecord = {
    id: account.id,
    name: account.name,
    publicKeyHex: account.publicKeyHex,
    address: account.address,
    createdAt: account.createdAt,
  }
  if (account.additionalAddresses !== undefined) {
    if (
      !Array.isArray(account.additionalAddresses) ||
      account.additionalAddresses.length === 0
    ) {
      throw invalidAccount()
    }
    const addresses = account.additionalAddresses.map((value) =>
      assertPublicAddress(value, account),
    )
    const seenIds = new Set([account.id])
    const seenAddresses = new Set([account.address])
    for (const address of addresses) {
      if (seenIds.has(address.id) || seenAddresses.has(address.address))
        throw invalidAccount()
      seenIds.add(address.id)
      seenAddresses.add(address.address)
    }
    normalized.additionalAddresses = addresses
  }
  return normalized
}
/** Every address owned by an account, standard address first. */
export const accountAddresses = (
  account: Pick<AccountRecord, 'id' | 'address' | 'additionalAddresses'> & {
    createdAt?: string
  },
): AccountAddressRecord[] => [
  {
    id: account.id,
    data: ZERO_ADDRESS_DATA,
    address: account.address,
    createdAt: account.createdAt ?? '',
  },
  ...(account.additionalAddresses ?? []),
]
/** Single-store operations only; conditional and multi-store writes own their transaction. */
function records<T>(db: IDBDatabase, name: string) {
  const read = async <R>(query: (store: IDBObjectStore) => IDBRequest<R>) => {
    const transaction = db.transaction(name, 'readonly')
    const result = await requestResult(query(transaction.objectStore(name)))
    await transactionComplete(transaction)
    return result
  }
  const write = async (change: (store: IDBObjectStore) => void) => {
    const transaction = db.transaction(name, 'readwrite')
    change(transaction.objectStore(name))
    await transactionComplete(transaction)
  }
  return {
    get: (key: IDBValidKey) => read<T | undefined>((store) => store.get(key)),
    list: () => read<T[]>((store) => store.getAll()),
    byIndex: (index: string, key: IDBValidKey) =>
      read<T[]>((store) => store.index(index).getAll(key)),
    put: (value: T) => write((store) => store.put(value)),
    clear: () => write((store) => store.clear()),
  }
}
export interface VaultRepository {
  get(): Promise<VaultEnvelope | undefined>
  clear(): Promise<void>
  create(envelope: VaultEnvelope, accounts: AccountRecord[]): Promise<void>
  replace(
    expected: VaultEnvelope,
    envelope: VaultEnvelope,
    accounts: AccountRecord[],
  ): Promise<boolean>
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
  listByAccount(accountId: string): Promise<ActivityRecord[]>
  listByNetwork(
    nodeProfileId: string,
    networkId: Hex32,
  ): Promise<ActivityRecord[]>
  listByFingerprint(planFingerprint: Hex32): Promise<ActivityRecord[]>
  get(id: string): Promise<ActivityRecord | undefined>
  create(record: ActivityRecord): Promise<void>
  put(record: ActivityRecord): Promise<void>
  createWithBalanceInvalidation(
    record: ActivityRecord,
    context: ActivityInvalidationContext,
  ): Promise<void>
  compareAndPut(
    expected: ActivityRecord,
    next: ActivityRecord,
  ): Promise<boolean>
  compareAndPutWithBalanceInvalidation(
    expected: ActivityRecord,
    next: ActivityRecord,
    context: ActivityInvalidationContext,
  ): Promise<boolean>
  compareAndDeleteWithBalanceInvalidation(
    expected: ActivityRecord,
    context: ActivityInvalidationContext,
  ): Promise<boolean>
  putWithBalanceInvalidation(
    record: ActivityRecord,
    context: ActivityInvalidationContext,
  ): Promise<void>
  clear(): Promise<void>
}
export interface CacheRepository {
  list(): Promise<CachedBalance[]>
  listByNetwork(
    nodeProfileId: string,
    networkId: Hex32,
  ): Promise<CachedBalance[]>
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
  clear(): Promise<void>
  /** Atomic read-replace using a synchronous callback. */
  update<T>(key: string, change: (current: unknown) => T): Promise<T>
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
  const vaults = records<VaultEnvelope>(db, VAULT_STORE)
  async function save(
    envelope: VaultEnvelope,
    accounts: AccountRecord[],
    expected?: VaultEnvelope,
  ) {
    const expectedIdentity =
      expected === undefined ? undefined : envelopeIdentity(expected)
    // Validates and canonicalizes the envelope with a single decode pass.
    const normalized = decodeEnvelope(envelope)
    const publicAccounts = accounts.map(assertPublicAccount)
    const transaction = db.transaction(
      [VAULT_STORE, ACCOUNTS_STORE],
      'readwrite',
    )
    const vault = transaction.objectStore(VAULT_STORE)
    const accountStore = transaction.objectStore(ACCOUNTS_STORE)
    try {
      const existing = await requestResult(vault.get(CURRENT_VAULT_KEY))
      if (expectedIdentity === undefined) {
        if (existing !== undefined)
          throw new StorageError('A vault already exists.', 'VAULT_EXISTS')
      } else {
        if (
          existing === undefined ||
          envelopeIdentity(existing) !== expectedIdentity
        ) {
          abortQuietly(transaction)
          return false
        }
        accountStore.clear()
      }
      vault.put(normalized, CURRENT_VAULT_KEY)
      for (const account of publicAccounts) accountStore.put(account)
      await transactionComplete(transaction)
      return true
    } catch (error) {
      abortQuietly(transaction)
      throw error
    }
  }
  return {
    get: () => vaults.get(CURRENT_VAULT_KEY),
    async create(envelope, accounts) {
      await save(envelope, accounts)
    },
    replace: (expected, envelope, accounts) =>
      save(envelope, accounts, expected),
    async clear() {
      const transaction = db.transaction(
        [VAULT_STORE, ACCOUNTS_STORE],
        'readwrite',
      )
      transaction.objectStore(VAULT_STORE).clear()
      transaction.objectStore(ACCOUNTS_STORE).clear()
      await transactionComplete(transaction)
    },
  }
}
function createAccountRepository(db: IDBDatabase): AccountRepository {
  const store = records<AccountRecord>(db, ACCOUNTS_STORE)
  return {
    async list() {
      const list = await store.list()
      return list.sort((left, right) =>
        left.createdAt === right.createdAt
          ? left.id < right.id
            ? -1
            : left.id > right.id
              ? 1
              : 0
          : left.createdAt < right.createdAt
            ? -1
            : 1,
      )
    },
    get: store.get,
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
  const activity = records<ActivityRecord>(db, ACTIVITY_STORE)
  const begin = (context?: ActivityInvalidationContext) =>
    db.transaction(
      context ? [ACTIVITY_STORE, BALANCE_EPOCH_STORE] : [ACTIVITY_STORE],
      'readwrite',
    )
  function write(
    transaction: IDBTransaction,
    method: 'add' | 'put' | 'delete',
    record: ActivityRecord,
    context?: ActivityInvalidationContext,
  ) {
    const store = transaction.objectStore(ACTIVITY_STORE)
    if (method === 'delete') store.delete(record.id)
    else store[method](record)
    if (context) {
      bumpEpochInTransaction(
        transaction,
        record.accountId,
        record.nodeProfileId,
        context.reason,
        context.now,
      )
    }
    return transactionComplete(transaction)
  }
  async function compareAndWrite(
    expected: ActivityRecord,
    next: ActivityRecord | null,
    context?: ActivityInvalidationContext,
  ) {
    const transaction = begin(context)
    const current = (await requestResult(
      transaction.objectStore(ACTIVITY_STORE).get(expected.id),
    )) as ActivityRecord | undefined
    if (
      current === undefined ||
      current.status !== expected.status ||
      current.confirmations !== expected.confirmations ||
      current.updatedAt !== expected.updatedAt
    ) {
      transaction.abort()
      return false
    }
    if (next === null) await write(transaction, 'delete', expected, context)
    else await write(transaction, 'put', next, context)
    return true
  }
  return {
    list: activity.list,
    get: activity.get,
    clear: activity.clear,
    listByAccount: (id) => activity.byIndex('accountId', id),
    listByNetwork: (profile, network) =>
      activity.byIndex(ACTIVITY_NETWORK_INDEX, [profile, network]),
    listByFingerprint: (fingerprint) =>
      activity.byIndex('planFingerprint', fingerprint),
    create: async (record) => write(begin(), 'add', record),
    createWithBalanceInvalidation: async (record, context) =>
      write(begin(context), 'add', record, context),
    compareAndPut: (expected, next) => compareAndWrite(expected, next),
    compareAndPutWithBalanceInvalidation: compareAndWrite,
    compareAndDeleteWithBalanceInvalidation: (expected, context) =>
      compareAndWrite(expected, null, context),
    put: activity.put,
    putWithBalanceInvalidation: async (record, context) =>
      write(begin(context), 'put', record, context),
  }
}
function createCacheRepository(db: IDBDatabase): CacheRepository {
  const cache = records<CachedBalance>(db, CACHE_STORE)
  return {
    list: cache.list,
    put: cache.put,
    clear: cache.clear,
    async listByNetwork(nodeProfileId, networkId) {
      const balances = await cache.byIndex('nodeProfileId', nodeProfileId)
      return balances.filter((balance) => balance.networkId === networkId)
    },
    async get(accountId, nodeProfileId, networkId) {
      const balance = await cache.get([accountId, nodeProfileId])
      return networkId === undefined || balance?.networkId === networkId
        ? balance
        : undefined
    },
    async markStaleForNode(nodeProfileId) {
      const transaction = db.transaction(CACHE_STORE, 'readwrite')
      const request = transaction
        .objectStore(CACHE_STORE)
        .index('nodeProfileId')
        .openCursor(nodeProfileId)
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor === null) return
        cursor.update({ ...(cursor.value as CachedBalance), stale: true })
        cursor.continue()
      }
      await transactionComplete(transaction)
    },
  }
}
function createSettingsRepository(db: IDBDatabase): SettingsRepository {
  const settings = records<{ key: string; value: unknown }>(db, SETTINGS_STORE)
  return {
    clear: settings.clear,
    get: async (key) => (await settings.get(key))?.value,
    put: (key, value) => settings.put({ key, value }),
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
            const current = request.result as
              { key: string; value: unknown } | undefined
            next = change(current?.value)
            store.put({ key, value: next })
          } catch (error) {
            abortQuietly(transaction)
            reject(error)
          }
        }
      })
    },
  }
}
function createBalanceReconciliationRepository(
  db: IDBDatabase,
): BalanceReconciliationRepository {
  const epochs = records<BalanceEpoch>(db, BALANCE_EPOCH_STORE)
  return {
    get: (accountId, nodeProfileId) => epochs.get([accountId, nodeProfileId]),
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
        const current = (await requestResult(
          epochStore.get([account.id, nodeProfileId]),
        )) as BalanceEpoch | undefined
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
  if (label.length === 0 || Array.from(label).length > 80)
    throw new RecipientError(
      'Names need between 1 and 80 characters.',
      'INVALID_LABEL',
    )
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
const duplicateAddress = () =>
  new RecipientError('That address is already saved.', 'DUPLICATE_ADDRESS')
const conflict = (message: string) => new RecipientError(message, 'CONFLICT')
const isConstraintError = (error: unknown) =>
  (error as { name?: string } | null)?.name === 'ConstraintError'
const newRecipientId = (): string =>
  secureId(
    'recipient',
    () =>
      new RecipientError(
        'Secure recipient IDs are unavailable.',
        'STORAGE_FAILURE',
      ),
  )
async function mutateRecipient<T>(
  db: IDBDatabase,
  failureMessage: string,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const transaction = db.transaction(RECIPIENTS_STORE, 'readwrite')
  try {
    const result = await run(transaction.objectStore(RECIPIENTS_STORE))
    await transactionComplete(transaction)
    return result
  } catch (error) {
    abortQuietly(transaction)
    if (error instanceof RecipientError) throw error
    if (isConstraintError(error)) throw duplicateAddress()
    throw new RecipientError(failureMessage, 'STORAGE_FAILURE')
  }
}
function createRecipientsRepository(db: IDBDatabase): RecipientsRepository {
  const store = records<RecipientRecord>(db, RECIPIENTS_STORE)
  return {
    get: store.get,
    clear: store.clear,
    async list() {
      const list = await store.list()
      return list.sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt),
      )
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
      return mutateRecipient(
        db,
        'The recipient could not be saved.',
        async (store) => {
          store.add(record)
          return record
        },
      )
    },
    update(id, expectedRevision, input) {
      const { label, address, data } = normalizeRecipientInput(input)
      return mutateRecipient(
        db,
        'The recipient could not be updated.',
        async (store) => {
          const current = (await requestResult(store.get(id))) as
            RecipientRecord | undefined
          if (current === undefined)
            throw conflict('That recipient no longer exists.')
          if (current.revision !== expectedRevision) {
            throw conflict('That recipient changed in another tab. Try again.')
          }
          if (current.address !== address) {
            const sameAddress = (await requestResult(
              store.index('address').get(address),
            )) as RecipientRecord | undefined
            if (sameAddress !== undefined && sameAddress.id !== id)
              throw duplicateAddress()
          }
          const next: RecipientRecord = {
            ...current,
            label,
            address,
            revision: current.revision + 1,
            updatedAt: new Date().toISOString(),
          }
          if (data === undefined) delete next.data
          else next.data = data
          store.put(next)
          return next
        },
      )
    },
    remove(id, expectedRevision) {
      return mutateRecipient(
        db,
        'The recipient could not be removed.',
        async (store) => {
          const current = (await requestResult(store.get(id))) as
            RecipientRecord | undefined
          if (current === undefined) return false
          if (current.revision !== expectedRevision) {
            throw conflict('That recipient changed in another tab. Try again.')
          }
          store.delete(id)
          return true
        },
      )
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
  const stores = [
    VAULT_STORE,
    ACCOUNTS_STORE,
    ACTIVITY_STORE,
    CACHE_STORE,
    BALANCE_EPOCH_STORE,
    RECIPIENTS_STORE,
    SETTINGS_STORE,
  ]
  const transaction = db.transaction(stores, 'readwrite')
  for (const name of stores.slice(0, -1)) transaction.objectStore(name).clear()
  const settings = transaction.objectStore(SETTINGS_STORE)
  for (const key of [
    BACKUP_REMINDER_KEY,
    INCOMING_ACTIVITY_KEY,
    REVISED_INCOMING_ACTIVITY_KEY,
  ])
    settings.delete(key)
  await transactionComplete(transaction)
}
