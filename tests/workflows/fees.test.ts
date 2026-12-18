import { nodeInfo } from '../fixtures/wallet'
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
  WalletOutputEntry,
} from '../../src/lib/helm/types'
import {
  applySuggestedFee,
  estimateVsize,
  suggestedFeeFor,
} from '../../src/lib/workflows/fees'
import type {
  ApplySuggestedFeeOptions,
  FeeClient,
} from '../../src/lib/workflows/fees'
import { UtxoSweepCache } from '../../src/lib/workflows/sweep-cache'
import { ACCOUNT, NODE_PROFILE } from './fixtures'
import {
  feeClient,
  feeEstimate,
  utxoPage,
  walletEntry,
} from '../fixtures/workflowScenarios'

const RECIPIENT = 'cc'.repeat(32)
const INFO: RevisedNodeInfo = nodeInfo({ tip_height: 42n })

const client = (
  entries: WalletOutputEntry[],
  estimates: FeeEstimate[],
  info = INFO,
) => feeClient(entries, estimates, info)
const apply = (
  overrides: Partial<ApplySuggestedFeeOptions> & { client: FeeClient },
) =>
  applySuggestedFee({
    account: ACCOUNT,
    nodeProfile: NODE_PROFILE,
    recipient: RECIPIENT,
    amount: 100n,
    ...overrides,
  })

describe('fee estimation', () => {
  it('uses 81 vB per V1 input and 73 vB per output', () => {
    expect(estimateVsize(2, 3)).toBe(BigInt(2 * 81 + 3 * 73))
  })
  it('prefers the node absolute fee, then the ceiling of the rate', () => {
    expect(
      suggestedFeeFor({ suggested_fee: 375n, suggested_fee_rate: 99 }, 250n),
    ).toEqual({ fee: 375n, source: 'node' })
    expect(
      suggestedFeeFor({ suggested_fee: null, suggested_fee_rate: 1.5 }, 250n),
    ).toEqual({ fee: 375n, source: 'ceiling' })
    expect(
      suggestedFeeFor({ suggested_fee: null, suggested_fee_rate: 0 }, 250n),
    ).toEqual({ fee: 0n, source: 'zero' })
    expect(
      suggestedFeeFor(
        { suggested_fee: null, suggested_fee_rate: Number.MAX_VALUE },
        250n,
      ),
    ).toEqual({ fee: MAX_U64, source: 'ceiling' })
  })
  it('applies the node suggested fee for the planned vsize', async () => {
    const fake = client(
      [walletEntry(1000n)],
      [feeEstimate({ suggested_fee: 300n, suggested_fee_rate: 1.5 })],
    )
    const applied = await apply({ client: fake })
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
      getInfo: vi.fn(async () => (calls.push('info'), INFO)),
      getAddressUtxos: vi.fn(
        async () => (calls.push('utxos'), utxoPage([walletEntry(1000n)])),
      ),
      getFeeEstimate: vi.fn(
        async () => (calls.push('fees'), feeEstimate({ suggested_fee: 300n })),
      ),
    }
    await apply({ client: fake })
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
    const applied = await apply({ client: fake })
    expect(applied.inputCount).toBe(2)
    expect(applied.fee).toBe(60n)
    expect(fake.getInfo).toHaveBeenCalledTimes(1)
    expect(fake.getFeeEstimate).toHaveBeenCalledTimes(2)
    expect(fake.getFeeEstimate.mock.calls[1]?.[0]).toBe(estimateVsize(2, 2))
  })
  it('rejects an unbound profile before contacting the node', async () => {
    const fake = client([walletEntry(1000n)], [feeEstimate()])
    const unbound: NodeProfile = { ...NODE_PROFILE, network: undefined }
    await expect(
      apply({ nodeProfile: unbound, client: fake }),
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
    await expect(apply({ client: fake })).rejects.toMatchObject({
      code: 'NODE_MISMATCH',
    })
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
      await expect(apply({ client: fake })).rejects.toMatchObject({ code })
      expect(fake.getAddressUtxos).not.toHaveBeenCalled()
      expect(fake.getFeeEstimate).not.toHaveBeenCalled()
    },
  )
  it('rejects a syncing node before reading UTXOs or fees', async () => {
    const fake = client([walletEntry(1000n)], [feeEstimate()], {
      ...INFO,
      syncing: true,
    })
    await expect(apply({ client: fake })).rejects.toMatchObject({
      code: 'NODE_SYNCING',
    })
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
      network: otherNetwork, // Same ID/URL, different accepted network binding.
    }
    const utxos = vi.fn(async () => utxoPage([walletEntry(1000n)]))
    const makeClient = (info: RevisedNodeInfo): FeeClient => ({
      getInfo: vi.fn(async () => info),
      getAddressUtxos: utxos,
      getFeeEstimate: vi.fn(async () => feeEstimate({ suggested_fee: 300n })),
    })
    await apply({ client: makeClient(INFO), sweepCache })
    await apply({
      nodeProfile: rebound,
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
    const utxos = vi.fn(async () => utxoPage([walletEntry(1000n)]))
    const makeClient = (): FeeClient => ({
      getInfo: vi.fn(async () => INFO),
      getAddressUtxos: utxos,
      getFeeEstimate: vi.fn(async () => feeEstimate({ suggested_fee: 300n })),
    })
    const first = makeClient()
    const second = makeClient()
    await apply({ client: first, sweepCache })
    await apply({ client: second, sweepCache })
    expect(utxos).toHaveBeenCalledTimes(1)
    expect(first.getInfo).toHaveBeenCalledTimes(1)
    expect(second.getInfo).toHaveBeenCalledTimes(1)
  })
  it('does not reuse a sweep when ownership (address data) changes', async () => {
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const otherData = '01'.repeat(32)
    const otherAddress = 'cd'.repeat(32)
    const utxos = vi.fn(async (address: string) =>
      utxoPage([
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
    await apply({ account: baseAccount, client: makeClient(), sweepCache })
    await apply({ account: derivedAccount, client: makeClient(), sweepCache })
    // One call for the base account plus two addresses for the derived account.
    expect(utxos).toHaveBeenCalledTimes(3)
  })
  it('fails when the account has no spendable outputs', async () => {
    const fake = client([], [])
    await expect(apply({ client: fake })).rejects.toThrow(
      /no spendable outputs/i,
    )
  })
})
