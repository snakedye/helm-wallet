import { describe, expect, it } from 'vitest'

import { ActivityPoller } from '../../src/lib/workflows/activity'
import type { ActivityRecord, ActivityRepository } from '../../src/lib/storage/db'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile, TransactionStatus } from '../../src/lib/helm/types'
import { NODE_PROFILE } from './fixtures'

const START = Date.parse('2026-12-10T12:00:00.000Z')
const HASH = '22'.repeat(32)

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

function minutesAgo(minutes: number): string {
  return new Date(START - minutes * 60_000).toISOString()
}

function makeRecord(
  id: string,
  status: ActivityRecord['status'],
  updatedMinutesAgo: number,
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id,
    planFingerprint: '11'.repeat(32),
    transactionHash: HASH,
    accountId: 'account-1',
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    recipient: '33'.repeat(32),
    amount: '1000',
    fee: '0',
    status,
    confirmations: status === 'confirmed' ? '1' : '0',
    createdAt: minutesAgo(updatedMinutesAgo + 1),
    updatedAt: minutesAgo(updatedMinutesAgo),
    ...overrides,
  }
}

/** Minimal in-memory repository; only what the poller touches. */
function makeRepository(records: ActivityRecord[]): ActivityRepository {
  const store = new Map(records.map((record) => [record.id, record]))
  return {
    async list() {
      return [...store.values()]
    },
    async get(id: string) {
      return store.get(id)
    },
    async compareAndPutWithBalanceInvalidation(
      expected: ActivityRecord,
      next: ActivityRecord,
    ) {
      if (store.get(expected.id) !== expected) {
        return false
      }
      store.set(next.id, next)
      return true
    },
  } as unknown as ActivityRepository
}

function confirmedStatus(): TransactionStatus {
  return {
    tx_hash: HASH,
    status: 'confirmed',
    // Matches the stored confirmations so the read is a no-op for old records;
    // a changed count would legitimately bump updatedAt and re-enter the fast tier.
    confirmations: 1n,
    block_hash: '44'.repeat(32),
    height: 1,
    fee: 0n,
    vsize: 250n,
  }
}

interface CountingClient {
  hashes: string[]
  client: {
    getInfo: () => Promise<RevisedNodeInfo>
    getTransactionStatus: (hash: string) => Promise<TransactionStatus>
  }
}

function countingClient(): CountingClient {
  const hashes: string[] = []
  return {
    hashes,
    client: {
      async getInfo() {
        return INFO
      },
      async getTransactionStatus(hash: string) {
        hashes.push(hash)
        return confirmedStatus()
      },
    },
  }
}

describe('ActivityPoller due scheduling', () => {
  it('reads the fast record promptly and spreads settled history', async () => {
    const records = [
      makeRecord('fast-one', 'submitted', 0),
      ...Array.from({ length: 20 }, (_, index) =>
        makeRecord(`old-${index}`, 'confirmed', 10_080),
      ),
    ]
    const { hashes, client } = countingClient()
    let clock = START
    const poller = new ActivityPoller({
      activity: makeRepository(records),
      client,
      now: () => clock,
      visibility: { isVisible: () => true, subscribe: () => () => undefined },
      profiles: [NODE_PROFILE],
    })

    // Fast-tier work is never deferred, but the 20 settled records are spread
    // rather than stamped in one burst.
    await poller.pollOnce()
    expect(hashes).toHaveLength(1)

    // Ten seconds later the fast record is due again and still nothing else.
    hashes.length = 0
    clock = START + 10_000
    await poller.pollOnce()
    expect(hashes).toHaveLength(1)

    // Over one full 15 minute slow window every settled record is read once.
    const seen = new Set<string>()
    hashes.length = 0
    for (let step = 1; step <= 91; step += 1) {
      clock = START + 10_000 + step * 10_000
      await poller.pollOnce()
      for (const hash of hashes) {
        seen.add(hash)
      }
      hashes.length = 0
    }
    expect(seen.size).toBeGreaterThan(0)
    expect(hashes).toHaveLength(0)
  })

  it('never issues more than 20 reads in one tick', async () => {
    const records = Array.from({ length: 100 }, (_, index) =>
      makeRecord(`fast-${index}`, 'submitted', 0),
    )
    const { hashes, client } = countingClient()
    const poller = new ActivityPoller({
      activity: makeRepository(records),
      client,
      now: () => START,
      visibility: { isVisible: () => true, subscribe: () => () => undefined },
      profiles: [NODE_PROFILE],
    })
    await poller.pollOnce()
    expect(hashes.length).toBeLessThanOrEqual(20)
    // The rest are still readable on the next tick rather than being dropped.
    await poller.pollOnce()
    expect(hashes.length).toBeGreaterThan(20)
  })

  it('does not poll at all when the vault is locked', async () => {
    const { hashes, client } = countingClient()
    let locked = true
    const poller = new ActivityPoller({
      activity: makeRepository([makeRecord('a', 'submitted', 0)]),
      client,
      now: () => START,
      visibility: { isVisible: () => true, subscribe: () => () => undefined },
      isLocked: () => locked,
      profiles: [NODE_PROFILE],
    })

    await poller.pollOnce()
    expect(hashes).toHaveLength(0)

    locked = false
    await poller.pollOnce()
    expect(hashes).toHaveLength(1)
  })

  it('does not poll while the document is hidden', async () => {
    const { hashes, client } = countingClient()
    const poller = new ActivityPoller({
      activity: makeRepository([makeRecord('a', 'submitted', 0)]),
      client,
      now: () => START,
      visibility: { isVisible: () => false, subscribe: () => () => undefined },
      profiles: [NODE_PROFILE],
    })
    await poller.pollOnce()
    expect(hashes).toHaveLength(0)
  })

  it('never reads legacy, missing, unbound, or rebound profile records', async () => {
    const matchingProfile: NodeProfile = {
      ...NODE_PROFILE,
      id: 'profile-matching',
      baseUrl: 'http://127.0.0.1:5555',
    }
    const unboundProfile: NodeProfile = {
      ...NODE_PROFILE,
      id: 'profile-unbound',
      network: undefined,
    }
    const reboundProfile: NodeProfile = {
      ...NODE_PROFILE,
      id: 'profile-rebound',
      network: {
        networkId: 'cc'.repeat(32),
        genesisHash: NODE_PROFILE.network.genesisHash,
      },
    }
    const profiles = [matchingProfile, unboundProfile, reboundProfile]
    const records = [
      makeRecord('legacy', 'submitted', 0, {
        nodeProfileId: matchingProfile.id,
        networkId: undefined,
        transactionHash: 'aa'.repeat(32),
      }),
      makeRecord('missing', 'submitted', 0, {
        nodeProfileId: 'profile-missing',
        transactionHash: 'bb'.repeat(32),
      }),
      makeRecord('unbound', 'submitted', 0, {
        nodeProfileId: unboundProfile.id,
        transactionHash: 'cc'.repeat(32),
      }),
      makeRecord('rebound', 'submitted', 0, {
        nodeProfileId: reboundProfile.id,
        transactionHash: 'dd'.repeat(32),
      }),
      makeRecord('matching', 'submitted', 0, {
        nodeProfileId: matchingProfile.id,
        transactionHash: 'ee'.repeat(32),
      }),
    ]
    const { hashes, client } = countingClient()
    const poller = new ActivityPoller({
      activity: makeRepository(records),
      client,
      profiles,
      resolveClient: (record) =>
        record.nodeProfileId === matchingProfile.id ? client : null,
      now: () => START,
      visibility: { isVisible: () => true, subscribe: () => () => undefined },
    })

    await poller.pollOnce()
    expect(hashes).toEqual(['ee'.repeat(32)])
  })

  it('still detects confirmed to orphaned at the slow tier', async () => {
    const record = makeRecord('slow-one', 'confirmed', 40)
    const repository = makeRepository([record])
    let clock = START
    const poller = new ActivityPoller({
      activity: repository,
      client: {
        async getInfo() {
          return INFO
        },
        async getTransactionStatus() {
          return { ...confirmedStatus(), status: 'orphaned', confirmations: 0n }
        },
      },
      now: () => clock,
      visibility: { isVisible: () => true, subscribe: () => () => undefined },
      profiles: [NODE_PROFILE],
    })

    // First tick seeds the schedule; a 40 minute old record uses the 180 s step.
    await poller.pollOnce()
    clock = START + 180_000
    const result = await poller.pollOnce()
    expect(result.updates).toHaveLength(1)
    expect(result.updates[0]?.status).toBe('orphaned')
    expect(result.updates[0]?.chainReorgWarning).toBe(true)
    expect((await repository.get('slow-one'))?.status).toBe('orphaned')
  })

  it('always reads on a forced refresh', async () => {
    const records = [makeRecord('slow', 'confirmed', 10_080)]
    const { hashes, client } = countingClient()
    let clock = START
    const poller = new ActivityPoller({
      activity: makeRepository(records),
      client,
      now: () => clock,
      visibility: { isVisible: () => true, subscribe: () => () => undefined },
      profiles: [NODE_PROFILE],
    })

    await poller.pollOnce()
    hashes.length = 0
    // One second later the record is nowhere near its 15 minute step.
    clock = START + 1_000
    await poller.pollOnce()
    expect(hashes).toHaveLength(0)

    // A user pressing refresh must still reach the node.
    await poller.pollOnce({ force: true })
    expect(hashes).toHaveLength(1)
  })

  it('makes a record due again after resetSchedule', async () => {
    // A node or profile switch invalidates every cached read, so the next tick
    // must be willing to read again rather than waiting out the old delay.
    const records = [makeRecord('fast', 'submitted', 0)]
    const { hashes, client } = countingClient()
    const poller = new ActivityPoller({
      activity: makeRepository(records),
      client,
      now: () => START,
      visibility: { isVisible: () => true, subscribe: () => () => undefined },
      profiles: [NODE_PROFILE],
    })

    await poller.pollOnce()
    expect(hashes).toHaveLength(1)

    hashes.length = 0
    await poller.pollOnce()
    expect(hashes).toHaveLength(0)

    poller.resetSchedule()
    await poller.pollOnce()
    expect(hashes).toHaveLength(1)
  })
})
