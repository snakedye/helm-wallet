import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmNodeUnavailableError,
  HelmRateLimitedError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile, TransactionStatus } from '../../src/lib/helm/types'
import type { ActivityRecord } from '../../src/lib/storage/db'
import {
  ActivityPoller,
  confirmationPollDelay,
  nextConfirmationPollDelay,
  refreshConfirmations,
  type ConfirmationClient,
  type VisibilityAdapter,
} from '../../src/lib/workflows/activity'
import {
  ACCOUNT,
  NODE_PROFILE,
  iso,
  openTestStorage,
  type TestStorage,
} from './fixtures'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const RECIPIENT = 'cc'.repeat(32)
const FINGERPRINT = 'dd'.repeat(32)
const HASH = 'ee'.repeat(32)
const LATER = NOW + 1_000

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

type SeededRecord = ActivityRecord & { broadcastAccepted?: boolean }

const storages: TestStorage[] = []

async function storage(): Promise<TestStorage> {
  const opened = await openTestStorage('helm-activity-workflow')
  storages.push(opened)
  return opened
}

function record(overrides: Partial<SeededRecord> = {}): SeededRecord {
  return {
    id: 'activity-1',
    planFingerprint: FINGERPRINT,
    transactionHash: HASH,
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    recipient: RECIPIENT,
    amount: '100',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: iso(NOW - 60_000),
    updatedAt: iso(NOW - 60_000),
    ...overrides,
  }
}

function statusOf(confirmations: bigint): TransactionStatus {
  return {
    tx_hash: HASH,
    status: confirmations > 0n ? 'confirmed' : 'pending',
    confirmations,
    block_hash: null,
    height: null,
    fee: null,
    vsize: null,
  }
}

function client(confirmations: bigint | Error): ConfirmationClient {
  return {
    getInfo: vi.fn(async () => INFO),
    getTransactionStatus: vi.fn(async () => {
      if (confirmations instanceof Error) {
        throw confirmations
      }
      return statusOf(confirmations)
    }),
  }
}

afterEach(async () => {
  for (const opened of storages.splice(0)) {
    await opened.close()
  }
})

describe('refreshConfirmations', () => {
  it('moves a submitted record to confirmed on a positive count', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record({ broadcastAccepted: true }))
    const fake = client(3n)

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: fake,
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({
      previousStatus: 'submitted',
      status: 'confirmed',
      previousConfirmations: '0',
      confirmations: '3',
      changed: true,
      decreased: false,
      chainReorgWarning: false,
    })
    expect(fake.getTransactionStatus).toHaveBeenCalledWith(HASH)
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '3',
      updatedAt: iso(NOW),
      broadcastAccepted: true,
    })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 1, reason: 'confirmation' })
  })

  it('moves an unknown submission to confirmed but remembers it was not accepted with 201', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'submission_unknown', broadcastAccepted: false }),
    )

    await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(1n),
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '1',
      broadcastAccepted: false,
    })
  })

  it('reverts a confirmed record to submitted when the prior broadcast received 201', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'confirmed', confirmations: '7', broadcastAccepted: true }),
    )

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(0n),
      now: () => LATER,
      profiles: [NODE_PROFILE],
    })

    expect(updates[0]).toMatchObject({
      previousStatus: 'confirmed',
      status: 'submitted',
      confirmations: '0',
      changed: true,
    })
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'submitted',
      confirmations: '0',
    })
  })

  it('maps a pending zero-confirmation status back to submitted', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'confirmed', confirmations: '7', broadcastAccepted: false }),
    )

    await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(0n),
      now: () => LATER,
      profiles: [NODE_PROFILE],
    })

    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'submitted',
      confirmations: '0',
    })
  })

  it('leaves a zero-confirmation submitted record unchanged', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record({ status: 'submitted' }))
    const put = vi.spyOn(opened.repos.activity, 'put')

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(0n),
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(updates[0]).toMatchObject({
      previousStatus: 'submitted',
      status: 'submitted',
      confirmations: '0',
      changed: false,
    })
    expect(put).not.toHaveBeenCalled()
  })

  it('promotes a pending submission_unknown record to submitted', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'submission_unknown' }),
    )

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(0n),
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(updates[0]).toMatchObject({
      previousStatus: 'submission_unknown',
      status: 'submitted',
      confirmations: '0',
      changed: true,
    })
  })

  it('preserves the full unsigned 64-bit confirmation count as a string', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())

    await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(18446744073709551615n),
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '18446744073709551615',
    })
  })

  it('keeps a decreased count visible and reports a chain-reorganization warning', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'confirmed', confirmations: '9', broadcastAccepted: true }),
    )

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(4n),
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(updates[0]).toMatchObject({
      status: 'confirmed',
      previousConfirmations: '9',
      confirmations: '4',
      decreased: true,
      chainReorgWarning: true,
    })
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '4',
    })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 1, reason: 'confirmation' })
  })

  it('never polls a terminal rejected record', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record({ status: 'rejected' }))
    const fake = client(1n)

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: fake,
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(updates).toEqual([])
    expect(fake.getTransactionStatus).not.toHaveBeenCalled()
  })

  it('keeps the last known state when a confirmation lookup fails', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'submitted', confirmations: '0' }),
    )
    const onUpdate = vi.fn()

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: client(new HelmTransportError('node unreachable')),
      now: () => NOW,
      onUpdate,
      profiles: [NODE_PROFILE],
    })

    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({
      previousStatus: 'submitted',
      status: 'submitted',
      confirmations: '0',
      changed: false,
    })
    expect(updates[0]?.error).toMatchObject({
      name: 'ActivityWorkflowError',
      code: 'CONFIRMATION_LOOKUP_FAILED',
    })
    expect(onUpdate).not.toHaveBeenCalled()
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'submitted',
      confirmations: '0',
    })
  })
})

describe('confirmation polling policy', () => {
  it('polls every 10 seconds, then every 60 seconds after five minutes', () => {
    const submitted = record({ createdAt: iso(NOW) })

    expect(confirmationPollDelay(submitted, NOW)).toBe(10_000)
    expect(confirmationPollDelay(submitted, NOW + 4 * 60_000)).toBe(10_000)
    expect(confirmationPollDelay(submitted, NOW + 5 * 60_000)).toBe(60_000)
    expect(confirmationPollDelay(submitted, NOW + 60 * 60_000)).toBe(60_000)
  })

  it('returns the shortest delay for pending records and null when nothing is pending', () => {
    expect(nextConfirmationPollDelay([], NOW)).toBeNull()
    expect(
      nextConfirmationPollDelay(
        [
          record({ id: 'old', createdAt: iso(NOW - 10 * 60_000) }),
          record({ id: 'new', createdAt: iso(NOW - 30_000) }),
        ],
        NOW,
      ),
    ).toBe(10_000)
    expect(
      nextConfirmationPollDelay(
        [record({ id: 'old', createdAt: iso(NOW - 10 * 60_000) })],
        NOW,
      ),
    ).toBe(60_000)
    expect(
      nextConfirmationPollDelay(
        [record({ id: 'rejected', status: 'rejected' })],
        NOW,
      ),
    ).toBeNull()
  })
})

describe('confirmation write safety', () => {
  it('does not resurrect a record deleted during the lookup', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    let release: (() => void) | undefined
    const delayed: ConfirmationClient = {
      getInfo: vi.fn(async () => INFO),
      getTransactionStatus: vi.fn(
        () =>
          new Promise<TransactionStatus>((resolve) => {
            release = () => resolve(statusOf(1n))
          }),
      ),
    }

    const refresh = refreshConfirmations({
      activity: opened.repos.activity,
      client: delayed,
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    await opened.repos.activity.clear()
    release?.()
    await refresh

    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('does not overwrite a newer confirmation count from another tab', async () => {
    const opened = await storage()
    const initial = record()
    await opened.repos.activity.put(initial)
    let release: (() => void) | undefined
    const delayed: ConfirmationClient = {
      getInfo: vi.fn(async () => INFO),
      getTransactionStatus: vi.fn(
        () =>
          new Promise<TransactionStatus>((resolve) => {
            release = () => resolve(statusOf(1n))
          }),
      ),
    }

    const refresh = refreshConfirmations({
      activity: opened.repos.activity,
      client: delayed,
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    await opened.repos.activity.put({
      ...initial,
      status: 'confirmed',
      confirmations: '5',
      updatedAt: iso(NOW),
    })
    release?.()
    await refresh

    await expect(
      opened.repos.activity.get(initial.id),
    ).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '5',
    })
  })
})

describe('per-record confirmation routing', () => {
  it('queries each record through its own node client', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ id: 'node-a', nodeProfileId: 'profile-a' }),
    )
    await opened.repos.activity.put(
      record({
        id: 'node-b',
        nodeProfileId: 'profile-b',
        planFingerprint: '12'.repeat(32),
        transactionHash: '34'.repeat(32),
      }),
    )
    const clientA = client(1n)
    const clientB = client(2n)
    const fallback = client(9n)
    const profileA = { ...NODE_PROFILE, id: 'profile-a' }
    const profileB = { ...NODE_PROFILE, id: 'profile-b' }

    await refreshConfirmations({
      activity: opened.repos.activity,
      client: fallback,
      profiles: [profileA, profileB],
      resolveClient: (entry) =>
        entry.nodeProfileId === 'profile-a' ? clientA : clientB,
      now: () => NOW,
    })

    expect(clientA.getTransactionStatus).toHaveBeenCalledTimes(1)
    expect(clientB.getTransactionStatus).toHaveBeenCalledTimes(1)
    expect(fallback.getTransactionStatus).not.toHaveBeenCalled()
  })
})

describe('network and profile polling scope', () => {
  it('skips legacy, missing, unbound, and rebound profile records', async () => {
    const opened = await storage()
    const matching: NodeProfile = { ...NODE_PROFILE, id: 'profile-a' }
    const unbound: NodeProfile = {
      ...NODE_PROFILE,
      id: 'profile-unbound',
      network: undefined,
    }
    const rebound: NodeProfile = {
      ...NODE_PROFILE,
      id: 'profile-rebound',
      network: {
        networkId: 'cc'.repeat(32),
        genesisHash: NODE_PROFILE.network.genesisHash,
      },
    }
    await opened.repos.activity.put(
      record({
        id: 'legacy',
        networkId: undefined,
        nodeProfileId: matching.id,
        transactionHash: '11'.repeat(32),
      }),
    )
    await opened.repos.activity.put(
      record({
        id: 'missing-profile',
        networkId: NODE_PROFILE.network.networkId,
        nodeProfileId: 'profile-missing',
        transactionHash: '12'.repeat(32),
      }),
    )
    await opened.repos.activity.put(
      record({
        id: 'unbound-profile',
        networkId: NODE_PROFILE.network.networkId,
        nodeProfileId: unbound.id,
        transactionHash: '13'.repeat(32),
      }),
    )
    await opened.repos.activity.put(
      record({
        id: 'rebound-profile',
        networkId: NODE_PROFILE.network.networkId,
        nodeProfileId: rebound.id,
        transactionHash: '14'.repeat(32),
      }),
    )
    await opened.repos.activity.put(
      record({
        id: 'matching-profile',
        networkId: NODE_PROFILE.network.networkId,
        nodeProfileId: matching.id,
        transactionHash: '15'.repeat(32),
      }),
    )
    const matchingClient = client(1n)
    const fallback = client(9n)
    const resolvedIds: string[] = []

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: fallback,
      profiles: [matching, unbound, rebound],
      resolveClient: (entry) => {
        resolvedIds.push(entry.id)
        return entry.id === 'matching-profile' ? matchingClient : null
      },
      now: () => NOW,
    })

    expect(resolvedIds).toEqual(['matching-profile'])
    expect(matchingClient.getTransactionStatus).toHaveBeenCalledTimes(1)
    expect(fallback.getTransactionStatus).not.toHaveBeenCalled()
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({
      id: 'matching-profile',
      status: 'confirmed',
    })
    await expect(
      opened.repos.activity.get('legacy'),
    ).resolves.toMatchObject({ status: 'submitted' })
    await expect(
      opened.repos.activity.get('missing-profile'),
    ).resolves.toMatchObject({ status: 'submitted' })
    await expect(
      opened.repos.activity.get('unbound-profile'),
    ).resolves.toMatchObject({ status: 'submitted' })
    await expect(
      opened.repos.activity.get('rebound-profile'),
    ).resolves.toMatchObject({ status: 'submitted' })
  })

  it('never polls a legacy record without network scope', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record({ networkId: undefined }))
    const fake = client(1n)

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: fake,
      profiles: [NODE_PROFILE],
      now: () => NOW,
    })

    expect(updates).toEqual([])
    expect(fake.getTransactionStatus).not.toHaveBeenCalled()
  })

  it('skips a record when its profile resolver returns null', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    const fake = client(1n)
    const resolveClient = vi.fn(() => null)

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: fake,
      profiles: [NODE_PROFILE],
      resolveClient,
      now: () => NOW,
    })

    expect(resolveClient).toHaveBeenCalledTimes(1)
    expect(updates).toEqual([])
    expect(fake.getTransactionStatus).not.toHaveBeenCalled()
  })

  it('probes /info once per bound profile per cycle for multiple due records', async () => {
    const opened = await storage()
    const profileA = { ...NODE_PROFILE, id: 'profile-a' }
    const profileB = { ...NODE_PROFILE, id: 'profile-b' }
    await opened.repos.activity.put(
      record({
        id: 'a-1',
        nodeProfileId: profileA.id,
        transactionHash: '11'.repeat(32),
      }),
    )
    await opened.repos.activity.put(
      record({
        id: 'a-2',
        nodeProfileId: profileA.id,
        transactionHash: '12'.repeat(32),
        planFingerprint: '13'.repeat(32),
      }),
    )
    await opened.repos.activity.put(
      record({
        id: 'b-1',
        nodeProfileId: profileB.id,
        transactionHash: '14'.repeat(32),
        planFingerprint: '15'.repeat(32),
      }),
    )
    const calls: string[] = []
    const makeClient = (label: string): ConfirmationClient => ({
      getInfo: vi.fn(async () => {
        calls.push(`info:${label}`)
        return INFO
      }),
      getTransactionStatus: vi.fn(async () => {
        calls.push(`status:${label}`)
        return statusOf(1n)
      }),
    })
    const clientA = makeClient('a')
    const clientB = makeClient('b')

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: clientA,
      profiles: [profileA, profileB],
      resolveClient: (entry) =>
        entry.nodeProfileId === profileA.id ? clientA : clientB,
      now: () => NOW,
    })

    expect(updates).toHaveLength(3)
    expect(clientA.getInfo).toHaveBeenCalledTimes(1)
    expect(clientB.getInfo).toHaveBeenCalledTimes(1)
    expect(clientA.getTransactionStatus).toHaveBeenCalledTimes(2)
    expect(clientB.getTransactionStatus).toHaveBeenCalledTimes(1)
    expect(calls.slice(0, 3)).toEqual(['info:a', 'status:a', 'status:a'])
    expect(calls[3]).toBe('info:b')
    expect(calls[4]).toBe('status:b')
  })

  it('makes zero status reads on a live /info network flip and resumes when matching', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    const getInfo = vi
      .fn()
      .mockResolvedValueOnce({ ...INFO, network_id: 'ff'.repeat(32) })
      .mockResolvedValueOnce(INFO)
    const getTransactionStatus = vi.fn(async () => statusOf(2n))
    const fake: ConfirmationClient = { getInfo, getTransactionStatus }

    const blocked = await refreshConfirmations({
      activity: opened.repos.activity,
      client: fake,
      profiles: [NODE_PROFILE],
      now: () => NOW,
    })

    expect(blocked.updates).toHaveLength(1)
    expect(blocked.updates[0]).toMatchObject({
      status: 'submitted',
      changed: false,
      error: { code: 'CONFIRMATION_LOOKUP_FAILED' },
    })
    expect(getInfo).toHaveBeenCalledTimes(1)
    expect(getTransactionStatus).not.toHaveBeenCalled()
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'submitted',
      confirmations: '0',
    })

    const resumed = await refreshConfirmations({
      activity: opened.repos.activity,
      client: fake,
      profiles: [NODE_PROFILE],
      now: () => NOW,
    })

    expect(resumed.updates[0]).toMatchObject({ status: 'confirmed' })
    expect(getTransactionStatus).toHaveBeenCalledTimes(1)
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '2',
    })
  })

  it.each([
    ['unreachable', new HelmTransportError('offline')],
    ['incompatible', new HelmIncompatibleResponseError('bad info')],
  ])(
    'caches one failed /info probe per profile and skips all status reads when %s',
    async (_label, probeError) => {
      const opened = await storage()
      await opened.repos.activity.put(
        record({ id: 'one', transactionHash: '11'.repeat(32) }),
      )
      await opened.repos.activity.put(
        record({
          id: 'two',
          transactionHash: '12'.repeat(32),
          planFingerprint: '13'.repeat(32),
        }),
      )
      const getInfo = vi.fn(async () => {
        throw probeError
      })
      const getTransactionStatus = vi.fn(async () => statusOf(1n))
      const fake: ConfirmationClient = { getInfo, getTransactionStatus }

      const { updates } = await refreshConfirmations({
        activity: opened.repos.activity,
        client: fake,
        profiles: [NODE_PROFILE],
        now: () => NOW,
      })

      expect(getInfo).toHaveBeenCalledTimes(1)
      expect(getTransactionStatus).not.toHaveBeenCalled()
      expect(updates).toHaveLength(2)
      expect(updates.every((update) => update.changed === false)).toBe(true)
      await expect(opened.repos.activity.get('one')).resolves.toMatchObject({
        status: 'submitted',
      })
    },
  )
})

describe('canonical status mapping', () => {
  function statusClient(
    status: TransactionStatus['status'],
    confirmations: bigint,
  ): ConfirmationClient {
    return {
      getInfo: vi.fn(async () => INFO),
      getTransactionStatus: vi.fn(async () => ({
        ...statusOf(confirmations),
        status,
      })),
    }
  }

  it('maps confirmed to orphaned with zero confirmations and a reorg warning', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'confirmed', confirmations: '5' }),
    )
    const onUpdate = vi.fn()

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: statusClient('orphaned', 0n),
      now: () => LATER,
      onUpdate,
      profiles: [NODE_PROFILE],
    })

    expect(updates[0]).toMatchObject({
      previousStatus: 'confirmed',
      status: 'orphaned',
      confirmations: '0',
      chainReorgWarning: true,
    })
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('does not label a never-confirmed orphan as a reorg', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'submitted', confirmations: '0' }),
    )

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: statusClient('orphaned', 0n),
      now: () => LATER,
      profiles: [NODE_PROFILE],
    })

    expect(updates[0]).toMatchObject({
      status: 'orphaned',
      decreased: false,
      chainReorgWarning: false,
    })
  })

  it('warns when a canonical confirmation count falls', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'confirmed', confirmations: '5' }),
    )

    const { updates } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: statusClient('confirmed', 3n),
      now: () => LATER,
      profiles: [NODE_PROFILE],
    })

    expect(updates[0]).toMatchObject({
      status: 'confirmed',
      confirmations: '3',
      decreased: true,
      chainReorgWarning: true,
    })
  })

  it.each(['submitted', 'confirmed', 'orphaned'] as const)(
    'never regresses an accepted %s record on unknown',
    async (status) => {
      const opened = await storage()
      await opened.repos.activity.put(
        record({ status, confirmations: status === 'orphaned' ? '0' : '4' }),
      )

      const { updates } = await refreshConfirmations({
        activity: opened.repos.activity,
        client: statusClient('unknown', 0n),
        now: () => NOW,
        profiles: [NODE_PROFILE],
      })

      expect(updates[0]).toMatchObject({
        status,
        changed: false,
      })
    },
  )

  it('returns the node Retry-After hint on 429 without failing the record', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'submitted', confirmations: '0' }),
    )

    const { updates, retryAfterMs } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: {
        getInfo: vi.fn(async () => INFO),
        getTransactionStatus: vi.fn(async () => {
          throw new HelmRateLimitedError('slow down', 12)
        }),
      },
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(retryAfterMs).toBe(12_000)
    expect(updates[0]).toMatchObject({
      status: 'submitted',
      changed: false,
    })
    await expect(
      opened.repos.activity.get('activity-1'),
    ).resolves.toMatchObject({ status: 'submitted' })
  })

  it('backs off on node_busy without failing the record', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record({ status: 'submitted' }))

    const { retryAfterMs } = await refreshConfirmations({
      activity: opened.repos.activity,
      client: {
        getInfo: vi.fn(async () => INFO),
        getTransactionStatus: vi.fn(async () => {
          throw new HelmNodeUnavailableError('busy', { apiCode: 'node_busy' })
        }),
      },
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(retryAfterMs).toBe(60_000)
  })

  it('keeps the last state and reports a lookup failure for a server error', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      record({ status: 'submitted', confirmations: '0' }),
    )

    const result = await refreshConfirmations({
      activity: opened.repos.activity,
      client: {
        getInfo: vi.fn(async () => INFO),
        getTransactionStatus: vi.fn(async () => {
          throw new HelmHttpError(503, 'unavailable', {
            apiCode: 'node_unavailable',
          })
        }),
      },
      now: () => NOW,
      profiles: [NODE_PROFILE],
    })

    expect(result.retryAfterMs).toBeNull()
    expect(result.updates[0]).toMatchObject({
      status: 'submitted',
      changed: false,
      error: { code: 'CONFIRMATION_LOOKUP_FAILED' },
    })
    await expect(
      opened.repos.activity.get('activity-1'),
    ).resolves.toMatchObject({ status: 'submitted', confirmations: '0' })
  })
})

describe('ActivityPoller', () => {
  interface ScheduledTimer {
    callback: () => void
    delay: number
    cancelled: boolean
  }

  function createHarness(confirmations: bigint) {
    const timers: ScheduledTimer[] = []
    const scheduler = {
      setTimeout(callback: () => void, delay: number) {
        const timer: ScheduledTimer = { callback, delay, cancelled: false }
        timers.push(timer)
        return {
          cancel() {
            timer.cancelled = true
          },
        }
      },
    }
    let visible = true
    const listeners = new Set<() => void>()
    const visibility: VisibilityAdapter = {
      isVisible: () => visible,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    const setVisible = (next: boolean) => {
      visible = next
      for (const listener of [...listeners]) {
        listener()
      }
    }
    const fake = client(confirmations)
    return { timers, scheduler, visibility, setVisible, fake }
  }

  it('performs no automatic work while the document is hidden', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    const harness = createHarness(1n)
    harness.setVisible(false)
    const poller = new ActivityPoller({
      activity: opened.repos.activity,
      client: harness.fake,
      now: () => NOW,
      scheduler: harness.scheduler,
      visibility: harness.visibility,
      profiles: [NODE_PROFILE],
    })

    poller.start()
    await poller.pollOnce()

    expect(harness.timers).toHaveLength(0)
    expect(harness.fake.getTransactionStatus).not.toHaveBeenCalled()
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'submitted',
    })
  })

  it('schedules fast polling while visible and stops scheduling when hidden', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    const harness = createHarness(1n)
    const poller = new ActivityPoller({
      activity: opened.repos.activity,
      client: harness.fake,
      now: () => NOW,
      scheduler: harness.scheduler,
      visibility: harness.visibility,
      profiles: [NODE_PROFILE],
    })

    poller.start()
    expect(harness.timers).toHaveLength(1)
    expect(harness.timers[0]?.delay).toBe(10_000)

    await poller.pollOnce()
    expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1)
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '1',
    })

    harness.setVisible(false)
    expect(harness.timers[0]?.cancelled).toBe(true)
    const scheduledBeforeHide = harness.timers.length
    harness.setVisible(true)
    expect(harness.timers.length).toBeGreaterThan(scheduledBeforeHide)

    poller.stop()
    expect(harness.timers.at(-1)?.cancelled).toBe(true)
  })

  it('keeps a visible heartbeat and wakes for a newly submitted record', async () => {
    const opened = await storage()
    const harness = createHarness(1n)
    const poller = new ActivityPoller({
      activity: opened.repos.activity,
      client: harness.fake,
      now: () => NOW,
      scheduler: harness.scheduler,
      visibility: harness.visibility,
      profiles: [NODE_PROFILE],
    })

    poller.start()
    harness.timers[0]?.callback()
    await vi.waitFor(() =>
      expect(harness.timers.at(-1)?.delay).toBe(60_000),
    )
    expect(harness.fake.getTransactionStatus).not.toHaveBeenCalled()

    await opened.repos.activity.put(record())
    poller.wake()
    // wake() stays on the fast tier; firing instantly would promote an ambiguous
    // outcome before the user has read the "Outcome unknown" screen.
    expect(harness.timers.at(-1)?.delay).toBe(10_000)

    harness.timers.at(-1)?.callback()
    await vi.waitFor(() =>
      expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1),
    )
    poller.stop()
  })

  it('schedules the Retry-After hint after a rate-limited poll', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    const harness = createHarness(1n)
    vi.mocked(harness.fake.getTransactionStatus).mockRejectedValue(
      new HelmRateLimitedError('slow down', 9),
    )
    const poller = new ActivityPoller({
      activity: opened.repos.activity,
      client: harness.fake,
      now: () => NOW,
      scheduler: harness.scheduler,
      visibility: harness.visibility,
      profiles: [NODE_PROFILE],
    })

    poller.start()
    harness.timers[0]?.callback()

    await vi.waitFor(() =>
      expect(harness.timers.at(-1)?.delay).toBe(9_000),
    )
    poller.stop()
  })

  it('aborts a superseded poll cycle before any status read from its old check', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    const harness = createHarness(1n)
    let releaseFirstInfo!: (info: typeof INFO) => void
    vi.mocked(harness.fake.getInfo)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirstInfo = resolve
          }),
      )
      .mockResolvedValueOnce(INFO)
    const poller = new ActivityPoller({
      activity: opened.repos.activity,
      client: harness.fake,
      profiles: [NODE_PROFILE],
      now: () => NOW,
      scheduler: harness.scheduler,
      visibility: harness.visibility,
    })

    const first = poller.pollOnce({ force: true })
    await vi.waitFor(() => expect(harness.fake.getInfo).toHaveBeenCalledTimes(1))
    const second = poller.pollOnce({ force: true })
    await vi.waitFor(() =>
      expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1),
    )
    releaseFirstInfo(INFO)
    await first
    await second
    expect(harness.fake.getInfo).toHaveBeenCalledTimes(2)
    expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1)
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '1',
    })
    poller.stop()
  })

  it('keeps polling after a transient status failure', async () => {
    const opened = await storage()
    await opened.repos.activity.put(record())
    const harness = createHarness(1n)
    vi.mocked(harness.fake.getTransactionStatus).mockRejectedValue(
      new HelmHttpError(503, 'unavailable', {
        apiCode: 'node_unavailable',
      }),
    )
    const poller = new ActivityPoller({
      activity: opened.repos.activity,
      client: harness.fake,
      now: () => NOW,
      scheduler: harness.scheduler,
      visibility: harness.visibility,
      profiles: [NODE_PROFILE],
    })

    poller.start()
    const scheduled = harness.timers.length
    harness.timers[0]?.callback()

    await vi.waitFor(() => expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(harness.timers.length).toBeGreaterThan(scheduled),
    )
    expect(harness.timers.at(-1)?.delay).toBe(10_000)
    await expect(
      opened.repos.activity.get('activity-1'),
    ).resolves.toMatchObject({ status: 'submitted', confirmations: '0' })
    poller.stop()
  })
})
