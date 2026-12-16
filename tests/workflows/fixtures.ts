import type { BoundNodeProfile, OutputEntry } from '../../src/lib/helm/types'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
  type AccountRecord,
  type WalletRepositories,
} from '../../src/lib/storage/db'
import type { WorkflowLockManager } from '../../src/lib/workflows/submission'

let databaseCounter = 0

export interface TestStorage {
  name: string
  db: IDBDatabase
  repos: WalletRepositories
  close(): Promise<void>
}

export async function openTestStorage(
  prefix = 'helm-workflow-test',
): Promise<TestStorage> {
  databaseCounter += 1
  const name = `${prefix}-${databaseCounter}`
  const db = await openWalletDatabase({ name })
  const repos = createRepositories(db)
  return {
    name,
    db,
    repos,
    async close() {
      db.close()
      await deleteWalletDatabase(name)
    },
  }
}

export const ACCOUNT: AccountRecord = {
  id: 'account-1',
  name: 'Primary',
  publicKeyHex: 'aa'.repeat(32),
  address: 'bb'.repeat(32),
  createdAt: '2026-12-01T00:00:00.000Z',
}

export const NODE_PROFILE: BoundNodeProfile = {
  id: 'node-1',
  name: 'Local node',
  baseUrl: 'http://127.0.0.1:3333',
  networkLabel: 'testnet',
  dedicated: true,
  network: {
    networkId: '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296',
    genesisHash: 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc',
  },
}

export const ZERO_32 = '00'.repeat(32)

export function makeUtxo(
  amount: bigint,
  commitment: string = ACCOUNT.address,
  txByte = '11',
  index = 0,
): OutputEntry {
  return {
    id: { tx_hash: txByte.repeat(32), index },
    output: {
      version: 1,
      amount,
      data: ZERO_32,
      commitment,
    },
  }
}

export function iso(ms: number): string {
  return new Date(ms).toISOString()
}

export interface FakeLockManager extends WorkflowLockManager {
  readonly names: string[]
}

/** An exclusive in-process lock manager shared intentionally by multiple instances. */
export function createFakeLockManager(): FakeLockManager {
  const tails = new Map<string, Promise<unknown>>()
  const names: string[] = []
  return {
    names,
    request<T>(
      name: string,
      _options: { mode: 'exclusive'; signal?: AbortSignal },
      callback: () => Promise<T>,
    ): Promise<T> {
      names.push(name)
      const previous = tails.get(name) ?? Promise.resolve()
      const run = previous.then(callback, callback)
      tails.set(
        name,
        run.then(
          () => undefined,
          () => undefined,
        ),
      )
      return run
    },
  }
}
