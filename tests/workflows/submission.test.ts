import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import {
  NODE_PROFILES_KEY,
  SELECTED_PROFILE_KEY,
} from '../../src/features/settings/profileStore'
import {
  HelmNodeRejectedError,
  HelmSubmissionUnknownError,
} from '../../src/lib/helm/errors'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { BoundNodeProfile, Transaction } from '../../src/lib/helm/types'
import type { ActivityRecord } from '../../src/lib/storage/db'
import {
  SubmissionWorkflow,
  SubmissionWorkflowError,
  recoverAbandonedSubmissions,
  submissionLockName,
  submitPayment,
  type BroadcastTransaction,
  type PaymentSigner,
} from '../../src/lib/workflows/submission'
import { preparePayment, refreshAccount } from '../../src/lib/workflows/wallet'
import {
  ACCOUNT,
  NODE_PROFILE,
  createFakeLockManager,
  iso,
  makeUtxo,
  storage,
  toUtxoPage,
} from './fixtures'
import {
  NOW,
  OTHER_HASH,
  OTHER_PROFILE,
  PAYLOAD,
  REVIEWED_PROFILE,
  REVIEWED_UTXO,
  TRANSACTION_HASH,
  VERIFY_INFO,
  acceptedBroadcast,
  activityRecord,
  deferred,
  expectEmptyActivity,
  expectNeverCalled,
  expectProfileRejection,
  expectStoredRecord,
  pausedCancellation,
  plan,
  preflightRejection,
  recoverAsUnknown,
  reviewedPayment,
  signer,
  submission,
  sweepRejection,
  verify,
  verifyClient,
} from '../fixtures/submissionScenario'
describe('submitPayment success', () => {
  it('persists the recipient data tag for a data-tagged address', async () => {
    const opened = await storage()
    const data = '01'.repeat(32)
    const result = await submitPayment(
      { ...plan, recipientData: data, fingerprint: 'ee'.repeat(32) },
      signer(),
      submission(opened, acceptedBroadcast(), 'activity-tagged'),
    )
    expect(result.record.recipientData).toBe(data)
    expect(
      (await opened.repos.activity.get('activity-tagged'))?.recipientData,
    ).toBe(data)
  })
  it('signs once, persists submitting before the single broadcast, and stores no payload', async () => {
    const opened = await storage()
    const sign = signer()
    let statusDuringBroadcast: string | undefined
    const broadcast = vi.fn(async () => {
      statusDuringBroadcast = (await opened.repos.activity.list())[0]?.status
      return { hash: TRANSACTION_HASH, duplicate: false }
    })
    const result = await submitPayment(
      plan,
      sign,
      submission(opened, broadcast, 'activity-1'),
    )
    expect(sign).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledWith(plan)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcast).toHaveBeenCalledWith(
      PAYLOAD,
      TRANSACTION_HASH,
      expect.objectContaining({
        nodeUrl: NODE_PROFILE.baseUrl,
        signal: expect.anything(),
      }),
    )
    expect(statusDuringBroadcast).toBe('submitting')
    expect(result.outcome).toBe('submitted')
    expect(result.record).toMatchObject({
      id: 'activity-1',
      planFingerprint: 'dd'.repeat(32),
      transactionHash: TRANSACTION_HASH,
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      recipient: 'cc'.repeat(32),
      amount: '100',
      fee: '0',
      status: 'submitted',
      confirmations: '0',
      createdAt: iso(NOW),
      updatedAt: iso(NOW),
      broadcastAccepted: true,
    })
    const records = await opened.repos.activity.list()
    expect(records).toHaveLength(1)
    for (const field of ['payload', 'signature', 'witness', 'sighash']) {
      expect(records[0]).not.toHaveProperty(field)
      expect(JSON.stringify(records)).not.toContain(field)
    }
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 2, reason: 'outcome' })
  })
  it('notifies the start transition before broadcasting', async () => {
    const opened = await storage()
    const order: string[] = []
    await submitPayment(
      plan,
      signer(),
      submission(
        opened,
        vi.fn(async () => {
          order.push('broadcast')
          return { hash: TRANSACTION_HASH, duplicate: false }
        }),
        'activity-1',
        { onSubmissionStarted: () => order.push('started') },
      ),
    )
    expect(order).toEqual(['started', 'broadcast'])
  })
  it('uses the UUID factory for distinct activity ids', async () => {
    const opened = await storage()
    let nextId = 0
    const options = {
      activity: opened.repos.activity,
      broadcast: acceptedBroadcast(),
      locks: createFakeLockManager(),
      createId: () => `activity-${(nextId += 1)}`,
      now: () => NOW,
    }
    await submitPayment(plan, signer(), options)
    await submitPayment(
      { ...plan, fingerprint: 'ff'.repeat(32) },
      signer(),
      options,
    )
    expect(
      (await opened.repos.activity.list()).map((record) => record.id),
    ).toEqual(['activity-1', 'activity-2'])
  })
})
describe('submitPayment failures', () => {
  it('treats a matching pending duplicate as submitted and accepted', async () => {
    const opened = await storage()
    const broadcast = vi.fn<BroadcastTransaction>(async () => ({
      hash: TRANSACTION_HASH,
      duplicate: true,
    }))
    const result = await submitPayment(
      plan,
      signer(),
      submission(opened, broadcast, 'activity-duplicate'),
    )
    expect(result.outcome).toBe('submitted')
    expect(result.record).toMatchObject({
      status: 'submitted',
      broadcastAccepted: true,
    })
  })
  it.each([
    ['conflict', 409],
    ['invalid_transaction', 422],
    ['invalid_request', 400],
  ] as const)(
    'persists the %s rejection code and message',
    async (code, status) => {
      const opened = await storage()
      const broadcast = vi.fn<BroadcastTransaction>(async () => {
        throw new HelmNodeRejectedError(status, `rejected: ${code}`, {
          apiCode: code,
        })
      })
      const result = await submitPayment(
        plan,
        signer(),
        submission(opened, broadcast, 'activity-rejected-code'),
      )
      expect(result.outcome).toBe('rejected')
      expect(result.record).toMatchObject({
        status: 'rejected',
        failureCode: code,
        failureMessage: `rejected: ${code}`,
      })
    },
  )
  it('marks an upstream HTTP 400 rejection and permits a later explicit attempt', async () => {
    const opened = await storage()
    const broadcast = vi
      .fn<BroadcastTransaction>()
      .mockRejectedValueOnce(new HelmNodeRejectedError(400, 'rejected by node'))
      .mockResolvedValueOnce({ hash: TRANSACTION_HASH, duplicate: false })
    const locks = createFakeLockManager()
    const rejected = await submitPayment(
      plan,
      signer(),
      submission(opened, broadcast, 'activity-rejected', { locks }),
    )
    expect(rejected.outcome).toBe('rejected')
    expect(rejected.record).toMatchObject({
      status: 'rejected',
      confirmations: '0',
      broadcastAccepted: false,
      failureCode: 'node_rejected',
      failureMessage: 'rejected by node',
    })
    const retried = await submitPayment(
      plan,
      signer(),
      submission(opened, broadcast, 'activity-retry', {
        locks,
        now: () => NOW + 1_000,
      }),
    )
    expect(retried.outcome).toBe('submitted')
    expect(broadcast).toHaveBeenCalledTimes(2)
    expect(
      (await opened.repos.activity.list()).map((record) => record.id).sort(),
    ).toEqual(['activity-rejected', 'activity-retry'])
  })
  it.each([
    ['a timeout', new HelmSubmissionUnknownError('timeout')],
    ['a network failure', new TypeError('network down')],
    ['a non-400 HTTP failure', new HelmSubmissionUnknownError('HTTP 502')],
    [
      'a malformed success response',
      new HelmSubmissionUnknownError('malformed'),
    ],
    ['a mismatched hash', new HelmSubmissionUnknownError('hash mismatch')],
  ])(
    'records submission_unknown with one broadcast for %s',
    async (_label, error) => {
      const opened = await storage()
      const broadcast = vi.fn(async () => {
        throw error
      })
      const sign = signer()
      const result = await submitPayment(
        plan,
        sign,
        submission(opened, broadcast, 'activity-unknown'),
      )
      expect(result.outcome).toBe('submission_unknown')
      expect(result.record).toMatchObject({
        status: 'submission_unknown',
        confirmations: '0',
        broadcastAccepted: false,
      })
      expect(broadcast).toHaveBeenCalledTimes(1)
      expect(sign).toHaveBeenCalledTimes(1)
      await expect(opened.repos.activity.list()).resolves.toHaveLength(1)
    },
  )
  it('treats a returned hash that differs from the signed hash as unknown', async () => {
    const opened = await storage()
    const result = await submitPayment(
      plan,
      signer(),
      submission(
        opened,
        vi.fn(async () => ({ hash: OTHER_HASH, duplicate: false })),
        'activity-mismatch',
      ),
    )
    expect(result.outcome).toBe('submission_unknown')
    expect(result.record.status).toBe('submission_unknown')
  })
  it('does not broadcast when the crash happens before the submitting record commits', async () => {
    const opened = await storage()
    const broadcast = acceptedBroadcast()
    const sign = signer()
    const create = vi
      .spyOn(opened.repos.activity, 'createWithBalanceInvalidation')
      .mockRejectedValueOnce(new Error('crash before persist'))
    await expect(
      submitPayment(
        plan,
        sign,
        submission(opened, broadcast, 'activity-crash'),
      ),
    ).rejects.toMatchObject({ code: 'STORAGE_FAILURE' })
    expect(sign).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(broadcast).not.toHaveBeenCalled()
    await expectEmptyActivity(opened)
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toBeUndefined()
  })
  it('prevents duplicate same-fingerprint attempts across concurrent tabs', async () => {
    const opened = await storage()
    const broadcast = acceptedBroadcast()
    const options = submission(opened, broadcast, 'activity-concurrent', {
      locks: createFakeLockManager(),
    })
    const firstSign = signer()
    const secondSign = signer()
    const results = await Promise.allSettled([
      new SubmissionWorkflow(options).submit(plan, firstSign),
      new SubmissionWorkflow(options).submit(plan, secondSign),
    ])
    const fulfilled = results.filter(
      (
        result,
      ): result is PromiseFulfilledResult<
        Awaited<ReturnType<typeof submitPayment>>
      > => result.status === 'fulfilled',
    )
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    )
    expect(fulfilled).toHaveLength(1)
    expect(fulfilled[0]?.value.outcome).toBe('submitted')
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toBeInstanceOf(SubmissionWorkflowError)
    expect((rejected[0]?.reason as SubmissionWorkflowError).code).toBe(
      'DUPLICATE_SUBMISSION',
    )
    expect(firstSign).toHaveBeenCalledTimes(1)
    expect(secondSign).not.toHaveBeenCalled()
    expect(broadcast).toHaveBeenCalledTimes(1)
    await expect(opened.repos.activity.list()).resolves.toHaveLength(1)
  })
  it('serializes concurrent attempts through the fallback mutex without Web Locks', async () => {
    const opened = await storage()
    const broadcast = acceptedBroadcast()
    const sign = signer()
    const results = await Promise.allSettled([
      submitPayment(
        plan,
        sign,
        submission(opened, broadcast, 'activity-fallback', { locks: null }),
      ),
      submitPayment(
        plan,
        signer(),
        submission(opened, broadcast, 'activity-fallback-2', { locks: null }),
      ),
    ])
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1)
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledTimes(1)
  })
  it('returns unknown when the outcome cannot be persisted after broadcast', async () => {
    const opened = await storage()
    const broadcast = acceptedBroadcast()
    vi.spyOn(
      opened.repos.activity,
      'putWithBalanceInvalidation',
    ).mockRejectedValueOnce(new Error('storage failed'))
    const result = await submitPayment(
      plan,
      signer(),
      submission(opened, broadcast, 'activity-1'),
    )
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(result.outcome).toBe('submission_unknown')
    expect(result.record.status).toBe('submission_unknown')
    expect(result.persistenceWarning).toMatch(/could not be saved/i)
    await expectStoredRecord(opened, 'activity-1', { status: 'submitting' })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 1, reason: 'submission' })
  })
  it('deduplicates a reloaded attempt without signing or broadcasting again', async () => {
    const opened = await storage()
    await submitPayment(
      plan,
      signer(),
      submission(opened, acceptedBroadcast(), 'activity-reload'),
    )
    const signAfterReload = signer()
    const broadcastAfterReload = acceptedBroadcast()
    const reloaded = new SubmissionWorkflow(
      submission(opened, broadcastAfterReload, 'activity-reload-2', {
        now: () => NOW + 5_000,
      }),
    )
    await expect(reloaded.submit(plan, signAfterReload)).rejects.toMatchObject({
      code: 'DUPLICATE_SUBMISSION',
    })
    expectNeverCalled(signAfterReload, broadcastAfterReload)
  })
  it.each([
    'submitting',
    'submitted',
    'confirmed',
    'submission_unknown',
  ] as const)(
    'blocks a new attempt while an existing %s record owns the fingerprint',
    async (status) => {
      const opened = await storage()
      await opened.repos.activity.put(activityRecord({ status }))
      const broadcast = acceptedBroadcast()
      const sign = signer()
      await expect(
        submitPayment(
          plan,
          sign,
          submission(opened, broadcast, 'activity-blocked'),
        ),
      ).rejects.toMatchObject({ code: 'DUPLICATE_SUBMISSION' })
      expectNeverCalled(sign, broadcast)
    },
  )
  it('uses a cross-tab lock name derived from the plan fingerprint', async () => {
    const opened = await storage()
    const locks = createFakeLockManager()
    await submitPayment(
      plan,
      signer(),
      submission(opened, acceptedBroadcast(), 'activity-lock', { locks }),
    )
    expect(locks.names).toEqual([submissionLockName('dd'.repeat(32))])
    expect(locks.names[0]).toContain('dd'.repeat(32))
  })
})
describe('submission safety boundaries', () => {
  it('rejects an unavailable cross-tab lock instead of silently using tab-local state', async () => {
    const opened = await storage()
    await expect(
      submitPayment(plan, signer(), {
        activity: opened.repos.activity,
        broadcast: acceptedBroadcast(),
        createId: () => 'activity-no-lock',
      }),
    ).rejects.toMatchObject({ code: 'CROSS_TAB_LOCK_UNAVAILABLE' })
  })
  it('rejects a signed hash that does not match the payload before persisting', async () => {
    const opened = await storage()
    const broadcast = acceptedBroadcast()
    await expect(
      submitPayment(plan, signer(OTHER_HASH), {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        createId: () => 'activity-invalid-hash',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_SIGNED_TRANSACTION' })
    expect(broadcast).not.toHaveBeenCalled()
    await expectEmptyActivity(opened)
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toBeUndefined()
  })
})
describe('recoverAbandonedSubmissions', () => {
  it('waits for a live submission lock and preserves the winning final status', async () => {
    const opened = await storage()
    const locks = createFakeLockManager()
    const stored = activityRecord({ status: 'submitting' })
    await opened.repos.activity.put(stored)
    let release: (() => void) | undefined
    const holding = locks.request(
      submissionLockName(stored.planFingerprint),
      { mode: 'exclusive' },
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const recovery = recoverAbandonedSubmissions({
      activity: opened.repos.activity,
      locks,
      now: () => NOW,
    })
    await Promise.resolve()
    await Promise.resolve()
    await opened.repos.activity.put({ ...stored, status: 'submitted' })
    release?.()
    await holding
    await expect(recovery).resolves.toEqual([])
    await expectStoredRecord(opened, stored.id, { status: 'submitted' })
  })
  it('converts an abandoned submitting record to submission_unknown without broadcasting', async () => {
    const opened = await storage()
    await opened.repos.activity.put(activityRecord({ status: 'submitting' }))
    const recovered = await recoverAbandonedSubmissions({
      activity: opened.repos.activity,
      locks: createFakeLockManager(),
      now: () => NOW,
    })
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({
      id: 'activity-seed',
      status: 'submission_unknown',
      confirmations: '0',
      updatedAt: iso(NOW),
    })
    await expectStoredRecord(opened, 'activity-seed', {
      status: 'submission_unknown',
    })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 1, reason: 'recovery' })
  })
  it('is idempotent and leaves every other status untouched', async () => {
    const opened = await storage()
    await opened.repos.activity.put(
      activityRecord({ id: 'submitting', status: 'submitting' }),
    )
    for (const status of [
      'submitted',
      'confirmed',
      'submission_unknown',
      'rejected',
    ] as const) {
      await opened.repos.activity.put(
        activityRecord({
          id: status,
          status,
          planFingerprint: status.padEnd(64, '0').slice(0, 64),
        }),
      )
    }
    const locks = createFakeLockManager()
    const first = await recoverAbandonedSubmissions({
      activity: opened.repos.activity,
      locks,
      now: () => NOW,
    })
    const second = await recoverAbandonedSubmissions({
      activity: opened.repos.activity,
      locks,
      now: () => NOW + 1_000,
    })
    expect(first.map((record) => record.id)).toEqual(['submitting'])
    expect(second).toEqual([])
    const records = await opened.repos.activity.list()
    expect(
      Object.fromEntries(records.map((record) => [record.id, record.status])),
    ).toMatchObject({
      submitting: 'submission_unknown',
      submitted: 'submitted',
      confirmed: 'confirmed',
      submission_unknown: 'submission_unknown',
      rejected: 'rejected',
    })
  })
})
describe('verifyAndSubmitPayment preflight and dispatch checks', () => {
  it('verifies fresh bound info and UTXOs under one fingerprint lock, then broadcasts once to the reviewed URL', async () => {
    const { opened, prepared } = await reviewedPayment()
    const order: string[] = []
    const { client, getInfo, getAddressUtxos } = verifyClient({
      onInfo: () => {
        order.push('info')
      },
      onUtxos: () => {
        order.push('utxos')
      },
    })
    const locks = createFakeLockManager()
    const sign = signer()
    let broadcastOptions: unknown
    const broadcast = vi.fn<BroadcastTransaction>(
      async (_transaction, _expectedHash, options) => {
        broadcastOptions = options
        return { hash: TRANSACTION_HASH, duplicate: false }
      },
    )
    const started: ActivityRecord[] = []
    const submitted: ActivityRecord[] = []
    const result = await verify(opened, prepared, sign, broadcast, client, {
      locks,
      selectedProfileId: REVIEWED_PROFILE.id,
      createId: () => 'activity-verified',
      onSubmissionStarted: (record) => started.push(record),
      onSubmitted: (record) => submitted.push(record),
    })
    expect(order).toEqual(['info', 'utxos'])
    expect(getInfo).toHaveBeenCalledTimes(1)
    expect(getAddressUtxos).toHaveBeenCalledTimes(1)
    expect(locks.names).toEqual([submissionLockName(prepared.plan.fingerprint)])
    expect(sign).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledWith(
      expect.objectContaining({
        fingerprint: prepared.plan.fingerprint,
        nodeProfile: expect.objectContaining({
          id: REVIEWED_PROFILE.id,
          network: REVIEWED_PROFILE.network,
        }),
      }),
    )
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcastOptions).toMatchObject({
      nodeUrl: REVIEWED_PROFILE.baseUrl,
      signal: expect.anything(),
    })
    expect(result.outcome).toBe('submitted')
    expect(result.transactionHash).toBe(TRANSACTION_HASH)
    expect(result.record).toMatchObject({
      id: 'activity-verified',
      planFingerprint: prepared.plan.fingerprint,
      nodeProfileId: REVIEWED_PROFILE.id,
      networkId: REVIEWED_PROFILE.network.networkId,
      status: 'submitted',
    })
    expect(started).toHaveLength(1)
    expect(started[0]?.status).toBe('submitting')
    expect(submitted).toEqual([result.record])
    const records = await opened.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      id: 'activity-verified',
      planFingerprint: prepared.plan.fingerprint,
      networkId: REVIEWED_PROFILE.network.networkId,
      status: 'submitted',
    })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, REVIEWED_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 2, reason: 'outcome' })
  })
  it('resumes preparation, review, and single-broadcast signing after syncing clears', async () => {
    const opened = await storage()
    let info: RevisedNodeInfo = VERIFY_INFO
    const client = {
      getInfo: vi.fn(async () => info),
      getAddressUtxos: vi.fn(async () => toUtxoPage([REVIEWED_UTXO])),
    }
    const context = {
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
    }
    expect(
      await refreshAccount(ACCOUNT, REVIEWED_PROFILE, {
        ...context,
        now: () => NOW,
      }),
    ).toMatchObject({ state: 'ready', ready: true })
    info = { ...VERIFY_INFO, syncing: true }
    expect(
      await refreshAccount(ACCOUNT, REVIEWED_PROFILE, {
        ...context,
        now: () => NOW + 1_000,
      }),
    ).toMatchObject({ state: 'syncing', ready: false, cache: { stale: true } })
    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: REVIEWED_PROFILE,
        recipient: 'cc'.repeat(32),
        amount: 100n,
        ...context,
        now: () => NOW + 1_500,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_DISABLED' })
    info = VERIFY_INFO
    expect(
      await refreshAccount(ACCOUNT, REVIEWED_PROFILE, {
        ...context,
        now: () => NOW + 2_000,
      }),
    ).toMatchObject({ state: 'ready', ready: true, cache: { stale: false } })
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: REVIEWED_PROFILE,
      recipient: 'cc'.repeat(32),
      amount: 100n,
      ...context,
      now: () => NOW + 2_500,
    })
    expect(prepared.review).toMatchObject({
      networkLabel: REVIEWED_PROFILE.networkLabel,
      nodeProfileId: REVIEWED_PROFILE.id,
      amount: '100',
    })
    await opened.repos.settings.put(NODE_PROFILES_KEY, [REVIEWED_PROFILE])
    await opened.repos.settings.put(SELECTED_PROFILE_KEY, REVIEWED_PROFILE.id)
    const sign = signer()
    const broadcast = acceptedBroadcast()
    const result = await verify(opened, prepared, sign, broadcast, client, {
      selectedProfileId: REVIEWED_PROFILE.id,
      createId: () => 'activity-recovered',
      now: () => NOW + 3_000,
    })
    expect(result.outcome).toBe('submitted')
    expect(sign).toHaveBeenCalledTimes(1)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(result.record).toMatchObject({
      id: 'activity-recovered',
      status: 'submitted',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
    await expect(opened.repos.activity.list()).resolves.toHaveLength(1)
  })
  it.each<[string, Parameters<typeof preflightRejection>[0]]>([
    [
      'blocks a duplicate fingerprint before preflight and signing',
      {
        code: 'DUPLICATE_SUBMISSION',
        infoCalls: 0,
        utxoCalls: 0,
        activityLength: 1,
        setup: (opened, prepared) =>
          opened.repos.activity.put(
            activityRecord({
              id: 'activity-existing',
              planFingerprint: prepared.plan.fingerprint,
              nodeProfileId: REVIEWED_PROFILE.id,
              networkId: REVIEWED_PROFILE.network.networkId,
              status: 'submitted',
            }),
          ),
      },
    ],
    [
      'rejects a changed current profile or binding before reading the node',
      {
        code: 'PROFILE_CHANGED',
        infoCalls: 0,
        utxoCalls: 0,
        overrides: {
          currentProfile: {
            ...REVIEWED_PROFILE,
            network: {
              ...REVIEWED_PROFILE.network,
              networkId: 'ff'.repeat(32),
            },
          },
        },
      },
    ],
    [
      'aborts before reading the node when the persisted selection differs before preflight',
      {
        code: 'PROFILE_CHANGED',
        infoCalls: 0,
        utxoCalls: 0,
        setup: (opened) =>
          opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id),
      },
    ],
    [
      'aborts before signing on fresh /info network mismatch',
      {
        code: 'NODE_MISMATCH',
        infoCalls: 1,
        utxoCalls: 0,
        client: { info: { ...VERIFY_INFO, network_id: 'ff'.repeat(32) } },
      },
    ],
    [
      'aborts before signing on fresh /info syncing node',
      {
        code: 'NODE_SYNCING',
        infoCalls: 1,
        utxoCalls: 0,
        client: { info: { ...VERIFY_INFO, syncing: true } },
      },
    ],
    [
      'aborts before signing when the balance epoch advances before preflight',
      {
        code: 'BALANCE_INVALIDATED',
        infoCalls: 0,
        utxoCalls: 0,
        setup: (opened) =>
          opened.repos.reconciliation.bump(
            ACCOUNT.id,
            REVIEWED_PROFILE.id,
            'submission',
            () => NOW,
          ),
      },
    ],
    [
      'aborts before signing when the fresh UTXO fingerprint changes',
      {
        code: 'PLAN_CHANGED',
        client: { outputs: [makeUtxo(150n, ACCOUNT.address, '22', 0)] },
      },
    ],
    [
      'maps a preflight settings read failure to a typed storage failure before signing',
      {
        code: 'STORAGE_FAILURE',
        infoCalls: 0,
        settingsGetFails: true,
      },
    ],
  ])('%s', async (_name, options) => {
    await preflightRejection(options)
  })
  it.each<[string, Parameters<typeof sweepRejection>[0]]>([
    [
      'aborts before signing when the selected profile changes during the preflight sweep',
      {
        code: 'PROFILE_CHANGED',
        overrides: { selectedProfileId: REVIEWED_PROFILE.id },
        infoCalls: 1,
        mutate: (opened) =>
          opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id),
      },
    ],
    [
      'aborts before signing when the persisted profile changes during the preflight sweep',
      {
        code: 'PROFILE_CHANGED',
        infoCalls: 1,
        utxoCalls: 1,
        mutate: (opened) =>
          opened.repos.settings.put(NODE_PROFILES_KEY, [
            { ...REVIEWED_PROFILE, baseUrl: 'http://127.0.0.1:5555' },
          ]),
      },
    ],
    [
      'aborts before signing when the balance epoch advances during the preflight sweep',
      {
        code: 'BALANCE_INVALIDATED',
        mutate: (opened) =>
          opened.repos.reconciliation.bump(
            ACCOUNT.id,
            REVIEWED_PROFILE.id,
            'submission',
            () => NOW,
          ),
      },
    ],
  ])('%s', async (_name, options) => {
    await sweepRejection(options)
  })
  it('persists a local rejection with the exact reason when the selected profile changes during signing', async () => {
    const { opened, ctx, result } = await pausedCancellation({
      overrides: {
        selectedProfileId: REVIEWED_PROFILE.id,
        createId: () => 'activity-local-reject',
      },
      mutate: (opened) =>
        opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id),
    })
    expectProfileRejection(
      result,
      { confirmations: '0', broadcastAccepted: false },
      'activity-local-reject',
    )
    expect(result.transactionHash).toBe(TRANSACTION_HASH)
    expect(result.persistenceWarning).toBeNull()
    expect(ctx.sign).toHaveBeenCalledTimes(1)
    expect(ctx.broadcast).not.toHaveBeenCalled()
    expect(ctx.started).toHaveLength(1)
    expect(ctx.started[0]).toMatchObject({
      id: 'activity-local-reject',
      status: 'submitting',
    })
    expect(ctx.submitted).toEqual([result.record])
    const records = await opened.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      id: 'activity-local-reject',
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
  })
  it('persists a local rejection when the selected profile changes during the durable submitting write', async () => {
    const { opened, prepared } = await reviewedPayment()
    const originalCreate =
      opened.repos.activity.createWithBalanceInvalidation.bind(
        opened.repos.activity,
      )
    const writeCompleted = deferred()
    const releaseWrite = deferred()
    vi.spyOn(
      opened.repos.activity,
      'createWithBalanceInvalidation',
    ).mockImplementation(async (record, context) => {
      await originalCreate(record, context)
      writeCompleted.resolve()
      await releaseWrite.promise
    })
    const broadcast = vi.fn<BroadcastTransaction>()
    const verifying = verify(
      opened,
      prepared,
      signer(),
      broadcast,
      verifyClient().client,
      {
        createId: () => 'activity-write-reject',
      },
    )
    await writeCompleted.promise
    await expectStoredRecord(opened, 'activity-write-reject', {
      status: 'submitting',
    })
    await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
    releaseWrite.resolve()
    const result = await verifying
    expect(result.outcome).toBe('rejected')
    expect(broadcast).not.toHaveBeenCalled()
    expect(result.record).toMatchObject({
      id: 'activity-write-reject',
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
    })
    await expectStoredRecord(opened, 'activity-write-reject', {
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
  })
  it('returns submission_unknown when the pre-dispatch connection recheck cannot be read', async () => {
    const { opened, ctx, result } = await pausedCancellation({
      overrides: { createId: () => 'activity-recheck-read-fail' },
      mutate: async (opened) => {
        vi.spyOn(opened.repos.settings, 'get').mockRejectedValueOnce(
          new Error('settings unavailable'),
        )
      },
    })
    expect(result.outcome).toBe('submission_unknown')
    expect(result.transactionHash).toBe(TRANSACTION_HASH)
    expect(result.persistenceWarning).toMatch(/could not be saved/i)
    expect(result.record).toMatchObject({
      id: 'activity-recheck-read-fail',
      status: 'submission_unknown',
      networkId: REVIEWED_PROFILE.network.networkId,
      confirmations: '0',
      broadcastAccepted: false,
    })
    expect(ctx.sign).toHaveBeenCalledTimes(1)
    expect(ctx.broadcast).not.toHaveBeenCalled()
    expect(ctx.submitted).toEqual([result.record])
    await expectStoredRecord(opened, 'activity-recheck-read-fail', {
      status: 'submitting',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
    await recoverAsUnknown(opened, 'activity-recheck-read-fail')
    expect(ctx.broadcast).not.toHaveBeenCalled()
  })
  it('persists a local rejection when the live selected profile id changes before settings commit', async () => {
    let liveSelectedId: string | null = REVIEWED_PROFILE.id
    const { opened, ctx, result } = await pausedCancellation({
      overrides: {
        selectedProfileId: REVIEWED_PROFILE.id,
        getCurrentProfile: () => REVIEWED_PROFILE,
        getSelectedProfileId: () => liveSelectedId,
        createId: () => 'activity-live-selection',
      },
      mutate: async (opened) => {
        liveSelectedId = OTHER_PROFILE.id
        await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
      },
    })
    expectProfileRejection(
      result,
      { broadcastAccepted: false },
      'activity-live-selection',
    )
    expect(ctx.broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.settings.get(SELECTED_PROFILE_KEY)).resolves.toBe(
      REVIEWED_PROFILE.id,
    )
    const records = await opened.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      id: 'activity-live-selection',
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
    })
  })
  it('persists a local rejection when the live current profile changes before settings commit', async () => {
    let liveProfile: BoundNodeProfile = REVIEWED_PROFILE
    const { opened, ctx, result } = await pausedCancellation({
      overrides: {
        selectedProfileId: REVIEWED_PROFILE.id,
        getCurrentProfile: () => liveProfile,
        getSelectedProfileId: () => REVIEWED_PROFILE.id,
        createId: () => 'activity-live-profile',
      },
      mutate: (opened) => {
        liveProfile = { ...REVIEWED_PROFILE, baseUrl: 'http://127.0.0.1:5555' }
        return opened.repos.settings.put(
          SELECTED_PROFILE_KEY,
          REVIEWED_PROFILE.id,
        )
      },
    })
    expectProfileRejection(
      result,
      { broadcastAccepted: false },
      'activity-live-profile',
    )
    expect(ctx.broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.settings.get(SELECTED_PROFILE_KEY)).resolves.toBe(
      REVIEWED_PROFILE.id,
    )
    await expectStoredRecord(opened, 'activity-live-profile', {
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
    })
  })
  it('leaves submitting for startup unknown recovery when the local rejection cannot be saved', async () => {
    const { opened, ctx, result } = await pausedCancellation({
      overrides: { createId: () => 'activity-reject-lost' },
      mutate: async (opened) => {
        vi.spyOn(
          opened.repos.activity,
          'putWithBalanceInvalidation',
        ).mockRejectedValueOnce(new Error('disk full'))
        await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
      },
    })
    expect(result.outcome).toBe('submission_unknown')
    expect(result.record.status).toBe('submission_unknown')
    expect(result.persistenceWarning).toMatch(/could not be saved/i)
    expect(ctx.broadcast).not.toHaveBeenCalled()
    await expectStoredRecord(opened, 'activity-reject-lost', {
      status: 'submitting',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
    await recoverAsUnknown(opened, 'activity-reject-lost')
    expect(ctx.broadcast).not.toHaveBeenCalled()
  })
  it('reconciles the original record once when the selected profile changes after dispatch begins', async () => {
    const { opened, prepared } = await reviewedPayment()
    const broadcastStarted = deferred()
    const releaseBroadcast = deferred()
    const broadcast = vi.fn<BroadcastTransaction>(async () => {
      broadcastStarted.resolve()
      await releaseBroadcast.promise
      return { hash: TRANSACTION_HASH, duplicate: false }
    })
    const submitted: ActivityRecord[] = []
    const verifying = verify(
      opened,
      prepared,
      signer(),
      broadcast,
      verifyClient().client,
      {
        createId: () => 'activity-after-dispatch',
        onSubmitted: (record) => submitted.push(record),
      },
    )
    await broadcastStarted.promise
    await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
    await opened.repos.settings.put(NODE_PROFILES_KEY, [
      REVIEWED_PROFILE,
      OTHER_PROFILE,
    ])
    releaseBroadcast.resolve()
    const result = await verifying
    expect(result.outcome).toBe('submitted')
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcast.mock.calls[0]?.[2]).toMatchObject({
      nodeUrl: REVIEWED_PROFILE.baseUrl,
    })
    expect(result.record).toMatchObject({
      id: 'activity-after-dispatch',
      status: 'submitted',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
    expect(submitted).toEqual([result.record])
    const records = await opened.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      id: 'activity-after-dispatch',
      status: 'submitted',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, REVIEWED_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 2, reason: 'outcome' })
  })
})
describe('submission signer validation', () => {
  it.each([
    [
      'a malformed hash',
      () => signer('not-a-hash'),
      'INVALID_SIGNED_TRANSACTION',
    ],
    [
      'a malformed payload',
      () =>
        vi.fn<PaymentSigner>(async () => ({
          hash: TRANSACTION_HASH,
          payload: { inputs: 'bad', outputs: [] } as unknown as Transaction,
        })),
      'INVALID_SIGNED_TRANSACTION',
    ],
    [
      'a signer failure',
      () =>
        vi.fn<PaymentSigner>(async () => {
          throw new Error('signer locked')
        }),
      'SIGNING_FAILED',
    ],
  ])(
    'maps %s to %s before persisting or broadcasting',
    async (_label, makeSigner, code) => {
      const opened = await storage()
      const broadcast = vi.fn<BroadcastTransaction>()
      const sign = makeSigner()
      await expect(
        submitPayment(
          plan,
          sign,
          submission(opened, broadcast, 'activity-malformed'),
        ),
      ).rejects.toMatchObject({ code })
      expect(sign).toHaveBeenCalledTimes(1)
      expect(broadcast).not.toHaveBeenCalled()
      await expectEmptyActivity(opened)
    },
  )
})
