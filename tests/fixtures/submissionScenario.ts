import { expect, vi } from 'vitest'
import { nodeInfo } from './wallet'
import {
  NODE_PROFILES_KEY,
  SELECTED_PROFILE_KEY,
} from '../../src/features/settings/profileStore'
import { toHex } from '../../src/lib/helm/hex'
import { computeTransactionHash } from '../../src/lib/helm/transaction'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type {
  BoundNodeProfile,
  OutputEntry,
  Transaction,
  TransactionPlan,
} from '../../src/lib/helm/types'
import type { ActivityRecord } from '../../src/lib/storage/db'
import {
  recoverAbandonedSubmissions,
  verifyAndSubmitPayment,
  type BroadcastTransaction,
  type PaymentSigner,
  type SubmitPaymentOptions,
  type VerifyAndSubmitOptions,
} from '../../src/lib/workflows/submission'
import {
  preparePayment,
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
  storage,
  toUtxoPage,
  type TestStorage,
} from '../workflows/fixtures'
export { expect, vi }
export const NOW = Date.parse('2026-12-01T12:00:00.000Z')
export const RECIPIENT = 'cc'.repeat(32)
export const PLAN_FINGERPRINT = 'dd'.repeat(32)
export const OTHER_HASH = '99'.repeat(32)
export const PAYLOAD: Transaction = { inputs: [], outputs: [] }
export const TRANSACTION_HASH = toHex(computeTransactionHash(PAYLOAD))
export const REVIEWED_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  id: 'node-reviewed',
  name: 'Reviewed node',
  baseUrl: 'http://127.0.0.1:3333',
  dedicated: false,
}
export const OTHER_PROFILE: BoundNodeProfile = {
  ...REVIEWED_PROFILE,
  id: 'node-other',
  name: 'Other node',
  baseUrl: 'http://127.0.0.1:4444',
}
export const plan: TransactionPlan = {
  accountId: ACCOUNT.id,
  nodeProfile: NODE_PROFILE,
  recipient: RECIPIENT,
  amount: 100n,
  fee: 0n,
  selectedUtxos: [makeUtxo(150n)],
  sighash: new Uint8Array(32),
  fingerprint: PLAN_FINGERPRINT,
  outputs: [
    { version: 1, amount: 100n, data: ZERO_32, commitment: RECIPIENT },
    { version: 1, amount: 50n, data: ZERO_32, commitment: ACCOUNT.address },
  ],
}
export const REVIEWED_UTXO = makeUtxo(150n, ACCOUNT.address, '11', 0)
export const VERIFY_INFO: RevisedNodeInfo = nodeInfo({
  network_id: REVIEWED_PROFILE.network.networkId,
  genesis_hash: REVIEWED_PROFILE.network.genesisHash,
})
export function acceptedBroadcast() {
  return vi.fn<BroadcastTransaction>(async () => ({
    hash: TRANSACTION_HASH,
    duplicate: false,
  }))
}
export function submission(
  opened: TestStorage,
  broadcast: BroadcastTransaction,
  id: string,
  overrides: Partial<SubmitPaymentOptions> = {},
): SubmitPaymentOptions {
  return {
    activity: opened.repos.activity,
    broadcast,
    locks: createFakeLockManager(),
    now: () => NOW,
    createId: () => id,
    ...overrides,
  }
}
export function verify(
  opened: TestStorage,
  prepared: PreparedPayment,
  sign: PaymentSigner,
  broadcast: BroadcastTransaction,
  client: WalletHelmClient,
  overrides: Partial<VerifyAndSubmitOptions> = {},
) {
  const { activity, cache, settings, reconciliation } = opened.repos
  return verifyAndSubmitPayment(prepared, sign, {
    activity,
    cache,
    settings,
    reconciliation,
    client,
    broadcast,
    locks: createFakeLockManager(),
    currentProfile: REVIEWED_PROFILE,
    dedicatedProfile: null,
    now: () => NOW,
    ...overrides,
  })
}
export function signer(
  hash = TRANSACTION_HASH,
  overrides: Partial<PaymentSigner> = {},
) {
  return Object.assign(
    vi.fn<PaymentSigner>(async () => ({ hash, payload: PAYLOAD })),
    overrides,
  )
}
export function activityRecord(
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
export function deferred() {
  let resolve!: () => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
export function pausedVerify(
  opened: TestStorage,
  prepared: PreparedPayment,
  overrides: Partial<VerifyAndSubmitOptions> = {},
) {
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
  const verifying = verify(
    opened,
    prepared,
    sign,
    broadcast,
    verifyClient().client,
    {
      onSubmissionStarted: (record) => started.push(record),
      onSubmitted: (record) => submitted.push(record),
      ...overrides,
    },
  )
  return {
    sign,
    broadcast,
    signingStarted,
    releaseSigning,
    verifying,
    started,
    submitted,
  }
}
export function verifyClient(
  options: {
    info?: RevisedNodeInfo
    outputs?: OutputEntry[] | (() => Promise<OutputEntry[]>)
    onInfo?: () => Promise<void> | void
    onUtxos?: () => Promise<void> | void
  } = {},
) {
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
  return { client: { getInfo, getAddressUtxos }, getInfo, getAddressUtxos }
}
export async function reviewedPayment() {
  const opened = await storage()
  const { client } = verifyClient({ outputs: [REVIEWED_UTXO] })
  const prepared = await preparePayment({
    account: ACCOUNT,
    nodeProfile: REVIEWED_PROFILE,
    recipient: RECIPIENT,
    amount: 100n,
    client,
    cache: opened.repos.cache,
    reconciliation: opened.repos.reconciliation,
    now: () => NOW,
  })
  await opened.repos.settings.put(NODE_PROFILES_KEY, [REVIEWED_PROFILE])
  await opened.repos.settings.put(SELECTED_PROFILE_KEY, REVIEWED_PROFILE.id)
  return { opened, prepared }
}
export function expectNeverCalled(...spies: unknown[]): void {
  for (const spy of spies) expect(spy).not.toHaveBeenCalled()
}
export async function expectEmptyActivity(opened: TestStorage): Promise<void> {
  await expect(opened.repos.activity.list()).resolves.toEqual([])
}
export function expectProfileRejection(
  result: { outcome: string; record: ActivityRecord },
  extra: Record<string, unknown> = {},
  id?: string,
): void {
  expect(result.outcome).toBe('rejected')
  expect(result.record).toMatchObject({
    ...(id ? { id } : {}),
    status: 'rejected',
    failureCode: 'profile_changed_before_broadcast',
    failureMessage: 'The connection changed before sending.',
    networkId: REVIEWED_PROFILE.network.networkId,
    ...extra,
  })
}
export async function expectStoredRecord(
  opened: TestStorage,
  id: string,
  expected: Record<string, unknown>,
): Promise<void> {
  await expect(opened.repos.activity.get(id)).resolves.toMatchObject(expected)
}
export async function recoverAsUnknown(opened: TestStorage, id: string) {
  const recovered = await recoverAbandonedSubmissions({
    activity: opened.repos.activity,
    locks: createFakeLockManager(),
    now: () => NOW + 1_000,
  })
  expect(recovered).toHaveLength(1)
  expect(recovered[0]).toMatchObject({
    id,
    status: 'submission_unknown',
    networkId: REVIEWED_PROFILE.network.networkId,
  })
  await expectStoredRecord(opened, id, { status: 'submission_unknown' })
}
export async function preflightRejection(options: {
  code: string
  setup?: (
    opened: TestStorage,
    prepared: PreparedPayment,
  ) => Promise<unknown> | void
  client?: Parameters<typeof verifyClient>[0]
  settingsGetFails?: boolean
  overrides?: Partial<VerifyAndSubmitOptions>
  infoCalls?: 0 | 1
  utxoCalls?: 0 | 1
  activityLength?: number
}): Promise<void> {
  const { opened, prepared } = await reviewedPayment()
  await options.setup?.(opened, prepared)
  const { client, getInfo, getAddressUtxos } = verifyClient(options.client)
  if (options.settingsGetFails) {
    vi.spyOn(opened.repos.settings, 'get').mockRejectedValueOnce(
      new Error('settings unavailable'),
    )
  }
  const sign = signer()
  const broadcast = vi.fn<BroadcastTransaction>()
  await expect(
    verify(opened, prepared, sign, broadcast, client, options.overrides),
  ).rejects.toMatchObject({ code: options.code })
  if (options.infoCalls === 0) expect(getInfo).not.toHaveBeenCalled()
  if (options.infoCalls === 1) expect(getInfo).toHaveBeenCalledTimes(1)
  if (options.utxoCalls === 0) expect(getAddressUtxos).not.toHaveBeenCalled()
  if (options.utxoCalls === 1) expect(getAddressUtxos).toHaveBeenCalledTimes(1)
  expectNeverCalled(sign, broadcast)
  if (options.activityLength === undefined) await expectEmptyActivity(opened)
  else
    await expect(opened.repos.activity.list()).resolves.toHaveLength(
      options.activityLength,
    )
}
export async function sweepRejection(options: {
  code: string
  mutate: (opened: TestStorage) => Promise<unknown>
  overrides?: Partial<VerifyAndSubmitOptions>
  infoCalls?: 0 | 1
  utxoCalls?: 0 | 1
}): Promise<void> {
  const { opened, prepared } = await reviewedPayment()
  const sweepStarted = deferred()
  const releaseSweep = deferred()
  const { client, getInfo, getAddressUtxos } = verifyClient({
    onUtxos: async () => {
      sweepStarted.resolve()
      await releaseSweep.promise
    },
  })
  const sign = signer()
  const broadcast = vi.fn<BroadcastTransaction>()
  const verifying = verify(
    opened,
    prepared,
    sign,
    broadcast,
    client,
    options.overrides,
  )
  await sweepStarted.promise
  await options.mutate(opened)
  releaseSweep.resolve()
  await expect(verifying).rejects.toMatchObject({ code: options.code })
  if (options.infoCalls === 1) expect(getInfo).toHaveBeenCalledTimes(1)
  if (options.utxoCalls === 1) expect(getAddressUtxos).toHaveBeenCalledTimes(1)
  expectNeverCalled(sign, broadcast)
  await expectEmptyActivity(opened)
}
export async function pausedCancellation(options: {
  overrides: Partial<VerifyAndSubmitOptions>
  mutate: (opened: TestStorage) => Promise<unknown>
}) {
  const { opened, prepared } = await reviewedPayment()
  const ctx = pausedVerify(opened, prepared, options.overrides)
  await ctx.signingStarted.promise
  await options.mutate(opened)
  ctx.releaseSigning.resolve()
  return { opened, ctx, result: await ctx.verifying }
}
