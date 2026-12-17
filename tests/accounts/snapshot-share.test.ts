import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readSnapshotShared } from '../../src/features/accounts/useAccountBalance'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
} from '../../src/lib/storage/db'
import type { WalletRepositories } from '../../src/lib/storage/db'
const DB_NAME = 'helm-snapshot-share-test'
const closers: (() => void)[] = []
async function open(): Promise<WalletRepositories> {
  const db = await openWalletDatabase({ name: DB_NAME })
  closers.push(() => db.close())
  return createRepositories(db)
}
const read = (repos: WalletRepositories, version: string) =>
  readSnapshotShared(repos, 'account-1', 'dedicated', version, null)
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of closers.splice(0)) close()
  await deleteWalletDatabase(DB_NAME)
})
describe('readSnapshotShared', () => {
  it('shares one activity scan between concurrent callers', async () => {
    const repos = await open()
    const listByAccount = vi.spyOn(repos.activity, 'listByAccount')
    const [first, second] = await Promise.all([
      read(repos, '0|0|0'),
      read(repos, '0|0|0'),
    ])
    expect(first).toEqual(second)
    expect(listByAccount).toHaveBeenCalledTimes(1)
  })
  it('reads again when the version changes', async () => {
    const repos = await open()
    const listByAccount = vi.spyOn(repos.activity, 'listByAccount')
    await read(repos, '0|0|0')
    await read(repos, '0|1|0')
    expect(listByAccount).toHaveBeenCalledTimes(2)
  })
  it('keeps separate databases separate', async () => {
    const a = await open(),
      b = await open()
    const listA = vi.spyOn(a.activity, 'listByAccount'),
      listB = vi.spyOn(b.activity, 'listByAccount')
    await read(a, '0|0|0')
    await read(b, '0|0|0')
    // A shared module-level cache keyed only by ids would collapse these.
    expect(listA).toHaveBeenCalledTimes(1)
    expect(listB).toHaveBeenCalledTimes(1)
  })
  it('scopes the pending-payment lookup to the account index', async () => {
    const repos = await open()
    const listAll = vi.spyOn(repos.activity, 'list'),
      listByAccount = vi.spyOn(repos.activity, 'listByAccount')
    await read(repos, '9|9|9')
    expect(listAll).not.toHaveBeenCalled()
    expect(listByAccount).toHaveBeenCalledWith('account-1')
  })
})
