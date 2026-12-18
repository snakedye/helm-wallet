import { nodeInfo } from '../fixtures/wallet'
import 'fake-indexeddb/auto'

import { describe, expect, it, vi } from 'vitest'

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
  type RefreshConfirmationsOptions,
  type VisibilityAdapter,
} from '../../src/lib/workflows/activity'
import { ACCOUNT, NODE_PROFILE, iso, storage } from './fixtures'
const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const LATER = NOW + 1_000
const HASH = 'ee'.repeat(32)
const INFO: RevisedNodeInfo = nodeInfo()
type Opened = Awaited<ReturnType<typeof storage>>
type SeededRecord = ActivityRecord & { broadcastAccepted?: boolean }
type Seed = Partial<SeededRecord>
const BASE_RECORD: SeededRecord = {
  id: 'activity-1',
  planFingerprint: 'dd'.repeat(32),
  transactionHash: HASH,
  accountId: ACCOUNT.id,
  nodeProfileId: NODE_PROFILE.id,
  networkId: NODE_PROFILE.network.networkId,
  recipient: 'cc'.repeat(32),
  amount: '100',
  fee: '0',
  status: 'submitted',
  confirmations: '0',
  createdAt: iso(NOW - 60_000),
  updatedAt: iso(NOW - 60_000),
}
const record = (overrides: Seed = {}): SeededRecord => ({
  ...BASE_RECORD,
  ...overrides,
})
async function seeded(...entries: Seed[]) {
  const opened = await storage()
  for (const entry of entries.length > 0 ? entries : [{}])
    await opened.repos.activity.put(record(entry))
  return opened
}
const saved = (opened: Opened, id = 'activity-1') =>
  opened.repos.activity.get(id)
const refresh = (
  opened: Opened,
  client: ConfirmationClient,
  overrides: Partial<RefreshConfirmationsOptions> = {},
) =>
  refreshConfirmations({
    activity: opened.repos.activity,
    client,
    now: () => NOW,
    profiles: [NODE_PROFILE],
    ...overrides,
  })
async function refreshSeeded(
  initial: Seed | readonly Seed[],
  client: ConfirmationClient,
  overrides: Partial<RefreshConfirmationsOptions> = {},
) {
  const opened = await seeded(
    ...(Array.isArray(initial) ? initial : [initial as Seed]),
  )
  return { opened, ...(await refresh(opened, client, overrides)) }
}
async function expectNoPoll(
  initial: Seed,
  overrides: Partial<RefreshConfirmationsOptions> = {},
) {
  const opened = await seeded(initial)
  const fake = client(1n)
  const { updates } = await refresh(opened, fake, overrides)
  expect(updates).toEqual([])
  expect(fake.getTransactionStatus).not.toHaveBeenCalled()
  return { opened, fake }
}
const statusOf = (confirmations: bigint): TransactionStatus => ({
  tx_hash: HASH,
  status: confirmations > 0n ? 'confirmed' : 'pending',
  confirmations,
  block_hash: null,
  height: null,
  fee: null,
  vsize: null,
})
function client(reply: bigint | Error | [TransactionStatus['status'], bigint]) {
  return {
    getInfo: vi.fn(async () => INFO),
    getTransactionStatus: vi.fn(async () => {
      if (reply instanceof Error) throw reply
      if (typeof reply === 'bigint') return statusOf(reply)
      return { ...statusOf(reply[1]), status: reply[0] }
    }),
  }
}
function deferredClient() {
  let release!: (status: TransactionStatus) => void
  const pending = new Promise<TransactionStatus>((resolve) => {
    release = resolve
  })
  const deferred: ConfirmationClient = {
    getInfo: vi.fn(async () => INFO),
    getTransactionStatus: vi.fn(() => pending),
  }
  return {
    client: deferred,
    release: (confirmations = 1n) => release(statusOf(confirmations)),
  }
}
async function delayedScenario(mutate: (opened: Opened) => Promise<unknown>) {
  const opened = await seeded()
  const { client: delayed, release } = deferredClient()
  const pending = refresh(opened, delayed)
  await new Promise((resolve) => setTimeout(resolve, 10))
  await mutate(opened)
  release()
  await pending
  return opened
}
function createHarness(opened: Opened) {
  const timers: Array<{
    callback: () => void
    delay: number
    cancelled: boolean
  }> = []
  const scheduler = {
    setTimeout(callback: () => void, delay: number) {
      const timer = { callback, delay, cancelled: false }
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
    for (const listener of [...listeners]) listener()
  }
  const fake = client(1n)
  return {
    opened,
    timers,
    setVisible,
    fake,
    poller: new ActivityPoller({
      activity: opened.repos.activity,
      client: fake,
      now: () => NOW,
      scheduler,
      visibility,
      profiles: [NODE_PROFILE],
    }),
  }
}

interface RefreshCase {
  name: string
  initial: Seed
  next: bigint
  now?: number
  error?: Error
  expected: Record<string, unknown>
  current: Seed
  unchanged?: boolean
  fakeHash?: boolean
  reconcile?: boolean
  lookupFailure?: boolean
}
const refreshCases: RefreshCase[] = [
  {
    name: 'moves a submitted record to confirmed on a positive count',
    initial: { broadcastAccepted: true },
    next: 3n,
    expected: {
      previousStatus: 'submitted',
      status: 'confirmed',
      previousConfirmations: '0',
      confirmations: '3',
      changed: true,
      decreased: false,
      chainReorgWarning: false,
    },
    current: {
      status: 'confirmed',
      confirmations: '3',
      updatedAt: iso(NOW),
      broadcastAccepted: true,
    },
    fakeHash: true,
    reconcile: true,
  },
  {
    name: 'moves an unknown submission to confirmed but remembers it was not accepted with 201',
    initial: { status: 'submission_unknown', broadcastAccepted: false },
    next: 1n,
    expected: { status: 'confirmed', confirmations: '1', changed: true },
    current: {
      status: 'confirmed',
      confirmations: '1',
      broadcastAccepted: false,
    },
  },
  {
    name: 'reverts a confirmed record to submitted when the prior broadcast received 201',
    initial: {
      status: 'confirmed',
      confirmations: '7',
      broadcastAccepted: true,
    },
    next: 0n,
    now: LATER,
    expected: {
      previousStatus: 'confirmed',
      status: 'submitted',
      confirmations: '0',
      changed: true,
    },
    current: { status: 'submitted', confirmations: '0' },
  },
  {
    name: 'maps a pending zero-confirmation status back to submitted',
    initial: {
      status: 'confirmed',
      confirmations: '7',
      broadcastAccepted: false,
    },
    next: 0n,
    now: LATER,
    expected: {
      previousStatus: 'confirmed',
      status: 'submitted',
      confirmations: '0',
      changed: true,
    },
    current: { status: 'submitted', confirmations: '0' },
  },
  {
    name: 'leaves a zero-confirmation submitted record unchanged',
    initial: { status: 'submitted' },
    next: 0n,
    expected: {
      previousStatus: 'submitted',
      status: 'submitted',
      confirmations: '0',
      changed: false,
    },
    current: { status: 'submitted' },
    unchanged: true,
  },
  {
    name: 'promotes a pending submission_unknown record to submitted',
    initial: { status: 'submission_unknown' },
    next: 0n,
    expected: {
      previousStatus: 'submission_unknown',
      status: 'submitted',
      confirmations: '0',
      changed: true,
    },
    current: { status: 'submitted' },
  },
  {
    name: 'preserves the full unsigned 64-bit confirmation count as a string',
    initial: {},
    next: 18446744073709551615n,
    expected: { status: 'confirmed', confirmations: '18446744073709551615' },
    current: { status: 'confirmed', confirmations: '18446744073709551615' },
  },
  {
    name: 'keeps a decreased count visible and reports a chain-reorganization warning',
    initial: {
      status: 'confirmed',
      confirmations: '9',
      broadcastAccepted: true,
    },
    next: 4n,
    expected: {
      status: 'confirmed',
      previousConfirmations: '9',
      confirmations: '4',
      decreased: true,
      chainReorgWarning: true,
    },
    current: { status: 'confirmed', confirmations: '4' },
    reconcile: true,
  },
  {
    name: 'keeps the last known state when a confirmation lookup fails',
    initial: { status: 'submitted', confirmations: '0' },
    next: 0n,
    error: new HelmTransportError('node unreachable'),
    expected: {
      previousStatus: 'submitted',
      status: 'submitted',
      confirmations: '0',
      changed: false,
    },
    current: { status: 'submitted', confirmations: '0' },
    lookupFailure: true,
  },
]

describe('refreshConfirmations', () => {
  it.each(refreshCases)(
    '$name',
    async ({
      initial,
      next,
      now,
      error,
      expected,
      current,
      unchanged,
      fakeHash,
      reconcile,
      lookupFailure,
    }) => {
      const opened = await seeded(initial)
      const put = vi.spyOn(opened.repos.activity, 'put')
      const onUpdate = vi.fn()
      const fake = client(error ?? next)
      const { updates } = await refresh(
        opened,
        fake,
        lookupFailure ? { onUpdate } : now ? { now: () => now } : {},
      )
      expect(updates).toEqual([expect.objectContaining(expected)])
      if (lookupFailure) {
        expect(updates[0]?.error).toMatchObject({
          name: 'ActivityWorkflowError',
          code: 'CONFIRMATION_LOOKUP_FAILED',
        })
        expect(onUpdate).not.toHaveBeenCalled()
      }
      if (unchanged) expect(put).not.toHaveBeenCalled()
      if (fakeHash) expect(fake.getTransactionStatus).toHaveBeenCalledWith(HASH)
      await expect(saved(opened)).resolves.toMatchObject(current)
      if (reconcile)
        await expect(
          opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
        ).resolves.toMatchObject({ epoch: 1, reason: 'confirmation' })
    },
  )
  it('never polls a terminal rejected record', async () => {
    await expectNoPoll({ status: 'rejected' })
  })
})

describe('confirmation polling policy', () => {
  it('polls every 10 seconds, then every 60 seconds after five minutes', () => {
    const submitted = record({ createdAt: iso(NOW) })
    expect(
      [NOW, NOW + 4 * 60_000, NOW + 5 * 60_000, NOW + 60 * 60_000].map((at) =>
        confirmationPollDelay(submitted, at),
      ),
    ).toEqual([10_000, 10_000, 60_000, 60_000])
  })
  it('returns the shortest delay for pending records and null when nothing is pending', () => {
    const old = record({ id: 'old', createdAt: iso(NOW - 10 * 60_000) })
    expect(nextConfirmationPollDelay([], NOW)).toBeNull()
    expect(
      nextConfirmationPollDelay(
        [old, record({ id: 'new', createdAt: iso(NOW - 30_000) })],
        NOW,
      ),
    ).toBe(10_000)
    expect(nextConfirmationPollDelay([old], NOW)).toBe(60_000)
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
    const opened = await delayedScenario((o) => o.repos.activity.clear())
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })
  it('does not overwrite a newer confirmation count from another tab', async () => {
    const opened = await delayedScenario((o) =>
      o.repos.activity.put({
        ...record(),
        status: 'confirmed',
        confirmations: '5',
        updatedAt: iso(NOW),
      }),
    )
    await expect(saved(opened)).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '5',
    })
  })
})

describe('per-record confirmation routing', () => {
  it('queries each record through its own node client', async () => {
    const opened = await seeded(
      { id: 'node-a', nodeProfileId: 'profile-a' },
      { id: 'node-b', nodeProfileId: 'profile-b' },
    )
    const [clientA, clientB, fallback] = [client(1n), client(2n), client(9n)]
    await refresh(opened, fallback, {
      profiles: [
        { ...NODE_PROFILE, id: 'profile-a' },
        { ...NODE_PROFILE, id: 'profile-b' },
      ],
      resolveClient: (entry) =>
        entry.nodeProfileId === 'profile-a' ? clientA : clientB,
    })
    expect([
      clientA.getTransactionStatus.mock.calls.length,
      clientB.getTransactionStatus.mock.calls.length,
      fallback.getTransactionStatus.mock.calls.length,
    ]).toEqual([1, 1, 0])
  })
})

describe('network and profile polling scope', () => {
  it('skips legacy, missing, unbound, and rebound profile records', async () => {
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
    const opened = await seeded(
      { id: 'legacy', networkId: undefined, nodeProfileId: matching.id },
      { id: 'missing-profile', nodeProfileId: 'profile-missing' },
      { id: 'unbound-profile', nodeProfileId: unbound.id },
      { id: 'rebound-profile', nodeProfileId: rebound.id },
      { id: 'matching-profile', nodeProfileId: matching.id },
    )
    const [matchingClient, fallback] = [client(1n), client(9n)]
    const resolvedIds: string[] = []
    const { updates } = await refresh(opened, fallback, {
      profiles: [matching, unbound, rebound],
      resolveClient: (entry) => {
        resolvedIds.push(entry.id)
        return entry.id === 'matching-profile' ? matchingClient : null
      },
    })
    expect(resolvedIds).toEqual(['matching-profile'])
    expect(matchingClient.getTransactionStatus).toHaveBeenCalledTimes(1)
    expect(fallback.getTransactionStatus).not.toHaveBeenCalled()
    expect(updates).toEqual([
      expect.objectContaining({ id: 'matching-profile', status: 'confirmed' }),
    ])
    for (const id of [
      'legacy',
      'missing-profile',
      'unbound-profile',
      'rebound-profile',
    ])
      await expect(saved(opened, id)).resolves.toMatchObject({
        status: 'submitted',
      })
  })
  it.each([
    [
      'never polls a legacy record without network scope',
      { networkId: undefined },
      undefined,
    ],
    ['skips a record when its profile resolver returns null', {}, () => null],
  ] as const)('%s', async (_name, initial, resolver) => {
    const resolveClient = resolver ? vi.fn(resolver) : undefined
    await expectNoPoll(initial, resolveClient ? { resolveClient } : {})
    if (resolveClient) expect(resolveClient).toHaveBeenCalledTimes(1)
  })
  it('probes /info once per bound profile per cycle for multiple due records', async () => {
    const profileA = { ...NODE_PROFILE, id: 'profile-a' }
    const profileB = { ...NODE_PROFILE, id: 'profile-b' }
    const opened = await seeded(
      { id: 'a-1', nodeProfileId: profileA.id },
      { id: 'a-2', nodeProfileId: profileA.id },
      { id: 'b-1', nodeProfileId: profileB.id },
    )
    const calls: string[] = []
    const makeClient = (label: string) => ({
      getInfo: vi.fn(async () => {
        calls.push(`info:${label}`)
        return INFO
      }),
      getTransactionStatus: vi.fn(async () => {
        calls.push(`status:${label}`)
        return statusOf(1n)
      }),
    })
    const [clientA, clientB] = [makeClient('a'), makeClient('b')]
    const { updates } = await refresh(opened, clientA, {
      profiles: [profileA, profileB],
      resolveClient: (entry) =>
        entry.nodeProfileId === profileA.id ? clientA : clientB,
    })
    expect([
      updates.length,
      clientA.getInfo.mock.calls.length,
      clientB.getInfo.mock.calls.length,
      clientA.getTransactionStatus.mock.calls.length,
      clientB.getTransactionStatus.mock.calls.length,
      ...calls.slice(0, 5),
    ]).toEqual([
      3,
      1,
      1,
      2,
      1,
      'info:a',
      'status:a',
      'status:a',
      'info:b',
      'status:b',
    ])
  })
  it('makes zero status reads on a live /info network flip and resumes when matching', async () => {
    const opened = await seeded()
    const getInfo = vi
      .fn()
      .mockResolvedValueOnce({ ...INFO, network_id: 'ff'.repeat(32) })
      .mockResolvedValueOnce(INFO)
    const fake = {
      getInfo,
      getTransactionStatus: vi.fn(async () => statusOf(2n)),
    }
    const blocked = await refresh(opened, fake)
    expect(blocked.updates).toMatchObject([
      {
        status: 'submitted',
        changed: false,
        error: { code: 'CONFIRMATION_LOOKUP_FAILED' },
      },
    ])
    expect([
      getInfo.mock.calls.length,
      fake.getTransactionStatus.mock.calls.length,
    ]).toEqual([1, 0])
    await expect(saved(opened)).resolves.toMatchObject({
      status: 'submitted',
      confirmations: '0',
    })
    const resumed = await refresh(opened, fake)
    expect(resumed.updates[0]).toMatchObject({ status: 'confirmed' })
    expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1)
    await expect(saved(opened)).resolves.toMatchObject({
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
      const opened = await seeded({ id: 'one' }, { id: 'two' })
      const getInfo = vi.fn(async () => {
        throw probeError
      })
      const getTransactionStatus = vi.fn(async () => statusOf(1n))
      const { updates } = await refresh(opened, {
        getInfo,
        getTransactionStatus,
      })
      expect([
        getInfo.mock.calls.length,
        getTransactionStatus.mock.calls.length,
      ]).toEqual([1, 0])
      expect(updates.map((update) => update.changed)).toEqual([false, false])
      await expect(saved(opened, 'one')).resolves.toMatchObject({
        status: 'submitted',
      })
    },
  )
})

describe('canonical status mapping', () => {
  it('discards only missing pending payments on explicit refresh', async () => {
    const opened = await seeded(
      {},
      { id: 'confirmed', status: 'confirmed', confirmations: '1' },
      { id: 'uncertain', status: 'submission_unknown' },
      { id: 'sending', status: 'submitting' },
    )
    const missing = client(['unknown', 0n])
    const onDiscard = vi.fn()
    await refresh(opened, missing, { onDiscard })
    await expect(saved(opened)).resolves.toMatchObject({ status: 'submitted' })
    expect(onDiscard).not.toHaveBeenCalled()

    await refresh(opened, missing, { discardMissing: true, onDiscard })
    await expect(saved(opened)).resolves.toBeUndefined()
    await expect(saved(opened, 'confirmed')).resolves.toMatchObject({
      status: 'confirmed',
    })
    await expect(saved(opened, 'uncertain')).resolves.toMatchObject({
      status: 'submission_unknown',
    })
    await expect(saved(opened, 'sending')).resolves.toMatchObject({
      status: 'submitting',
    })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 1, reason: 'confirmation' })
    expect(onDiscard).toHaveBeenCalledTimes(1)
  })
  it('preserves a pending payment when the node reporting it missing is syncing', async () => {
    const missing = client(['unknown', 0n])
    missing.getInfo.mockResolvedValue({ ...INFO, syncing: true })
    const { opened } = await refreshSeeded({}, missing, {
      discardMissing: true,
    })
    await expect(saved(opened)).resolves.toMatchObject({ status: 'submitted' })
  })
  it.each([
    [
      'maps confirmed to orphaned with zero confirmations and a reorg warning',
      { status: 'confirmed', confirmations: '5' },
      'orphaned' as const,
      0n,
      {
        previousStatus: 'confirmed',
        status: 'orphaned',
        confirmations: '0',
        chainReorgWarning: true,
      },
      true,
    ],
    [
      'does not label a never-confirmed orphan as a reorg',
      { status: 'submitted', confirmations: '0' },
      'orphaned' as const,
      0n,
      { status: 'orphaned', decreased: false, chainReorgWarning: false },
      false,
    ],
    [
      'warns when a canonical confirmation count falls',
      { status: 'confirmed', confirmations: '5' },
      'confirmed' as const,
      3n,
      {
        status: 'confirmed',
        confirmations: '3',
        decreased: true,
        chainReorgWarning: true,
      },
      false,
    ],
  ] as const)(
    '%s',
    async (_name, initial, status, count, expected, checkUpdate) => {
      const onUpdate = vi.fn()
      const { updates } = await refreshSeeded(
        initial,
        client([status, count]),
        { now: () => LATER, onUpdate },
      )
      expect(updates[0]).toMatchObject(expected)
      if (checkUpdate) expect(onUpdate).toHaveBeenCalledTimes(1)
    },
  )
  it.each(['submitted', 'confirmed', 'orphaned'] as const)(
    'never regresses an accepted %s record on unknown',
    async (status) => {
      const { updates } = await refreshSeeded(
        { status, confirmations: status === 'orphaned' ? '0' : '4' },
        client(['unknown', 0n]),
      )
      expect(updates[0]).toMatchObject({ status, changed: false })
    },
  )
  it.each([
    [
      'returns the node Retry-After hint on 429 without failing the record',
      new HelmRateLimitedError('slow down', 12),
      12_000,
      { status: 'submitted', changed: false },
      { status: 'submitted' },
    ],
    [
      'backs off on node_busy without failing the record',
      new HelmNodeUnavailableError('busy', { apiCode: 'node_busy' }),
      60_000,
      undefined,
      undefined,
    ],
    [
      'keeps the last state and reports a lookup failure for a server error',
      new HelmHttpError(503, 'unavailable', { apiCode: 'node_unavailable' }),
      null,
      {
        status: 'submitted',
        changed: false,
        error: { code: 'CONFIRMATION_LOOKUP_FAILED' },
      },
      { status: 'submitted', confirmations: '0' },
    ],
  ] as const)(
    '%s',
    async (_name, error, retryAfterMs, expectedUpdate, expectedSaved) => {
      const {
        opened,
        updates,
        retryAfterMs: hint,
      } = await refreshSeeded(
        { status: 'submitted', confirmations: '0' },
        client(error),
      )
      expect(hint).toBe(retryAfterMs)
      if (expectedUpdate) expect(updates[0]).toMatchObject(expectedUpdate)
      if (expectedSaved)
        await expect(saved(opened)).resolves.toMatchObject(expectedSaved)
    },
  )
})

describe('ActivityPoller', () => {
  it('performs no automatic work while the document is hidden', async () => {
    const harness = createHarness(await seeded())
    harness.setVisible(false)
    harness.poller.start()
    await harness.poller.pollOnce()
    expect(harness.timers).toHaveLength(0)
    expect(harness.fake.getTransactionStatus).not.toHaveBeenCalled()
    await expect(saved(harness.opened)).resolves.toMatchObject({
      status: 'submitted',
    })
  })
  it('schedules fast polling while visible and stops scheduling when hidden', async () => {
    const harness = createHarness(await seeded())
    const { poller, timers } = harness
    poller.start()
    expect(timers.map(({ delay }) => delay)).toEqual([10_000])
    await poller.pollOnce()
    expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1)
    await expect(saved(harness.opened)).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '1',
    })
    harness.setVisible(false)
    expect(timers[0]?.cancelled).toBe(true)
    const scheduledBeforeHide = timers.length
    harness.setVisible(true)
    expect(timers.length).toBeGreaterThan(scheduledBeforeHide)
    poller.stop()
    expect(timers.at(-1)?.cancelled).toBe(true)
  })
  it('keeps a visible heartbeat and wakes for a newly submitted record', async () => {
    const harness = createHarness(await storage())
    const { poller, timers } = harness
    poller.start()
    timers[0]?.callback()
    await vi.waitFor(() => expect(timers.at(-1)?.delay).toBe(60_000))
    expect(harness.fake.getTransactionStatus).not.toHaveBeenCalled()
    await harness.opened.repos.activity.put(record())
    poller.wake()
    // wake() stays on the fast tier; firing instantly would promote an ambiguous
    // outcome before the user has read the "Outcome unknown" screen.
    expect(timers.at(-1)?.delay).toBe(10_000)
    timers.at(-1)?.callback()
    await vi.waitFor(() =>
      expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1),
    )
    poller.stop()
  })
  it.each([
    [
      'schedules the Retry-After hint after a rate-limited poll',
      new HelmRateLimitedError('slow down', 9),
      9_000,
      false,
    ],
    [
      'keeps polling after a transient status failure',
      new HelmHttpError(503, 'unavailable', { apiCode: 'node_unavailable' }),
      10_000,
      true,
    ],
  ] as const)('%s', async (_name, error, delay, checkSaved) => {
    const harness = createHarness(await seeded())
    vi.mocked(harness.fake.getTransactionStatus).mockRejectedValue(error)
    const { poller, timers } = harness
    poller.start()
    const scheduled = timers.length
    timers[0]?.callback()
    await vi.waitFor(() =>
      expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1),
    )
    await vi.waitFor(() => expect(timers.length).toBeGreaterThan(scheduled))
    await vi.waitFor(() => expect(timers.at(-1)?.delay).toBe(delay))
    if (checkSaved)
      await expect(saved(harness.opened)).resolves.toMatchObject({
        status: 'submitted',
        confirmations: '0',
      })
    poller.stop()
  })
  it('aborts a superseded poll cycle before any status read from its old check', async () => {
    const harness = createHarness(await seeded())
    let releaseFirstInfo!: (info: typeof INFO) => void
    vi.mocked(harness.fake.getInfo)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirstInfo = resolve
          }),
      )
      .mockResolvedValueOnce(INFO)
    const { poller } = harness
    const first = poller.pollOnce({ force: true })
    await vi.waitFor(() =>
      expect(harness.fake.getInfo).toHaveBeenCalledTimes(1),
    )
    const second = poller.pollOnce({ force: true })
    await vi.waitFor(() =>
      expect(harness.fake.getTransactionStatus).toHaveBeenCalledTimes(1),
    )
    releaseFirstInfo(INFO)
    await first
    await second
    expect([
      harness.fake.getInfo.mock.calls.length,
      harness.fake.getTransactionStatus.mock.calls.length,
    ]).toEqual([2, 1])
    await expect(saved(harness.opened)).resolves.toMatchObject({
      status: 'confirmed',
      confirmations: '1',
    })
    poller.stop()
  })
})
