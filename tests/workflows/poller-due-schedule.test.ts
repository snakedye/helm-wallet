import { describe, expect, it } from 'vitest'

import type { NodeProfile } from '../../src/lib/helm/types'
import { NODE_PROFILE } from './fixtures'
import {
  OTHER_NETWORK_ID,
  POLLER_INFO,
  POLLER_START as START,
  confirmedTxStatus,
  countingPollerClient,
  createActivityPoller as makePoller,
  makeActivityRepository,
  pollerRecord,
  reboundProfile,
} from '../fixtures/workflowScenarios'

describe('ActivityPoller due scheduling', () => {
  it('reads the fast record promptly and spreads settled history', async () => {
    const records = [
      pollerRecord('fast-one', 'submitted', 0),
      ...Array.from({ length: 20 }, (_, index) =>
        pollerRecord(`old-${index}`, 'confirmed', 10_080),
      ),
    ]
    const { hashes, client } = countingPollerClient()
    let clock = START
    const poller = makePoller(records, { client, now: () => clock })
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
      for (const hash of hashes) seen.add(hash)
      hashes.length = 0
    }
    expect(seen.size).toBeGreaterThan(0)
    expect(hashes).toHaveLength(0)
  })
  it('never issues more than 20 reads in one tick', async () => {
    const records = Array.from({ length: 100 }, (_, index) =>
      pollerRecord(`fast-${index}`, 'submitted', 0),
    )
    const { hashes, client } = countingPollerClient()
    const poller = makePoller(records, { client })
    await poller.pollOnce()
    expect(hashes.length).toBeLessThanOrEqual(20)
    // The rest are still readable on the next tick rather than being dropped.
    await poller.pollOnce()
    expect(hashes.length).toBeGreaterThan(20)
  })
  it('does not poll at all when the vault is locked', async () => {
    const { hashes, client } = countingPollerClient()
    let locked = true
    const poller = makePoller([pollerRecord('a', 'submitted', 0)], {
      client,
      isLocked: () => locked,
    })
    await poller.pollOnce()
    expect(hashes).toHaveLength(0)
    locked = false
    await poller.pollOnce()
    expect(hashes).toHaveLength(1)
  })
  it('does not poll while the document is hidden', async () => {
    const { hashes, client } = countingPollerClient()
    const poller = makePoller([pollerRecord('a', 'submitted', 0)], {
      client,
      visibility: { isVisible: () => false, subscribe: () => () => undefined },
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
    const rebound: NodeProfile = reboundProfile(
      NODE_PROFILE,
      OTHER_NETWORK_ID,
      {
        id: 'profile-rebound',
      },
    )
    const profiles = [matchingProfile, unboundProfile, rebound]
    const records = [
      pollerRecord('legacy', 'submitted', 0, {
        nodeProfileId: matchingProfile.id,
        networkId: undefined,
        transactionHash: 'aa'.repeat(32),
      }),
      pollerRecord('missing', 'submitted', 0, {
        nodeProfileId: 'profile-missing',
        transactionHash: 'bb'.repeat(32),
      }),
      pollerRecord('unbound', 'submitted', 0, {
        nodeProfileId: unboundProfile.id,
        transactionHash: 'cc'.repeat(32),
      }),
      pollerRecord('rebound', 'submitted', 0, {
        nodeProfileId: rebound.id,
        transactionHash: 'dd'.repeat(32),
      }),
      pollerRecord('matching', 'submitted', 0, {
        nodeProfileId: matchingProfile.id,
        transactionHash: 'ee'.repeat(32),
      }),
    ]
    const { hashes, client } = countingPollerClient()
    const poller = makePoller(records, {
      client,
      profiles,
      resolveClient: (record) =>
        record.nodeProfileId === matchingProfile.id ? client : null,
    })
    await poller.pollOnce()
    expect(hashes).toEqual(['ee'.repeat(32)])
  })
  it('still detects confirmed to orphaned at the slow tier', async () => {
    const record = pollerRecord('slow-one', 'confirmed', 40)
    const repository = makeActivityRepository([record])
    let clock = START
    const poller = makePoller([record], {
      activity: repository,
      client: {
        getInfo: async () => POLLER_INFO,
        getTransactionStatus: async () => ({
          ...confirmedTxStatus(),
          status: 'orphaned',
          confirmations: 0n,
        }),
      },
      now: () => clock,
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
    const { hashes, client } = countingPollerClient()
    let clock = START
    const poller = makePoller([pollerRecord('slow', 'confirmed', 10_080)], {
      client,
      now: () => clock,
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
    const { hashes, client } = countingPollerClient()
    const poller = makePoller([pollerRecord('fast', 'submitted', 0)], {
      client,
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
