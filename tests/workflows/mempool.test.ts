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
  AccountRecord,
  ActivityRecord,
  CachedBalance,
} from '../../src/lib/storage/db'
import type {
  BoundNodeProfile,
  MempoolEntry,
  NodeProfile,
  OrdinaryOutput,
  OrdinaryTransaction,
  OutputId,
} from '../../src/lib/helm/types'
import {
  collectMempoolActivity,
  readBoundMempool,
  type MempoolNodeEntries,
} from '../../src/lib/workflows/mempool'
import { ACCOUNT, NODE_PROFILE, ZERO_32 } from './fixtures'

const NOW = Date.parse('2026-12-08T12:00:00.000Z')
const EXTERNAL = 'cc'.repeat(32)
const FOREIGN_KEY = 'ff'.repeat(32)
const OTHER_NETWORK_ID = 'cc'.repeat(32)
const DEFAULT_OUTPOINT: OutputId = { tx_hash: '11'.repeat(32), index: 0 }
const LATER_PROFILE: NodeProfile = {
  ...NODE_PROFILE,
  id: 'node-2',
  name: 'Other node',
}
const OTHER_NETWORK_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  id: 'node-other-network',
  name: 'Same genesis other network',
  network: {
    networkId: OTHER_NETWORK_ID,
    genesisHash: NODE_PROFILE.network.genesisHash,
  },
}

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 1n,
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

function output(
  amount: bigint,
  commitment: string = EXTERNAL,
  data: string = ZERO_32,
  version = 1,
): OrdinaryOutput {
  return { version, amount, data, commitment }
}

function transaction(
  inputs: OrdinaryTransaction['inputs'],
  outputs: OrdinaryOutput[],
): OrdinaryTransaction {
  return { inputs, outputs }
}

function input(
  publicKey: string,
  outputId: OutputId = DEFAULT_OUTPOINT,
): OrdinaryTransaction['inputs'][number] {
  return {
    output_id: outputId,
    public_key: publicKey,
    witness: '',
    signature: '22'.repeat(64),
  }
}

function entry(overrides: Partial<MempoolEntry> = {}): MempoolEntry {
  return {
    transaction: transaction([], [output(10n, ACCOUNT.address)]),
    fee: 0n,
    ...overrides,
  }
}

function nodesOf(
  entries: MempoolEntry[],
  profile: NodeProfile = NODE_PROFILE,
): MempoolNodeEntries[] {
  return [{ profile, entries }]
}

function cache(
  outpoints: OutputId[] = [],
  overrides: Partial<CachedBalance> = {},
): CachedBalance {
  return {
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    amount: '0',
    spendableAmount: '0',
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [],
    ownedV1Outpoints: outpoints,
    fetchedAt: new Date(NOW).toISOString(),
    stale: false,
    epoch: 0,
    ...overrides,
  }
}

function localRecord(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    id: 'activity-1',
    planFingerprint: 'dd'.repeat(32),
    transactionHash: 'ee'.repeat(32),
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    recipient: EXTERNAL,
    amount: '10',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: '2026-12-08T11:00:00.000Z',
    updatedAt: '2026-12-08T11:00:00.000Z',
    ...overrides,
  }
}

describe('readBoundMempool', () => {
  it('probes matching /info before reading the mempool', async () => {
    const calls: string[] = []
    const entries = [entry()]
    const client = {
      getInfo: vi.fn(async () => {
        calls.push('info')
        return INFO
      }),
      getMempool: vi.fn(async () => {
        calls.push('mempool')
        return entries
      }),
    }

    await expect(readBoundMempool(client, NODE_PROFILE)).resolves.toBe(entries)
    expect(calls).toEqual(['info', 'mempool'])
  })

  it('allows a matching syncing node to serve its mempool', async () => {
    const entries = [entry()]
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
    ['unreachable', async () => {
      throw new HelmTransportError('offline')
    }, 'NODE_UNREACHABLE'],
    ['malformed', async () => {
      throw new HelmIncompatibleResponseError('bad info')
    }, 'NODE_INCOMPATIBLE'],
  ] as const)(
    'makes zero mempool reads when /info is %s',
    async (_label, getInfo, code) => {
      const getMempool = vi.fn(async () => [entry()])
      const client = { getInfo: vi.fn(getInfo), getMempool }

      await expect(
        readBoundMempool(client, NODE_PROFILE),
      ).rejects.toMatchObject({ code })
      expect(getMempool).not.toHaveBeenCalled()
    },
  )

  it('makes zero mempool reads when the profile is unbound', async () => {
    const getMempool = vi.fn(async () => [entry()])
    const client = {
      getInfo: vi.fn(async () => INFO),
      getMempool,
    }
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
    const pending = entry({ fee: 3n })
    const [item] = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [ACCOUNT],
      records: [],
      now: NOW,
    })

    expect(item).toMatchObject({
      kind: 'mempool',
      accountId: ACCOUNT.id,
      accountName: ACCOUNT.name,
      direction: 'received',
      transactionHash: toHex(computeTransactionHash(pending.transaction)),
      nodeProfileId: NODE_PROFILE.id,
      amount: '10',
      fee: '3',
      address: ACCOUNT.address,
      at: new Date(NOW).toISOString(),
    })
    expect(item?.id).toBe(
      `mempool|${NODE_PROFILE.id}|${item?.transactionHash}|${ACCOUNT.id}|received`,
    )
  })

  it('lists a pending outgoing payment that spends a known owned V1 outpoint without counting change as income', () => {
    const pending = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, DEFAULT_OUTPOINT)],
        [output(40n, EXTERNAL), output(55n, ACCOUNT.address)],
      ),
      fee: 5n,
    })
    const [item] = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [ACCOUNT],
      records: [],
      caches: [cache([DEFAULT_OUTPOINT])],
      now: NOW,
    })

    expect(item).toMatchObject({
      direction: 'sent',
      amount: '40',
      fee: '5',
      address: EXTERNAL,
      transactionHash: toHex(computeTransactionHash(pending.transaction)),
    })
    expect(item?.recipientData).toBeUndefined()
  })

  it('never treats a matching script public key alone as proof of ownership', () => {
    const pending = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, DEFAULT_OUTPOINT)],
        [output(40n, EXTERNAL)],
      ),
    })

    expect(
      collectMempoolActivity({
        nodes: nodesOf([pending]),
        accounts: [ACCOUNT],
        records: [],
        caches: [cache([])],
        now: NOW,
      }),
    ).toEqual([])
    expect(
      collectMempoolActivity({
        nodes: nodesOf([pending]),
        accounts: [ACCOUNT],
        records: [],
        now: NOW,
      }),
    ).toEqual([])
  })

  it('carries the data tag for a pending payment to a data-tagged address', () => {
    const data = 'ab'.repeat(32)
    const pending = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, DEFAULT_OUTPOINT)],
        [output(25n, EXTERNAL, data)],
      ),
    })
    const [item] = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [ACCOUNT],
      records: [],
      caches: [cache([DEFAULT_OUTPOINT])],
      now: NOW,
    })

    expect(item).toMatchObject({
      direction: 'sent',
      address: EXTERNAL,
      recipientData: data,
    })
  })

  it('does not duplicate a payment that already has a local sent record in the same network', () => {
    const pending = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, DEFAULT_OUTPOINT)],
        [output(40n, EXTERNAL)],
      ),
    })
    const hash = toHex(computeTransactionHash(pending.transaction))
    const items = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [ACCOUNT],
      records: [localRecord({ transactionHash: hash })],
      caches: [cache([DEFAULT_OUTPOINT])],
      now: NOW,
    })

    expect(items).toEqual([])
  })

  it('does not let legacy or other-network sent records suppress pending sent activity', () => {
    const pending = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, DEFAULT_OUTPOINT)],
        [output(40n, EXTERNAL)],
      ),
    })
    const hash = toHex(computeTransactionHash(pending.transaction))

    const legacy = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [ACCOUNT],
      records: [localRecord({ transactionHash: hash, networkId: undefined })],
      caches: [cache([DEFAULT_OUTPOINT])],
      now: NOW,
    })
    expect(legacy).toHaveLength(1)

    const otherNetwork = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [ACCOUNT],
      records: [
        localRecord({ transactionHash: hash, networkId: OTHER_NETWORK_ID }),
      ],
      caches: [cache([DEFAULT_OUTPOINT])],
      now: NOW,
    })
    expect(otherNetwork).toHaveLength(1)
  })

  it('ignores transactions that do not involve an account', () => {
    const pending = entry({
      transaction: transaction(
        [input(FOREIGN_KEY)],
        [output(40n, '99'.repeat(32))],
      ),
    })

    expect(
      collectMempoolActivity({
        nodes: nodesOf([pending]),
        accounts: [ACCOUNT],
        records: [],
        now: NOW,
      }),
    ).toEqual([])
  })

  it('ignores a pure self-transfer that has no local record', () => {
    const pending = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, DEFAULT_OUTPOINT)],
        [output(40n, ACCOUNT.address)],
      ),
    })

    expect(
      collectMempoolActivity({
        nodes: nodesOf([pending]),
        accounts: [ACCOUNT],
        records: [],
        caches: [cache([DEFAULT_OUTPOINT])],
        now: NOW,
      }),
    ).toEqual([])
  })

  it('matches derived account addresses by both commitment and data', () => {
    const derivedData = 'ab'.repeat(32)
    const derivedAddress = 'cd'.repeat(32)
    const account: AccountRecord = {
      ...ACCOUNT,
      additionalAddresses: [
        {
          id: 'address-2',
          data: derivedData,
          address: derivedAddress,
          index: 2,
          createdAt: '2026-12-08T00:00:00.000Z',
        },
      ],
    }
    const pending = entry({
      transaction: transaction([], [output(12n, derivedAddress, derivedData)]),
    })
    const [item] = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [account],
      records: [],
      now: NOW,
    })

    expect(item).toMatchObject({
      direction: 'received',
      amount: '12',
      address: derivedAddress,
    })
  })

  it('keeps entries from different profiles separate and ordered', () => {
    const first = entry({ transaction: transaction([], [output(1n, ACCOUNT.address)]) })
    const second = entry({ transaction: transaction([], [output(2n, ACCOUNT.address)]) })
    const items = collectMempoolActivity({
      nodes: [
        ...nodesOf([first], NODE_PROFILE),
        ...nodesOf([second], LATER_PROFILE),
      ],
      accounts: [ACCOUNT],
      records: [],
      now: NOW,
    })

    expect(items).toHaveLength(2)
    expect(items.map((item) => item.nodeProfileId).sort()).toEqual([
      NODE_PROFILE.id,
      LATER_PROFILE.id,
    ])
  })

  it('treats the standard zero data tag as owned output data', () => {
    const pending = entry({
      transaction: transaction(
        [],
        [output(7n, ACCOUNT.address, ZERO_ADDRESS_DATA)],
      ),
    })
    const [item] = collectMempoolActivity({
      nodes: nodesOf([pending]),
      accounts: [ACCOUNT],
      records: [],
      now: NOW,
    })

    expect(item).toMatchObject({ direction: 'received', amount: '7' })
  })

  it('supports mixed V1/V3/V4/V255 ordinary outputs and only treats V1 recipients as owned incoming', () => {
    const owned = entry({
      transaction: transaction(
        [],
        [
          output(3n, ACCOUNT.address, ZERO_32, 3),
          output(4n, ACCOUNT.address, ZERO_32, 4),
          output(5n, EXTERNAL, ZERO_32, 255),
          output(10n, ACCOUNT.address, ZERO_32, 1),
        ],
      ),
    })
    const items = collectMempoolActivity({
      nodes: nodesOf([owned]),
      accounts: [ACCOUNT],
      records: [],
      now: NOW,
    })

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      direction: 'received',
      amount: '10',
      transactionHash: toHex(computeTransactionHash(owned.transaction)),
    })

    const unsupportedOnly = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, DEFAULT_OUTPOINT)],
        [
          output(1n, ACCOUNT.address, ZERO_32, 3),
          output(2n, ACCOUNT.address, ZERO_32, 4),
          output(3n, ACCOUNT.address, ZERO_32, 255),
        ],
      ),
    })
    expect(
      collectMempoolActivity({
        nodes: nodesOf([unsupportedOnly]),
        accounts: [ACCOUNT],
        records: [],
        now: NOW,
      }),
    ).toEqual([])
  })

  it('isolates same-genesis different-network profiles for owned outpoints and local records', () => {
    const outpoint: OutputId = { tx_hash: 'aa'.repeat(32), index: 1 }
    const pending = entry({
      transaction: transaction(
        [input(ACCOUNT.publicKeyHex, outpoint)],
        [output(15n, EXTERNAL)],
      ),
    })
    const hash = toHex(computeTransactionHash(pending.transaction))

    const reboundProfile: BoundNodeProfile = {
      ...NODE_PROFILE,
      network: {
        networkId: OTHER_NETWORK_ID,
        genesisHash: NODE_PROFILE.network.genesisHash,
      },
    }
    expect(
      collectMempoolActivity({
        nodes: nodesOf([pending], reboundProfile),
        accounts: [ACCOUNT],
        records: [],
        caches: [cache([outpoint], { networkId: NODE_PROFILE.network.networkId })],
        now: NOW,
      }),
    ).toEqual([])

    const otherOutpointCache = cache([outpoint], {
      nodeProfileId: OTHER_NETWORK_PROFILE.id,
      networkId: OTHER_NETWORK_ID,
    })
    const otherNetwork = collectMempoolActivity({
      nodes: nodesOf([pending], OTHER_NETWORK_PROFILE),
      accounts: [ACCOUNT],
      records: [
        localRecord({
          nodeProfileId: OTHER_NETWORK_PROFILE.id,
          networkId: NODE_PROFILE.network.networkId,
          transactionHash: hash,
        }),
      ],
      caches: [otherOutpointCache],
      now: NOW,
    })
    expect(otherNetwork).toHaveLength(1)
    expect(otherNetwork[0]).toMatchObject({
      direction: 'sent',
      nodeProfileId: OTHER_NETWORK_PROFILE.id,
    })

    expect(
      collectMempoolActivity({
        nodes: nodesOf([pending], OTHER_NETWORK_PROFILE),
        accounts: [ACCOUNT],
        records: [
          localRecord({
            nodeProfileId: OTHER_NETWORK_PROFILE.id,
            networkId: OTHER_NETWORK_ID,
            transactionHash: hash,
          }),
        ],
        caches: [otherOutpointCache],
        now: NOW,
      }),
    ).toEqual([])
  })
})
