import 'fake-indexeddb/auto'

import { webcrypto } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  ACCOUNTS_STORE,
  ACTIVITY_STORE,
  BACKUP_REMINDER_KEY,
  BALANCE_EPOCH_STORE,
  CACHE_STORE,
  INCOMING_ACTIVITY_KEY,
  RECIPIENTS_STORE,
  REVISED_INCOMING_ACTIVITY_KEY,
  SETTINGS_STORE,
  VAULT_STORE,
  WALLET_DB_VERSION,
  clearVaultData,
  createRepositories,
} from '../../src/lib/storage/db'
import { MIGRATIONS, applyMigrations } from '../../src/lib/storage/migrations'
import { createVault, decryptVault } from '../../src/lib/vault/crypto'
import {
  PASSWORD,
  SECRET,
  activityRecord,
  cacheRecord,
  createStorageHarness,
  legacyCacheRow,
  makeEnvelope,
  putStoreRecords,
  readStoreRecords,
  seedCacheDatabase,
  seedLegacyV4Wallet,
  waitForRequest,
} from '../fixtures/storageScenario'

const storage = createStorageHarness('helm-storage-test')
beforeAll(() => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal('crypto', webcrypto)
})
afterEach(async () => {
  await storage.cleanup()
  vi.unstubAllGlobals()
})

describe('storage migrations', () => {
  it('creates the version-5 stores and indexes', async () => {
    const { db } = await storage.setup()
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
      [
        ACCOUNTS_STORE,
        ACTIVITY_STORE,
        CACHE_STORE,
        BALANCE_EPOCH_STORE,
        RECIPIENTS_STORE,
      ],
      'readonly',
    )
    expect(
      Array.from(transaction.objectStore(ACCOUNTS_STORE).indexNames).sort(),
    ).toEqual(['address', 'createdAt'])
    expect(
      Array.from(transaction.objectStore(ACTIVITY_STORE).indexNames).sort(),
    ).toEqual(['accountId', 'nodeProfileNetwork', 'planFingerprint', 'status'])
    expect(
      transaction.objectStore(ACTIVITY_STORE).index('nodeProfileNetwork')
        .keyPath,
    ).toEqual(['nodeProfileId', 'networkId'])
    expect(
      Array.from(transaction.objectStore(CACHE_STORE).indexNames).sort(),
    ).toEqual(['accountId', 'nodeProfileId'])
    expect(transaction.objectStore(BALANCE_EPOCH_STORE).keyPath).toEqual([
      'accountId',
      'nodeProfileId',
    ])
    expect(transaction.objectStore(RECIPIENTS_STORE).keyPath).toBe('id')
    expect(
      Array.from(transaction.objectStore(RECIPIENTS_STORE).indexNames).sort(),
    ).toEqual(['address', 'createdAt'])
  })
  it.each([
    {
      version: 1,
      name: 'upgrades a version-1 database and marks old cache rows stale',
    },
    {
      version: 2,
      name: 'upgrades a version-2 database and preserves its cache as stale',
    },
  ])('$name', async ({ version }) => {
    const name = storage.nextDatabaseName()
    await seedCacheDatabase(name, version, [legacyCacheRow()])
    const upgraded = await storage.open(name)
    expect(upgraded.version).toBe(WALLET_DB_VERSION)
    const transaction = upgraded.transaction(CACHE_STORE, 'readonly')
    expect(
      Array.from(transaction.objectStore(CACHE_STORE).indexNames).sort(),
    ).toEqual(['accountId', 'nodeProfileId'])
    const cached: unknown = await waitForRequest(
      transaction.objectStore(CACHE_STORE).get(['account-1', 'node-1']),
    )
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
    const name = storage.nextDatabaseName()
    const {
      account,
      envelope,
      plaintext,
      nodeProfileId,
      networkId,
      otherNetworkId,
      record,
      cache,
      contact,
    } = await seedLegacyV4Wallet(name)
    const upgraded = createRepositories(await storage.open(name))
    const storedEnvelope = await upgraded.vault.get()
    expect(storedEnvelope).toEqual(envelope)
    if (storedEnvelope === undefined)
      throw new Error('The upgraded vault is missing')
    await expect(decryptVault(storedEnvelope, PASSWORD)).resolves.toEqual(
      plaintext,
    )
    await expect(upgraded.accounts.get(account.id)).resolves.toEqual(account)
    await expect(upgraded.recipients.get(contact.id)).resolves.toEqual(contact)
    await expect(upgraded.activity.listByAccount(account.id)).resolves.toEqual([
      record,
    ])
    await expect(
      upgraded.cache.get(account.id, nodeProfileId),
    ).resolves.toEqual(cache)
    await expect(
      upgraded.activity.listByNetwork(nodeProfileId, networkId),
    ).resolves.toEqual([])
    await expect(
      upgraded.cache.get(account.id, nodeProfileId, networkId),
    ).resolves.toBeUndefined()
    const scopedRecord = { ...record, id: 'revised', networkId }
    const scopedCache = {
      ...cache,
      networkId,
      ownedV1Outpoints: [{ tx_hash: record.transactionHash, index: 0 }],
    }
    await upgraded.activity.create(scopedRecord)
    await upgraded.activity.create({
      ...record,
      id: 'other-network',
      networkId: otherNetworkId,
    })
    await upgraded.activity.create({
      ...scopedRecord,
      id: 'other-profile',
      nodeProfileId: 'profile-2',
    })
    await upgraded.cache.put(scopedCache)
    await expect(
      upgraded.activity.listByNetwork(nodeProfileId, networkId),
    ).resolves.toEqual([scopedRecord])
    await expect(
      upgraded.cache.get(account.id, nodeProfileId, networkId),
    ).resolves.toEqual(scopedCache)
    await expect(
      upgraded.cache.get(account.id, nodeProfileId, otherNetworkId),
    ).resolves.toBeUndefined()
    await expect(
      upgraded.cache.listByNetwork(nodeProfileId, networkId),
    ).resolves.toEqual([scopedCache])
    await expect(
      upgraded.cache.listByNetwork(nodeProfileId, otherNetworkId),
    ).resolves.toEqual([])
  })
  it('commits settings read-modify-writes atomically across open connections', async () => {
    const { name, repos } = await storage.setup()
    const first = repos.settings
    const second = createRepositories(await storage.open(name)).settings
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
    await expect(first.get(key)).resolves.toEqual([
      'existing',
      'first',
      'second',
    ])
  })
  it('commits a vault and public account metadata through the repositories', async () => {
    const { repos } = await storage.setup()
    const { envelope, account } = await makeEnvelope()
    await repos.vault.create(envelope, [account])
    await expect(repos.vault.get()).resolves.toEqual(envelope)
    await expect(repos.accounts.list()).resolves.toEqual([account])
  })
  it('rolls back a failed upgrade and preserves the last valid vault', async () => {
    const { name, db, repos } = await storage.setup(1)
    const { envelope, account } = await makeEnvelope()
    await repos.vault.create(envelope, [account])
    storage.closeDatabase(db)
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
    await expect(
      storage.open(name, WALLET_DB_VERSION + 1, failingMigrations),
    ).rejects.toThrow('migration failed')
    const reopened = await storage.open(name)
    expect(reopened.version).toBe(WALLET_DB_VERSION)
    expect(Array.from(reopened.objectStoreNames)).not.toContain(
      'partial-migration',
    )
    const upgraded = createRepositories(reopened)
    await expect(upgraded.vault.get()).resolves.toEqual(envelope)
    await expect(upgraded.accounts.list()).resolves.toEqual([account])
  })
  it('rejects an atomic replacement when the expected vault revision changed', async () => {
    const { repos, account, envelope } = await storage.setupWithVault()
    const competingEnvelope = await createVault(
      {
        version: 1,
        accounts: [{ ...account, name: 'Competing', secretKeyHex: SECRET }],
      },
      PASSWORD,
    )
    await expect(
      repos.vault.replace(competingEnvelope, competingEnvelope, [account]),
    ).resolves.toBe(false)
    await expect(repos.vault.get()).resolves.toEqual(envelope)
    await expect(repos.accounts.list()).resolves.toEqual([account])
  })
  it('does not persist account records containing secret key fields', async () => {
    const { repos } = await storage.setup()
    const { envelope, account } = await makeEnvelope()
    await expect(
      repos.vault.create(envelope, [
        { ...account, secretKeyHex: SECRET } as never,
      ]),
    ).rejects.toMatchObject({ code: 'INVALID_ACCOUNT_RECORD' })
    await expect(repos.vault.get()).resolves.toBeUndefined()
  })
  it('supports atomic activity creation and fingerprint lookup', async () => {
    const { repos } = await storage.setup()
    const record = activityRecord({ nodeProfileId: 'profile-1' })
    await repos.activity.create(record)
    await expect(
      repos.activity.create({ ...record, planFingerprint: 'dd'.repeat(32) }),
    ).rejects.toBeDefined()
    await expect(
      repos.activity.listByFingerprint(record.planFingerprint),
    ).resolves.toEqual([record])
  })
  it('marks only cache entries for the selected node stale', async () => {
    const { repos } = await storage.setup()
    await repos.cache.put(cacheRecord({ nodeProfileId: 'node-a' }))
    await repos.cache.put(cacheRecord({ nodeProfileId: 'node-b' }))
    await repos.cache.markStaleForNode('node-a')
    await expect(repos.cache.get('account-1', 'node-a')).resolves.toMatchObject(
      { stale: true, epoch: 0 },
    )
    await expect(repos.cache.get('account-1', 'node-b')).resolves.toMatchObject(
      { stale: false, epoch: 0 },
    )
  })
  it('bumps reconciliation epochs atomically and for every account on a node', async () => {
    const { repos, account } = await storage.setupWithVault()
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
    await expect(
      repos.reconciliation.get(account.id, 'node-2'),
    ).resolves.toMatchObject({ epoch: 1, reason: 'profile' })
  })
  it('commits activity transitions and epoch bumps in the same transaction', async () => {
    const { repos } = await storage.setup()
    const record = activityRecord({
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    })
    const now = () => Date.parse('2026-12-03T12:00:01.000Z')
    const epoch = () =>
      repos.reconciliation.get(record.accountId, record.nodeProfileId)
    await repos.activity.createWithBalanceInvalidation(record, {
      reason: 'submission',
      now,
    })
    await expect(epoch()).resolves.toMatchObject({
      epoch: 1,
      reason: 'submission',
    })
    const submitted = { ...record, status: 'submitted' as const }
    await repos.activity.putWithBalanceInvalidation(submitted, {
      reason: 'outcome',
      now,
    })
    await expect(epoch()).resolves.toMatchObject({
      epoch: 2,
      reason: 'outcome',
    })
    const confirmed = {
      ...submitted,
      status: 'confirmed' as const,
      confirmations: '1',
    }
    await expect(
      repos.activity.compareAndPutWithBalanceInvalidation(
        submitted,
        confirmed,
        { reason: 'confirmation', now },
      ),
    ).resolves.toBe(true)
    await expect(epoch()).resolves.toMatchObject({
      epoch: 3,
      reason: 'confirmation',
    })
    await expect(
      repos.activity.createWithBalanceInvalidation(record, {
        reason: 'submission',
        now,
      }),
    ).rejects.toBeDefined()
    await expect(epoch()).resolves.toMatchObject({ epoch: 3 })
  })
  it('clears financial metadata and the reminder without dropping preferences', async () => {
    const { db, repos, account } = await storage.setupWithVault()
    await Promise.all([
      repos.settings.put('theme', 'dark'),
      repos.settings.put(BACKUP_REMINDER_KEY, { vaultRevision: 'aa' }),
      repos.settings.put(INCOMING_ACTIVITY_KEY, {
        'account|tx:0': { firstSeenAt: '2026-12-03T12:00:00.000Z' },
      }),
      repos.settings.put(REVISED_INCOMING_ACTIVITY_KEY, {
        'network|account|tx:0': { firstSeenAt: '2026-12-03T12:00:00.000Z' },
      }),
    ])
    await repos.cache.put(cacheRecord({ accountId: account.id }))
    await repos.reconciliation.bump(account.id, 'node-1', 'submission', () => 0)
    await putStoreRecords(db, RECIPIENTS_STORE, [
      {
        id: 'recipient-1',
        label: 'Alice',
        address: 'dd'.repeat(32),
        revision: 1,
        createdAt: '2026-12-03T12:00:00.000Z',
        updatedAt: '2026-12-03T12:00:00.000Z',
      },
    ])
    await clearVaultData(db)
    await expect(repos.vault.get()).resolves.toBeUndefined()
    await expect(repos.accounts.list()).resolves.toEqual([])
    await expect(repos.cache.list()).resolves.toEqual([])
    await expect(
      repos.reconciliation.get(account.id, 'node-1'),
    ).resolves.toBeUndefined()
    await expect(repos.settings.get('theme')).resolves.toBe('dark')
    const cleared = await Promise.all(
      [
        BACKUP_REMINDER_KEY,
        INCOMING_ACTIVITY_KEY,
        REVISED_INCOMING_ACTIVITY_KEY,
      ].map((key) => repos.settings.get(key)),
    )
    expect(cleared).toEqual([undefined, undefined, undefined])
    await expect(readStoreRecords(db, RECIPIENTS_STORE)).resolves.toEqual([])
  })
  it('upgrades a version-3 cache to explicit unknown components', async () => {
    const name = storage.nextDatabaseName()
    await seedCacheDatabase(name, 3, [
      legacyCacheRow({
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
        epoch: 2,
      }),
    ])
    const repos = createRepositories(await storage.open(name))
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
    const name = storage.nextDatabaseName()
    await seedCacheDatabase(name, 3, [
      legacyCacheRow({ accountId: 'account-1', amount: '100', epoch: 0 }),
      legacyCacheRow({ accountId: 'account-2', amount: '200', epoch: 4 }),
    ])
    const repos = createRepositories(await storage.open(name))
    await expect(repos.cache.get('account-1', 'node-1')).resolves.toMatchObject(
      { amount: '100', componentsKnown: false, stale: true, epoch: 0 },
    )
    await expect(repos.cache.get('account-2', 'node-1')).resolves.toMatchObject(
      { amount: '200', componentsKnown: false, stale: true, epoch: 4 },
    )
    const fresh = cacheRecord({
      accountId: 'account-3',
      amount: '300',
      spendableAmount: '250',
      mempoolSpentAmount: '50',
      fetchedAt: '2026-12-03T00:00:00.000Z',
    })
    await repos.cache.put(fresh)
    await expect(repos.cache.get('account-3', 'node-1')).resolves.toEqual(fresh)
  })
  it('serializes concurrent epoch bumps without losing updates', async () => {
    const { repos, account } = await storage.setupWithVault()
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
    await expect(
      repos.reconciliation.get(account.id, 'node-1'),
    ).resolves.toMatchObject({ epoch: 20 })
  })
  it('does not bump when compare-and-put detects a stale record', async () => {
    const { repos } = await storage.setup()
    const record = activityRecord({
      status: 'submitted',
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    })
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
    const { repos } = await storage.setup()
    const record = activityRecord({
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    })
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
