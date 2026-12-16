import {
  NODE_PROFILES_KEY,
  SELECTED_PROFILE_KEY,
} from '../../features/settings/profileStore'
import type { HelmClient } from '../helm/client'
import { isHelmNodeRejectedError } from '../helm/errors'
import { toBytes, toHex } from '../helm/hex'
import { stringifyTransaction } from '../helm/json'
import { normalizeNodeProfile } from '../helm/profile'
import { computeTransactionHash, signPayment, ZERO32_HEX } from '../helm/transaction'
import type {
  BoundNodeProfile,
  BroadcastOutcome,
  Hex32,
  NodeProfile,
  SignedTransaction,
  Transaction,
  TransactionPlan,
} from '../helm/types'
import {
  WalletWorkflowError,
  refetchAndVerifyPlan,
  type PreparedPayment,
  type RefetchPlanOptions,
} from './wallet'
import {
  isBlockingActivityStatus,
  type TrackedActivityRecord,
} from '../storage/activity'
import type {
  ActivityRecord,
  ActivityRepository,
  BalanceReconciliationRepository,
  SettingsRepository,
} from '../storage/db'

export type PaymentSigner = (plan: TransactionPlan) => Promise<SignedTransaction>

export interface BroadcastRequestOptions {
  signal?: AbortSignal
  /** Exact reviewed endpoint captured before dispatch. */
  nodeUrl?: string
}

export type BroadcastTransaction = (
  transaction: Transaction,
  expectedHash: Hex32,
  options?: BroadcastRequestOptions,
) => Promise<BroadcastOutcome>

/** Upper bound on one broadcast request; a stall becomes submission_unknown. */
export const BROADCAST_TIMEOUT_MS = 30_000

export type SubmissionOutcome = 'submitted' | 'rejected' | 'submission_unknown'

export type SubmissionWorkflowErrorCode =
  | 'DUPLICATE_SUBMISSION'
  | 'STORAGE_FAILURE'
  | 'SIGNING_FAILED'
  | 'INVALID_PLAN'
  | 'INVALID_SIGNED_TRANSACTION'
  | 'CROSS_TAB_LOCK_UNAVAILABLE'
  | 'ABORTED'

export interface SubmissionWorkflowErrorOptions {
  cause?: unknown
}

/** A typed, UI-safe submission failure. Never includes payload or key bytes. */
export class SubmissionWorkflowError extends Error {
  readonly code: SubmissionWorkflowErrorCode

  constructor(
    message: string,
    code: SubmissionWorkflowErrorCode,
    options?: SubmissionWorkflowErrorOptions,
  ) {
    super(message, options)
    this.name = 'SubmissionWorkflowError'
    this.code = code
  }
}

/**
 * The narrow Web Locks shape used by the workflow. `navigator.locks` satisfies
 * it and tests can inject a shared fake to simulate independent tabs.
 */
export interface WorkflowLockManager {
  request<T>(
    name: string,
    options: { mode: 'exclusive'; signal?: AbortSignal },
    callback: () => Promise<T>,
  ): Promise<T>
}

export interface SubmitPaymentOptions {
  activity: ActivityRepository
  broadcast: BroadcastTransaction
  /** `null` forces the in-process fallback mutex for tests only. */
  locks?: WorkflowLockManager | null
  now?: () => number
  createId?: () => string
  signal?: AbortSignal
  /** Settings repository used to recheck persisted profile and selection. */
  settings?: SettingsRepository
  /** Built-in dedicated profile resolved from runtime config, if any. */
  dedicatedProfile?: NodeProfile | null
  onSubmissionStarted?: (record: ActivityRecord) => void
  onSubmitted?: (record: ActivityRecord) => void
}

export interface SubmissionResult {
  record: ActivityRecord
  outcome: SubmissionOutcome
  transactionHash: Hex32
  persistenceWarning?: string | null
}

export interface RecoverSubmissionsOptions {
  activity: ActivityRepository
  locks?: WorkflowLockManager | null
  now?: () => number
}

const HEX_32 = /^[0-9a-f]{64}$/

function defaultCreateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
    return `activity-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
  }
  throw new SubmissionWorkflowError(
    'Secure activity ID generation is unavailable.',
    'INVALID_PLAN',
  )
}

export function submissionLockName(fingerprint: Hex32): string {
  return `helm-wallet:submission:${fingerprint}`
}

const fallbackTails = new Map<string, Promise<unknown>>()

function withFallbackMutex<T>(
  name: string,
  callback: () => Promise<T>,
): Promise<T> {
  const previous = fallbackTails.get(name) ?? Promise.resolve()
  const run = previous.then(callback, callback)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  fallbackTails.set(name, tail)
  tail.then(() => {
    if (fallbackTails.get(name) === tail) {
      fallbackTails.delete(name)
    }
  })
  return run
}

function nativeLockManager(): WorkflowLockManager | null {
  if (typeof navigator === 'undefined' || navigator.locks === undefined) {
    return null
  }
  const locks = navigator.locks
  return {
    request<T>(
      name: string,
      options: { mode: 'exclusive' },
      callback: () => Promise<T>,
    ): Promise<T> {
      return locks.request(name, options, callback)
    },
  }
}

async function withFingerprintLock<T>(
  fingerprint: Hex32,
  locks: WorkflowLockManager | null | undefined,
  signal: AbortSignal | undefined,
  callback: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted === true) {
    throw new SubmissionWorkflowError('The submission was cancelled.', 'ABORTED')
  }
  const name = submissionLockName(fingerprint)
  const manager = locks === null ? null : (locks ?? nativeLockManager())
  if (manager !== null) {
    return manager.request(name, { mode: 'exclusive', signal }, async () => {
      if (signal?.aborted === true) {
        throw new SubmissionWorkflowError('The submission was cancelled.', 'ABORTED')
      }
      return callback()
    })
  }
  if (locks === undefined) {
    throw new SubmissionWorkflowError(
      'Secure cross-tab locking is unavailable in this browser context.',
      'CROSS_TAB_LOCK_UNAVAILABLE',
    )
  }
  return withFallbackMutex(name, callback)
}

interface PersistedSelectionSnapshot {
  selectedProfileId: string | null
  profile: NodeProfile | null
}

interface ProfileConnectionOptions {
  settings?: SettingsRepository
  dedicatedProfile?: NodeProfile | null
  currentProfile?: NodeProfile
  selectedProfileId?: string | null
  getCurrentProfile?: () => NodeProfile | null
  getSelectedProfileId?: () => string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function profileChangedError(cause?: unknown): WalletWorkflowError {
  return new WalletWorkflowError(
    'The node profile changed; review the payment again.',
    'PROFILE_CHANGED',
    cause === undefined ? undefined : { cause },
  )
}

function profilesEqual(left: NodeProfile, right: NodeProfile): boolean {
  const sameNetwork =
    left.network === undefined || right.network === undefined
      ? left.network === right.network
      : left.network.networkId === right.network.networkId &&
        left.network.genesisHash === right.network.genesisHash
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.baseUrl === right.baseUrl &&
    left.networkLabel === right.networkLabel &&
    left.dedicated === right.dedicated &&
    sameNetwork
  )
}

function normalizeProfileOrNull(profile: NodeProfile): NodeProfile | null {
  try {
    return normalizeNodeProfile(profile)
  } catch {
    return null
  }
}

function requireBoundPlanProfile(plan: TransactionPlan): BoundNodeProfile {
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(plan.nodeProfile)
  } catch (error) {
    throw new SubmissionWorkflowError(
      'The payment plan does not carry a valid node profile.',
      'INVALID_PLAN',
      { cause: error },
    )
  }
  if (normalized.network === undefined) {
    throw new SubmissionWorkflowError(
      'The payment plan does not carry a confirmed network binding.',
      'INVALID_PLAN',
    )
  }
  return { ...normalized, network: normalized.network }
}

function requireProfileMatchesPlan(
  profileInput: NodeProfile | null | undefined,
  planProfile: BoundNodeProfile,
): NodeProfile {
  if (profileInput === null || profileInput === undefined) {
    throw profileChangedError()
  }
  const normalized = normalizeProfileOrNull(profileInput)
  if (
    normalized === null ||
    normalized.network === undefined ||
    !profilesEqual(normalized, planProfile)
  ) {
    throw profileChangedError()
  }
  return normalized
}

function liveCurrentProfile(
  options: ProfileConnectionOptions,
): NodeProfile | undefined {
  if (options.getCurrentProfile !== undefined) {
    return options.getCurrentProfile() ?? undefined
  }
  return options.currentProfile
}

function liveSelectedProfileId(
  options: ProfileConnectionOptions,
): string | null | undefined {
  if (options.getSelectedProfileId !== undefined) {
    return options.getSelectedProfileId()
  }
  return options.selectedProfileId
}

function selectionMatchesPlan(
  snapshot: PersistedSelectionSnapshot,
  expectedProfile: NodeProfile,
): boolean {
  return (
    snapshot.selectedProfileId === expectedProfile.id &&
    snapshot.profile !== null &&
    profilesEqual(snapshot.profile, expectedProfile)
  )
}

async function readPersistedSelection(
  settings: SettingsRepository,
  dedicatedProfile: NodeProfile | null | undefined,
  fallbackProfile: NodeProfile,
): Promise<PersistedSelectionSnapshot> {
  let selectedRaw: unknown
  let profilesRaw: unknown
  try {
    selectedRaw = await settings.get(SELECTED_PROFILE_KEY)
    profilesRaw = await settings.get(NODE_PROFILES_KEY)
  } catch (error) {
    throw new SubmissionWorkflowError(
      'The wallet could not read the saved connection. Nothing was broadcast.',
      'STORAGE_FAILURE',
      { cause: error },
    )
  }

  let selectedProfileId: string | null
  if (selectedRaw === undefined) {
    selectedProfileId = fallbackProfile.id
  } else if (typeof selectedRaw === 'string' && selectedRaw.length > 0) {
    selectedProfileId = selectedRaw
  } else {
    selectedProfileId = null
  }
  if (selectedProfileId === null) {
    return { selectedProfileId: null, profile: null }
  }

  if (dedicatedProfile !== undefined && dedicatedProfile !== null) {
    const normalized = normalizeProfileOrNull(dedicatedProfile)
    if (normalized?.id === selectedProfileId) {
      return { selectedProfileId, profile: normalized }
    }
  }

  if (Array.isArray(profilesRaw)) {
    for (const item of profilesRaw) {
      if (!isRecord(item)) {
        continue
      }
      let candidate: NodeProfile
      try {
        candidate = normalizeNodeProfile(item as unknown as NodeProfile)
      } catch {
        continue
      }
      if (candidate.id === selectedProfileId) {
        return { selectedProfileId, profile: candidate }
      }
    }
    if (fallbackProfile.dedicated && fallbackProfile.id === selectedProfileId) {
      const fallback = normalizeProfileOrNull(fallbackProfile)
      if (fallback !== null) {
        return { selectedProfileId, profile: fallback }
      }
    }
    return { selectedProfileId, profile: null }
  }

  if (profilesRaw === undefined) {
    const fallback = normalizeProfileOrNull(fallbackProfile)
    return {
      selectedProfileId,
      profile: fallback?.id === selectedProfileId ? fallback : null,
    }
  }

  return { selectedProfileId, profile: null }
}

async function readConnectionSnapshot(
  options: ProfileConnectionOptions,
  fallbackProfile: NodeProfile,
): Promise<PersistedSelectionSnapshot | null> {
  if (options.settings === undefined) {
    return null
  }
  return readPersistedSelection(
    options.settings,
    options.dedicatedProfile,
    fallbackProfile,
  )
}

async function assertEpochUnchanged(
  reconciliation: BalanceReconciliationRepository | undefined,
  accountId: string,
  nodeProfileId: string,
  expectedEpoch: number,
): Promise<void> {
  if (reconciliation === undefined) {
    return
  }
  let currentEpoch: number
  try {
    currentEpoch =
      (await reconciliation.get(accountId, nodeProfileId))?.epoch ?? 0
  } catch (error) {
    throw new SubmissionWorkflowError(
      'The wallet could not read the balance state. Nothing was broadcast.',
      'STORAGE_FAILURE',
      { cause: error },
    )
  }
  if (currentEpoch !== expectedEpoch) {
    throw new WalletWorkflowError(
      'The balance changed while node data was loading. Review the payment again.',
      'BALANCE_INVALIDATED',
    )
  }
}

function validateSignedTransaction(signed: SignedTransaction): Hex32 {
  try {
    if (!isRecord(signed)) {
      throw new SubmissionWorkflowError(
        'The signer returned an invalid signed transaction.',
        'INVALID_SIGNED_TRANSACTION',
      )
    }
    if (typeof signed.hash !== 'string' || !HEX_32.test(signed.hash)) {
      throw new SubmissionWorkflowError(
        'The signer returned an invalid transaction hash.',
        'INVALID_SIGNED_TRANSACTION',
      )
    }
    if (!isRecord(signed.payload)) {
      throw new SubmissionWorkflowError(
        'The signer returned an invalid signed transaction.',
        'INVALID_SIGNED_TRANSACTION',
      )
    }
    stringifyTransaction(signed.payload)
    const computed = toHex(computeTransactionHash(signed.payload))
    if (computed !== signed.hash) {
      throw new SubmissionWorkflowError(
        'The signed transaction hash does not match its payload.',
        'INVALID_SIGNED_TRANSACTION',
      )
    }
    return signed.hash
  } catch (error) {
    if (error instanceof SubmissionWorkflowError) {
      throw error
    }
    throw new SubmissionWorkflowError(
      'The signed transaction failed its local integrity check.',
      'INVALID_SIGNED_TRANSACTION',
      { cause: error },
    )
  }
}

function toSubmissionRecord(
  plan: TransactionPlan,
  profile: BoundNodeProfile,
  transactionHash: Hex32,
  id: string,
  timestamp: string,
): TrackedActivityRecord {
  return {
    id,
    planFingerprint: plan.fingerprint,
    transactionHash,
    accountId: plan.accountId,
    nodeProfileId: profile.id,
    networkId: profile.network.networkId,
    recipient: plan.recipient,
    ...(plan.recipientData !== undefined && plan.recipientData !== ZERO32_HEX
      ? { recipientData: plan.recipientData }
      : {}),
    amount: plan.amount.toString(),
    fee: plan.fee.toString(),
    status: 'submitting',
    confirmations: '0',
    createdAt: timestamp,
    updatedAt: timestamp,
    broadcastAccepted: false,
  }
}

async function signOnce(
  plan: TransactionPlan,
  sign: PaymentSigner,
): Promise<SignedTransaction> {
  try {
    return await sign(plan)
  } catch (error) {
    throw new SubmissionWorkflowError(
      'The payment could not be signed.',
      'SIGNING_FAILED',
      { cause: error },
    )
  }
}

async function persistedConnectionMatches(
  options: SubmitPaymentOptions & ProfileConnectionOptions,
  capturedProfile: BoundNodeProfile,
): Promise<boolean> {
  const hasLiveProfile =
    options.getCurrentProfile !== undefined || 'currentProfile' in options
  if (hasLiveProfile) {
    const profile = liveCurrentProfile(options)
    if (profile === undefined) {
      return false
    }
    const normalized = normalizeProfileOrNull(profile)
    if (
      normalized === null ||
      normalized.network === undefined ||
      !profilesEqual(normalized, capturedProfile)
    ) {
      return false
    }
  }
  const hasLiveSelection =
    options.getSelectedProfileId !== undefined || 'selectedProfileId' in options
  if (hasLiveSelection) {
    const selectedProfileId = liveSelectedProfileId(options)
    if (
      selectedProfileId !== undefined &&
      selectedProfileId !== capturedProfile.id
    ) {
      return false
    }
  }
  const snapshot = await readConnectionSnapshot(options, capturedProfile)
  if (snapshot === null) {
    return true
  }
  return selectionMatchesPlan(snapshot, capturedProfile)
}

function unsavedOutcomeResult(
  baseRecord: TrackedActivityRecord,
  transactionHash: Hex32,
  now: () => number,
  options: SubmitPaymentOptions,
): SubmissionResult {
  const unknownRecord: TrackedActivityRecord = {
    ...baseRecord,
    status: 'submission_unknown',
    broadcastAccepted: false,
    updatedAt: new Date(now()).toISOString(),
  }
  options.onSubmitted?.(unknownRecord)
  return {
    record: unknownRecord,
    outcome: 'submission_unknown',
    transactionHash,
    persistenceWarning:
      'The submission outcome could not be saved. Do not retry; check Sent payments after reload.',
  }
}

async function submitPaymentLocked(
  lockFingerprint: Hex32,
  plan: TransactionPlan,
  sign: PaymentSigner,
  options: SubmitPaymentOptions,
  preflight?: () => Promise<TransactionPlan>,
): Promise<SubmissionResult> {
  const now = options.now ?? Date.now
  const createId = options.createId ?? defaultCreateId

  let existing: ActivityRecord[]
  try {
    existing = await options.activity.listByFingerprint(lockFingerprint)
  } catch (error) {
    throw new SubmissionWorkflowError(
      'The wallet could not check existing payments. Nothing was broadcast.',
      'STORAGE_FAILURE',
      { cause: error },
    )
  }
  if (existing.some((record) => isBlockingActivityStatus(record.status))) {
    throw new SubmissionWorkflowError(
      'A submission for this payment is already in progress or complete.',
      'DUPLICATE_SUBMISSION',
    )
  }

  const effectivePlan = preflight === undefined ? plan : await preflight()
  if (effectivePlan.fingerprint !== lockFingerprint) {
    throw new WalletWorkflowError(
      'The available UTXOs changed; review the payment again.',
      'PLAN_CHANGED',
    )
  }
  const reviewedProfile = requireBoundPlanProfile(effectivePlan)

  const signed = await signOnce(effectivePlan, sign)
  const signedHash = validateSignedTransaction(signed)

  const createdAt = new Date(now()).toISOString()
  const record = toSubmissionRecord(
    effectivePlan,
    reviewedProfile,
    signedHash,
    createId(),
    createdAt,
  )
  try {
    await options.activity.createWithBalanceInvalidation(record, {
      reason: 'submission',
      now,
    })
  } catch (error) {
    throw new SubmissionWorkflowError(
      'The wallet could not save the payment record. Nothing was broadcast.',
      'STORAGE_FAILURE',
      { cause: error },
    )
  }
  options.onSubmissionStarted?.(record)

  let dispatchAllowed: boolean
  try {
    dispatchAllowed = await persistedConnectionMatches(
      options,
      reviewedProfile,
    )
  } catch {
    // The submitting row is already durable. Do not POST when the connection
    // cannot be rechecked; return the same recoverable unknown shape as an
    // outcome-write failure so the UI does not invite a duplicate retry.
    return unsavedOutcomeResult(record, signedHash, now, options)
  }

  let outcome: SubmissionOutcome
  let accepted = false
  let failure: { failureCode?: string; failureMessage?: string } = {}
  if (!dispatchAllowed) {
    outcome = 'rejected'
    failure = {
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
    }
  } else {
    try {
      const signal =
        options.signal === undefined
          ? AbortSignal.timeout(BROADCAST_TIMEOUT_MS)
          : AbortSignal.any([
              options.signal,
              AbortSignal.timeout(BROADCAST_TIMEOUT_MS),
            ])
      const result = await options.broadcast(signed.payload, signedHash, {
        signal,
        nodeUrl: reviewedProfile.baseUrl,
      })
      if (result.hash === signedHash) {
        outcome = 'submitted'
        accepted = true
      } else {
        outcome = 'submission_unknown'
      }
    } catch (error) {
      if (isHelmNodeRejectedError(error)) {
        outcome = 'rejected'
        failure = {
          failureCode: error.apiCode ?? 'node_rejected',
          failureMessage: error.message,
        }
      } else {
        outcome = 'submission_unknown'
      }
    }
  }

  const finalRecord: TrackedActivityRecord = {
    ...record,
    status: outcome,
    ...failure,
    updatedAt: new Date(now()).toISOString(),
    broadcastAccepted: accepted,
  }
  try {
    await options.activity.putWithBalanceInvalidation(finalRecord, {
      reason: 'outcome',
      now,
    })
  } catch {
    return unsavedOutcomeResult(finalRecord, signedHash, now, options)
  }
  options.onSubmitted?.(finalRecord)

  return {
    record: finalRecord,
    outcome,
    transactionHash: signedHash,
    persistenceWarning: null,
  }
}

/**
 * Performs exactly one signed broadcast for a plan. The `submitting` record is
 * committed under a fingerprint-scoped cross-tab lock before the request, and
 * the signed payload is only ever held in memory. Ambiguous failures become
 * `submission_unknown` and are never retried automatically.
 */
export async function submitPayment(
  plan: TransactionPlan,
  sign: PaymentSigner,
  options: SubmitPaymentOptions,
): Promise<SubmissionResult> {
  if (typeof plan.fingerprint !== 'string' || !HEX_32.test(plan.fingerprint)) {
    throw new SubmissionWorkflowError(
      'The payment plan does not carry a valid fingerprint.',
      'INVALID_PLAN',
    )
  }

  return withFingerprintLock(
    plan.fingerprint,
    options.locks,
    options.signal,
    () => submitPaymentLocked(plan.fingerprint, plan, sign, options),
  )
}

/**
 * Startup recovery. Every abandoned `submitting` record becomes
 * `submission_unknown`; no signed payload exists to rebroadcast.
 */
export async function recoverAbandonedSubmissions(
  options: RecoverSubmissionsOptions,
): Promise<ActivityRecord[]> {
  const now = options.now ?? Date.now
  const records = await options.activity.list()
  const abandoned = records
    .filter((record) => record.status === 'submitting')
    .sort((left, right) => (left.createdAt < right.createdAt ? -1 : 1))

  const recovered: ActivityRecord[] = []
  for (const record of abandoned) {
    const next = await withFingerprintLock(
      record.planFingerprint,
      options.locks,
      undefined,
      async () => {
        const current = await options.activity.get(record.id)
        if (current === undefined || current.status !== 'submitting') {
          return null
        }
        const recoveredRecord: TrackedActivityRecord = {
          ...current,
          status: 'submission_unknown',
          updatedAt: new Date(now()).toISOString(),
          broadcastAccepted: false,
        }
        const committed =
          await options.activity.compareAndPutWithBalanceInvalidation(
            current,
            recoveredRecord,
            { reason: 'recovery', now },
          )
        return committed ? recoveredRecord : null
      },
    )
    if (next !== null) {
      recovered.push(next)
    }
  }
  return recovered
}

export interface VerifyAndSubmitOptions
  extends SubmitPaymentOptions,
    Omit<RefetchPlanOptions, 'currentProfile'> {
  currentProfile: NodeProfile
  /** Selected profile id shown by the UI at review time. */
  selectedProfileId?: string | null
  /** Reads the latest visible profile while async verification is running. */
  getCurrentProfile?: () => NodeProfile | null
  /** Reads the latest visible selected-profile id while async work runs. */
  getSelectedProfileId?: () => string | null
}

async function preflightVerifiedPlan(
  prepared: PreparedPayment,
  options: VerifyAndSubmitOptions,
): Promise<TransactionPlan> {
  const reviewedProfile = requireBoundPlanProfile(prepared.plan)
  const reviewedFingerprint = prepared.plan.fingerprint
  const currentProfile = requireProfileMatchesPlan(
    liveCurrentProfile(options),
    reviewedProfile,
  )
  const initialSelectedProfileId = liveSelectedProfileId(options)
  if (
    initialSelectedProfileId !== undefined &&
    initialSelectedProfileId !== reviewedProfile.id
  ) {
    throw profileChangedError()
  }

  const persistedBefore = await readConnectionSnapshot(options, reviewedProfile)
  if (
    persistedBefore !== null &&
    !selectionMatchesPlan(persistedBefore, reviewedProfile)
  ) {
    throw profileChangedError()
  }

  let verified: PreparedPayment
  try {
    verified = await refetchAndVerifyPlan(prepared, {
      client: options.client,
      cache: options.cache,
      reconciliation: options.reconciliation,
      now: options.now,
      signal: options.signal,
      currentProfile,
    })
  } catch (error) {
    if (
      error instanceof WalletWorkflowError ||
      error instanceof SubmissionWorkflowError
    ) {
      throw error
    }
    throw new SubmissionWorkflowError(
      'The wallet could not verify the payment before signing. Nothing was broadcast.',
      'STORAGE_FAILURE',
      { cause: error },
    )
  }
  if (verified.plan.fingerprint !== reviewedFingerprint) {
    throw new WalletWorkflowError(
      'The available UTXOs changed; review the payment again.',
      'PLAN_CHANGED',
    )
  }
  const verifiedProfile = requireBoundPlanProfile(verified.plan)
  if (!profilesEqual(verifiedProfile, reviewedProfile)) {
    throw profileChangedError()
  }
  requireProfileMatchesPlan(liveCurrentProfile(options), reviewedProfile)
  const afterSelectedProfileId = liveSelectedProfileId(options)
  if (
    afterSelectedProfileId !== undefined &&
    afterSelectedProfileId !== reviewedProfile.id
  ) {
    throw profileChangedError()
  }

  const persistedAfter = await readConnectionSnapshot(options, reviewedProfile)
  if (
    persistedAfter !== null &&
    !selectionMatchesPlan(persistedAfter, reviewedProfile)
  ) {
    throw profileChangedError()
  }
  await assertEpochUnchanged(
    options.reconciliation,
    prepared.plan.accountId,
    reviewedProfile.id,
    prepared.epoch,
  )
  return verified.plan
}

/**
 * Refetches and verifies review under the fingerprint lock, then signs and
 * submits the refreshed plan exactly once. Persisted profile/selection changes
 * abort before signing or stop dispatch with a local rejected outcome.
 */
export async function verifyAndSubmitPayment(
  prepared: PreparedPayment,
  sign: PaymentSigner,
  options: VerifyAndSubmitOptions,
): Promise<SubmissionResult> {
  const fingerprint = prepared.plan.fingerprint
  if (typeof fingerprint !== 'string' || !HEX_32.test(fingerprint)) {
    throw new SubmissionWorkflowError(
      'The payment plan does not carry a valid fingerprint.',
      'INVALID_PLAN',
    )
  }

  return withFingerprintLock(
    fingerprint,
    options.locks,
    options.signal,
    () =>
      submitPaymentLocked(
        fingerprint,
        prepared.plan,
        sign,
        options,
        () => preflightVerifiedPlan(prepared, options),
      ),
  )
}

/** Stateful wrapper used by UI controllers and startup code. */
export class SubmissionWorkflow {
  private readonly options: SubmitPaymentOptions

  constructor(options: SubmitPaymentOptions) {
    this.options = options
  }

  submit(plan: TransactionPlan, sign: PaymentSigner): Promise<SubmissionResult> {
    return submitPayment(plan, sign, this.options)
  }

  recover(): Promise<ActivityRecord[]> {
    return recoverAbandonedSubmissions(this.options)
  }
}

/**
 * Builds a one-shot signer from a raw account secret. The byte array is zeroed
 * after the AW-004 signer finishes, and the second call is refused so a single
 * prepared payment cannot accidentally sign twice.
 */
export function createSecretKeySigner(secretKeyHex: string): PaymentSigner {
  const secretKey = toBytes(secretKeyHex, 32, 'secret key')
  let used = false
  return async (plan) => {
    if (used) {
      throw new SubmissionWorkflowError(
        'This signer has already been used.',
        'SIGNING_FAILED',
      )
    }
    used = true
    try {
      return await signPayment(plan, secretKey)
    } finally {
      secretKey.fill(0)
    }
  }
}

/** Convenience type for wiring `HelmClient.broadcastTransaction`. */
export type BroadcastClient = Pick<HelmClient, 'broadcastTransaction'>
