import 'fake-indexeddb/auto'

import { webcrypto } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { importAccountSecret } from '../../src/lib/helm/address'
import { importAccountRecord, newAccountAddressRecord } from '../../src/lib/vault/accounts'
import { createVault, decryptVault } from '../../src/lib/vault/crypto'
import type { VaultEnvelope, VaultPlaintext } from '../../src/lib/vault/types'
import {
  ACCOUNTS_STORE,
  ACTIVITY_STORE,
  BACKUP_REMINDER_KEY,
  BALANCE_EPOCH_STORE,
  INCOMING_ACTIVITY_KEY,
  REVISED_INCOMING_ACTIVITY_KEY,
  CACHE_STORE,
  RECIPIENTS_STORE,
  SETTINGS_STORE,
  VAULT_STORE,
  WALLET_DB_VERSION,
  clearVaultData,
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
} from '../../src/lib/storage/db'
import { MIGRATIONS, applyMigrations } from '../../src/lib/storage/migrations'

const PASSWORD = '123456789012'
const SECRET = '01'.repeat(32)
const DATABASE_PREFIX = 'helm-storage-test'

let databaseCounter = 0
const openDatabases: IDBDatabase[] = []
const databaseNames: string[] = []

function nextDatabaseName(): string {
  databaseCounter += 1
  const name = `${DATABASE_PREFIX}-${databaseCounter}`
  databaseNames.push(name)
  return name
}

async function open(name: string, version = WALLET_DB_VERSION, migrations = MIGRATIONS) {
  const db = await openWalletDatabase({ name, version, migrations })
  openDatabases.push(db)
  return db
}

async function makeEnvelope(): Promise<{
  envelope: VaultEnvelope
  account: {
    id: string
    name: string
    publicKeyHex: string
    address: string
    createdAt: string
  }
}> {
  const material = await importAccountSecret(SECRET)
  const account = {
    id: 'account-1',
    name: 'Primary',
    publicKeyHex: material.publicKeyHex,
    address: material.address,
    createdAt: '2026-12-01T00:00:00.000Z',
  }
  const envelope = await createVault(
    {
      version: 1,
      accounts: [{ ...account, secretKeyHex: SECRET }],
    },
    PASSWORD,
  )
  return { envelope, account }
}

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    vi.stubGlobal('crypto', webcrypto)
  }
})

afterEach(async () => {
  for (const db of openDatabases.splice(0)) {
    db.close()
  }
  for (const name of databaseNames.splice(0)) {
    await deleteWalletDatabase(name)
  }
  vi.unstubAllGlobals()
})

describe('storage migrations', () => {
  it('creates the version-5 stores and indexes', async () => {
    const name = nextDatabaseName()
    const db = await open(name)

    expect(db.version).toBe(WALLET_DB_VERSION)
    expect(WALLET_DB_VERSION).toBe(5)
    expect(Array.from(db.objectStoreNames).sort()).toEqual(
      [
        VAULT_STORE,
        ACCOUNTS_STORE,
        ACTIVITY_STORE,
        CACHE_STORE,
        SETTINGS_STORE,
        BALANCE_EPOCH_STORE,
        RECIPIENTS_STORE,
      ].sort(),
    )

    const transaction = db.transaction(
      [ACCOUNTS_STORE, ACTIVITY_STORE, CACHE_STORE, BALANCE_EPOCH_STORE, RECIPIENTS_STORE],
      'readonly',
    )
    expect(Array.from(transaction.objectStore(ACCOUNTS_STORE).indexNames).sort()).toEqual(
      ['address', 'createdAt'],
    )
    expect(Array.from(transaction.objectStore(ACTIVITY_STORE).indexNames).sort()).toEqual(
      ['accountId', 'nodeProfileNetwork', 'planFingerprint', 'status'],
    )
    expect(
      transaction.objectStore(ACTIVITY_STORE).index('nodeProfileNetwork').keyPath,
    ).toEqual(['nodeProfileId', 'networkId'])
    expect(
      Array.from(transaction.objectStore(CACHE_STORE).indexNames).sort(),
    ).toEqual(['accountId', 'nodeProfileId'])
    expect(
      transaction.objectStore(BALANCE_EPOCH_STORE).keyPath,
    ).toEqual(['accountId', 'nodeProfileId'])
    const recipients = transaction.objectStore(RECIPIENTS_STORE)
    expect(recipients.keyPath).toBe('id')
    expect(Array.from(recipients.indexNames).sort()).toEqual(['address', 'createdAt'])
  })

  it('upgrades a version-1 database and marks old cache rows stale', async () => {
    const name = nextDatabaseName()
    const versionOne = await open(name, 1, MIGRATIONS)
    const write = versionOne.transaction(CACHE_STORE, 'readwrite')
    write.objectStore(CACHE_STORE).put({
      accountId: 'account-1',
      nodeProfileId: 'node-1',
      amount: '100',
      utxos: [],
      fetchedAt: '2026-12-01T00:00:00.000Z',
      stale: false,
    })
    await new Promise<void>((resolve, reject) => {
      write.oncomplete = () => resolve()
      write.onerror = () => reject(write.error)
    })
    versionOne.close()
    openDatabases.splice(openDatabases.indexOf(versionOne), 1)

    const upgraded = await open(name)
    expect(upgraded.version).toBe(WALLET_DB_VERSION)
    const transaction = upgraded.transaction(CACHE_STORE, 'readonly')
    expect(
      Array.from(transaction.objectStore(CACHE_STORE).indexNames).sort(),
    ).toEqual(['accountId', 'nodeProfileId'])
    const cached = (await new Promise<unknown>((resolve, reject) => {
      const request = transaction.objectStore(CACHE_STORE).get(['account-1', 'node-1'])
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })) as {
      stale: boolean
      epoch: number
      spendableAmount: string
      mempoolSpentAmount: string
      unsupportedAmount: string
      componentsKnown: boolean
      utxos: unknown[]
    }
    expect(cached).toMatchObject({
      stale: true,
      epoch: 0,
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: false,
      utxos: [],
    })
  })

  it('preserves a populated v4 vault and keeps its legacy financial records out of network reads', async () => {
    const name = nextDatabaseName()
    const db = await open(name, 4)
    const legacy = createRepositories(db)
    const { secretKeyHex, addressSeedHex, ...publicAccount } = await importAccountRecord(
      'Primary',
      SECRET,
      { id: 'account-1', createdAt: '2026-12-01T00:00:00.000Z' },
    )
    if (addressSeedHex === undefined) {
      throw new Error('The imported fixture account is missing its address seed')
    }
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
    const record = {
      id: 'legacy',
      accountId: account.id,
      nodeProfileId,
      planFingerprint: 'cc'.repeat(32),
      transactionHash: 'dd'.repeat(32),
      recipient: derivedAddress.address,
      amount: '100',
      fee: '0',
      status: 'submitting' as const,
      confirmations: '0',
      createdAt: account.createdAt,
      updatedAt: account.createdAt,
    }
    const cache = {
      accountId: account.id,
      nodeProfileId,
      amount: '100',
      spendableAmount: '100',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: account.createdAt,
      stale: false,
      epoch: 0,
    }
    await legacy.vault.create(envelope, [account])
    const contact = await legacy.recipients.create({ label: 'Alice', address: account.address })
    await legacy.activity.create(record)
    await legacy.cache.put(cache)
    db.close()

    const upgraded = createRepositories(await open(name))
    const storedEnvelope = await upgraded.vault.get()
    expect(storedEnvelope).toEqual(envelope)
    if (storedEnvelope === undefined) {
      throw new Error('The upgraded vault is missing')
    }
    await expect(decryptVault(storedEnvelope, PASSWORD)).resolves.toEqual(plaintext)
    await expect(upgraded.accounts.get(account.id)).resolves.toEqual(account)
    await expect(upgraded.recipients.get(contact.id)).resolves.toEqual(contact)
    await expect(upgraded.activity.listByAccount(account.id)).resolves.toEqual([record])
    await expect(upgraded.cache.get(account.id, nodeProfileId)).resolves.toEqual(cache)
    await expect(upgraded.activity.listByNetwork(nodeProfileId, networkId)).resolves.toEqual([])
    await expect(upgraded.cache.get(account.id, nodeProfileId, networkId)).resolves.toBeUndefined()

    const scopedRecord = { ...record, id: 'revised', networkId }
    const scopedCache = {
      ...cache,
      networkId,
      ownedV1Outpoints: [{ tx_hash: record.transactionHash, index: 0 }],
    }
    await upgraded.activity.create(scopedRecord)
    await upgraded.activity.create({ ...record, id: 'other-network', networkId: otherNetworkId })
    await upgraded.activity.create({ ...scopedRecord, id: 'other-profile', nodeProfileId: 'profile-2' })
    await upgraded.cache.put(scopedCache)

    await expect(upgraded.activity.listByNetwork(nodeProfileId, networkId)).resolves.toEqual([
      scopedRecord,
    ])
    await expect(upgraded.cache.get(account.id, nodeProfileId, networkId)).resolves.toEqual(
      scopedCache,
    )
    await expect(upgraded.cache.get(account.id, nodeProfileId, otherNetworkId)).resolves.toBeUndefined()
    await expect(upgraded.cache.listByNetwork(nodeProfileId, networkId)).resolves.toEqual([
      scopedCache,
    ])
    await expect(upgraded.cache.listByNetwork(nodeProfileId, otherNetworkId)).resolves.toEqual([])
  })

  it('commits settings read-modify-writes atomically across open connections', async () => {
    const name = nextDatabaseName()
    const first = createRepositories(await open(name)).settings
    const second = createRepositories(await open(name)).settings
    const key = 'helm.nodeProfiles.v1'

    await first.put(key, ['existing'])
    const [firstResult, secondResult] = await Promise.all([
      first.update(key, (current) => [...(current as string[]), 'first']),
      second.update(key, (current) => [...(current as string[]), 'second']),
    ])
    expect(firstResult).toEqual(['existing', 'first'])
    expect(secondResult).toEqual(['existing', 'first', 'second'])

    const conflict = new Error('Profile changed')
    await expect(
      second.update(key, () => {
        throw conflict
      }),
    ).rejects.toBe(conflict)
    await expect(first.get(key)).resolves.toEqual(['existing', 'first', 'second'])
  })

  it('commits a vault and public account metadata through the repositories', async () => {
    const name = nextDatabaseName()
    const db = await open(name)
    const { envelope, account } = await makeEnvelope()
    const repos = createRepositories(db)

    await repos.vault.create(envelope, [account])

    await expect(repos.vault.get()).resolves.toEqual(envelope)
    await expect(repos.accounts.list()).resolves.toEqual([account])
  })

  it('rolls back a failed upgrade and preserves the last valid vault', async () => {
    const name = nextDatabaseName()
    const db = await open(name, 1, MIGRATIONS)
    const { envelope, account } = await makeEnvelope()
    await createRepositories(db).vault.create(envelope, [account])
    db.close()
    openDatabases.splice(openDatabases.indexOf(db), 1)

    const failingMigrations = [
      ...MIGRATIONS,
      {
        version: WALLET_DB_VERSION + 1,
        migrate(database: IDBDatabase) {
          database.createObjectStore('partial-migration')
          throw new Error('migration failed')
        },
      },
    ]

    await expect(open(name, WALLET_DB_VERSION + 1, failingMigrations)).rejects.toThrow(
      'migration failed',
    )

    const reopened = await open(name)
    expect(reopened.version).toBe(WALLET_DB_VERSION)
    expect(Array.from(reopened.objectStoreNames)).not.toContain('partial-migration')
    const repos = createRepositories(reopened)
    await expect(repos.vault.get()).resolves.toEqual(envelope)
    await expect(repos.accounts.list()).resolves.toEqual([account])
  })

  it('rejects an atomic replacement when the expected vault revision changed', async () => {
    const name = nextDatabaseName()
    const db = await open(name)
    const { envelope, account } = await makeEnvelope()
    const repos = createRepositories(db)
    await repos.vault.create(envelope, [account])

    const competingEnvelope = await createVault(
      { version: 1, accounts: [{ ...account, name: 'Competing', secretKeyHex: SECRET }] },
      PASSWORD,
    )

    await expect(
      repos.vault.replace(competingEnvelope, competingEnvelope, [account]),
    ).resolves.toBe(false)
    await expect(repos.vault.get()).resolves.toEqual(envelope)
    await expect(repos.accounts.list()).resolves.toEqual([account])
  })

  it('does not persist account records containing secret key fields', async () => {
    const name = nextDatabaseName()
    const db = await open(name)
    const { envelope, account } = await makeEnvelope()
    const repos = createRepositories(db)

    await expect(
      repos.vault.create(envelope, [{ ...account, secretKeyHex: SECRET } as never]),
    ).rejects.toMatchObject({ code: 'INVALID_ACCOUNT_RECORD' })
    await expect(repos.vault.get()).resolves.toBeUndefined()
  })

  it('supports atomic activity creation and fingerprint lookup', async () => {
    const db = await open(nextDatabaseName())
    const repos = createRepositories(db)
    const record = {
      id: 'activity-1',
      planFingerprint: 'aa'.repeat(32),
      transactionHash: 'bb'.repeat(32),
      accountId: 'account-1',
      nodeProfileId: 'profile-1',
      recipient: 'cc'.repeat(32),
      amount: '100',
      fee: '0' as const,
      status: 'submitting' as const,
      confirmations: '0',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }

    await repos.activity.create(record)
    await expect(
      repos.activity.create({ ...record, planFingerprint: 'dd'.repeat(32) }),
    ).rejects.toBeDefined()
    await expect(repos.activity.listByFingerprint(record.planFingerprint)).resolves.toEqual([
      record,
    ])
  })

  it('marks only cache entries for the selected node stale', async () => {
    const db = await open(nextDatabaseName())
    const repos = createRepositories(db)
    const base = {
      accountId: 'account-1',
      amount: '100',
      spendableAmount: '100',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-01T00:00:00.000Z',
      stale: false,
      epoch: 0,
    }

    await repos.cache.put({ ...base, nodeProfileId: 'node-a' })
    await repos.cache.put({ ...base, nodeProfileId: 'node-b' })
    await repos.cache.markStaleForNode('node-a')

    await expect(repos.cache.get('account-1', 'node-a')).resolves.toMatchObject({
      stale: true,
      epoch: 0,
    })
    await expect(repos.cache.get('account-1', 'node-b')).resolves.toMatchObject({
      stale: false,
      epoch: 0,
    })
  })

  it('bumps reconciliation epochs atomically and for every account on a node', async () => {
    const db = await open(nextDatabaseName())
    const { envelope, account } = await makeEnvelope()
    const repos = createRepositories(db)
    await repos.vault.create(envelope, [account])
    const now = () => Date.parse('2026-12-03T12:00:00.000Z')

    const first = await repos.reconciliation.bump(
      account.id,
      'node-1',
      'submission',
      now,
    )
    expect(first.epoch).toBe(1)
    const second = await repos.reconciliation.bump(
      account.id,
      'node-1',
      'outcome',
      now,
    )
    expect(second.epoch).toBe(2)

    await repos.reconciliation.bumpForNode('node-2', 'profile', now)
    await expect(repos.reconciliation.get(account.id, 'node-2')).resolves.toMatchObject({
      epoch: 1,
      reason: 'profile',
    })
  })

  it('commits activity transitions and epoch bumps in the same transaction', async () => {
    const db = await open(nextDatabaseName())
    const repos = createRepositories(db)
    const record = {
      id: 'activity-1',
      planFingerprint: 'aa'.repeat(32),
      transactionHash: 'bb'.repeat(32),
      accountId: 'account-1',
      nodeProfileId: 'node-1',
      recipient: 'cc'.repeat(32),
      amount: '100',
      fee: '0' as const,
      status: 'submitting' as const,
      confirmations: '0',
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    }
    const now = () => Date.parse('2026-12-03T12:00:01.000Z')

    await repos.activity.createWithBalanceInvalidation(record, {
      reason: 'submission',
      now,
    })
    await expect(
      repos.reconciliation.get(record.accountId, record.nodeProfileId),
    ).resolves.toMatchObject({ epoch: 1, reason: 'submission' })

    const submitted = { ...record, status: 'submitted' as const }
    await repos.activity.putWithBalanceInvalidation(submitted, {
      reason: 'outcome',
      now,
    })
    await expect(
      repos.reconciliation.get(record.accountId, record.nodeProfileId),
    ).resolves.toMatchObject({ epoch: 2, reason: 'outcome' })

    const confirmed = {
      ...submitted,
      status: 'confirmed' as const,
      confirmations: '1',
    }
    await expect(
      repos.activity.compareAndPutWithBalanceInvalidation(submitted, confirmed, {
        reason: 'confirmation',
        now,
      }),
    ).resolves.toBe(true)
    await expect(
      repos.reconciliation.get(record.accountId, record.nodeProfileId),
    ).resolves.toMatchObject({ epoch: 3, reason: 'confirmation' })

    await expect(
      repos.activity.createWithBalanceInvalidation(record, {
        reason: 'submission',
        now,
      }),
    ).rejects.toBeDefined()
    await expect(
      repos.reconciliation.get(record.accountId, record.nodeProfileId),
    ).resolves.toMatchObject({ epoch: 3 })
  })

  it('clears financial metadata and the reminder without dropping preferences', async () => {
    const db = await open(nextDatabaseName())
    const { envelope, account } = await makeEnvelope()
    const repos = createRepositories(db)
    await repos.vault.create(envelope, [account])
    await repos.settings.put('theme', 'dark')
    await repos.settings.put(BACKUP_REMINDER_KEY, { vaultRevision: 'aa' })
    await repos.settings.put(INCOMING_ACTIVITY_KEY, {
      'account|tx:0': { firstSeenAt: '2026-12-03T12:00:00.000Z' },
    })
    await repos.settings.put(REVISED_INCOMING_ACTIVITY_KEY, {
      'network|account|tx:0': { firstSeenAt: '2026-12-03T12:00:00.000Z' },
    })
    await repos.cache.put({
      accountId: account.id,
      nodeProfileId: 'node-1',
      amount: '100',
      spendableAmount: '100',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    await repos.reconciliation.bump(account.id, 'node-1', 'submission', () => 0)
    const write = db.transaction(RECIPIENTS_STORE, 'readwrite')
    write.objectStore(RECIPIENTS_STORE).put({
      id: 'recipient-1',
      label: 'Alice',
      address: 'dd'.repeat(32),
      revision: 1,
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    })
    await new Promise<void>((resolve, reject) => {
      write.oncomplete = () => resolve()
      write.onerror = () => reject(write.error)
    })

    await clearVaultData(db)

    await expect(repos.vault.get()).resolves.toBeUndefined()
    await expect(repos.accounts.list()).resolves.toEqual([])
    await expect(repos.cache.list()).resolves.toEqual([])
    await expect(
      repos.reconciliation.get(account.id, 'node-1'),
    ).resolves.toBeUndefined()
    await expect(repos.settings.get('theme')).resolves.toBe('dark')
    await expect(repos.settings.get(BACKUP_REMINDER_KEY)).resolves.toBeUndefined()
    await expect(
      repos.settings.get(INCOMING_ACTIVITY_KEY),
    ).resolves.toBeUndefined()
    await expect(repos.settings.get(REVISED_INCOMING_ACTIVITY_KEY)).resolves.toBeUndefined()
    const recipients = db.transaction(RECIPIENTS_STORE, 'readonly')
    await expect(
      new Promise((resolve, reject) => {
        const request = recipients.objectStore(RECIPIENTS_STORE).getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      }),
    ).resolves.toEqual([])
  })

  it('upgrades a version-2 database and preserves its cache as stale', async () => {
    const name = nextDatabaseName()
    const versionTwo = await open(name, 2, MIGRATIONS)
    const write = versionTwo.transaction(CACHE_STORE, 'readwrite')
    write.objectStore(CACHE_STORE).put({
      accountId: 'account-1',
      nodeProfileId: 'node-1',
      amount: '100',
      utxos: [],
      fetchedAt: '2026-12-01T00:00:00.000Z',
      stale: false,
    })
    await new Promise<void>((resolve, reject) => {
      write.oncomplete = () => resolve()
      write.onerror = () => reject(write.error)
    })
    versionTwo.close()
    openDatabases.splice(openDatabases.indexOf(versionTwo), 1)

    const upgraded = await open(name)
    const repos = createRepositories(upgraded)
    await expect(repos.cache.get('account-1', 'node-1')).resolves.toMatchObject({
      stale: true,
      epoch: 0,
    })
  })

  it('upgrades a version-3 cache to explicit unknown components', async () => {
    const name = nextDatabaseName()
    const versionThree = await open(name, 3, MIGRATIONS)
    const write = versionThree.transaction(CACHE_STORE, 'readwrite')
    write.objectStore(CACHE_STORE).put({
      accountId: 'account-1',
      nodeProfileId: 'node-1',
      amount: '100',
      utxos: [
        {
          id: { tx_hash: 'aa'.repeat(32), index: 0 },
          output: {
            version: 1,
            amount: '100',
            data: '00'.repeat(32),
            commitment: 'bb'.repeat(32),
          },
        },
      ],
      fetchedAt: '2026-12-02T00:00:00.000Z',
      stale: false,
      epoch: 2,
    })
    await new Promise<void>((resolve, reject) => {
      write.oncomplete = () => resolve()
      write.onerror = () => reject(write.error)
    })
    versionThree.close()
    openDatabases.splice(openDatabases.indexOf(versionThree), 1)

    const upgraded = await open(name)
    const repos = createRepositories(upgraded)
    await expect(repos.cache.get('account-1', 'node-1')).resolves.toEqual({
      accountId: 'account-1',
      nodeProfileId: 'node-1',
      amount: '100',
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: false,
      utxos: [],
      fetchedAt: '2026-12-02T00:00:00.000Z',
      stale: true,
      epoch: 2,
    })
  })

  it('migrates every cache row and leaves fresh writes intact', async () => {
    const name = nextDatabaseName()
    const versionThree = await open(name, 3, MIGRATIONS)
    const write = versionThree.transaction(CACHE_STORE, 'readwrite')
    for (const accountId of ['account-1', 'account-2']) {
      write.objectStore(CACHE_STORE).put({
        accountId,
        nodeProfileId: 'node-1',
        amount: accountId === 'account-1' ? '100' : '200',
        utxos: [],
        fetchedAt: '2026-12-02T00:00:00.000Z',
        stale: false,
        epoch: accountId === 'account-1' ? 0 : 4,
      })
    }
    await new Promise<void>((resolve, reject) => {
      write.oncomplete = () => resolve()
      write.onerror = () => reject(write.error)
    })
    versionThree.close()
    openDatabases.splice(openDatabases.indexOf(versionThree), 1)

    const upgraded = await open(name)
    const repos = createRepositories(upgraded)
    await expect(repos.cache.get('account-1', 'node-1')).resolves.toMatchObject({
      amount: '100',
      componentsKnown: false,
      stale: true,
      epoch: 0,
    })
    await expect(repos.cache.get('account-2', 'node-1')).resolves.toMatchObject({
      amount: '200',
      componentsKnown: false,
      stale: true,
      epoch: 4,
    })

    const fresh = {
      accountId: 'account-3',
      nodeProfileId: 'node-1',
      amount: '300',
      spendableAmount: '250',
      mempoolSpentAmount: '50',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T00:00:00.000Z',
      stale: false,
      epoch: 0,
    }
    await repos.cache.put(fresh)
    await expect(repos.cache.get('account-3', 'node-1')).resolves.toEqual(fresh)
  })

  it('serializes concurrent epoch bumps without losing updates', async () => {
    const db = await open(nextDatabaseName())
    const { envelope, account } = await makeEnvelope()
    const repos = createRepositories(db)
    await repos.vault.create(envelope, [account])
    const now = () => Date.parse('2026-12-03T12:00:00.000Z')

    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        repos.reconciliation.bump(
          account.id,
          'node-1',
          index % 2 === 0 ? 'submission' : 'outcome',
          now,
        ),
      ),
    )

    await expect(repos.reconciliation.get(account.id, 'node-1')).resolves.toMatchObject({
      epoch: 20,
    })
  })

  it('does not bump when compare-and-put detects a stale record', async () => {
    const db = await open(nextDatabaseName())
    const repos = createRepositories(db)
    const record = {
      id: 'activity-1',
      planFingerprint: 'aa'.repeat(32),
      transactionHash: 'bb'.repeat(32),
      accountId: 'account-1',
      nodeProfileId: 'node-1',
      recipient: 'cc'.repeat(32),
      amount: '100',
      fee: '0' as const,
      status: 'submitted' as const,
      confirmations: '0',
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    }
    await repos.activity.create(record)
    const now = () => Date.parse('2026-12-03T12:00:01.000Z')

    await expect(
      repos.activity.compareAndPutWithBalanceInvalidation(
        { ...record, status: 'submitting' },
        { ...record, status: 'confirmed', confirmations: '1' },
        { reason: 'confirmation', now },
      ),
    ).resolves.toBe(false)
    await expect(repos.activity.get(record.id)).resolves.toEqual(record)
    await expect(
      repos.reconciliation.get(record.accountId, record.nodeProfileId),
    ).resolves.toBeUndefined()
  })

  it('rolls back the activity write when the epoch write fails', async () => {
    const db = await open(nextDatabaseName())
    const repos = createRepositories(db)
    const record = {
      id: 'activity-1',
      planFingerprint: 'aa'.repeat(32),
      transactionHash: 'bb'.repeat(32),
      accountId: 'account-1',
      nodeProfileId: 'node-1',
      recipient: 'cc'.repeat(32),
      amount: '100',
      fee: '0' as const,
      status: 'submitting' as const,
      confirmations: '0',
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    }

    await expect(
      repos.activity.createWithBalanceInvalidation(record, {
        reason: 'submission',
        now: () => Number.NaN,
      }),
    ).rejects.toBeDefined()
    await expect(repos.activity.get(record.id)).resolves.toBeUndefined()
    await expect(
      repos.reconciliation.get(record.accountId, record.nodeProfileId),
    ).resolves.toBeUndefined()
  })

  it('rejects duplicate migration version numbers', () => {
    const db = {} as IDBDatabase
    const transaction = {} as IDBTransaction
    const duplicate = [
      { version: 1, migrate: vi.fn() },
      { version: 1, migrate: vi.fn() },
    ]

    expect(() => applyMigrations(db, transaction, 0, duplicate)).toThrow(
      'Migration versions must be unique.',
    )
  })
})
