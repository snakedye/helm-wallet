import { describe, expect, it } from 'vitest'

import { isVaultSyncMessage } from '../../src/lib/storage/sync'

describe('vault sync messages', () => {
  it('accepts balance messages with both ids', () => {
    expect(
      isVaultSyncMessage({
        type: 'balance',
        at: 1,
        accountId: 'account-1',
        nodeProfileId: 'node-1',
      }),
    ).toBe(true)
  })

  it('rejects balance messages with missing or empty ids', () => {
    for (const message of [
      { type: 'balance', at: 1, nodeProfileId: 'node-1' },
      { type: 'balance', at: 1, accountId: '', nodeProfileId: 'node-1' },
      { type: 'balance', at: 1, accountId: 'account-1', nodeProfileId: '' },
    ])
      expect(isVaultSyncMessage(message)).toBe(false)
  })

  it('accepts recipients messages only with a finite timestamp', () => {
    expect(isVaultSyncMessage({ type: 'recipients', at: 1 })).toBe(true)
    expect(isVaultSyncMessage({ type: 'recipients', at: Number.NaN })).toBe(
      false,
    )
    expect(isVaultSyncMessage({ type: 'recipients' })).toBe(false)
  })
})
