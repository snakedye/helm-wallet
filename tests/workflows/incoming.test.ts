import { describe, expect, it } from 'vitest'

import {
  collectIncomingObservations,
  incomingKey,
  readIncomingObservations,
  readLegacyIncomingObservations,
  type IncomingObservationMap,
} from '../../src/features/activity/useWalletActivity'
import {
  INCOMING_ACTIVITY_KEY,
  REVISED_INCOMING_ACTIVITY_KEY,
} from '../../src/lib/storage/db'
import { ACCOUNT, NODE_PROFILE } from './fixtures'
import {
  INCOMING_NOW,
  INCOMING_OTHER_PROFILE,
  INCOMING_TX_HASH,
  OTHER_NETWORK_ID,
  OTHER_TX_HASH,
  REBOUND_PROFILE,
  SECOND_PROFILE,
  UNBOUND_PROFILE,
  incomingRecord,
  observation,
  scopedIncomingCache,
  settingsWith,
  withObservationKey,
} from '../fixtures/workflowScenarios'

const NOW = INCOMING_NOW
const TX_HASH = INCOMING_TX_HASH
const networkId = NODE_PROFILE.network.networkId
const key = (netId: string, txHash = TX_HASH, index = 0) =>
  incomingKey(netId, ACCOUNT.id, txHash, index)

function collect(
  overrides: Partial<Parameters<typeof collectIncomingObservations>[0]> = {},
) {
  return collectIncomingObservations({
    caches: [scopedIncomingCache()],
    accounts: [ACCOUNT],
    profiles: [NODE_PROFILE],
    records: [],
    stored: {},
    now: () => NOW,
    ...overrides,
  })
}

describe('incoming activity v2 storage codecs', () => {
  it('reads only canonical v2 keys and values', async () => {
    const valid = observation()
    const map: Record<string, unknown> = {
      [withObservationKey(valid)[0]]: valid,
      'wrong|key': observation({ txHash: OTHER_TX_HASH }),
    }
    function addInvalid(
      byte: string,
      overrides: Record<string, unknown>,
      index = 0,
    ) {
      const txHash = byte.repeat(32)
      map[incomingKey(networkId, ACCOUNT.id, txHash, index)] = {
        ...observation({ txHash, outputIndex: index }),
        ...overrides,
      }
    }
    addInvalid('77', { networkId: 'CC'.repeat(32) })
    addInvalid('88', { extra: true })
    addInvalid('99', {}, 256)
    addInvalid('ab', { amount: '01' })
    addInvalid('cd', { firstSeenAt: 12 })
    const { settings } = settingsWith({ [REVISED_INCOMING_ACTIVITY_KEY]: map })

    await expect(readIncomingObservations(settings)).resolves.toEqual({
      [key(valid.networkId, valid.txHash, valid.outputIndex)]: valid,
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
    const { settings, put } = settingsWith({ [INCOMING_ACTIVITY_KEY]: legacy })

    await expect(readLegacyIncomingObservations(settings)).resolves.toEqual({
      [`${ACCOUNT.id}|${TX_HASH}:0`]: legacyEntry,
    })
    expect(settings.get).toHaveBeenCalledWith(INCOMING_ACTIVITY_KEY)
    expect(put).not.toHaveBeenCalled()
  })
})

describe('collectIncomingObservations', () => {
  it('records a scoped v2 observation and marks only cached outputs current', () => {
    const { observations, currentKeys } = collect()
    expect(observations).toEqual({
      [key(networkId)]: {
        nodeProfileId: NODE_PROFILE.id,
        networkId,
        accountId: ACCOUNT.id,
        accountAddress: ACCOUNT.address,
        txHash: TX_HASH,
        outputIndex: 0,
        amount: '10',
        firstSeenAt: new Date(NOW).toISOString(),
      },
    })
    expect([...currentKeys]).toEqual([key(networkId)])
  })
  it('ignores legacy unscoped, rebound, unbound, and non-V1 cache rows', () => {
    const unscoped = scopedIncomingCache('55', { networkId: undefined })
    const rebound = scopedIncomingCache('66', {
      nodeProfileId: NODE_PROFILE.id,
      networkId,
    })
    const unbound = scopedIncomingCache('77', {
      nodeProfileId: UNBOUND_PROFILE.id,
      networkId,
    })
    const nonV1 = scopedIncomingCache('88')
    nonV1.utxos = [
      {
        ...nonV1.utxos[0]!,
        output: { ...nonV1.utxos[0]!.output, version: 3 as 1 },
      },
    ]

    const result = collect({
      caches: [unscoped, rebound, unbound, nonV1],
      profiles: [REBOUND_PROFILE, UNBOUND_PROFILE],
    })
    expect(result.observations).toEqual({})
    expect(result.currentKeys.size).toBe(0)

    const matchingProfile = collect({
      caches: [nonV1],
      profiles: [NODE_PROFILE],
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
      withObservationKey(storedObservation),
    ])
    const duplicate = scopedIncomingCache('55', {
      nodeProfileId: SECOND_PROFILE.id,
    })
    const { observations } = collect({
      caches: [scopedIncomingCache('55'), duplicate],
      profiles: [NODE_PROFILE, SECOND_PROFILE],
      stored,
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
    const { observations: merged } = collect({
      caches: [scopedIncomingCache('66')],
      stored: Object.fromEntries([withObservationKey(laterStored)]),
    })
    expect(merged[key(networkId, OTHER_TX_HASH, 0)]).toMatchObject({
      nodeProfileId: 'profile-original',
      firstSeenAt: new Date(NOW).toISOString(),
    })
  })
  it('keeps same tx observations separate across networks and older stored history current-free', () => {
    const otherCache = scopedIncomingCache('55', {
      nodeProfileId: INCOMING_OTHER_PROFILE.id,
      networkId: OTHER_NETWORK_ID,
    })
    const history = observation({
      txHash: OTHER_TX_HASH,
      firstSeenAt: '2026-11-01T00:00:00.000Z',
    })
    const { observations, currentKeys } = collect({
      caches: [scopedIncomingCache('55'), otherCache],
      profiles: [NODE_PROFILE, INCOMING_OTHER_PROFILE],
      stored: Object.fromEntries([withObservationKey(history)]),
    })
    expect(Object.keys(observations)).toHaveLength(3)
    expect(observations[key(OTHER_NETWORK_ID, TX_HASH, 0)]).toMatchObject({
      nodeProfileId: INCOMING_OTHER_PROFILE.id,
      networkId: OTHER_NETWORK_ID,
    })
    expect(observations[key(networkId, OTHER_TX_HASH, 0)]).toMatchObject({
      firstSeenAt: history.firstSeenAt,
    })
    expect(currentKeys.has(key(networkId, OTHER_TX_HASH, 0))).toBe(false)
  })
  it('retains at most the 100 newest observations', () => {
    const stored: IncomingObservationMap = {}
    for (let index = 0; index < 100; index += 1) {
      const txHash = index.toString(16).padStart(64, '0')
      const firstSeenAt = new Date(
        Date.parse('2026-01-01T00:00:00.000Z') + index * 60_000,
      )
      const entry = observation({
        txHash,
        firstSeenAt: firstSeenAt.toISOString(),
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
    const result = collect({ caches: [scopedIncomingCache('ff')], stored })
    const entries = Object.values(result.observations)
    expect(entries).toHaveLength(100)
    expect(entries.some((entry) => entry.txHash === 'ff'.repeat(32))).toBe(true)
    expect(entries.some((entry) => entry.txHash === '0'.repeat(64))).toBe(false)
    expect(result.currentKeys.has(key(networkId, 'ff'.repeat(32), 0))).toBe(
      true,
    )
  })
  it('suppresses change and matches pending receipts only within the same network', () => {
    const changeCache = scopedIncomingCache('55', {}, 1)
    const sameNetwork = collect({
      caches: [changeCache],
      records: [incomingRecord()],
    })
    expect(sameNetwork.observations).toEqual({})
    expect(sameNetwork.currentKeys.size).toBe(0)

    const legacyRecord = collect({
      caches: [changeCache],
      records: [incomingRecord({ networkId: undefined })],
    })
    expect(Object.keys(legacyRecord.observations)).toHaveLength(1)

    const otherNetworkCache = scopedIncomingCache(
      '55',
      { nodeProfileId: INCOMING_OTHER_PROFILE.id, networkId: OTHER_NETWORK_ID },
      1,
    )
    const otherNetwork = collect({
      caches: [otherNetworkCache],
      profiles: [INCOMING_OTHER_PROFILE],
      records: [incomingRecord()],
    })
    expect(Object.keys(otherNetwork.observations)).toHaveLength(1)
    expect(Object.keys(otherNetwork.observations)[0]).toBe(
      key(OTHER_NETWORK_ID, TX_HASH, 1),
    )
  })
})
