import 'fake-indexeddb/auto'

import { describe, expect, it, vi } from 'vitest'

import { readSnapshotShared } from '../../src/features/accounts/useAccountBalance'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
} from '../../src/lib/storage/db'
import type { WalletRepositories } from '../../src/lib/storage/db'

const DB_NAME = 'helm-snapshot-share-test'

async function open(): Promise<{ repos: WalletRepositories; close: () => void }> {
  const db = await openWalletDatabase({ name: DB_NAME })
  return {
    repos: createRepositories(db),
    close: () => {
      db.close()
    },
  }
}

describe('readSnapshotShared', () => {
  it('shares one activity scan between concurrent callers', async () => {
    const { repos, close } = await open()
    const listByAccount = vi.spyOn(repos.activity, 'listByAccount')

    const [first, second] = await Promise.all([
      readSnapshotShared(repos, 'account-1', 'dedicated', '0|0|0', null),
      readSnapshotShared(repos, 'account-1', 'dedicated', '0|0|0', null),
    ])

    expect(first).toEqual(second)
    expect(listByAccount).toHaveBeenCalledTimes(1)
    listByAccount.mockRestore()
    close()
    await deleteWalletDatabase(DB_NAME)
  })

  it('reads again when the version changes', async () => {
    const { repos, close } = await open()
    const listByAccount = vi.spyOn(repos.activity, 'listByAccount')

    await readSnapshotShared(repos, 'account-1', 'dedicated', '0|0|0', null)
    await readSnapshotShared(repos, 'account-1', 'dedicated', '0|1|0', null)

    expect(listByAccount).toHaveBeenCalledTimes(2)
    listByAccount.mockRestore()
    close()
    await deleteWalletDatabase(DB_NAME)
  })

  it('keeps separate databases separate', async () => {
    const a = await open()
    const b = await open()
    const listA = vi.spyOn(a.repos.activity, 'listByAccount')
    const listB = vi.spyOn(b.repos.activity, 'listByAccount')

    await readSnapshotShared(a.repos, 'account-1', 'dedicated', '0|0|0', null)
    await readSnapshotShared(b.repos, 'account-1', 'dedicated', '0|0|0', null)

    // A shared module-level cache keyed only by ids would collapse these.
    expect(listA).toHaveBeenCalledTimes(1)
    expect(listB).toHaveBeenCalledTimes(1)
    listA.mockRestore()
    listB.mockRestore()
    a.close()
    b.close()
    await deleteWalletDatabase(DB_NAME)
  })

  it('scopes the pending-payment lookup to the account index', async () => {
    const { repos, close } = await open()
    const listAll = vi.spyOn(repos.activity, 'list')
    const listByAccount = vi.spyOn(repos.activity, 'listByAccount')

    await readSnapshotShared(repos, 'account-1', 'dedicated', '9|9|9', null)

    expect(listAll).not.toHaveBeenCalled()
    expect(listByAccount).toHaveBeenCalledWith('account-1')
    listAll.mockRestore()
    listByAccount.mockRestore()
    close()
    await deleteWalletDatabase(DB_NAME)
  })
})
