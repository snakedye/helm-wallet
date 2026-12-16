import { describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_SWEEP_TTL_MS,
  UtxoSweepCache,
  type SweepBreakdown,
  type SweepCacheScope,
} from '../../src/lib/workflows/sweep-cache'
import { readAccountBalance } from '../../src/lib/workflows/wallet'
import type {
  OutputEntry,
  OutputId,
  WalletOutputEntry,
} from '../../src/lib/helm/types'
import { NODE_PROFILE } from './fixtures'

const ADDRESSES = [
  { address: 'aa'.repeat(32), data: '00'.repeat(32) },
  { address: 'bb'.repeat(32), data: '01'.repeat(32) },
]

const NETWORK_A = { ...NODE_PROFILE.network }
const NETWORK_B = {
  ...NODE_PROFILE.network,
  networkId: 'ff'.repeat(32),
}
const NODE_SCOPE: SweepCacheScope = {
  profileId: NODE_PROFILE.id,
  baseUrl: NODE_PROFILE.baseUrl,
  network: NETWORK_A,
}

function entry(
  index: number,
  commitment: string,
  data = '00'.repeat(32),
): OutputEntry {
  return {
    id: { tx_hash: '11'.repeat(32), index },
    output: {
      version: 1,
      amount: 1_000n + BigInt(index),
      data,
      commitment,
    },
  }
}

function breakdown(utxos: OutputEntry[]): SweepBreakdown {
  return {
    balance: 100n,
    spendable: 100n,
    mempoolSpent: 0n,
    unsupported: 0n,
    spendableUtxos: utxos,
    ownedV1Outpoints: utxos.map((utxo) => utxo.id),
  }
}

/** The node listing shape wraps the same output with wallet-only flags. */
function listed(value: OutputEntry): WalletOutputEntry {
  return { ...value, spent_in_mempool: false, pending: false }
}

function page(entries: WalletOutputEntry[]) {
  return { items: entries, next_cursor: null }
}

function utxoClient(utxos: (address: string) => OutputEntry[]) {
  const getAddressUtxos = vi.fn(async (address: string) =>
    page(utxos(address).map(listed)),
  )
  return { getAddressUtxos }
}

function walletEntry(
  address: { address: string; data: string },
  index: number,
  txByte: string,
  amount: bigint,
  overrides: {
    version?: number
    spent?: boolean
  } = {},
): WalletOutputEntry {
  return {
    id: { tx_hash: txByte.repeat(32), index },
    output: {
      version: overrides.version ?? 1,
      amount,
      data: address.data,
      commitment: address.address,
    },
    spent_in_mempool: overrides.spent ?? false,
    pending: false,
  }
}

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
    const same = UtxoSweepCache.keyFor(
      ADDRESSES,
      { ...NODE_SCOPE, network: { ...NETWORK_A } },
    )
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
  it('reuses one sweep for a second read inside the TTL', async () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const client = utxoClient((address) =>
      address === ADDRESSES[0]!.address
        ? [entry(0, ADDRESSES[0]!.address, ADDRESSES[0]!.data)]
        : [entry(1, ADDRESSES[1]!.address, ADDRESSES[1]!.data)],
    )

    const first = await readAccountBalance(client, ADDRESSES, undefined, {
      sweepCache: cache,
    })
    const second = await readAccountBalance(client, ADDRESSES, undefined, {
      sweepCache: cache,
    })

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
        page(items.filter((_item, index) =>
          address === ADDRESSES[0]!.address ? index < 4 : index >= 4,
        )),
      ),
    }
    const expectedOwned: OutputId[] = [
      { tx_hash: '11'.repeat(32), index: 0 },
      { tx_hash: '12'.repeat(32), index: 1 },
      { tx_hash: '21'.repeat(32), index: 0 },
      { tx_hash: '22'.repeat(32), index: 1 },
    ]

    const first = await readAccountBalance(client, ADDRESSES, undefined, {
      sweepCache: cache,
      scope: NODE_SCOPE,
    })
    const second = await readAccountBalance(client, ADDRESSES, undefined, {
      sweepCache: cache,
      scope: NODE_SCOPE,
    })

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
    const client = utxoClient((address) => [
      entry(
        0,
        address,
        ADDRESSES.find((item) => item.address === address)?.data ??
          '00'.repeat(32),
      ),
    ])
    const otherNetworkScope: SweepCacheScope = {
      ...NODE_SCOPE,
      profileId: 'node-2',
      network: NETWORK_B,
    }

    await readAccountBalance(client, ADDRESSES, undefined, {
      sweepCache: cache,
      scope: NODE_SCOPE,
    })
    await readAccountBalance(client, ADDRESSES, undefined, {
      sweepCache: cache,
      scope: NODE_SCOPE,
    })
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length)

    await readAccountBalance(client, ADDRESSES, undefined, {
      sweepCache: cache,
      scope: otherNetworkScope,
    })
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length * 2)
  })

  it('reads the node whenever no cache is passed', async () => {
    const client = utxoClient((address) => [
      entry(
        0,
        address,
        ADDRESSES.find((item) => item.address === address)?.data ??
          '00'.repeat(32),
      ),
    ])
    await readAccountBalance(client, ADDRESSES)
    await readAccountBalance(client, ADDRESSES)
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length * 2)
  })

  it('never reuses a sweep after clear', async () => {
    const cache = new UtxoSweepCache({ ttlMs: 10_000 })
    const client = utxoClient((address) => [
      entry(
        0,
        address,
        ADDRESSES.find((item) => item.address === address)?.data ??
          '00'.repeat(32),
      ),
    ])
    await readAccountBalance(client, ADDRESSES, undefined, { sweepCache: cache })
    cache.clear()
    await readAccountBalance(client, ADDRESSES, undefined, { sweepCache: cache })
    expect(client.getAddressUtxos).toHaveBeenCalledTimes(ADDRESSES.length * 2)
  })
})
