import { onTestFinished } from 'vitest'
import type {
  BoundNodeProfile,
  OutputEntry,
  UtxoPage,
} from '../../src/lib/helm/types'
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
    networkId:
      '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253',
    genesisHash:
      '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f',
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

export async function storage() {
  const opened = await openTestStorage()
  onTestFinished(() => opened.close())
  return opened
}

export function toUtxoPage(entries: OutputEntry[]): UtxoPage {
  return {
    items: entries.map(({ id, output }) => ({
      id,
      output,
      spent_in_mempool: false,
      pending: false,
    })),
    next_cursor: null,
  }
}
