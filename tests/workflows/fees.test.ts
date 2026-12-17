import { describe, expect, it, vi } from 'vitest'

import {
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
import { MAX_U64 } from '../../src/lib/helm/hex'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type {
  FeeEstimate,
  NodeProfile,
  UtxoPage,
  WalletOutputEntry,
} from '../../src/lib/helm/types'
import {
  applySuggestedFee,
  estimateVsize,
  suggestedFeeFor,
} from '../../src/lib/workflows/fees'
import type { FeeClient } from '../../src/lib/workflows/fees'
import { UtxoSweepCache } from '../../src/lib/workflows/sweep-cache'
import { ACCOUNT, NODE_PROFILE, makeUtxo } from './fixtures'

const ZERO_32 = '00'.repeat(32)
const RECIPIENT = 'cc'.repeat(32)

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 42n,
  profile: 'helm-revised-pilot-v1',
  network_id: NODE_PROFILE.network.networkId,
  genesis_hash: NODE_PROFILE.network.genesisHash,
  initial_supply: 1_000_000n,
  cumulative_work: 0n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 1_000_000n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: [],
}

function page(entries: WalletOutputEntry[]): UtxoPage {
  return { items: entries, next_cursor: null }
}

function walletEntry(
  amount: bigint,
  index = 0,
  overrides: Partial<WalletOutputEntry['output']> & { spent?: boolean } = {},
): WalletOutputEntry {
  const entry = makeUtxo(amount, ACCOUNT.address, '11', index)
  return {
    id: entry.id,
    output: {
      version: overrides.version ?? 1,
      amount,
      data: overrides.data ?? ZERO_32,
      commitment: overrides.commitment ?? ACCOUNT.address,
    },
    spent_in_mempool: overrides.spent ?? false,
    pending: false,
  }
}

function feeEstimate(overrides: Partial<FeeEstimate> = {}): FeeEstimate {
  return {
    mempool_size: 1,
    mempool_vsize: 200n,
    min_fee_rate: 0,
    median_fee_rate: 1,
    max_fee_rate: 2,
    suggested_fee_rate: 1,
    suggested_fee: null,
    ...overrides,
  }
}

function client(
  entries: WalletOutputEntry[],
  estimates: FeeEstimate[],
  info: RevisedNodeInfo = INFO,
): FeeClient & {
  getInfo: ReturnType<typeof vi.fn>
  getAddressUtxos: ReturnType<typeof vi.fn>
  getFeeEstimate: ReturnType<typeof vi.fn>
} {
  return {
    getInfo: vi.fn(async () => info),
    getAddressUtxos: vi.fn(async () => page(entries)),
    getFeeEstimate: vi.fn(async () => {
      const next = estimates.shift()
      if (next === undefined) {
        throw new Error('unexpected fee request')
      }
      return next
    }),
  }
}

describe('fee estimation', () => {
  it('uses 81 vB per V1 input and 73 vB per output', () => {
    expect(estimateVsize(2, 3)).toBe(BigInt(2 * 81 + 3 * 73))
  })

  it('prefers the node absolute fee, then the ceiling of the rate', () => {
    expect(
      suggestedFeeFor(
        { suggested_fee: 375n, suggested_fee_rate: 99 },
        250n,
      ),
    ).toEqual({ fee: 375n, source: 'node' })
    expect(
      suggestedFeeFor(
        { suggested_fee: null, suggested_fee_rate: 1.5 },
        250n,
      ),
    ).toEqual({ fee: 375n, source: 'ceiling' })
    expect(
      suggestedFeeFor(
        { suggested_fee: null, suggested_fee_rate: 0 },
        250n,
      ),
    ).toEqual({ fee: 0n, source: 'zero' })
    expect(
      suggestedFeeFor(
        { suggested_fee: null, suggested_fee_rate: Number.MAX_VALUE },
        250n,
      ),
    ).toEqual({ fee: MAX_U64, source: 'ceiling' })
  })

  it('applies the node suggested fee for the planned vsize', async () => {
    const fake = client([walletEntry(1000n)], [
      feeEstimate({ suggested_fee: 300n, suggested_fee_rate: 1.5 }),
    ])

    const applied = await applySuggestedFee({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: fake,
    })

    expect(applied).toMatchObject({
      fee: 300n,
      source: 'node',
      inputCount: 1,
      outputCount: 2,
      vsize: estimateVsize(1, 2),
    })
  })

  it('checks fresh bound info before UTXO and fee pages and reuses it in one read cycle', async () => {
    const calls: string[] = []
    const fake: FeeClient = {
      getInfo: vi.fn(async () => {
        calls.push('info')
        return INFO
      }),
      getAddressUtxos: vi.fn(async () => {
        calls.push('utxos')
        return page([walletEntry(1000n)])
      }),
      getFeeEstimate: vi.fn(async () => {
        calls.push('fees')
        return feeEstimate({ suggested_fee: 300n })
      }),
    }

    await applySuggestedFee({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: fake,
    })

    expect(calls).toEqual(['info', 'utxos', 'fees'])
    expect(fake.getInfo).toHaveBeenCalledTimes(1)
  })

  it('recomputes once when the fee changes the selected input count', async () => {
    const fake = client(
      [walletEntry(100n, 0), walletEntry(100n, 1)],
      [
        feeEstimate({ suggested_fee: 50n }),
        feeEstimate({ suggested_fee: 60n, suggested_fee_rate: 0.2 }),
      ],
    )

    const applied = await applySuggestedFee({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: fake,
    })

    expect(applied.inputCount).toBe(2)
    expect(applied.fee).toBe(60n)
    expect(fake.getInfo).toHaveBeenCalledTimes(1)
    expect(fake.getFeeEstimate).toHaveBeenCalledTimes(2)
    expect(fake.getFeeEstimate.mock.calls[1]?.[0]).toBe(
      estimateVsize(2, 2),
    )
  })

  it('rejects an unbound profile before contacting the node', async () => {
    const fake = client([walletEntry(1000n)], [feeEstimate()])
    const unbound: NodeProfile = {
      ...NODE_PROFILE,
      network: undefined,
    }

    await expect(
      applySuggestedFee({
        account: ACCOUNT,
        nodeProfile: unbound,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
      }),
    ).rejects.toMatchObject({ code: 'NODE_UNBOUND' })
    expect(fake.getInfo).not.toHaveBeenCalled()
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
    expect(fake.getFeeEstimate).not.toHaveBeenCalled()
  })

  it('rejects mismatched network identity before reading UTXOs or fees', async () => {
    const fake = client([walletEntry(1000n)], [feeEstimate()], {
      ...INFO,
      network_id: 'ff'.repeat(32),
    })

    await expect(
      applySuggestedFee({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
      }),
    ).rejects.toMatchObject({ code: 'NODE_MISMATCH' })
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
    expect(fake.getFeeEstimate).not.toHaveBeenCalled()
  })

  it.each([
    ['transport', new HelmTransportError('offline'), 'NODE_UNREACHABLE'],
    [
      'incompatible',
      new HelmIncompatibleResponseError('bad info'),
      'NODE_INCOMPATIBLE',
    ],
    ['HTTP error', new HelmHttpError(503, 'unavailable'), 'NODE_INCOMPATIBLE'],
  ])(
    'maps a %s /info failure before reading UTXOs or fees',
    async (_label, error, code) => {
      const fake = client([walletEntry(1000n)], [feeEstimate()])
      fake.getInfo.mockRejectedValueOnce(error)

      await expect(
        applySuggestedFee({
          account: ACCOUNT,
          nodeProfile: NODE_PROFILE,
          recipient: RECIPIENT,
          amount: 100n,
          client: fake,
        }),
      ).rejects.toMatchObject({ code })
      expect(fake.getAddressUtxos).not.toHaveBeenCalled()
      expect(fake.getFeeEstimate).not.toHaveBeenCalled()
    },
  )

  it('rejects a syncing node before reading UTXOs or fees', async () => {
    const fake = client([walletEntry(1000n)], [feeEstimate()], {
      ...INFO,
      syncing: true,
    })

    await expect(
      applySuggestedFee({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
      }),
    ).rejects.toMatchObject({ code: 'NODE_SYNCING' })
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
    expect(fake.getFeeEstimate).not.toHaveBeenCalled()
  })

  it('never shares a sweep across profiles rebound to another network', async () => {
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const otherNetwork = {
      networkId: 'ff'.repeat(32),
      genesisHash: NODE_PROFILE.network.genesisHash,
    }
    const rebound: NodeProfile = {
      ...NODE_PROFILE,
      // Same profile ID and URL, but a different accepted network binding.
      network: otherNetwork,
    }
    const utxos = vi.fn(async () => page([walletEntry(1000n)]))
    const makeClient = (info: RevisedNodeInfo): FeeClient => ({
      getInfo: vi.fn(async () => info),
      getAddressUtxos: utxos,
      getFeeEstimate: vi.fn(async () => feeEstimate({ suggested_fee: 300n })),
    })

    await applySuggestedFee({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: makeClient(INFO),
      sweepCache,
    })
    await applySuggestedFee({
      account: ACCOUNT,
      nodeProfile: rebound,
      recipient: RECIPIENT,
      amount: 100n,
      client: makeClient({
        ...INFO,
        network_id: otherNetwork.networkId,
        genesis_hash: otherNetwork.genesisHash,
      }),
      sweepCache,
    })

    expect(utxos).toHaveBeenCalledTimes(2)
  })

  it('reuses a sweep for the same bound profile while still checking fresh info', async () => {
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const utxos = vi.fn(async () => page([walletEntry(1000n)]))
    const makeClient = (): FeeClient => ({
      getInfo: vi.fn(async () => INFO),
      getAddressUtxos: utxos,
      getFeeEstimate: vi.fn(async () => feeEstimate({ suggested_fee: 300n })),
    })
    const first = makeClient()
    const second = makeClient()

    await applySuggestedFee({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: first,
      sweepCache,
    })
    await applySuggestedFee({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: second,
      sweepCache,
    })

    expect(utxos).toHaveBeenCalledTimes(1)
    expect(first.getInfo).toHaveBeenCalledTimes(1)
    expect(second.getInfo).toHaveBeenCalledTimes(1)
  })

  it('does not reuse a sweep when ownership (address data) changes', async () => {
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const otherData = '01'.repeat(32)
    const otherAddress = 'cd'.repeat(32)
    const utxos = vi.fn(async (address: string) =>
      page([
        address === ACCOUNT.address
          ? walletEntry(1000n)
          : walletEntry(1000n, 0, {
              data: otherData,
              commitment: otherAddress,
            }),
      ]),
    )
    const makeClient = (): FeeClient => ({
      getInfo: vi.fn(async () => INFO),
      getAddressUtxos: utxos,
      getFeeEstimate: vi.fn(async () => feeEstimate({ suggested_fee: 300n })),
    })
    const baseAccount = {
      id: ACCOUNT.id,
      address: ACCOUNT.address,
      additionalAddresses: [],
    }
    const derivedAccount = {
      ...baseAccount,
      additionalAddresses: [
        {
          id: 'derived',
          data: otherData,
          address: otherAddress,
          createdAt: ACCOUNT.createdAt,
        },
      ],
    }

    await applySuggestedFee({
      account: baseAccount,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: makeClient(),
      sweepCache,
    })
    await applySuggestedFee({
      account: derivedAccount,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: makeClient(),
      sweepCache,
    })

    // One call for the base account plus two addresses for the derived account.
    expect(utxos).toHaveBeenCalledTimes(3)
  })

  it('fails when the account has no spendable outputs', async () => {
    const fake = client([], [])

    await expect(
      applySuggestedFee({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
      }),
    ).rejects.toThrow(/no spendable outputs/i)
  })
})
