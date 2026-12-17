import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  NODE_PROFILES_KEY,
  SELECTED_PROFILE_KEY,
} from '../../src/features/settings/profileStore'
import { toHex } from '../../src/lib/helm/hex'
import { computeTransactionHash } from '../../src/lib/helm/transaction'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type {
  BoundNodeProfile,
  NodeProfile,
  OutputEntry,
  Transaction,
  TransactionPlan,
  UtxoPage,
} from '../../src/lib/helm/types'
import {
  HelmNodeRejectedError,
  HelmSubmissionUnknownError,
} from '../../src/lib/helm/errors'
import type { ActivityRecord } from '../../src/lib/storage/db'
import {
  SubmissionWorkflow,
  SubmissionWorkflowError,
  recoverAbandonedSubmissions,
  submissionLockName,
  submitPayment,
  verifyAndSubmitPayment,
  type BroadcastTransaction,
  type PaymentSigner,
} from '../../src/lib/workflows/submission'
import {
  preparePayment,
  refreshAccount,
  type PreparedPayment,
  type WalletHelmClient,
} from '../../src/lib/workflows/wallet'
import {
  ACCOUNT,
  NODE_PROFILE,
  ZERO_32,
  createFakeLockManager,
  iso,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from './fixtures'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const RECIPIENT = 'cc'.repeat(32)
const PLAN_FINGERPRINT = 'dd'.repeat(32)

const PAYLOAD: Transaction = {
  inputs: [],
  outputs: [],
}
const TRANSACTION_HASH = toHex(computeTransactionHash(PAYLOAD))

const plan: TransactionPlan = {
  accountId: ACCOUNT.id,
  nodeProfile: NODE_PROFILE,
  recipient: RECIPIENT,
  amount: 100n,
  fee: 0n,
  selectedUtxos: [makeUtxo(150n)],
  outputs: [
    {
      version: 1,
      amount: 100n,
      data: ZERO_32,
      commitment: RECIPIENT,
    },
    {
      version: 1,
      amount: 50n,
      data: ZERO_32,
      commitment: ACCOUNT.address,
    },
  ],
  sighash: new Uint8Array(32),
  fingerprint: PLAN_FINGERPRINT,
}

const storages: TestStorage[] = []

async function storage(): Promise<TestStorage> {
  const opened = await openTestStorage('helm-submission-workflow')
  storages.push(opened)
  return opened
}

function signer(
  hash = TRANSACTION_HASH,
  overrides: Partial<PaymentSigner> = {},
): PaymentSigner & ReturnType<typeof vi.fn> {
  return Object.assign(
    vi.fn<PaymentSigner>(async () => ({ hash, payload: PAYLOAD })),
    overrides,
  )
}

function activityRecord(
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id: 'activity-seed',
    planFingerprint: PLAN_FINGERPRINT,
    transactionHash: TRANSACTION_HASH,
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    recipient: RECIPIENT,
    amount: '100',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: iso(NOW - 5_000),
    updatedAt: iso(NOW - 5_000),
    ...overrides,
  }
}

afterEach(async () => {
  for (const opened of storages.splice(0)) {
    await opened.close()
  }
})

describe('submitPayment success', () => {
  it('persists the recipient data tag for a data-tagged address', async () => {
    const opened = await storage()
    const data = '01'.repeat(32)
    const tagged: TransactionPlan = {
      ...plan,
      recipientData: data,
      fingerprint: 'ee'.repeat(32),
    }

    const result = await submitPayment(tagged, signer(), {
      activity: opened.repos.activity,
      broadcast: vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false })),
      locks: createFakeLockManager(),
      createId: () => 'activity-tagged',
      now: () => NOW,
    })

    expect(result.record.recipientData).toBe(data)
    expect((await opened.repos.activity.get('activity-tagged'))?.recipientData).toBe(
      data,
    )
  })

  it('signs once, persists submitting before the single broadcast, and stores no payload', async () => {
    const opened = await storage()
    const sign = signer()
    let statusDuringBroadcast: string | undefined
    const broadcast = vi.fn(async () => {
      const records = await opened.repos.activity.list()
      statusDuringBroadcast = records[0]?.status
      return { hash: TRANSACTION_HASH, duplicate: false }
    })

    const result = await submitPayment(plan, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      createId: () => 'activity-1',
      now: () => NOW,
    })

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
      planFingerprint: PLAN_FINGERPRINT,
      transactionHash: TRANSACTION_HASH,
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      recipient: RECIPIENT,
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
    expect(records[0]).not.toHaveProperty('payload')
    expect(records[0]).not.toHaveProperty('signature')
    expect(records[0]).not.toHaveProperty('witness')
    expect(records[0]).not.toHaveProperty('sighash')
    const serialized = JSON.stringify(records)
    expect(serialized).not.toContain('payload')
    expect(serialized).not.toContain('signature')
    expect(serialized).not.toContain('witness')
    expect(serialized).not.toContain('sighash')
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 2, reason: 'outcome' })
  })

  it('notifies the start transition before broadcasting', async () => {
    const opened = await storage()
    const order: string[] = []
    await submitPayment(plan, signer(), {
      activity: opened.repos.activity,
      broadcast: vi.fn(async () => {
        order.push('broadcast')
        return { hash: TRANSACTION_HASH, duplicate: false }
      }),
      locks: createFakeLockManager(),
      createId: () => 'activity-1',
      now: () => NOW,
      onSubmissionStarted: () => order.push('started'),
    })

    expect(order).toEqual(['started', 'broadcast'])
  })

  it('uses the UUID factory for distinct activity ids', async () => {
    const opened = await storage()
    let nextId = 0
    const options = {
      activity: opened.repos.activity,
      broadcast: vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false })),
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

    const ids = (await opened.repos.activity.list()).map((record) => record.id)
    expect(ids).toEqual(['activity-1', 'activity-2'])
  })
})

describe('submitPayment failures', () => {
  it('treats a matching pending duplicate as submitted and accepted', async () => {
    const opened = await storage()
    const broadcast = vi.fn<BroadcastTransaction>(async () => ({
      hash: TRANSACTION_HASH,
      duplicate: true,
    }))

    const result = await submitPayment(plan, signer(), {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      createId: () => 'activity-duplicate',
      now: () => NOW,
    })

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

      const result = await submitPayment(plan, signer(), {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        createId: () => 'activity-rejected-code',
        now: () => NOW,
      })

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
    const sign = signer()
    const locks = createFakeLockManager()

    const rejected = await submitPayment(plan, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks,
      createId: () => 'activity-rejected',
      now: () => NOW,
    })

    expect(rejected.outcome).toBe('rejected')
    expect(rejected.record).toMatchObject({
      status: 'rejected',
      confirmations: '0',
      broadcastAccepted: false,
      failureCode: 'node_rejected',
      failureMessage: 'rejected by node',
    })

    const retried = await submitPayment(plan, signer(), {
      activity: opened.repos.activity,
      broadcast,
      locks,
      createId: () => 'activity-retry',
      now: () => NOW + 1_000,
    })

    expect(retried.outcome).toBe('submitted')
    expect(broadcast).toHaveBeenCalledTimes(2)
    const records = await opened.repos.activity.list()
    expect(records.map((record) => record.id).sort()).toEqual([
      'activity-rejected',
      'activity-retry',
    ])
  })

  it.each([
    ['a timeout', new HelmSubmissionUnknownError('timeout')],
    ['a network failure', new TypeError('network down')],
    ['a non-400 HTTP failure', new HelmSubmissionUnknownError('HTTP 502')],
    ['a malformed success response', new HelmSubmissionUnknownError('malformed')],
    ['a mismatched hash', new HelmSubmissionUnknownError('hash mismatch')],
  ])(
    'records submission_unknown with one broadcast for %s',
    async (_label, error) => {
      const opened = await storage()
      const broadcast = vi.fn(async () => {
        throw error
      })
      const sign = signer()

      const result = await submitPayment(plan, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        createId: () => 'activity-unknown',
        now: () => NOW,
      })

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
    const result = await submitPayment(plan, signer(), {
      activity: opened.repos.activity,
      broadcast: vi.fn(async () => ({ hash: '99'.repeat(32), duplicate: false })),
      locks: createFakeLockManager(),
      createId: () => 'activity-mismatch',
      now: () => NOW,
    })

    expect(result.outcome).toBe('submission_unknown')
    expect(result.record.status).toBe('submission_unknown')
  })

  it('does not broadcast when the crash happens before the submitting record commits', async () => {
    const opened = await storage()
    const broadcast = vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false }))
    const sign = signer()
    const create = vi
      .spyOn(opened.repos.activity, 'createWithBalanceInvalidation')
      .mockRejectedValueOnce(new Error('crash before persist'))

    await expect(
      submitPayment(plan, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        createId: () => 'activity-crash',
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_FAILURE' })

    expect(sign).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toBeUndefined()
  })

  it('prevents duplicate same-fingerprint attempts across concurrent tabs', async () => {
    const opened = await storage()
    const locks = createFakeLockManager()
    const broadcast = vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false }))
    const options = {
      activity: opened.repos.activity,
      broadcast,
      locks,
      createId: () => 'activity-concurrent',
      now: () => NOW,
    }
    const first = new SubmissionWorkflow(options)
    const second = new SubmissionWorkflow(options)
    const firstSign = signer()
    const secondSign = signer()

    const results = await Promise.allSettled([
      first.submit(plan, firstSign),
      second.submit(plan, secondSign),
    ])

    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof submitPayment>>> =>
        result.status === 'fulfilled',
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
    const broadcast = vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false }))
    const sign = signer()

    const results = await Promise.allSettled([
      submitPayment(plan, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: null,
        createId: () => 'activity-fallback',
        now: () => NOW,
      }),
      submitPayment(plan, signer(), {
        activity: opened.repos.activity,
        broadcast,
        locks: null,
        createId: () => 'activity-fallback-2',
        now: () => NOW,
      }),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledTimes(1)
  })

  it('returns unknown when the outcome cannot be persisted after broadcast', async () => {
    const opened = await storage()
    const broadcast = vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false }))
    vi.spyOn(
      opened.repos.activity,
      'putWithBalanceInvalidation',
    ).mockRejectedValueOnce(new Error('storage failed'))

    const result = await submitPayment(plan, signer(), {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      createId: () => 'activity-1',
      now: () => NOW,
    })

    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(result.outcome).toBe('submission_unknown')
    expect(result.record.status).toBe('submission_unknown')
    expect(result.persistenceWarning).toMatch(/could not be saved/i)
    await expect(opened.repos.activity.get('activity-1')).resolves.toMatchObject({
      status: 'submitting',
    })
    await expect(
      opened.repos.reconciliation.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ epoch: 1, reason: 'submission' })
  })

  it('deduplicates a reloaded attempt without signing or broadcasting again', async () => {
    const opened = await storage()
    await submitPayment(plan, signer(), {
      activity: opened.repos.activity,
      broadcast: vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false })),
      locks: createFakeLockManager(),
      createId: () => 'activity-reload',
      now: () => NOW,
    })

    const signAfterReload = signer()
    const broadcastAfterReload = vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false }))
    const reloaded = new SubmissionWorkflow({
      activity: opened.repos.activity,
      broadcast: broadcastAfterReload,
      locks: createFakeLockManager(),
      createId: () => 'activity-reload-2',
      now: () => NOW + 5_000,
    })

    await expect(reloaded.submit(plan, signAfterReload)).rejects.toMatchObject({
      code: 'DUPLICATE_SUBMISSION',
    })
    expect(signAfterReload).not.toHaveBeenCalled()
    expect(broadcastAfterReload).not.toHaveBeenCalled()
  })

  it.each(['submitting', 'submitted', 'confirmed', 'submission_unknown'] as const)(
    'blocks a new attempt while an existing %s record owns the fingerprint',
    async (status) => {
      const opened = await storage()
      await opened.repos.activity.put(activityRecord({ status }))
      const broadcast = vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false }))
      const sign = signer()

      await expect(
        submitPayment(plan, sign, {
          activity: opened.repos.activity,
          broadcast,
          locks: createFakeLockManager(),
          createId: () => 'activity-blocked',
          now: () => NOW,
        }),
      ).rejects.toMatchObject({ code: 'DUPLICATE_SUBMISSION' })
      expect(sign).not.toHaveBeenCalled()
      expect(broadcast).not.toHaveBeenCalled()
    },
  )

  it('uses a cross-tab lock name derived from the plan fingerprint', async () => {
    const opened = await storage()
    const locks = createFakeLockManager()

    await submitPayment(plan, signer(), {
      activity: opened.repos.activity,
      broadcast: vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false })),
      locks,
      createId: () => 'activity-lock',
      now: () => NOW,
    })

    expect(locks.names).toEqual([submissionLockName(PLAN_FINGERPRINT)])
    expect(locks.names[0]).toContain(PLAN_FINGERPRINT)
  })
})

describe('submission safety boundaries', () => {
  it('rejects an unavailable cross-tab lock instead of silently using tab-local state', async () => {
    const opened = await storage()

    await expect(
      submitPayment(plan, signer(), {
        activity: opened.repos.activity,
        broadcast: vi.fn(async () => ({ hash: TRANSACTION_HASH, duplicate: false })),
        createId: () => 'activity-no-lock',
      }),
    ).rejects.toMatchObject({ code: 'CROSS_TAB_LOCK_UNAVAILABLE' })
  })

  it('rejects a signed hash that does not match the payload before persisting', async () => {
    const opened = await storage()
    const broadcast = vi.fn(async () => ({ hash: '99'.repeat(32), duplicate: false }))

    await expect(
      submitPayment(plan, signer('99'.repeat(32)), {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        createId: () => 'activity-invalid-hash',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_SIGNED_TRANSACTION' })
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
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
      () => new Promise<void>((resolve) => {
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
    await expect(opened.repos.activity.get(stored.id)).resolves.toMatchObject({
      status: 'submitted',
    })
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
    await expect(opened.repos.activity.get('activity-seed')).resolves.toMatchObject({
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
    for (const status of ['submitted', 'confirmed', 'submission_unknown', 'rejected'] as const) {
      await opened.repos.activity.put(
        activityRecord({
          id: status,
          status,
          planFingerprint: status.repeat(1).padEnd(64, '0').slice(0, 64),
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

const REVIEWED_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  id: 'node-reviewed',
  name: 'Reviewed node',
  baseUrl: 'http://127.0.0.1:3333',
  dedicated: false,
}

const OTHER_PROFILE: BoundNodeProfile = {
  ...REVIEWED_PROFILE,
  id: 'node-other',
  name: 'Other node',
  baseUrl: 'http://127.0.0.1:4444',
}

const REVIEWED_UTXO = makeUtxo(150n, ACCOUNT.address, '11', 0)

const VERIFY_INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 1n,
  profile: 'helm-revised-pilot-v1',
  network_id: REVIEWED_PROFILE.network.networkId,
  genesis_hash: REVIEWED_PROFILE.network.genesisHash,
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

function deferred(): {
  promise: Promise<void>
  resolve: () => void
  reject: (reason?: unknown) => void
} {
  let resolve!: () => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function toUtxoPage(entries: OutputEntry[]): UtxoPage {
  return {
    items: entries.map((entry) => ({
      id: entry.id,
      output: entry.output,
      spent_in_mempool: false,
      pending: false,
    })),
    next_cursor: null,
  }
}

function verifyClient(
  options: {
    info?: RevisedNodeInfo
    outputs?: OutputEntry[] | (() => Promise<OutputEntry[]>)
    onInfo?: () => Promise<void> | void
    onUtxos?: () => Promise<void> | void
  } = {},
): {
  client: WalletHelmClient
  getInfo: ReturnType<typeof vi.fn>
  getAddressUtxos: ReturnType<typeof vi.fn>
} {
  const getInfo = vi.fn(async () => {
    await options.onInfo?.()
    return options.info ?? VERIFY_INFO
  })
  const getAddressUtxos = vi.fn(async () => {
    await options.onUtxos?.()
    const outputs = options.outputs
    const entries =
      typeof outputs === 'function'
        ? await outputs()
        : (outputs ?? [REVIEWED_UTXO])
    return toUtxoPage(entries)
  })
  return {
    client: { getInfo, getAddressUtxos },
    getInfo,
    getAddressUtxos,
  }
}

async function seedSelection(
  opened: TestStorage,
  profile: NodeProfile,
  profiles: NodeProfile[] = [profile],
): Promise<void> {
  await opened.repos.settings.put(NODE_PROFILES_KEY, profiles)
  await opened.repos.settings.put(SELECTED_PROFILE_KEY, profile.id)
}

async function preparedFor(
  opened: TestStorage,
  profile: BoundNodeProfile = REVIEWED_PROFILE,
): Promise<PreparedPayment> {
  const { client } = verifyClient({ outputs: [REVIEWED_UTXO] })
  return preparePayment({
    account: ACCOUNT,
    nodeProfile: profile,
    recipient: RECIPIENT,
    amount: 100n,
    client,
    cache: opened.repos.cache,
    reconciliation: opened.repos.reconciliation,
    now: () => NOW,
  })
}

describe('verifyAndSubmitPayment preflight and dispatch checks', () => {
  it('verifies fresh bound info and UTXOs under one fingerprint lock, then broadcasts once to the reviewed URL', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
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

    const result = await verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks,
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      selectedProfileId: REVIEWED_PROFILE.id,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      createId: () => 'activity-verified',
      now: () => NOW,
      onSubmissionStarted: (record) => started.push(record),
      onSubmitted: (record) => submitted.push(record),
    })

    expect(order).toEqual(['info', 'utxos'])
    expect(getInfo).toHaveBeenCalledTimes(1)
    expect(getAddressUtxos).toHaveBeenCalledTimes(1)
    expect(locks.names).toEqual([
      submissionLockName(prepared.plan.fingerprint),
    ])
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
    const getInfo = vi.fn(async () => info)
    const getAddressUtxos = vi.fn(async () => toUtxoPage([REVIEWED_UTXO]))
    const client: WalletHelmClient = { getInfo, getAddressUtxos }

    const seeded = await refreshAccount(ACCOUNT, REVIEWED_PROFILE, {
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW,
    })
    expect(seeded).toMatchObject({ state: 'ready', ready: true })

    info = { ...VERIFY_INFO, syncing: true }
    const syncing = await refreshAccount(ACCOUNT, REVIEWED_PROFILE, {
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW + 1_000,
    })
    expect(syncing).toMatchObject({
      state: 'syncing',
      ready: false,
      cache: { stale: true },
    })
    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: REVIEWED_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        now: () => NOW + 1_500,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_DISABLED' })

    info = VERIFY_INFO
    const recovered = await refreshAccount(ACCOUNT, REVIEWED_PROFILE, {
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW + 2_000,
    })
    expect(recovered).toMatchObject({
      state: 'ready',
      ready: true,
      cache: { stale: false },
    })

    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: REVIEWED_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW + 2_500,
    })
    expect(prepared.review).toMatchObject({
      networkLabel: REVIEWED_PROFILE.networkLabel,
      nodeProfileId: REVIEWED_PROFILE.id,
      amount: '100',
    })
    await seedSelection(opened, REVIEWED_PROFILE)
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>(async () => ({
      hash: TRANSACTION_HASH,
      duplicate: false,
    }))

    const result = await verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      selectedProfileId: REVIEWED_PROFILE.id,
      settings: opened.repos.settings,
      dedicatedProfile: null,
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

  it('blocks a duplicate fingerprint before preflight and signing', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    await opened.repos.activity.put(
      activityRecord({
        id: 'activity-existing',
        planFingerprint: prepared.plan.fingerprint,
        nodeProfileId: REVIEWED_PROFILE.id,
        networkId: REVIEWED_PROFILE.network.networkId,
        status: 'submitted',
      }),
    )
    const { client, getInfo, getAddressUtxos } = verifyClient()
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    await expect(
      verifyAndSubmitPayment(prepared, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        client,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        currentProfile: REVIEWED_PROFILE,
        settings: opened.repos.settings,
        dedicatedProfile: null,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_SUBMISSION' })

    expect(getInfo).not.toHaveBeenCalled()
    expect(getAddressUtxos).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toHaveLength(1)
  })

  it('rejects a changed current profile or binding before reading the node', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const { client, getInfo, getAddressUtxos } = verifyClient()
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    await expect(
      verifyAndSubmitPayment(prepared, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        client,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        currentProfile: {
          ...REVIEWED_PROFILE,
          network: {
            ...REVIEWED_PROFILE.network,
            networkId: 'ff'.repeat(32),
          },
        },
        settings: opened.repos.settings,
        dedicatedProfile: null,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })

    expect(getInfo).not.toHaveBeenCalled()
    expect(getAddressUtxos).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('aborts before reading the node when the persisted selection differs before preflight', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
    const { client, getInfo, getAddressUtxos } = verifyClient()
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    await expect(
      verifyAndSubmitPayment(prepared, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        client,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        currentProfile: REVIEWED_PROFILE,
        settings: opened.repos.settings,
        dedicatedProfile: null,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })

    expect(getInfo).not.toHaveBeenCalled()
    expect(getAddressUtxos).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('aborts before signing when the selected profile changes during the preflight sweep', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const sweepStarted = deferred()
    const releaseSweep = deferred()
    const { client, getInfo } = verifyClient({
      onUtxos: async () => {
        sweepStarted.resolve()
        await releaseSweep.promise
      },
    })
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      selectedProfileId: REVIEWED_PROFILE.id,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      now: () => NOW,
    })
    await sweepStarted.promise
    await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
    releaseSweep.resolve()

    await expect(verifying).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
    expect(getInfo).toHaveBeenCalledTimes(1)
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('aborts before signing when the persisted profile changes during the preflight sweep', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const sweepStarted = deferred()
    const releaseSweep = deferred()
    const { client } = verifyClient({
      onUtxos: async () => {
        sweepStarted.resolve()
        await releaseSweep.promise
      },
    })
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      now: () => NOW,
    })
    await sweepStarted.promise
    await opened.repos.settings.put(NODE_PROFILES_KEY, [
      { ...REVIEWED_PROFILE, baseUrl: 'http://127.0.0.1:5555' },
    ])
    releaseSweep.resolve()

    await expect(verifying).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it.each([
    [
      'network mismatch',
      { ...VERIFY_INFO, network_id: 'ff'.repeat(32) },
      'NODE_MISMATCH',
    ],
    ['syncing node', { ...VERIFY_INFO, syncing: true }, 'NODE_SYNCING'],
  ])(
    'aborts before signing on fresh /info %s',
    async (_label, info, code) => {
      const opened = await storage()
      const prepared = await preparedFor(opened)
      await seedSelection(opened, REVIEWED_PROFILE)
      const { client, getInfo, getAddressUtxos } = verifyClient({ info })
      const sign = signer()
      const broadcast = vi.fn<BroadcastTransaction>()

      await expect(
        verifyAndSubmitPayment(prepared, sign, {
          activity: opened.repos.activity,
          broadcast,
          locks: createFakeLockManager(),
          client,
          cache: opened.repos.cache,
          reconciliation: opened.repos.reconciliation,
          currentProfile: REVIEWED_PROFILE,
          settings: opened.repos.settings,
          dedicatedProfile: null,
          now: () => NOW,
        }),
      ).rejects.toMatchObject({ code })

      expect(getInfo).toHaveBeenCalledTimes(1)
      expect(getAddressUtxos).not.toHaveBeenCalled()
      expect(sign).not.toHaveBeenCalled()
      expect(broadcast).not.toHaveBeenCalled()
      await expect(opened.repos.activity.list()).resolves.toEqual([])
    },
  )

  it('aborts before signing when the balance epoch advances before preflight', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      REVIEWED_PROFILE.id,
      'submission',
      () => NOW,
    )
    const { client, getInfo, getAddressUtxos } = verifyClient()
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    await expect(
      verifyAndSubmitPayment(prepared, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        client,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        currentProfile: REVIEWED_PROFILE,
        settings: opened.repos.settings,
        dedicatedProfile: null,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'BALANCE_INVALIDATED' })

    expect(getInfo).not.toHaveBeenCalled()
    expect(getAddressUtxos).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('aborts before signing when the balance epoch advances during the preflight sweep', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const sweepStarted = deferred()
    const releaseSweep = deferred()
    const { client } = verifyClient({
      onUtxos: async () => {
        sweepStarted.resolve()
        await releaseSweep.promise
      },
    })
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      now: () => NOW,
    })
    await sweepStarted.promise
    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      REVIEWED_PROFILE.id,
      'submission',
      () => NOW,
    )
    releaseSweep.resolve()

    await expect(verifying).rejects.toMatchObject({
      code: 'BALANCE_INVALIDATED',
    })
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('aborts before signing when the fresh UTXO fingerprint changes', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const { client } = verifyClient({
      outputs: [makeUtxo(150n, ACCOUNT.address, '22', 0)],
    })
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    await expect(
      verifyAndSubmitPayment(prepared, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        client,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        currentProfile: REVIEWED_PROFILE,
        settings: opened.repos.settings,
        dedicatedProfile: null,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'PLAN_CHANGED' })

    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('maps a preflight settings read failure to a typed storage failure before signing', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    vi.spyOn(opened.repos.settings, 'get').mockRejectedValueOnce(
      new Error('settings unavailable'),
    )
    const { client, getInfo } = verifyClient()
    const sign = signer()
    const broadcast = vi.fn<BroadcastTransaction>()

    await expect(
      verifyAndSubmitPayment(prepared, sign, {
        activity: opened.repos.activity,
        broadcast,
        locks: createFakeLockManager(),
        client,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        currentProfile: REVIEWED_PROFILE,
        settings: opened.repos.settings,
        dedicatedProfile: null,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_FAILURE' })

    expect(getInfo).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    await expect(opened.repos.activity.list()).resolves.toEqual([])
  })

  it('persists a local rejection with the exact reason when the selected profile changes during signing', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const signingStarted = deferred()
    const releaseSigning = deferred()
    const sign = vi.fn<PaymentSigner>(async () => {
      signingStarted.resolve()
      await releaseSigning.promise
      return { hash: TRANSACTION_HASH, payload: PAYLOAD }
    })
    const broadcast = vi.fn<BroadcastTransaction>()
    const started: ActivityRecord[] = []
    const submitted: ActivityRecord[] = []

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client: verifyClient().client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      selectedProfileId: REVIEWED_PROFILE.id,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      createId: () => 'activity-local-reject',
      now: () => NOW,
      onSubmissionStarted: (record) => started.push(record),
      onSubmitted: (record) => submitted.push(record),
    })
    await signingStarted.promise
    await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
    releaseSigning.resolve()

    const result = await verifying

    expect(result.outcome).toBe('rejected')
    expect(result.transactionHash).toBe(TRANSACTION_HASH)
    expect(result.persistenceWarning).toBeNull()
    expect(result.record).toMatchObject({
      id: 'activity-local-reject',
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: REVIEWED_PROFILE.network.networkId,
      confirmations: '0',
      broadcastAccepted: false,
    })
    expect(sign).toHaveBeenCalledTimes(1)
    expect(broadcast).not.toHaveBeenCalled()
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({
      id: 'activity-local-reject',
      status: 'submitting',
    })
    expect(submitted).toEqual([result.record])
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
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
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

    const verifying = verifyAndSubmitPayment(prepared, signer(), {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client: verifyClient().client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      createId: () => 'activity-write-reject',
      now: () => NOW,
    })
    await writeCompleted.promise
    await expect(opened.repos.activity.get('activity-write-reject')).resolves
      .toMatchObject({ status: 'submitting' })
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
    await expect(
      opened.repos.activity.get('activity-write-reject'),
    ).resolves.toMatchObject({
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
  })

  it('returns submission_unknown when the pre-dispatch connection recheck cannot be read', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const signingStarted = deferred()
    const releaseSigning = deferred()
    const sign = vi.fn<PaymentSigner>(async () => {
      signingStarted.resolve()
      await releaseSigning.promise
      return { hash: TRANSACTION_HASH, payload: PAYLOAD }
    })
    const broadcast = vi.fn<BroadcastTransaction>()
    const submitted: ActivityRecord[] = []

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client: verifyClient().client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      createId: () => 'activity-recheck-read-fail',
      now: () => NOW,
      onSubmitted: (record) => submitted.push(record),
    })
    await signingStarted.promise
    vi.spyOn(opened.repos.settings, 'get').mockRejectedValueOnce(
      new Error('settings unavailable'),
    )
    releaseSigning.resolve()

    const result = await verifying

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
    expect(sign).toHaveBeenCalledTimes(1)
    expect(broadcast).not.toHaveBeenCalled()
    expect(submitted).toEqual([result.record])
    await expect(
      opened.repos.activity.get('activity-recheck-read-fail'),
    ).resolves.toMatchObject({
      status: 'submitting',
      networkId: REVIEWED_PROFILE.network.networkId,
    })

    const recovered = await recoverAbandonedSubmissions({
      activity: opened.repos.activity,
      locks: createFakeLockManager(),
      now: () => NOW + 1_000,
    })
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({
      id: 'activity-recheck-read-fail',
      status: 'submission_unknown',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
    expect(broadcast).not.toHaveBeenCalled()
    await expect(
      opened.repos.activity.get('activity-recheck-read-fail'),
    ).resolves.toMatchObject({ status: 'submission_unknown' })
  })

  it('persists a local rejection when the live selected profile id changes before settings commit', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    let liveSelectedId: string | null = REVIEWED_PROFILE.id
    const signingStarted = deferred()
    const releaseSigning = deferred()
    const sign = vi.fn<PaymentSigner>(async () => {
      signingStarted.resolve()
      await releaseSigning.promise
      return { hash: TRANSACTION_HASH, payload: PAYLOAD }
    })
    const broadcast = vi.fn<BroadcastTransaction>()

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client: verifyClient().client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      selectedProfileId: REVIEWED_PROFILE.id,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      getCurrentProfile: () => REVIEWED_PROFILE,
      getSelectedProfileId: () => liveSelectedId,
      createId: () => 'activity-live-selection',
      now: () => NOW,
    })
    await signingStarted.promise
    liveSelectedId = OTHER_PROFILE.id
    releaseSigning.resolve()

    const result = await verifying

    expect(result.outcome).toBe('rejected')
    expect(result.record).toMatchObject({
      id: 'activity-live-selection',
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: REVIEWED_PROFILE.network.networkId,
      broadcastAccepted: false,
    })
    expect(broadcast).not.toHaveBeenCalled()
    await expect(
      opened.repos.settings.get(SELECTED_PROFILE_KEY),
    ).resolves.toBe(REVIEWED_PROFILE.id)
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
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    let liveProfile: BoundNodeProfile = REVIEWED_PROFILE
    const signingStarted = deferred()
    const releaseSigning = deferred()
    const sign = vi.fn<PaymentSigner>(async () => {
      signingStarted.resolve()
      await releaseSigning.promise
      return { hash: TRANSACTION_HASH, payload: PAYLOAD }
    })
    const broadcast = vi.fn<BroadcastTransaction>()

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client: verifyClient().client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      selectedProfileId: REVIEWED_PROFILE.id,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      getCurrentProfile: () => liveProfile,
      getSelectedProfileId: () => REVIEWED_PROFILE.id,
      createId: () => 'activity-live-profile',
      now: () => NOW,
    })
    await signingStarted.promise
    liveProfile = {
      ...REVIEWED_PROFILE,
      baseUrl: 'http://127.0.0.1:5555',
    }
    releaseSigning.resolve()

    const result = await verifying

    expect(result.outcome).toBe('rejected')
    expect(result.record).toMatchObject({
      id: 'activity-live-profile',
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: REVIEWED_PROFILE.network.networkId,
      broadcastAccepted: false,
    })
    expect(broadcast).not.toHaveBeenCalled()
    await expect(
      opened.repos.settings.get(SELECTED_PROFILE_KEY),
    ).resolves.toBe(REVIEWED_PROFILE.id)
    await expect(
      opened.repos.activity.get('activity-live-profile'),
    ).resolves.toMatchObject({
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
    })
  })

  it('leaves submitting for startup unknown recovery when the local rejection cannot be saved', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    vi.spyOn(
      opened.repos.activity,
      'putWithBalanceInvalidation',
    ).mockRejectedValueOnce(new Error('disk full'))
    const signingStarted = deferred()
    const releaseSigning = deferred()
    const sign = vi.fn<PaymentSigner>(async () => {
      signingStarted.resolve()
      await releaseSigning.promise
      return { hash: TRANSACTION_HASH, payload: PAYLOAD }
    })
    const broadcast = vi.fn<BroadcastTransaction>()

    const verifying = verifyAndSubmitPayment(prepared, sign, {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client: verifyClient().client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      createId: () => 'activity-reject-lost',
      now: () => NOW,
    })
    await signingStarted.promise
    await opened.repos.settings.put(SELECTED_PROFILE_KEY, OTHER_PROFILE.id)
    releaseSigning.resolve()

    const result = await verifying

    expect(result.outcome).toBe('submission_unknown')
    expect(result.record.status).toBe('submission_unknown')
    expect(result.persistenceWarning).toMatch(/could not be saved/i)
    expect(broadcast).not.toHaveBeenCalled()
    await expect(
      opened.repos.activity.get('activity-reject-lost'),
    ).resolves.toMatchObject({
      status: 'submitting',
      networkId: REVIEWED_PROFILE.network.networkId,
    })

    const recovered = await recoverAbandonedSubmissions({
      activity: opened.repos.activity,
      locks: createFakeLockManager(),
      now: () => NOW + 1_000,
    })
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({
      id: 'activity-reject-lost',
      status: 'submission_unknown',
      networkId: REVIEWED_PROFILE.network.networkId,
    })
    expect(broadcast).not.toHaveBeenCalled()
    await expect(
      opened.repos.activity.get('activity-reject-lost'),
    ).resolves.toMatchObject({ status: 'submission_unknown' })
  })

  it('reconciles the original record once when the selected profile changes after dispatch begins', async () => {
    const opened = await storage()
    const prepared = await preparedFor(opened)
    await seedSelection(opened, REVIEWED_PROFILE)
    const broadcastStarted = deferred()
    const releaseBroadcast = deferred()
    const broadcast = vi.fn<BroadcastTransaction>(async () => {
      broadcastStarted.resolve()
      await releaseBroadcast.promise
      return { hash: TRANSACTION_HASH, duplicate: false }
    })
    const submitted: ActivityRecord[] = []

    const verifying = verifyAndSubmitPayment(prepared, signer(), {
      activity: opened.repos.activity,
      broadcast,
      locks: createFakeLockManager(),
      client: verifyClient().client,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      currentProfile: REVIEWED_PROFILE,
      settings: opened.repos.settings,
      dedicatedProfile: null,
      createId: () => 'activity-after-dispatch',
      now: () => NOW,
      onSubmitted: (record) => submitted.push(record),
    })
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
        submitPayment(plan, sign, {
          activity: opened.repos.activity,
          broadcast,
          locks: createFakeLockManager(),
          createId: () => 'activity-malformed',
          now: () => NOW,
        }),
      ).rejects.toMatchObject({ code })

      expect(sign).toHaveBeenCalledTimes(1)
      expect(broadcast).not.toHaveBeenCalled()
      await expect(opened.repos.activity.list()).resolves.toEqual([])
    },
  )
})
