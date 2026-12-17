import { CodedError } from '../CodedError'
import { secureId } from '../secureId'
import { isRecord } from '../isRecord'
import {
  NODE_PROFILES_KEY,
  SELECTED_PROFILE_KEY,
} from '../../features/settings/profileStore'
import { isHelmNodeRejectedError } from '../helm/errors'
import { toBytes, toHex } from '../helm/hex'
import { stringifyTransaction } from '../helm/json'
import { nodeProfilesEqual, normalizeNodeProfile } from '../helm/profile'
import {
  computeTransactionHash,
  signPayment,
  ZERO32_HEX,
} from '../helm/transaction'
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
export type PaymentSigner = (
  plan: TransactionPlan,
) => Promise<SignedTransaction>
export interface BroadcastRequestOptions {
  signal?: AbortSignal
  nodeUrl?: string // exact reviewed endpoint captured before dispatch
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
/** A typed, UI-safe submission failure. Never includes payload or key bytes. */
export class SubmissionWorkflowError extends CodedError<SubmissionWorkflowErrorCode> {
  override name = 'SubmissionWorkflowError'
}
const subError = (
  code: SubmissionWorkflowErrorCode,
  message: string,
  cause?: unknown,
) =>
  new SubmissionWorkflowError(
    message,
    code,
    cause === undefined ? undefined : { cause },
  )
/** Narrow Web Locks shape; tests can inject a shared fake to simulate independent tabs. */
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
  locks?: WorkflowLockManager | null // `null` forces the test-only in-process fallback mutex
  now?: () => number
  createId?: () => string
  signal?: AbortSignal
  settings?: SettingsRepository // rechecks persisted profile and selection
  dedicatedProfile?: NodeProfile | null // built-in profile from runtime config, if any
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
const defaultCreateId = (): string =>
  secureId(
    'activity',
    () =>
      subError('INVALID_PLAN', 'Secure activity ID generation is unavailable.'),
    true,
  )
export const submissionLockName = (fingerprint: Hex32): string =>
  `helm-wallet:submission:${fingerprint}`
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
    if (fallbackTails.get(name) === tail) fallbackTails.delete(name)
  })
  return run
}
function nativeLockManager(): WorkflowLockManager | null {
  if (typeof navigator === 'undefined' || navigator.locks === undefined)
    return null
  const locks = navigator.locks
  return {
    request<T>(
      name: string,
      options: { mode: 'exclusive' },
      callback: () => Promise<T>,
    ) {
      return locks.request(name, options, callback)
    },
  }
}
const abortedError = () => subError('ABORTED', 'The submission was cancelled.')
async function withFingerprintLock<T>(
  fingerprint: Hex32,
  locks: WorkflowLockManager | null | undefined,
  signal: AbortSignal | undefined,
  callback: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted === true) throw abortedError()
  const name = submissionLockName(fingerprint)
  const manager = locks === null ? null : (locks ?? nativeLockManager())
  if (manager !== null) {
    return manager.request(name, { mode: 'exclusive', signal }, async () => {
      if (signal?.aborted === true) throw abortedError()
      return callback()
    })
  }
  if (locks === undefined) {
    throw subError(
      'CROSS_TAB_LOCK_UNAVAILABLE',
      'Secure cross-tab locking is unavailable in this browser context.',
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
const profileChangedError = (cause?: unknown) =>
  new WalletWorkflowError(
    'The node profile changed; review the payment again.',
    'PROFILE_CHANGED',
    cause === undefined ? undefined : { cause },
  )
function normalizeProfileOrNull(profile: NodeProfile): NodeProfile | null {
  try {
    return normalizeNodeProfile(profile)
  } catch {
    return null
  }
}
function matchingProfile(
  profileInput: NodeProfile | null | undefined,
  planProfile: BoundNodeProfile,
): NodeProfile | null {
  if (profileInput === null || profileInput === undefined) return null
  const normalized = normalizeProfileOrNull(profileInput)
  return normalized !== null &&
    normalized.network !== undefined &&
    nodeProfilesEqual(normalized, planProfile)
    ? normalized
    : null
}
function requireProfileMatchesPlan(
  profileInput: NodeProfile | null | undefined,
  planProfile: BoundNodeProfile,
): NodeProfile {
  const matched = matchingProfile(profileInput, planProfile)
  if (matched === null) throw profileChangedError()
  return matched
}
function requireBoundPlanProfile(plan: TransactionPlan): BoundNodeProfile {
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(plan.nodeProfile)
  } catch (error) {
    throw subError(
      'INVALID_PLAN',
      'The payment plan does not carry a valid node profile.',
      error,
    )
  }
  if (normalized.network === undefined)
    throw subError(
      'INVALID_PLAN',
      'The payment plan does not carry a confirmed network binding.',
    )
  return { ...normalized, network: normalized.network }
}
const liveCurrentProfile = (
  options: ProfileConnectionOptions,
): NodeProfile | undefined =>
  options.getCurrentProfile !== undefined
    ? (options.getCurrentProfile() ?? undefined)
    : options.currentProfile
const liveSelectedProfileId = (
  options: ProfileConnectionOptions,
): string | null | undefined =>
  options.getSelectedProfileId !== undefined
    ? options.getSelectedProfileId()
    : options.selectedProfileId
const selectionMatchesPlan = (
  snapshot: PersistedSelectionSnapshot,
  expectedProfile: NodeProfile,
): boolean =>
  snapshot.selectedProfileId === expectedProfile.id &&
  snapshot.profile !== null &&
  nodeProfilesEqual(snapshot.profile, expectedProfile)
function requireLiveConnection(
  options: ProfileConnectionOptions,
  profile: BoundNodeProfile,
): NodeProfile {
  const current = requireProfileMatchesPlan(
    liveCurrentProfile(options),
    profile,
  )
  const selected = liveSelectedProfileId(options)
  if (selected !== undefined && selected !== profile.id)
    throw profileChangedError()
  return current
}
async function assertPersistedSelection(
  options: ProfileConnectionOptions,
  expectedProfile: BoundNodeProfile,
): Promise<void> {
  const snapshot = await readConnectionSnapshot(options, expectedProfile)
  if (snapshot !== null && !selectionMatchesPlan(snapshot, expectedProfile))
    throw profileChangedError()
}
async function readPersistedSelection(
  settings: SettingsRepository,
  dedicatedProfile: NodeProfile | null | undefined,
  fallbackProfile: NodeProfile,
): Promise<PersistedSelectionSnapshot> {
  let selectedRaw: unknown, profilesRaw: unknown
  try {
    selectedRaw = await settings.get(SELECTED_PROFILE_KEY)
    profilesRaw = await settings.get(NODE_PROFILES_KEY)
  } catch (error) {
    throw subError(
      'STORAGE_FAILURE',
      'The wallet could not read the saved connection. Nothing was broadcast.',
      error,
    )
  }
  const selectedProfileId =
    selectedRaw === undefined
      ? fallbackProfile.id
      : typeof selectedRaw === 'string' && selectedRaw.length > 0
        ? selectedRaw
        : null
  if (selectedProfileId === null)
    return { selectedProfileId: null, profile: null }
  if (dedicatedProfile !== undefined && dedicatedProfile !== null) {
    const normalized = normalizeProfileOrNull(dedicatedProfile)
    if (normalized?.id === selectedProfileId)
      return { selectedProfileId, profile: normalized }
  }
  if (Array.isArray(profilesRaw)) {
    for (const item of profilesRaw) {
      if (!isRecord(item)) continue
      const candidate = normalizeProfileOrNull(item as unknown as NodeProfile)
      if (candidate?.id === selectedProfileId)
        return { selectedProfileId, profile: candidate }
    }
    if (fallbackProfile.dedicated && fallbackProfile.id === selectedProfileId) {
      const fallback = normalizeProfileOrNull(fallbackProfile)
      if (fallback !== null) return { selectedProfileId, profile: fallback }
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
const readConnectionSnapshot = (
  options: ProfileConnectionOptions,
  fallbackProfile: NodeProfile,
): Promise<PersistedSelectionSnapshot | null> =>
  options.settings === undefined
    ? Promise.resolve(null)
    : readPersistedSelection(
        options.settings,
        options.dedicatedProfile,
        fallbackProfile,
      )
async function assertEpochUnchanged(
  reconciliation: BalanceReconciliationRepository | undefined,
  accountId: string,
  nodeProfileId: string,
  expectedEpoch: number,
): Promise<void> {
  if (reconciliation === undefined) return
  let currentEpoch: number
  try {
    currentEpoch =
      (await reconciliation.get(accountId, nodeProfileId))?.epoch ?? 0
  } catch (error) {
    throw subError(
      'STORAGE_FAILURE',
      'The wallet could not read the balance state. Nothing was broadcast.',
      error,
    )
  }
  if (currentEpoch !== expectedEpoch)
    throw new WalletWorkflowError(
      'The balance changed while node data was loading. Review the payment again.',
      'BALANCE_INVALIDATED',
    )
}
const invalidSigned = (message: string, cause?: unknown) =>
  subError('INVALID_SIGNED_TRANSACTION', message, cause)
function validateSignedTransaction(signed: SignedTransaction): Hex32 {
  try {
    if (!isRecord(signed))
      throw invalidSigned('The signer returned an invalid signed transaction.')
    if (typeof signed.hash !== 'string' || !HEX_32.test(signed.hash)) {
      throw invalidSigned('The signer returned an invalid transaction hash.')
    }
    if (!isRecord(signed.payload))
      throw invalidSigned('The signer returned an invalid signed transaction.')
    stringifyTransaction(signed.payload)
    if (toHex(computeTransactionHash(signed.payload)) !== signed.hash) {
      throw invalidSigned(
        'The signed transaction hash does not match its payload.',
      )
    }
    return signed.hash
  } catch (error) {
    if (error instanceof SubmissionWorkflowError) throw error
    throw invalidSigned(
      'The signed transaction failed its local integrity check.',
      error,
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
    throw subError('SIGNING_FAILED', 'The payment could not be signed.', error)
  }
}
async function persistedConnectionMatches(
  options: SubmitPaymentOptions & ProfileConnectionOptions,
  capturedProfile: BoundNodeProfile,
): Promise<boolean> {
  if (options.getCurrentProfile !== undefined || 'currentProfile' in options) {
    if (matchingProfile(liveCurrentProfile(options), capturedProfile) === null)
      return false
  }
  if (
    options.getSelectedProfileId !== undefined ||
    'selectedProfileId' in options
  ) {
    const selectedProfileId = liveSelectedProfileId(options)
    if (
      selectedProfileId !== undefined &&
      selectedProfileId !== capturedProfile.id
    )
      return false
  }
  const snapshot = await readConnectionSnapshot(options, capturedProfile)
  return snapshot === null || selectionMatchesPlan(snapshot, capturedProfile)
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
async function storageStep<T>(
  message: string,
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action()
  } catch (error) {
    throw subError('STORAGE_FAILURE', message, error)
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
  const existing = await storageStep(
    'The wallet could not check existing payments. Nothing was broadcast.',
    () => options.activity.listByFingerprint(lockFingerprint),
  )
  if (existing.some((record) => isBlockingActivityStatus(record.status))) {
    throw subError(
      'DUPLICATE_SUBMISSION',
      'A submission for this payment is already in progress or complete.',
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
  await storageStep(
    'The wallet could not save the payment record. Nothing was broadcast.',
    () =>
      options.activity.createWithBalanceInvalidation(record, {
        reason: 'submission',
        now,
      }),
  )
  options.onSubmissionStarted?.(record)
  let dispatchAllowed: boolean
  try {
    dispatchAllowed = await persistedConnectionMatches(options, reviewedProfile)
  } catch {
    // The submitting row is already durable. Do not POST when the connection
    // cannot be rechecked; return the same recoverable unknown shape as an
    // outcome-write failure so the UI does not invite a duplicate retry.
    return unsavedOutcomeResult(record, signedHash, now, options)
  }
  let outcome: SubmissionOutcome,
    accepted = false
  let failure: { failureCode?: string; failureMessage?: string } = {}
  if (!dispatchAllowed) {
    outcome = 'rejected'
    failure = {
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
    }
  } else {
    try {
      const timeout = AbortSignal.timeout(BROADCAST_TIMEOUT_MS)
      const signal =
        options.signal === undefined
          ? timeout
          : AbortSignal.any([options.signal, timeout])
      const result = await options.broadcast(signed.payload, signedHash, {
        signal,
        nodeUrl: reviewedProfile.baseUrl,
      })
      if (result.hash === signedHash) {
        outcome = 'submitted'
        accepted = true
      } else outcome = 'submission_unknown'
    } catch (error) {
      if (isHelmNodeRejectedError(error)) {
        outcome = 'rejected'
        failure = {
          failureCode: error.apiCode ?? 'node_rejected',
          failureMessage: error.message,
        }
      } else outcome = 'submission_unknown'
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
function requireFingerprint(plan: TransactionPlan): Hex32 {
  if (typeof plan.fingerprint !== 'string' || !HEX_32.test(plan.fingerprint)) {
    throw subError(
      'INVALID_PLAN',
      'The payment plan does not carry a valid fingerprint.',
    )
  }
  return plan.fingerprint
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
  const fingerprint = requireFingerprint(plan)
  return withFingerprintLock(fingerprint, options.locks, options.signal, () =>
    submitPaymentLocked(fingerprint, plan, sign, options),
  )
}
/** Startup recovery: every abandoned `submitting` record becomes `submission_unknown`. */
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
        if (current === undefined || current.status !== 'submitting')
          return null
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
    if (next !== null) recovered.push(next)
  }
  return recovered
}
export interface VerifyAndSubmitOptions
  extends SubmitPaymentOptions, Omit<RefetchPlanOptions, 'currentProfile'> {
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
  const currentProfile = requireLiveConnection(options, reviewedProfile)
  await assertPersistedSelection(options, reviewedProfile)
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
    throw subError(
      'STORAGE_FAILURE',
      'The wallet could not verify the payment before signing. Nothing was broadcast.',
      error,
    )
  }
  if (verified.plan.fingerprint !== reviewedFingerprint) {
    throw new WalletWorkflowError(
      'The available UTXOs changed; review the payment again.',
      'PLAN_CHANGED',
    )
  }
  const verifiedProfile = requireBoundPlanProfile(verified.plan)
  if (!nodeProfilesEqual(verifiedProfile, reviewedProfile))
    throw profileChangedError()
  requireLiveConnection(options, reviewedProfile)
  await assertPersistedSelection(options, reviewedProfile)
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
  const fingerprint = requireFingerprint(prepared.plan)
  return withFingerprintLock(fingerprint, options.locks, options.signal, () =>
    submitPaymentLocked(fingerprint, prepared.plan, sign, options, () =>
      preflightVerifiedPlan(prepared, options),
    ),
  )
}
/** Stateful wrapper used by UI controllers and startup code. */
export class SubmissionWorkflow {
  private readonly options: SubmitPaymentOptions
  constructor(options: SubmitPaymentOptions) {
    this.options = options
  }
  submit(
    plan: TransactionPlan,
    sign: PaymentSigner,
  ): Promise<SubmissionResult> {
    return submitPayment(plan, sign, this.options)
  }
  recover(): Promise<ActivityRecord[]> {
    return recoverAbandonedSubmissions(this.options)
  }
}
/**
 * Builds a one-shot signer from a raw account secret. The byte array is zeroed
 * after signing finishes, and the second call is refused so a single
 * prepared payment cannot accidentally sign twice.
 */
export function createSecretKeySigner(secretKeyHex: string): PaymentSigner {
  const secretKey = toBytes(secretKeyHex, 32, 'secret key')
  let used = false
  return async (plan) => {
    if (used)
      throw subError('SIGNING_FAILED', 'This signer has already been used.')
    used = true
    try {
      return await signPayment(plan, secretKey)
    } finally {
      secretKey.fill(0)
    }
  }
}
