import { nodeInfo } from '../fixtures/wallet'
import { describe, expect, it, vi } from 'vitest'

import { ZERO_ADDRESS_DATA } from '../../src/lib/helm/address'
import {
  HelmIncompatibleResponseError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
import { toHex } from '../../src/lib/helm/hex'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import { computeTransactionHash } from '../../src/lib/helm/transaction'
import type {
  BoundNodeProfile,
  MempoolEntry,
  OutputId,
} from '../../src/lib/helm/types'
import {
  collectMempoolActivity,
  readBoundMempool,
} from '../../src/lib/workflows/mempool'
import { ACCOUNT, NODE_PROFILE, ZERO_32 } from './fixtures'
import {
  EXTERNAL,
  LATER_PROFILE,
  MEMPOOL_NOW,
  OTHER_NETWORK_ID,
  OTHER_NETWORK_PROFILE,
  activityRecord,
  derivedAccount,
  mempoolCache,
  mempoolEntry,
  nodesOf,
  ordinaryOutput,
  ordinaryTransaction,
  reboundProfile,
  sentEntry,
  sentMempoolEntry,
  txInput,
} from '../fixtures/workflowScenarios'

const NOW = MEMPOOL_NOW
const FOREIGN_KEY = 'ff'.repeat(32)
const DEFAULT_OUTPOINT: OutputId = { tx_hash: '11'.repeat(32), index: 0 }
const INFO: RevisedNodeInfo = nodeInfo()
const hashOf = (entry: MempoolEntry) =>
  toHex(computeTransactionHash(entry.transaction))

function collect(
  overrides: Partial<Parameters<typeof collectMempoolActivity>[0]> = {},
) {
  return collectMempoolActivity({
    nodes: nodesOf([mempoolEntry()]),
    accounts: [ACCOUNT],
    records: [],
    now: NOW,
    ...overrides,
  })
}

describe('readBoundMempool', () => {
  it('probes matching /info before reading the mempool', async () => {
    const calls: string[] = []
    const entries = [mempoolEntry()]
    const client = {
      getInfo: vi.fn(async () => (calls.push('info'), INFO)),
      getMempool: vi.fn(async () => (calls.push('mempool'), entries)),
    }
    await expect(readBoundMempool(client, NODE_PROFILE)).resolves.toBe(entries)
    expect(calls).toEqual(['info', 'mempool'])
  })
  it('allows a matching syncing node to serve its mempool', async () => {
    const entries = [mempoolEntry()]
    const client = {
      getInfo: vi.fn(async () => ({ ...INFO, syncing: true })),
      getMempool: vi.fn(async () => entries),
    }
    await expect(readBoundMempool(client, NODE_PROFILE)).resolves.toBe(entries)
    expect(client.getMempool).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'mismatched network',
      async () => ({ ...INFO, network_id: OTHER_NETWORK_ID }),
      'NODE_MISMATCH',
    ],
    [
      'unreachable',
      async () => {
        throw new HelmTransportError('offline')
      },
      'NODE_UNREACHABLE',
    ],
    [
      'malformed',
      async () => {
        throw new HelmIncompatibleResponseError('bad info')
      },
      'NODE_INCOMPATIBLE',
    ],
  ] as const)(
    'makes zero mempool reads when /info is %s',
    async (_label, getInfo, code) => {
      const getMempool = vi.fn(async () => [mempoolEntry()])
      const client = { getInfo: vi.fn(getInfo), getMempool }
      await expect(
        readBoundMempool(client, NODE_PROFILE),
      ).rejects.toMatchObject({ code })
      expect(getMempool).not.toHaveBeenCalled()
    },
  )
  it('makes zero mempool reads when the profile is unbound', async () => {
    const getMempool = vi.fn(async () => [mempoolEntry()])
    const client = { getInfo: vi.fn(async () => INFO), getMempool }
    const unbound = { ...NODE_PROFILE, network: undefined }
    await expect(
      readBoundMempool(client, unbound as unknown as BoundNodeProfile),
    ).rejects.toMatchObject({ code: 'NODE_UNBOUND' })
    expect(client.getInfo).not.toHaveBeenCalled()
    expect(getMempool).not.toHaveBeenCalled()
  })
})

describe('collectMempoolActivity', () => {
  it('lists a pending incoming payment to one of the account addresses', () => {
    const pending = mempoolEntry({ fee: 3n })
    const [item] = collect({ nodes: nodesOf([pending]) })
    const transactionHash = hashOf(pending)
    expect(item).toMatchObject({
      kind: 'mempool',
      accountId: ACCOUNT.id,
      accountName: ACCOUNT.name,
      direction: 'received',
      transactionHash,
      nodeProfileId: NODE_PROFILE.id,
      amount: '10',
      fee: '3',
      address: ACCOUNT.address,
      at: new Date(NOW).toISOString(),
    })
    expect(item?.id).toBe(
      `mempool|${NODE_PROFILE.id}|${transactionHash}|${ACCOUNT.id}|received`,
    )
  })
  it('lists a pending outgoing payment that spends a known owned V1 outpoint without counting change as income', () => {
    const pending = sentMempoolEntry(
      ACCOUNT.publicKeyHex,
      [ordinaryOutput(40n, EXTERNAL), ordinaryOutput(55n, ACCOUNT.address)],
      5n,
    )
    const [item] = collect({
      nodes: nodesOf([pending]),
      caches: [mempoolCache([DEFAULT_OUTPOINT])],
    })
    expect(item).toMatchObject({
      direction: 'sent',
      amount: '40',
      fee: '5',
      address: EXTERNAL,
      transactionHash: hashOf(pending),
    })
    expect(item?.recipientData).toBeUndefined()
  })
  it('never treats a matching script public key alone as proof of ownership', () => {
    const pending = sentMempoolEntry(ACCOUNT.publicKeyHex, [
      ordinaryOutput(40n, EXTERNAL),
    ])
    expect(
      collect({ nodes: nodesOf([pending]), caches: [mempoolCache([])] }),
    ).toEqual([])
    expect(collect({ nodes: nodesOf([pending]) })).toEqual([])
  })
  it('carries the data tag for a pending payment to a data-tagged address', () => {
    const data = 'ab'.repeat(32)
    const pending = sentMempoolEntry(ACCOUNT.publicKeyHex, [
      ordinaryOutput(25n, EXTERNAL, data),
    ])
    const [item] = collect({
      nodes: nodesOf([pending]),
      caches: [mempoolCache([DEFAULT_OUTPOINT])],
    })
    expect(item).toMatchObject({
      direction: 'sent',
      address: EXTERNAL,
      recipientData: data,
    })
  })
  it('does not duplicate a payment that already has a local sent record in the same network', () => {
    const pending = sentMempoolEntry(ACCOUNT.publicKeyHex, [
      ordinaryOutput(40n, EXTERNAL),
    ])
    const hash = hashOf(pending)
    const items = collect({
      nodes: nodesOf([pending]),
      records: [activityRecord({ transactionHash: hash })],
      caches: [mempoolCache([DEFAULT_OUTPOINT])],
    })
    expect(items).toEqual([])
  })
  it('does not let legacy or other-network sent records suppress pending sent activity', () => {
    const pending = sentMempoolEntry(ACCOUNT.publicKeyHex, [
      ordinaryOutput(40n, EXTERNAL),
    ])
    const hash = hashOf(pending)
    const base = {
      nodes: nodesOf([pending]),
      caches: [mempoolCache([DEFAULT_OUTPOINT])],
    }
    expect(
      collect({
        ...base,
        records: [
          activityRecord({ transactionHash: hash, networkId: undefined }),
        ],
      }),
    ).toHaveLength(1)
    expect(
      collect({
        ...base,
        records: [
          activityRecord({
            transactionHash: hash,
            networkId: OTHER_NETWORK_ID,
          }),
        ],
      }),
    ).toHaveLength(1)
  })
  it('ignores transactions that do not involve an account', () => {
    const pending = mempoolEntry({
      transaction: ordinaryTransaction(
        [txInput(FOREIGN_KEY)],
        [ordinaryOutput(40n, '99'.repeat(32))],
      ),
    })
    expect(collect({ nodes: nodesOf([pending]) })).toEqual([])
  })
  it('ignores a pure self-transfer that has no local record', () => {
    const pending = sentMempoolEntry(ACCOUNT.publicKeyHex, [
      ordinaryOutput(40n, ACCOUNT.address),
    ])
    expect(
      collect({
        nodes: nodesOf([pending]),
        caches: [mempoolCache([DEFAULT_OUTPOINT])],
      }),
    ).toEqual([])
  })
  it('matches derived account addresses by both commitment and data', () => {
    const derivedData = 'ab'.repeat(32)
    const derivedAddress = 'cd'.repeat(32)
    const account = derivedAccount(derivedData, derivedAddress)
    const pending = mempoolEntry({
      transaction: ordinaryTransaction(
        [],
        [ordinaryOutput(12n, derivedAddress, derivedData)],
      ),
    })
    const [item] = collect({ nodes: nodesOf([pending]), accounts: [account] })
    expect(item).toMatchObject({
      direction: 'received',
      amount: '12',
      address: derivedAddress,
    })
  })
  it('keeps entries from different profiles separate and ordered', () => {
    const first = mempoolEntry({
      transaction: ordinaryTransaction(
        [],
        [ordinaryOutput(1n, ACCOUNT.address)],
      ),
    })
    const second = mempoolEntry({
      transaction: ordinaryTransaction(
        [],
        [ordinaryOutput(2n, ACCOUNT.address)],
      ),
    })
    const items = collect({
      nodes: [
        ...nodesOf([first], NODE_PROFILE),
        ...nodesOf([second], LATER_PROFILE),
      ],
    })
    expect(items).toHaveLength(2)
    expect(items.map((item) => item.nodeProfileId).sort()).toEqual([
      NODE_PROFILE.id,
      LATER_PROFILE.id,
    ])
  })
  it('treats the standard zero data tag as owned output data', () => {
    const pending = mempoolEntry({
      transaction: ordinaryTransaction(
        [],
        [ordinaryOutput(7n, ACCOUNT.address, ZERO_ADDRESS_DATA)],
      ),
    })
    expect(collect({ nodes: nodesOf([pending]) })[0]).toMatchObject({
      direction: 'received',
      amount: '7',
    })
  })
  it('supports mixed V1/V3/V4/V255 ordinary outputs and only treats V1 recipients as owned incoming', () => {
    const owned = mempoolEntry({
      transaction: ordinaryTransaction(
        [],
        [
          ordinaryOutput(3n, ACCOUNT.address, ZERO_32, 3),
          ordinaryOutput(4n, ACCOUNT.address, ZERO_32, 4),
          ordinaryOutput(5n, EXTERNAL, ZERO_32, 255),
          ordinaryOutput(10n, ACCOUNT.address, ZERO_32, 1),
        ],
      ),
    })
    const items = collect({ nodes: nodesOf([owned]) })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      direction: 'received',
      amount: '10',
      transactionHash: hashOf(owned),
    })
    const unsupportedOnly = sentMempoolEntry(ACCOUNT.publicKeyHex, [
      ordinaryOutput(1n, ACCOUNT.address, ZERO_32, 3),
      ordinaryOutput(2n, ACCOUNT.address, ZERO_32, 4),
      ordinaryOutput(3n, ACCOUNT.address, ZERO_32, 255),
    ])
    expect(collect({ nodes: nodesOf([unsupportedOnly]) })).toEqual([])
  })
  it('isolates same-genesis different-network profiles for owned outpoints and local records', () => {
    const outpoint: OutputId = { tx_hash: 'aa'.repeat(32), index: 1 }
    const pending = sentEntry([ordinaryOutput(15n, EXTERNAL)], { outpoint })
    const hash = hashOf(pending)
    const rebound: BoundNodeProfile = reboundProfile(
      NODE_PROFILE,
      OTHER_NETWORK_ID,
    )
    expect(
      collect({
        nodes: nodesOf([pending], rebound),
        caches: [
          mempoolCache([outpoint], {
            networkId: NODE_PROFILE.network.networkId,
          }),
        ],
      }),
    ).toEqual([])

    const otherOutpointCache = mempoolCache([outpoint], {
      nodeProfileId: OTHER_NETWORK_PROFILE.id,
      networkId: OTHER_NETWORK_ID,
    })
    const otherNetwork = collect({
      nodes: nodesOf([pending], OTHER_NETWORK_PROFILE),
      records: [
        activityRecord({
          nodeProfileId: OTHER_NETWORK_PROFILE.id,
          networkId: NODE_PROFILE.network.networkId,
          transactionHash: hash,
        }),
      ],
      caches: [otherOutpointCache],
    })
    expect(otherNetwork).toHaveLength(1)
    expect(otherNetwork[0]).toMatchObject({
      direction: 'sent',
      nodeProfileId: OTHER_NETWORK_PROFILE.id,
    })
    expect(
      collect({
        nodes: nodesOf([pending], OTHER_NETWORK_PROFILE),
        records: [
          activityRecord({
            nodeProfileId: OTHER_NETWORK_PROFILE.id,
            networkId: OTHER_NETWORK_ID,
            transactionHash: hash,
          }),
        ],
        caches: [otherOutpointCache],
      }),
    ).toEqual([])
  })
})
