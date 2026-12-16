import { describe, expect, it, vi } from 'vitest'

import {
  collectIncomingObservations,
  incomingKey,
  readIncomingObservations,
  readLegacyIncomingObservations,
  type IncomingObservation,
  type IncomingObservationMap,
} from '../../src/features/activity/useWalletActivity'
import {
  INCOMING_ACTIVITY_KEY,
  REVISED_INCOMING_ACTIVITY_KEY,
  type ActivityRecord,
  type CachedBalance,
  type SettingsRepository,
} from '../../src/lib/storage/db'
import type { BoundNodeProfile, NodeProfile } from '../../src/lib/helm/types'
import {
  ACCOUNT,
  NODE_PROFILE,
  makeUtxo,
} from './fixtures'

const NOW = Date.parse('2026-12-03T12:00:00.000Z')
const TX_HASH = '55'.repeat(32)
const OTHER_TX_HASH = '66'.repeat(32)
const OTHER_NETWORK_ID = 'cc'.repeat(32)
const OTHER_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  id: 'node-other',
  name: 'Same genesis other network',
  network: {
    networkId: OTHER_NETWORK_ID,
    genesisHash: NODE_PROFILE.network.genesisHash,
  },
}
const SECOND_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  id: 'node-2',
  name: 'Second profile',
}
const UNBOUND_PROFILE: NodeProfile = {
  ...NODE_PROFILE,
  id: 'node-unbound',
  network: undefined,
}
const REBOUND_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  network: {
    networkId: OTHER_NETWORK_ID,
    genesisHash: NODE_PROFILE.network.genesisHash,
  },
}

function observation(
  overrides: Partial<IncomingObservation> = {},
): IncomingObservation {
  return {
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    accountId: ACCOUNT.id,
    accountAddress: ACCOUNT.address,
    txHash: TX_HASH,
    outputIndex: 0,
    amount: '10',
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function withKey(value: IncomingObservation, key?: string): [string, IncomingObservation] {
  return [
    key ??
      incomingKey(
        value.networkId,
        value.accountId,
        value.txHash,
        value.outputIndex,
      ),
    value,
  ]
}

function scopedCache(
  txByte = '55',
  overrides: Partial<CachedBalance> = {},
  index = 0,
): CachedBalance {
  const utxo = makeUtxo(10n, ACCOUNT.address, txByte, index)
  return {
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    amount: '10',
    spendableAmount: '10',
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [utxo],
    ownedV1Outpoints: [utxo.id],
    fetchedAt: new Date(NOW).toISOString(),
    stale: false,
    epoch: 0,
    ...overrides,
  }
}

function localRecord(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    id: 'activity-1',
    planFingerprint: 'aa'.repeat(32),
    transactionHash: TX_HASH,
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    recipient: 'dd'.repeat(32),
    amount: '1',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function settingsWith(
  values: Record<string, unknown> = {},
): { settings: SettingsRepository; put: ReturnType<typeof vi.fn> } {
  const store: Record<string, unknown> = { ...values }
  const put = vi.fn(async (key: string, value: unknown) => {
    store[key] = value
  })
  const settings = {
    get: vi.fn(async (key: string) => store[key]),
    put,
    update: vi.fn(),
    clear: vi.fn(),
  } as unknown as SettingsRepository
  return { settings, put }
}

describe('incoming activity v2 storage codecs', () => {
  it('reads only canonical v2 keys and values', async () => {
    const valid = observation()
    const map: Record<string, unknown> = Object.fromEntries([
      withKey(valid),
    ])
    map['wrong|key'] = observation({ txHash: OTHER_TX_HASH })
    map[
      incomingKey(
        NODE_PROFILE.network.networkId,
        ACCOUNT.id,
        '77'.repeat(32),
        0,
      )
    ] = observation({ txHash: '77'.repeat(32), networkId: 'CC'.repeat(32) })
    map[
      incomingKey(
        NODE_PROFILE.network.networkId,
        ACCOUNT.id,
        '88'.repeat(32),
        0,
      )
    ] = { ...observation({ txHash: '88'.repeat(32) }), extra: true }
    map[
      incomingKey(
        NODE_PROFILE.network.networkId,
        ACCOUNT.id,
        '99'.repeat(32),
        256,
      )
    ] = observation({ txHash: '99'.repeat(32), outputIndex: 256 })
    map[
      incomingKey(
        NODE_PROFILE.network.networkId,
        ACCOUNT.id,
        'ab'.repeat(32),
        0,
      )
    ] = observation({ txHash: 'ab'.repeat(32), amount: '01' })
    map[
      incomingKey(
        NODE_PROFILE.network.networkId,
        ACCOUNT.id,
        'cd'.repeat(32),
        0,
      )
    ] = observation({ txHash: 'cd'.repeat(32), firstSeenAt: 12 as never })
    const { settings } = settingsWith({ [REVISED_INCOMING_ACTIVITY_KEY]: map })

    await expect(readIncomingObservations(settings)).resolves.toEqual({
      [incomingKey(
        valid.networkId,
        valid.accountId,
        valid.txHash,
        valid.outputIndex,
      )]: valid,
    })
    expect(settings.get).toHaveBeenCalledWith(REVISED_INCOMING_ACTIVITY_KEY)
  })

  it('reads legacy v1 observations unchanged without touching or rewriting them', async () => {
    const legacyEntry = {
      accountId: ACCOUNT.id,
      accountAddress: ACCOUNT.address,
      txHash: TX_HASH,
      outputIndex: 0,
      amount: '5000000',
      firstSeenAt: '2026-12-02T12:00:00.000Z',
    }
    const legacy = {
      [`${ACCOUNT.id}|${TX_HASH}:0`]: legacyEntry,
      invalid: { accountId: ACCOUNT.id },
    }
    const { settings, put } = settingsWith({
      [INCOMING_ACTIVITY_KEY]: legacy,
    })

    await expect(readLegacyIncomingObservations(settings)).resolves.toEqual({
      [`${ACCOUNT.id}|${TX_HASH}:0`]: legacyEntry,
    })
    expect(settings.get).toHaveBeenCalledWith(INCOMING_ACTIVITY_KEY)
    expect(put).not.toHaveBeenCalled()
  })
})

describe('collectIncomingObservations', () => {
  it('records a scoped v2 observation and marks only cached outputs current', () => {
    const cache = scopedCache()
    const key = incomingKey(
      NODE_PROFILE.network.networkId,
      ACCOUNT.id,
      TX_HASH,
      0,
    )
    const { observations, currentKeys } = collectIncomingObservations({
      caches: [cache],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE],
      records: [],
      stored: {},
      now: () => NOW,
    })

    expect(observations).toEqual({
      [key]: {
        nodeProfileId: NODE_PROFILE.id,
        networkId: NODE_PROFILE.network.networkId,
        accountId: ACCOUNT.id,
        accountAddress: ACCOUNT.address,
        txHash: TX_HASH,
        outputIndex: 0,
        amount: '10',
        firstSeenAt: new Date(NOW).toISOString(),
      },
    })
    expect([...currentKeys]).toEqual([key])
  })

  it('ignores legacy unscoped, rebound, unbound, and non-V1 cache rows', () => {
    const unscoped = scopedCache('55', { networkId: undefined })
    const rebound = scopedCache('66', {
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
    })
    const unbound = scopedCache('77', {
      nodeProfileId: 'node-unbound',
      networkId: NODE_PROFILE.network.networkId,
    })
    const nonV1 = scopedCache('88')
    nonV1.utxos = [
      {
        ...nonV1.utxos[0]!,
        output: { ...nonV1.utxos[0]!.output, version: 3 as 1 },
      },
    ]

    const { observations, currentKeys } = collectIncomingObservations({
      caches: [unscoped, rebound, unbound, nonV1],
      accounts: [ACCOUNT],
      profiles: [REBOUND_PROFILE, UNBOUND_PROFILE],
      records: [],
      stored: {},
      now: () => NOW,
    })

    expect(observations).toEqual({})
    expect(currentKeys.size).toBe(0)

    const matchingProfile = collectIncomingObservations({
      caches: [nonV1],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE],
      records: [],
      stored: {},
      now: () => NOW,
    })
    expect(matchingProfile.observations).toEqual({})
    expect(matchingProfile.currentKeys.size).toBe(0)
  })

  it('merges duplicates within a network and keeps the earliest firstSeenAt and existing provenance', () => {
    const storedObservation = observation({
      nodeProfileId: 'profile-original',
      firstSeenAt: '2026-12-01T00:00:00.000Z',
    })
    const stored: IncomingObservationMap = Object.fromEntries([
      withKey(storedObservation),
    ])
    const duplicateFromSecondProfile = scopedCache('55', {
      nodeProfileId: SECOND_PROFILE.id,
    })

    const { observations } = collectIncomingObservations({
      caches: [scopedCache('55'), duplicateFromSecondProfile],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE, SECOND_PROFILE],
      records: [],
      stored,
      now: () => NOW,
    })

    const entries = Object.values(observations)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      nodeProfileId: 'profile-original',
      firstSeenAt: '2026-12-01T00:00:00.000Z',
    })

    const laterStored = observation({
      nodeProfileId: 'profile-original',
      txHash: OTHER_TX_HASH,
      firstSeenAt: '2026-12-05T00:00:00.000Z',
    })
    const { observations: merged } = collectIncomingObservations({
      caches: [scopedCache('66')],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE],
      records: [],
      stored: Object.fromEntries([withKey(laterStored)]),
      now: () => NOW,
    })
    expect(
      merged[
        incomingKey(
          NODE_PROFILE.network.networkId,
          ACCOUNT.id,
          OTHER_TX_HASH,
          0,
        )
      ],
    ).toMatchObject({
      nodeProfileId: 'profile-original',
      firstSeenAt: new Date(NOW).toISOString(),
    })
  })

  it('keeps same tx observations separate across networks and older stored history current-free', () => {
    const otherCache = scopedCache('55', {
      nodeProfileId: OTHER_PROFILE.id,
      networkId: OTHER_NETWORK_ID,
    })
    const history = observation({
      txHash: OTHER_TX_HASH,
      firstSeenAt: '2026-11-01T00:00:00.000Z',
    })
    const { observations, currentKeys } = collectIncomingObservations({
      caches: [scopedCache('55'), otherCache],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE, OTHER_PROFILE],
      records: [],
      stored: Object.fromEntries([withKey(history)]),
      now: () => NOW,
    })

    expect(Object.keys(observations)).toHaveLength(3)
    expect(
      observations[
        incomingKey(
          OTHER_NETWORK_ID,
          ACCOUNT.id,
          TX_HASH,
          0,
        )
      ],
    ).toMatchObject({ nodeProfileId: OTHER_PROFILE.id, networkId: OTHER_NETWORK_ID })
    expect(
      observations[
        incomingKey(
          NODE_PROFILE.network.networkId,
          ACCOUNT.id,
          OTHER_TX_HASH,
          0,
        )
      ],
    ).toMatchObject({ firstSeenAt: history.firstSeenAt })
    expect(
      currentKeys.has(
        incomingKey(
          NODE_PROFILE.network.networkId,
          ACCOUNT.id,
          OTHER_TX_HASH,
          0,
        ),
      ),
    ).toBe(false)
  })

  it('retains at most the 100 newest observations', () => {
    const stored: IncomingObservationMap = {}
    for (let index = 0; index < 100; index += 1) {
      const txHash = index.toString(16).padStart(64, '0')
      const entry = observation({
        txHash,
        firstSeenAt: new Date(
          Date.parse('2026-01-01T00:00:00.000Z') + index * 60_000,
        ).toISOString(),
      })
      stored[
        incomingKey(
          entry.networkId,
          entry.accountId,
          entry.txHash,
          entry.outputIndex,
        )
      ] = entry
    }
    const newest = scopedCache('ff')
    const result = collectIncomingObservations({
      caches: [newest],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE],
      records: [],
      stored,
      now: () => NOW,
    })

    const entries = Object.values(result.observations)
    expect(entries).toHaveLength(100)
    expect(entries.some((entry) => entry.txHash === 'ff'.repeat(32))).toBe(true)
    expect(entries.some((entry) => entry.txHash === '0'.repeat(64))).toBe(false)
    expect(
      result.currentKeys.has(
        incomingKey(
          NODE_PROFILE.network.networkId,
          ACCOUNT.id,
          'ff'.repeat(32),
          0,
        ),
      ),
    ).toBe(true)
  })

  it('suppresses change and matches pending receipts only within the same network', () => {
    const changeCache = scopedCache('55', {}, 1)
    const sameNetwork = collectIncomingObservations({
      caches: [changeCache],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE],
      records: [localRecord()],
      stored: {},
      now: () => NOW,
    })
    expect(sameNetwork.observations).toEqual({})
    expect(sameNetwork.currentKeys.size).toBe(0)

    const legacyRecord = collectIncomingObservations({
      caches: [changeCache],
      accounts: [ACCOUNT],
      profiles: [NODE_PROFILE],
      records: [localRecord({ networkId: undefined })],
      stored: {},
      now: () => NOW,
    })
    expect(Object.keys(legacyRecord.observations)).toHaveLength(1)

    const otherNetworkCache = scopedCache(
      '55',
      { nodeProfileId: OTHER_PROFILE.id, networkId: OTHER_NETWORK_ID },
      1,
    )
    const otherNetwork = collectIncomingObservations({
      caches: [otherNetworkCache],
      accounts: [ACCOUNT],
      profiles: [OTHER_PROFILE],
      records: [localRecord()],
      stored: {},
      now: () => NOW,
    })
    expect(Object.keys(otherNetwork.observations)).toHaveLength(1)
    expect(
      Object.keys(otherNetwork.observations)[0],
    ).toBe(
      incomingKey(OTHER_NETWORK_ID, ACCOUNT.id, TX_HASH, 1),
    )
  })
})
