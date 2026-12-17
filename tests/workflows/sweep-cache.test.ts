import { describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_SWEEP_TTL_MS,
  UtxoSweepCache,
  type SweepCacheScope,
} from '../../src/lib/workflows/sweep-cache'
import { readAccountBalance } from '../../src/lib/workflows/wallet'
import type { OutputId } from '../../src/lib/helm/types'
import {
  SWEEP_ADDRESSES as ADDRESSES,
  SWEEP_NETWORK_A as NETWORK_A,
  SWEEP_NETWORK_B as NETWORK_B,
  SWEEP_NODE_SCOPE as NODE_SCOPE,
  sweepBreakdown as breakdown,
  sweepEntry as entry,
  sweepUtxoClient as utxoClient,
  sweepWalletEntry as walletEntry,
  utxoPage,
} from '../fixtures/workflowScenarios'

const read = (
  client: Parameters<typeof readAccountBalance>[0],
  options?: Parameters<typeof readAccountBalance>[3],
) => readAccountBalance(client, ADDRESSES, undefined, options)

describe('UtxoSweepCache', () => {
  it('serves a value inside the TTL and expires it after', () => {
    let clock = 1_000
    const cache = new UtxoSweepCache({ ttlMs: 10_000, now: () => clock })
    const key = UtxoSweepCache.keyFor(ADDRESSES, 'node-a')
    cache.write(key, breakdown([entry(0, 'cc'.repeat(32))]))
    expect(cache.read(key)?.spendableUtxos).toHaveLength(1)
    clock += DEFAULT_SWEEP_TTL_MS
    expect(cache.read(key)).toBe(null)
  })
  it('separates keys for different address sets', () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const first = UtxoSweepCache.keyFor([ADDRESSES[0]!], 'node-a')
    const second = UtxoSweepCache.keyFor(ADDRESSES, 'node-a')
    const otherNode = UtxoSweepCache.keyFor(ADDRESSES, 'node-b')
    cache.write(first, breakdown([entry(0, 'cc'.repeat(32))]))
    expect(cache.read(first)?.spendableUtxos).toHaveLength(1)
    expect(cache.read(second)).toBe(null)
    // The same addresses on a different node must never share a sweep.
    expect(cache.read(otherNode)).toBe(null)
  })
  it('includes profile, node, network binding, and ownership in keys', () => {
    const key = UtxoSweepCache.keyFor(ADDRESSES, NODE_SCOPE)
    const same = UtxoSweepCache.keyFor(ADDRESSES, {
      ...NODE_SCOPE,
      network: { ...NETWORK_A },
    })
    const otherNetwork = UtxoSweepCache.keyFor(ADDRESSES, {
      ...NODE_SCOPE,
      network: NETWORK_B,
    })
    const otherProfile = UtxoSweepCache.keyFor(ADDRESSES, {
      ...NODE_SCOPE,
      profileId: 'another-profile',
    })
    const otherNode = UtxoSweepCache.keyFor(ADDRESSES, {
      ...NODE_SCOPE,
      baseUrl: 'http://127.0.0.1:4444',
    })
    const otherOwnership = UtxoSweepCache.keyFor(
      [{ ...ADDRESSES[0]!, data: 'ff'.repeat(32) }, ADDRESSES[1]!],
      NODE_SCOPE,
    )
    expect(key).toBe(same)
    expect(key).not.toBe(otherNetwork)
    expect(key).not.toBe(otherProfile)
    expect(key).not.toBe(otherNode)
    expect(key).not.toBe(otherOwnership)
  })
  it('includes an explicitly passed network binding for string identities', () => {
    expect(UtxoSweepCache.keyFor(ADDRESSES, 'node-a', NETWORK_A)).not.toBe(
      UtxoSweepCache.keyFor(ADDRESSES, 'node-a', NETWORK_B),
    )
  })
  it('drops everything on clear', () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const key = UtxoSweepCache.keyFor(ADDRESSES, 'node-a')
    cache.write(key, breakdown([entry(0, 'cc'.repeat(32))]))
    cache.clear()
    expect(cache.read(key)).toBe(null)
  })
})

describe('readAccountBalance sweep sharing', () => {
  const addressEntries = (address: string) => {
    const match = ADDRESSES.find((item) => item.address === address)!
    return [entry(0, match.address, match.data)]
  }
  it('reuses one sweep for a second read inside the TTL', async () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const client = utxoClient((address) =>
      address === ADDRESSES[0]!.address
        ? [entry(0, ADDRESSES[0]!.address, ADDRESSES[0]!.data)]
        : [entry(1, ADDRESSES[1]!.address, ADDRESSES[1]!.data)],
    )
    const first = await read(client, { sweepCache: cache })
    const second = await read(client, { sweepCache: cache })
    expect(first.spendable).toBe(second.spendable)
    expect(first.spendableUtxos).toHaveLength(2)
    expect(second.ownedV1Outpoints).toEqual(first.ownedV1Outpoints)
    // Two addresses but only one sweep: the second read never hit the network.
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length)
  })
  it('records owned V1 outpoints including mempool-spent and excludes higher versions', async () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const items = [
      walletEntry(ADDRESSES[0]!, 0, '11', 100n),
      walletEntry(ADDRESSES[0]!, 1, '12', 40n, { spent: true }),
      walletEntry(ADDRESSES[0]!, 2, '13', 300n, { version: 3 }),
      walletEntry(ADDRESSES[0]!, 3, '14', 500n, { version: 255 }),
      walletEntry(ADDRESSES[1]!, 0, '21', 20n),
      walletEntry(ADDRESSES[1]!, 1, '22', 10n, { spent: true }),
    ]
    const client = {
      getAddressUtxos: vi.fn(async (address: string) =>
        utxoPage(
          items.filter((_item, index) =>
            address === ADDRESSES[0]!.address ? index < 4 : index >= 4,
          ),
        ),
      ),
    }
    const expectedOwned: OutputId[] = [
      { tx_hash: '11'.repeat(32), index: 0 },
      { tx_hash: '12'.repeat(32), index: 1 },
      { tx_hash: '21'.repeat(32), index: 0 },
      { tx_hash: '22'.repeat(32), index: 1 },
    ]
    const first = await read(client, { sweepCache: cache, scope: NODE_SCOPE })
    const second = await read(client, { sweepCache: cache, scope: NODE_SCOPE })
    expect(first).toMatchObject({
      balance: 970n,
      spendable: 120n,
      mempoolSpent: 50n,
      unsupported: 800n,
    })
    expect(first.spendableUtxos.map((utxo) => utxo.id)).toEqual([
      { tx_hash: '11'.repeat(32), index: 0 },
      { tx_hash: '21'.repeat(32), index: 0 },
    ])
    expect(first.ownedV1Outpoints).toEqual(expectedOwned)
    expect(second.ownedV1Outpoints).toEqual(expectedOwned)
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length)
  })
  it('does not share a sweep across network bindings or profiles', async () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const client = utxoClient(addressEntries)
    const otherNetworkScope: SweepCacheScope = {
      ...NODE_SCOPE,
      profileId: 'node-2',
      network: NETWORK_B,
    }
    await read(client, { sweepCache: cache, scope: NODE_SCOPE })
    await read(client, { sweepCache: cache, scope: NODE_SCOPE })
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length)
    await read(client, { sweepCache: cache, scope: otherNetworkScope })
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length * 2)
  })
  it('reads the node whenever no cache is passed', async () => {
    const client = utxoClient(addressEntries)
    await read(client)
    await read(client)
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length * 2)
  })
  it('never reuses a sweep after clear', async () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const client = utxoClient(addressEntries)
    await read(client, { sweepCache: cache })
    cache.clear()
    await read(client, { sweepCache: cache })
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length * 2)
  })
})
