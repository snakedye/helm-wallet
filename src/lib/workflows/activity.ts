import { CodedError } from '../CodedError'
import { MAX_U64 } from '../helm/hex'
import { isNodeUnavailable, isRateLimited } from '../helm/errors'
import {
  canonicalNetworkId,
  resolveBoundProfileForNetwork,
} from '../helm/profile'
import type { RevisedNodeInfo } from '../helm/schemas'
import type {
  BoundNodeProfile,
  Hex32,
  NodeProfile,
  TransactionStatus,
} from '../helm/types'
import {
  isTrackableConfirmationStatus,
  type TrackedActivityRecord,
} from '../storage/activity'
import type {
  ActivityRecord,
  ActivityRepository,
  ActivityStatus,
} from '../storage/db'
import { readBoundNodeInfo, WalletWorkflowError } from './wallet'
export const CONFIRMATION_POLL_FAST_MS = 10_000
export const CONFIRMATION_POLL_SLOW_MS = 60_000
export const CONFIRMATION_FAST_WINDOW_MS = 5 * 60_000
export interface ConfirmationClient {
  getInfo(options?: { signal?: AbortSignal }): Promise<RevisedNodeInfo>
  getTransactionStatus(
    hash: Hex32,
    options?: { signal?: AbortSignal },
  ): Promise<TransactionStatus>
}
export type ActivityWorkflowErrorCode = 'CONFIRMATION_LOOKUP_FAILED'
/** A typed, UI-safe confirmation lookup failure. */
export class ActivityWorkflowError extends CodedError<ActivityWorkflowErrorCode> {
  override name = 'ActivityWorkflowError'
}
export interface RefreshConfirmationsOptions {
  activity: ActivityRepository
  client: ConfirmationClient
  resolveClient?: (
    record: ActivityRecord,
  ) => ConfirmationClient | null | undefined
  /** Saved profiles verify record network scope before polling. */
  profiles: readonly NodeProfile[]
  now?: () => number
  signal?: AbortSignal
  /** When present, only these records issue status reads. */
  dueRecordIds?: ReadonlySet<string>
  discardMissing?: boolean
  onDiscard?: () => void
  onUpdate?: (update: ConfirmationUpdate) => void
}
export interface RefreshConfirmationsResult {
  updates: ConfirmationUpdate[]
  retryAfterMs: number | null
}
export interface ConfirmationUpdate {
  id: string
  previousStatus: ActivityStatus
  status: ActivityStatus
  previousConfirmations: string
  confirmations: string
  changed: boolean
  decreased: boolean
  chainReorgWarning: boolean
  record: ActivityRecord
  error?: ActivityWorkflowError
}
const DECIMAL_U64 = /^(0|[1-9][0-9]*)$/
/** True only for revised trackable records with a canonical network ID. */
export function isRevisedTrackableActivity(
  record: Pick<ActivityRecord, 'status' | 'networkId'>,
): boolean {
  return (
    isTrackableConfirmationStatus(record.status) &&
    canonicalNetworkId(record.networkId) !== undefined
  )
}
/** Missing, deleted, unbound, or rebound profiles never match. */
export function resolveConfirmationProfile(
  record: ActivityRecord,
  profiles: readonly NodeProfile[],
): BoundNodeProfile | undefined {
  return resolveBoundProfileForNetwork(
    record.nodeProfileId,
    record.networkId,
    profiles,
  )
}
const isAborted = (signal: AbortSignal | undefined): boolean =>
  signal?.aborted === true
const invalidCount = () =>
  new ActivityWorkflowError(
    'The node returned an invalid confirmation count.',
    'CONFIRMATION_LOOKUP_FAILED',
  )
function normalizeCount(value: unknown): bigint {
  const parsed =
    typeof value === 'bigint'
      ? value
      : typeof value === 'string' && DECIMAL_U64.test(value)
        ? BigInt(value)
        : undefined
  if (parsed === undefined || parsed < 0n || parsed > MAX_U64)
    throw invalidCount()
  return parsed
}
function storedCount(value: string): bigint {
  if (!DECIMAL_U64.test(value)) return 0n
  const parsed = BigInt(value)
  return parsed > MAX_U64 ? 0n : parsed
}
/** Applies one canonical status read per record and optionally discards missing pending sends. */
export async function refreshConfirmations(
  options: RefreshConfirmationsOptions,
): Promise<RefreshConfirmationsResult> {
  const now = options.now ?? Date.now
  const records = await options.activity.list()
  const updates: ConfirmationUpdate[] = []
  let retryAfterMs: number | null = null
  const noteRetryHint = (error: unknown): void => {
    if (!isRateLimited(error)) return
    const hint = error.retryAfterSeconds * 1000
    if (retryAfterMs === null || hint < retryAfterMs) retryAfterMs = hint
  }
  const noteFailure = (error: unknown): void => {
    if (isRateLimited(error)) noteRetryHint(error)
    else if (isNodeUnavailable(error))
      retryAfterMs = retryAfterMs ?? CONFIRMATION_POLL_SLOW_MS
  }
  // One fresh `/info` binding check per profile per cycle, reused for due records.
  const profileChecks = new Map<
    string,
    Promise<RevisedNodeInfo | WalletWorkflowError>
  >()
  const checkProfile = (
    profile: BoundNodeProfile,
    client: ConfirmationClient,
  ): Promise<RevisedNodeInfo | WalletWorkflowError> => {
    const key = `${profile.id}|${profile.baseUrl}|${profile.network.networkId}|${profile.network.genesisHash}`
    const existing = profileChecks.get(key)
    if (existing !== undefined) return existing
    const pending = readBoundNodeInfo(client, profile, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      allowSyncing: true,
    }).then(
      ({ info }) => info,
      (error: unknown) =>
        error instanceof WalletWorkflowError
          ? error
          : new WalletWorkflowError(
              'The node profile could not be checked.',
              'NODE_INCOMPATIBLE',
              { cause: error },
            ),
    )
    profileChecks.set(key, pending)
    return pending
  }
  for (const initialRecord of records) {
    if (!isRevisedTrackableActivity(initialRecord)) continue
    if (
      resolveConfirmationProfile(initialRecord, options.profiles) === undefined
    )
      continue
    if (
      options.dueRecordIds !== undefined &&
      !options.dueRecordIds.has(initialRecord.id)
    )
      continue
    if (isAborted(options.signal)) break
    const record = await options.activity.get(initialRecord.id)
    if (record === undefined || !isRevisedTrackableActivity(record)) continue
    const profile = resolveConfirmationProfile(record, options.profiles)
    if (profile === undefined) continue
    const client =
      options.resolveClient === undefined
        ? options.client
        : options.resolveClient(record)
    if (client === null || client === undefined) continue
    const previousConfirmations = record.confirmations
    const base = {
      id: record.id,
      previousStatus: record.status,
      previousConfirmations,
    }
    const failedLookup = (cause: unknown): void => {
      updates.push({
        ...base,
        status: record.status,
        confirmations: previousConfirmations,
        changed: false,
        decreased: false,
        chainReorgWarning: false,
        record,
        error:
          cause instanceof ActivityWorkflowError
            ? cause
            : new ActivityWorkflowError(
                'The confirmation count could not be refreshed.',
                'CONFIRMATION_LOOKUP_FAILED',
                { cause },
              ),
      })
    }
    const probe = await checkProfile(profile, client)
    if (isAborted(options.signal)) break
    if (probe instanceof WalletWorkflowError) {
      noteFailure(probe.cause)
      failedLookup(probe)
      continue
    }
    let response: TransactionStatus
    try {
      response =
        options.signal === undefined
          ? await client.getTransactionStatus(record.transactionHash)
          : await client.getTransactionStatus(record.transactionHash, {
              signal: options.signal,
            })
    } catch (error) {
      if (isAborted(options.signal)) break
      noteFailure(error)
      failedLookup(error)
      continue
    }
    if (isAborted(options.signal)) break
    let count: bigint
    try {
      count = normalizeCount(response.confirmations)
    } catch (error) {
      failedLookup(error)
      continue
    }
    const previousCount = storedCount(previousConfirmations)
    // Helm checks its chain and mempool together for this status response.
    if (
      options.discardMissing === true &&
      !probe.syncing &&
      record.status === 'submitted' &&
      previousConfirmations === '0' &&
      response.tx_hash === record.transactionHash &&
      response.status === 'unknown' &&
      count === 0n
    ) {
      const discarded =
        await options.activity.compareAndDeleteWithBalanceInvalidation(record, {
          reason: 'confirmation',
          now,
        })
      if (discarded) options.onDiscard?.()
      continue
    }
    let confirmations = count.toString()
    let status = record.status
    switch (response.status) {
      case 'confirmed':
        status = 'confirmed'
        break
      case 'pending':
        status = 'submitted'
        confirmations = '0'
        break
      case 'orphaned':
        status = 'orphaned'
        confirmations = '0'
        break
      case 'unknown':
        confirmations = previousConfirmations
        break
    }
    const decreased =
      response.status === 'confirmed' && previousCount > BigInt(confirmations)
    const changed =
      status !== record.status || confirmations !== previousConfirmations
    let nextRecord: TrackedActivityRecord = record
    if (changed) {
      if (isAborted(options.signal)) break
      nextRecord = {
        ...record,
        status,
        confirmations,
        updatedAt: new Date(now()).toISOString(),
      }
      const committed =
        await options.activity.compareAndPutWithBalanceInvalidation(
          record,
          nextRecord,
          { reason: 'confirmation', now },
        )
      if (!committed) continue
    }
    const update: ConfirmationUpdate = {
      ...base,
      status,
      confirmations,
      changed,
      decreased,
      chainReorgWarning:
        decreased ||
        (response.status === 'orphaned' && record.status === 'confirmed'),
      record: nextRecord,
    }
    updates.push(update)
    if (changed) options.onUpdate?.(update)
  }
  return { updates, retryAfterMs }
}
export function confirmationPollDelay(
  record: Pick<ActivityRecord, 'createdAt'>,
  now: number = Date.now(),
): number {
  const createdAt = Date.parse(record.createdAt)
  const age = Number.isFinite(createdAt) ? Math.max(0, now - createdAt) : 0
  return age >= CONFIRMATION_FAST_WINDOW_MS
    ? CONFIRMATION_POLL_SLOW_MS
    : CONFIRMATION_POLL_FAST_MS
}
export function nextConfirmationPollDelay(
  records: readonly ActivityRecord[],
  now: number = Date.now(),
): number | null {
  let shortest: number | null = null
  for (const record of records) {
    if (!isRevisedTrackableActivity(record)) continue
    const delay = confirmationPollDelay(record, now)
    if (shortest === null || delay < shortest) shortest = delay
  }
  return shortest
}
/** Tier age basis is `updatedAt` only; a confirmation change restarts fast. */
export type PollRecord = Pick<ActivityRecord, 'status' | 'updatedAt'>
export const CONFIRMATION_SLOW_STEPS_MS = [
  60_000, 180_000, 600_000, 900_000,
] as const
const MINUTE = 60_000
/** In-flight statuses stay fast at any age; confirmed only inside 5 minutes. */
export function isFastTier(
  record: PollRecord,
  now: number = Date.now(),
): boolean {
  if (record.status !== 'confirmed')
    return isTrackableConfirmationStatus(record.status)
  const updatedAt = Date.parse(record.updatedAt)
  return (
    Number.isFinite(updatedAt) &&
    Math.max(0, now - updatedAt) < CONFIRMATION_FAST_WINDOW_MS
  )
}
/** Half-open slow buckets: <5m fast, 5-30m 60s, 30-120m 180s, 120-240m 600s, else 900s. */
export function confirmationPollDelayFor(
  record: PollRecord,
  now: number = Date.now(),
): number {
  if (isFastTier(record, now)) return CONFIRMATION_POLL_FAST_MS
  const updatedAt = Date.parse(record.updatedAt)
  const age = Number.isFinite(updatedAt) ? Math.max(0, now - updatedAt) : 0
  if (age < 5 * MINUTE) return CONFIRMATION_POLL_FAST_MS
  if (age < 30 * MINUTE) return CONFIRMATION_SLOW_STEPS_MS[0]
  if (age < 120 * MINUTE) return CONFIRMATION_SLOW_STEPS_MS[1]
  if (age < 240 * MINUTE) return CONFIRMATION_SLOW_STEPS_MS[2]
  return CONFIRMATION_SLOW_STEPS_MS[3]
}
export interface ConfirmationScheduleEntry {
  recordId: string
  tier: 'fast' | 'slow'
  delayMs: number
  ageSource: 'updatedAt'
  dueAt: number
}
export function confirmationSchedule(
  records: readonly ActivityRecord[],
  lastChecked: ReadonlyMap<string, number> = new Map(),
  now: number = Date.now(),
): ConfirmationScheduleEntry[] {
  const schedule: ConfirmationScheduleEntry[] = []
  for (const record of records) {
    if (!isRevisedTrackableActivity(record)) continue
    const delayMs = confirmationPollDelayFor(record, now)
    const checkedAt = lastChecked.get(record.id)
    schedule.push({
      recordId: record.id,
      tier: delayMs === CONFIRMATION_POLL_FAST_MS ? 'fast' : 'slow',
      delayMs,
      ageSource: 'updatedAt',
      dueAt: checkedAt === undefined ? now : checkedAt + delayMs,
    })
  }
  return schedule
}
export function dueRecordIds(
  schedule: readonly ConfirmationScheduleEntry[],
  now: number = Date.now(),
): Set<string> {
  const due = new Set<string>()
  for (const entry of schedule) if (entry.dueAt <= now) due.add(entry.recordId)
  return due
}
export function nextConfirmationDueAt(
  schedule: readonly ConfirmationScheduleEntry[],
): number | null {
  let earliest: number | null = null
  for (const entry of schedule) {
    if (earliest === null || entry.dueAt < earliest) earliest = entry.dueAt
  }
  return earliest
}
export interface PollTimer {
  cancel(): void
}
export interface PollScheduler {
  setTimeout(callback: () => void, delayMs: number): PollTimer
}
export interface VisibilityAdapter {
  isVisible(): boolean
  subscribe(listener: () => void): () => void
}
export interface ActivityPollerOptions {
  activity: ActivityRepository
  client: ConfirmationClient
  resolveClient?: (
    record: ActivityRecord,
  ) => ConfirmationClient | null | undefined
  profiles: readonly NodeProfile[]
  now?: () => number
  scheduler?: PollScheduler
  visibility?: VisibilityAdapter
  isLocked?: () => boolean
  onUpdate?: (update: ConfirmationUpdate) => void
  onDiscard?: () => void
  onError?: (error: unknown) => void
}
function defaultScheduler(): PollScheduler {
  return {
    setTimeout(callback, delayMs) {
      const handle = setTimeout(callback, delayMs)
      return {
        cancel() {
          clearTimeout(handle)
        },
      }
    },
  }
}
function defaultVisibility(): VisibilityAdapter {
  if (typeof document === 'undefined') {
    return { isVisible: () => false, subscribe: () => () => undefined }
  }
  return {
    isVisible: () => document.visibilityState === 'visible',
    subscribe(listener) {
      document.addEventListener('visibilitychange', listener)
      return () => document.removeEventListener('visibilitychange', listener)
    },
  }
}
const MAX_READS_PER_TICK = 20
/** Deterministic spread in [0, 1) so first-tick records do not stampede. */
function spreadFraction(id: string): number {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  }
  return (hash % 1000) / 1000
}
/** Polls only while visible; hidden or closed tabs schedule no background work. */
export class ActivityPoller {
  private readonly options: ActivityPollerOptions & {
    now: () => number
    scheduler: PollScheduler
    visibility: VisibilityAdapter
  }
  private timer: PollTimer | null = null
  private unsubscribe: (() => void) | null = null
  private inFlight: AbortController | null = null
  private running = false
  private ticking = false
  /** Last read time per record, driving its own due time. */
  private readonly lastChecked = new Map<string, number>()
  constructor(options: ActivityPollerOptions) {
    this.options = {
      ...options,
      now: options.now ?? Date.now,
      scheduler: options.scheduler ?? defaultScheduler(),
      visibility: options.visibility ?? defaultVisibility(),
    }
  }
  private pollableRecords(
    records: readonly ActivityRecord[],
  ): ActivityRecord[] {
    return records.filter(
      (record) =>
        isRevisedTrackableActivity(record) &&
        resolveConfirmationProfile(record, this.options.profiles) !== undefined,
    )
  }
  /** True only when visible and the vault is not locked. */
  private canPoll(): boolean {
    return (
      this.options.visibility.isVisible() && this.options.isLocked?.() !== true
    )
  }
  resetSchedule(): void {
    this.lastChecked.clear()
  }
  get isRunning(): boolean {
    return this.running
  }
  start(): void {
    if (this.running) return
    this.running = true
    this.unsubscribe = this.options.visibility.subscribe(this.handleVisibility)
    this.handleVisibility()
  }
  stop(): void {
    this.running = false
    this.cancelTimer()
    this.inFlight?.abort()
    this.inFlight = null
    this.unsubscribe?.()
    this.unsubscribe = null
  }
  /** Prompt poll after submission, staying on the fast tier so pending cannot overwrite unknown. */
  wake(): void {
    if (this.running && this.canPoll()) this.schedule(CONFIRMATION_POLL_FAST_MS)
  }
  async pollOnce(
    options: { force?: boolean; discardMissing?: boolean } = {},
  ): Promise<RefreshConfirmationsResult> {
    if (!this.canPoll()) return { updates: [], retryAfterMs: null }
    const controller = new AbortController()
    this.inFlight?.abort()
    this.inFlight = controller
    const now = this.options.now()
    if (options.force === true) this.lastChecked.clear()
    try {
      const records = this.pollableRecords(await this.options.activity.list())
      // Fast-tier records are due immediately; settled history is spread across its own delay.
      if (options.force !== true) {
        for (const record of records) {
          if (this.lastChecked.has(record.id)) continue
          const delay = confirmationPollDelayFor(record, now)
          const offset =
            delay === CONFIRMATION_POLL_FAST_MS
              ? delay
              : Math.floor(delay * spreadFraction(record.id))
          this.lastChecked.set(record.id, now - offset)
        }
      }
      const schedule = confirmationSchedule(records, this.lastChecked, now)
      const due =
        options.force === true
          ? records.map((record) => record.id)
          : [...dueRecordIds(schedule, now)]
      const scheduleById = new Map(
        schedule.map((entry) => [entry.recordId, entry]),
      )
      // Fast first, then oldest due; cap the batch so a slow node cannot pin one sweep.
      const dueIds = new Set(
        due
          .map((id) => scheduleById.get(id)!)
          .sort((left, right) =>
            left.tier !== right.tier
              ? left.tier === 'fast'
                ? -1
                : 1
              : left.dueAt - right.dueAt,
          )
          .slice(0, MAX_READS_PER_TICK)
          .map((entry) => entry.recordId),
      )
      // The explicit cleanup covers every submitted payment, even beyond the
      // ordinary polling batch limit.
      if (options.discardMissing === true) {
        for (const record of records) {
          if (record.status === 'submitted') dueIds.add(record.id)
        }
      }
      // Remember every attempted read so a failing read still backs off.
      for (const id of dueIds) this.lastChecked.set(id, now)
      return await refreshConfirmations({
        activity: this.options.activity,
        client: this.options.client,
        resolveClient: this.options.resolveClient,
        profiles: this.options.profiles,
        now: this.options.now,
        signal: controller.signal,
        dueRecordIds: dueIds,
        discardMissing: options.discardMissing,
        onDiscard: this.options.onDiscard,
        onUpdate: this.options.onUpdate,
      })
    } finally {
      if (this.inFlight === controller) this.inFlight = null
    }
  }
  private readonly handleVisibility = (): void => {
    if (!this.running) return
    if (!this.canPoll()) {
      this.cancelTimer()
      this.inFlight?.abort()
      this.inFlight = null
      return
    }
    this.schedule(CONFIRMATION_POLL_FAST_MS)
  }
  private schedule(delayMs: number): void {
    this.cancelTimer()
    if (!this.running || !this.canPoll()) return
    this.timer = this.options.scheduler.setTimeout(
      () => {
        this.timer = null
        void this.tick()
      },
      Math.max(0, delayMs),
    )
  }
  private async tick(): Promise<void> {
    if (!this.running || !this.canPoll() || this.ticking) return
    if (this.inFlight !== null) {
      this.schedule(CONFIRMATION_POLL_FAST_MS)
      return
    }
    this.ticking = true
    try {
      const result = await this.pollOnce()
      if (!this.running || !this.canPoll()) return
      const records = this.pollableRecords(await this.options.activity.list())
      // Wake at the earliest actually-due record so one fast payment cannot pin history.
      const schedule = confirmationSchedule(
        records,
        this.lastChecked,
        this.options.now(),
      )
      const earliest = nextConfirmationDueAt(schedule)
      const next =
        result.retryAfterMs ??
        (earliest === null ? null : Math.max(0, earliest - this.options.now()))
      this.schedule(next ?? CONFIRMATION_POLL_SLOW_MS)
    } catch (error) {
      this.options.onError?.(error)
      if (this.running && this.canPoll())
        this.schedule(CONFIRMATION_POLL_SLOW_MS)
    } finally {
      this.ticking = false
    }
  }
  private cancelTimer(): void {
    if (this.timer !== null) {
      this.timer.cancel()
      this.timer = null
    }
  }
}
