export const VAULT_STORE = 'vault'
export const ACCOUNTS_STORE = 'accounts'
export const ACTIVITY_STORE = 'activity'
export const CACHE_STORE = 'cache'
export const SETTINGS_STORE = 'settings'
export const BALANCE_EPOCH_STORE = 'balanceEpochs'
export const RECIPIENTS_STORE = 'recipients'
export const ACTIVITY_NETWORK_INDEX = 'nodeProfileNetwork'

export const WALLET_STORE_NAMES = [
  VAULT_STORE,
  ACCOUNTS_STORE,
  ACTIVITY_STORE,
  CACHE_STORE,
  SETTINGS_STORE,
  BALANCE_EPOCH_STORE,
  RECIPIENTS_STORE,
] as const

export interface Migration {
  version: number
  migrate(db: IDBDatabase, transaction: IDBTransaction): void
}

function createVersionOne(db: IDBDatabase): void {
  db.createObjectStore(VAULT_STORE)

  const accounts = db.createObjectStore(ACCOUNTS_STORE, { keyPath: 'id' })
  accounts.createIndex('address', 'address', { unique: true })
  accounts.createIndex('createdAt', 'createdAt')

  const activity = db.createObjectStore(ACTIVITY_STORE, { keyPath: 'id' })
  activity.createIndex('accountId', 'accountId')
  activity.createIndex('planFingerprint', 'planFingerprint')
  activity.createIndex('status', 'status')

  const cache = db.createObjectStore(CACHE_STORE, {
    keyPath: ['accountId', 'nodeProfileId'],
  })
  cache.createIndex('accountId', 'accountId')

  db.createObjectStore(SETTINGS_STORE, { keyPath: 'key' })
}

function addCacheNodeProfileIndex(
  _db: IDBDatabase,
  transaction: IDBTransaction,
): void {
  transaction
    .objectStore(CACHE_STORE)
    .createIndex('nodeProfileId', 'nodeProfileId')
}

function addBalanceEpochsAndRecipients(
  db: IDBDatabase,
  transaction: IDBTransaction,
): void {
  db.createObjectStore(BALANCE_EPOCH_STORE, {
    keyPath: ['accountId', 'nodeProfileId'],
  })

  const recipients = db.createObjectStore(RECIPIENTS_STORE, { keyPath: 'id' })
  recipients.createIndex('address', 'address', { unique: true })
  recipients.createIndex('createdAt', 'createdAt')

  const cache = transaction.objectStore(CACHE_STORE)
  const cursorRequest = cache.openCursor()
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (cursor === null) {
      return
    }
    cursor.update({
      ...(cursor.value as Record<string, unknown>),
      stale: true,
      epoch: 0,
    })
    cursor.continue()
  }
}

function addWalletApiReadComponents(
  _db: IDBDatabase,
  transaction: IDBTransaction,
): void {
  const cache = transaction.objectStore(CACHE_STORE)
  const cursorRequest = cache.openCursor()
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (cursor === null) {
      return
    }
    const current = cursor.value as Record<string, unknown>
    cursor.update({
      ...current,
      // Keep the last known total Balance, but no component may be presented
      // as authoritative until a refresh rebuilds them from address UTXOs.
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: false,
      utxos: [],
      stale: true,
      epoch: typeof current.epoch === 'number' ? current.epoch : 0,
    })
    cursor.continue()
  }
}

function indexActivityByNetwork(_db: IDBDatabase, transaction: IDBTransaction): void {
  // Rows with no network identity remain available as unscoped local history.
  transaction
    .objectStore(ACTIVITY_STORE)
    .createIndex(ACTIVITY_NETWORK_INDEX, ['nodeProfileId', 'networkId'])
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    migrate: createVersionOne,
  },
  {
    version: 2,
    migrate: addCacheNodeProfileIndex,
  },
  {
    version: 3,
    migrate: addBalanceEpochsAndRecipients,
  },
  {
    version: 4,
    migrate: addWalletApiReadComponents,
  },
  {
    version: 5,
    migrate: indexActivityByNetwork,
  },
]

/**
 * Applies each migration newer than the connection's previous version in order.
 * IndexedDB rolls the upgrade back automatically when a migration throws.
 */
export function applyMigrations(
  db: IDBDatabase,
  transaction: IDBTransaction,
  oldVersion: number,
  migrations: readonly Migration[] = MIGRATIONS,
): void {
  const ordered = [...migrations].sort((left, right) => left.version - right.version)
  const seen = new Set<number>()

  for (const migration of ordered) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      throw new Error('Migration versions must be positive integers.')
    }
    if (seen.has(migration.version)) {
      throw new Error('Migration versions must be unique.')
    }
    seen.add(migration.version)
    if (migration.version > oldVersion && migration.version <= db.version) {
      migration.migrate(db, transaction)
    }
  }
}
