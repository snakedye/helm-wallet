import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it } from 'vitest'

import { accountAddresses } from '../../src/lib/storage/db'
import {
  ACCOUNT,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'

const DATA = '01'.repeat(32),
  DERIVED = 'cd'.repeat(32),
  storages: TestStorage[] = []
const storage = async () => {
  const opened = await openTestStorage('helm-recipients-data')
  storages.push(opened)
  return opened
}
afterEach(async () => {
  for (const opened of storages.splice(0)) await opened.close()
})

describe('saved data-tagged recipients', () => {
  it('stores the data value alongside the commitment', async () => {
    const opened = await storage()
    const record = await opened.repos.recipients.create({
      label: 'Derived',
      address: `${DATA}${DERIVED}`,
    })
    expect(record.address).toBe(DERIVED)
    expect(record.data).toBe(DATA)
    expect(await opened.repos.recipients.list()).toEqual([record])
    const updated = await opened.repos.recipients.update(
      record.id,
      record.revision,
      { label: 'Renamed', address: `${DATA}${DERIVED}` },
    )
    expect(updated.label).toBe('Renamed')
    expect(updated.data).toBe(DATA)
    const standard = await opened.repos.recipients.update(
      updated.id,
      updated.revision,
      { label: 'Renamed', address: DERIVED },
    )
    expect(standard.data).toBeUndefined()
  })
  it('describes the primary address with zero data', () => {
    expect(accountAddresses(ACCOUNT)).toEqual([
      {
        id: ACCOUNT.id,
        data: '00'.repeat(32),
        address: ACCOUNT.address,
        createdAt: ACCOUNT.createdAt,
      },
    ])
  })
})
