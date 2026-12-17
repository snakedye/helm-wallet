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

export interface ActivityWorkflowErrorOptions {
  cause?: unknown
}

/** A typed, UI-safe confirmation lookup failure. */
export class ActivityWorkflowError extends Error {
  readonly code: ActivityWorkflowErrorCode

  constructor(
    message: string,
    code: ActivityWorkflowErrorCode,
    options?: ActivityWorkflowErrorOptions,
  ) {
    super(message, options)
    this.name = 'ActivityWorkflowError'
    this.code = code
  }
}

export interface RefreshConfirmationsOptions {
  activity: ActivityRepository
  client: ConfirmationClient
  resolveClient?: (
    record: ActivityRecord,
  ) => ConfirmationClient | null | undefined
  /** Saved profiles used to verify record network scope before polling. */
  profiles: readonly NodeProfile[]
  now?: () => number
  signal?: AbortSignal
  /**
   * When present, only these records issue status reads. Omitted means every
   * eligible trackable record is read, which stays the default for direct callers.
   */
  dueRecordIds?: ReadonlySet<string>
  onUpdate?: (update: ConfirmationUpdate) => void
}

export interface RefreshConfirmationsResult {
  updates: ConfirmationUpdate[]
  /** Shortest node-provided retry hint, in milliseconds, when rate limited. */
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

/** True only for revised trackable records carrying a canonical network ID. */
export function isRevisedTrackableActivity(
  record: Pick<ActivityRecord, 'status' | 'networkId'>,
): boolean {
  return (
    isTrackableConfirmationStatus(record.status) &&
    canonicalNetworkId(record.networkId) !== undefined
  )
}

/**
 * Resolves the saved bound profile for one revised activity record. Missing,
 * deleted, unbound, or rebound profiles never match.
 */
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

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function normalizeCount(value: unknown): bigint {
  let parsed: bigint
  if (typeof value === 'bigint') {
    parsed = value
  } else if (typeof value === 'string' && DECIMAL_U64.test(value)) {
    parsed = BigInt(value)
  } else {
    throw new ActivityWorkflowError(
      'The node returned an invalid confirmation count.',
      'CONFIRMATION_LOOKUP_FAILED',
    )
  }
  if (parsed < 0n || parsed > MAX_U64) {
    throw new ActivityWorkflowError(
      'The node returned an invalid confirmation count.',
      'CONFIRMATION_LOOKUP_FAILED',
    )
  }
  return parsed
}

function storedCount(value: string): bigint {
  if (!DECIMAL_U64.test(value)) {
    return 0n
  }
  const parsed = BigInt(value)
  return parsed > MAX_U64 ? 0n : parsed
}

/**
 * Applies one canonical status read to each trackable record:
 * - confirmed: confirmed with the canonical count
 * - pending: submitted with zero confirmations
 * - orphaned: orphaned with zero confirmations and a reorg warning
 * - unknown: keep the accepted status; never regress history
 */
export async function refreshConfirmations(
  options: RefreshConfirmationsOptions,
): Promise<RefreshConfirmationsResult> {
  const now = options.now ?? Date.now
  const records = await options.activity.list()
  const updates: ConfirmationUpdate[] = []
  let retryAfterMs: number | null = null

  const noteRetryHint = (error: unknown): void => {
    if (!isRateLimited(error)) {
      return
    }
    const hint = error.retryAfterSeconds * 1000
    if (retryAfterMs === null || hint < retryAfterMs) {
      retryAfterMs = hint
    }
  }

  const noteProbeFailure = (error: WalletWorkflowError): void => {
    if (isRateLimited(error.cause)) {
      noteRetryHint(error.cause)
    } else if (isNodeUnavailable(error.cause)) {
      retryAfterMs = retryAfterMs ?? CONFIRMATION_POLL_SLOW_MS
    }
  }

  // One fresh `/info` binding check per profile per read cycle. The result,
  // including a failure, is reused for every due record on that profile.
  const profileChecks = new Map<string, Promise<WalletWorkflowError | null>>()
  const checkProfile = (
    profile: BoundNodeProfile,
    client: ConfirmationClient,
  ): Promise<WalletWorkflowError | null> => {
    const key = `${profile.id}|${profile.baseUrl}|${profile.network.networkId}|${profile.network.genesisHash}`
    const existing = profileChecks.get(key)
    if (existing !== undefined) {
      return existing
    }
    const pending = readBoundNodeInfo(client, profile, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      allowSyncing: true,
    }).then(
      () => null,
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
    if (!isRevisedTrackableActivity(initialRecord)) {
      continue
    }
    if (
      resolveConfirmationProfile(initialRecord, options.profiles) === undefined
    ) {
      continue
    }
    if (options.dueRecordIds !== undefined && !options.dueRecordIds.has(initialRecord.id)) {
      continue
    }
    if (isAborted(options.signal)) {
      break
    }

    const current = await options.activity.get(initialRecord.id)
    if (current === undefined || !isRevisedTrackableActivity(current)) {
      continue
    }
    const profile = resolveConfirmationProfile(current, options.profiles)
    if (profile === undefined) {
      continue
    }
    const record = current
    let client: ConfirmationClient
    if (options.resolveClient !== undefined) {
      const resolved = options.resolveClient(record)
      if (resolved === null || resolved === undefined) {
        continue
      }
      client = resolved
    } else {
      client = options.client
    }
    const previousConfirmations = record.confirmations
    const probeError = await checkProfile(profile, client)
    if (isAborted(options.signal)) {
      break
    }
    if (probeError !== null) {
      noteProbeFailure(probeError)
      updates.push({
        id: record.id,
        previousStatus: record.status,
        status: record.status,
        previousConfirmations,
        confirmations: previousConfirmations,
        changed: false,
        decreased: false,
        chainReorgWarning: false,
        record,
        error: new ActivityWorkflowError(
          'The confirmation count could not be refreshed.',
          'CONFIRMATION_LOOKUP_FAILED',
          { cause: probeError },
        ),
      })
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
      if (isAborted(options.signal)) {
        break
      }
      if (isRateLimited(error)) {
        noteRetryHint(error)
      } else if (isNodeUnavailable(error)) {
        retryAfterMs = retryAfterMs ?? CONFIRMATION_POLL_SLOW_MS
      }
      updates.push({
        id: record.id,
        previousStatus: record.status,
        status: record.status,
        previousConfirmations,
        confirmations: previousConfirmations,
        changed: false,
        decreased: false,
        chainReorgWarning: false,
        record,
        error: new ActivityWorkflowError(
          'The confirmation count could not be refreshed.',
          'CONFIRMATION_LOOKUP_FAILED',
          { cause: error },
        ),
      })
      continue
    }
    if (isAborted(options.signal)) {
      break
    }

    let count: bigint
    try {
      count = normalizeCount(response.confirmations)
    } catch (error) {
      updates.push({
        id: record.id,
        previousStatus: record.status,
        status: record.status,
        previousConfirmations,
        confirmations: previousConfirmations,
        changed: false,
        decreased: false,
        chainReorgWarning: false,
        record,
        error:
          error instanceof ActivityWorkflowError
            ? error
            : new ActivityWorkflowError(
                'The confirmation count could not be refreshed.',
                'CONFIRMATION_LOOKUP_FAILED',
                { cause: error },
              ),
      })
      continue
    }

    const previousCount = storedCount(previousConfirmations)
    let confirmations = count.toString()
    let status: ActivityStatus = record.status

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
        // A transient miss never rewrites an accepted payment.
        confirmations = previousConfirmations
        break
    }

    const nextCount = BigInt(confirmations)
    const decreased =
      response.status === 'confirmed' && previousCount > nextCount
    const changed =
      status !== record.status || confirmations !== previousConfirmations
    let nextRecord: TrackedActivityRecord = record
    if (changed) {
      if (isAborted(options.signal)) {
        break
      }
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
      if (!committed) {
        continue
      }
    }

    const update: ConfirmationUpdate = {
      id: record.id,
      previousStatus: record.status,
      status,
      previousConfirmations,
      confirmations,
      changed,
      decreased,
      chainReorgWarning:
        decreased ||
        (response.status === 'orphaned' && record.status === 'confirmed'),
      record: nextRecord,
    }
    updates.push(update)
    if (changed) {
      options.onUpdate?.(update)
    }
  }

  return { updates, retryAfterMs }
}

/** 10 seconds until five minutes after submission, then once per minute. */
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

/** Shortest delay across records still awaiting confirmation, or null. */
export function nextConfirmationPollDelay(
  records: readonly ActivityRecord[],
  now: number = Date.now(),
): number | null {
  let shortest: number | null = null
  for (const record of records) {
    if (!isRevisedTrackableActivity(record)) {
      continue
    }
    const delay = confirmationPollDelay(record, now)
    if (shortest === null || delay < shortest) {
      shortest = delay
    }
  }
  return shortest
}

/**
 * Tier age basis. `updatedAt` is the only source: a confirmation change
 * restarts the fast window, which is a timing change, not a status change.
 */
export type PollRecord = Pick<ActivityRecord, 'status' | 'updatedAt'>

export const CONFIRMATION_SLOW_STEPS_MS = [60_000, 180_000, 600_000, 900_000] as const

const MINUTE = 60_000

/**
 * True while a record must be read on the fast tier. In-flight statuses stay
 * fast at any age; a confirmed record is fast only inside the 5 minute window.
 */
export function isFastTier(record: PollRecord, now: number = Date.now()): boolean {
  if (record.status !== 'confirmed') {
    return isTrackableConfirmationStatus(record.status)
  }
  const updatedAt = Date.parse(record.updatedAt)
  if (!Number.isFinite(updatedAt)) {
    return false
  }
  return Math.max(0, now - updatedAt) < CONFIRMATION_FAST_WINDOW_MS
}

/**
 * Per-record delay with fast precedence and half-open slow buckets:
 * age < 5m -> 10s, then 5-30m -> 60s, 30-120m -> 180s, 120-240m -> 600s,
 * and >= 240m -> 900s. Age is measured from `updatedAt`.
 */
export function confirmationPollDelayFor(
  record: PollRecord,
  now: number = Date.now(),
): number {
  if (isFastTier(record, now)) {
    return CONFIRMATION_POLL_FAST_MS
  }
  const updatedAt = Date.parse(record.updatedAt)
  const age = Number.isFinite(updatedAt) ? Math.max(0, now - updatedAt) : 0
  if (age < 5 * MINUTE) {
    return CONFIRMATION_POLL_FAST_MS
  }
  if (age < 30 * MINUTE) {
    return CONFIRMATION_SLOW_STEPS_MS[0]
  }
  if (age < 120 * MINUTE) {
    return CONFIRMATION_SLOW_STEPS_MS[1]
  }
  if (age < 240 * MINUTE) {
    return CONFIRMATION_SLOW_STEPS_MS[2]
  }
  return CONFIRMATION_SLOW_STEPS_MS[3]
}

export interface ConfirmationScheduleEntry {
  recordId: string
  tier: 'fast' | 'slow'
  delayMs: number
  ageSource: 'updatedAt'
  /** When this record next becomes due. Drives the poller timer. */
  dueAt: number
}

/**
 * Builds one schedule entry per trackable record. `lastChecked` holds the last
 * read time per record id; a record never checked is treated as due now.
 */
export function confirmationSchedule(
  records: readonly ActivityRecord[],
  lastChecked: ReadonlyMap<string, number> = new Map(),
  now: number = Date.now(),
): ConfirmationScheduleEntry[] {
  const schedule: ConfirmationScheduleEntry[] = []
  for (const record of records) {
    if (!isRevisedTrackableActivity(record)) {
      continue
    }
    const delayMs = confirmationPollDelayFor(record, now)
    const checkedAt = lastChecked.get(record.id)
    const dueAt = checkedAt === undefined ? now : checkedAt + delayMs
    schedule.push({
      recordId: record.id,
      tier: delayMs === CONFIRMATION_POLL_FAST_MS ? 'fast' : 'slow',
      delayMs,
      ageSource: 'updatedAt',
      dueAt,
    })
  }
  return schedule
}

/** Ids whose own delay has elapsed at `now`. */
export function dueRecordIds(
  schedule: readonly ConfirmationScheduleEntry[],
  now: number = Date.now(),
): Set<string> {
  const due = new Set<string>()
  for (const entry of schedule) {
    if (entry.dueAt <= now) {
      due.add(entry.recordId)
    }
  }
  return due
}

/** Earliest `dueAt` across the schedule, or null when nothing is pending. */
export function nextConfirmationDueAt(
  schedule: readonly ConfirmationScheduleEntry[],
): number | null {
  let earliest: number | null = null
  for (const entry of schedule) {
    if (earliest === null || entry.dueAt < earliest) {
      earliest = entry.dueAt
    }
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
  /** Saved profiles used to filter and verify records before polling. */
  profiles: readonly NodeProfile[]
  now?: () => number
  scheduler?: PollScheduler
  visibility?: VisibilityAdapter
  /** Returns true when the vault is locked; a locked wallet never polls. */
  isLocked?: () => boolean
  onUpdate?: (update: ConfirmationUpdate) => void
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
    return {
      isVisible: () => false,
      subscribe: () => () => undefined,
    }
  }
  return {
    isVisible: () => document.visibilityState === 'visible',
    subscribe(listener) {
      document.addEventListener('visibilitychange', listener)
      return () => document.removeEventListener('visibilitychange', listener)
    },
  }
}

/**
 * Polls confirmations only while the document is visible. Hiding the document
 * cancels the timer and prevents any in-flight scheduling; no background work
 * is started by a hidden or closed tab.
 */
export class ActivityPoller {
  private readonly activity: ActivityRepository
  private readonly client: ConfirmationClient
  private readonly now: () => number
  private readonly scheduler: PollScheduler
  private readonly visibility: VisibilityAdapter
  private readonly resolveClient?: (
    record: ActivityRecord,
  ) => ConfirmationClient | null | undefined
  private readonly profiles: readonly NodeProfile[]
  private readonly isLocked?: () => boolean
  private readonly onUpdate?: (update: ConfirmationUpdate) => void
  private readonly onError?: (error: unknown) => void
  private timer: PollTimer | null = null
  private unsubscribe: (() => void) | null = null
  private inFlight: AbortController | null = null
  private running = false
  private ticking = false
  /** Last read time per record, driving each record's own due time. */
  private readonly lastChecked = new Map<string, number>()

  constructor(options: ActivityPollerOptions) {
    this.activity = options.activity
    this.client = options.client
    this.now = options.now ?? Date.now
    this.scheduler = options.scheduler ?? defaultScheduler()
    this.visibility = options.visibility ?? defaultVisibility()
    this.resolveClient = options.resolveClient
    this.profiles = options.profiles
    this.isLocked = options.isLocked
    this.onUpdate = options.onUpdate
    this.onError = options.onError
  }

  private pollableRecords(
    records: readonly ActivityRecord[],
  ): ActivityRecord[] {
    return records.filter((record) => {
      if (!isRevisedTrackableActivity(record)) {
        return false
      }
      return resolveConfirmationProfile(record, this.profiles) !== undefined
    })
  }

  /** True only when the document is visible and the vault is not locked. */
  private canPoll(): boolean {
    return this.visibility.isVisible() && this.isLocked?.() !== true
  }

  /** Forces the next tick to treat every record as due. */
  resetSchedule(): void {
    this.lastChecked.clear()
  }

  get isRunning(): boolean {
    return this.running
  }

  start(): void {
    if (this.running) {
      return
    }
    this.running = true
    this.unsubscribe = this.visibility.subscribe(this.handleVisibility)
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

  /**
   * Requests a prompt poll after a new submission is persisted. This stays on the
   * fast tier rather than firing instantly: a node reporting "pending" promotes
   * an ambiguous outcome to "submitted", and that must not overwrite the
   * "Outcome unknown" screen before the user has read it.
   */
  wake(): void {
    if (this.running && this.canPoll()) {
      this.schedule(CONFIRMATION_POLL_FAST_MS)
    }
  }

  /**
   * Maximum status reads in one tick. Without it, a wallet with hundreds of
   * records and a slow node spends the whole interval on one sweep and the next
   * abort interrupts it, so nothing ever settles.
   */
  private static readonly MAX_READS_PER_TICK = 20

  /**
   * Deterministic spread in [0, 1) so never-checked records do not all become
   * due on the first tick and stampede the node.
   */
  private static spreadFraction(id: string): number {
    let hash = 0
    for (let index = 0; index < id.length; index += 1) {
      hash = (hash * 31 + id.charCodeAt(index)) >>> 0
    }
    return (hash % 1000) / 1000
  }

  /**
   * Reads confirmations now. `force` ignores the per-record schedule so an
   * explicit user refresh always asks the node; without it a refresh pressed
   * seconds after a poll would silently read nothing.
   */
  async pollOnce(
    options: { force?: boolean } = {},
  ): Promise<RefreshConfirmationsResult> {
    if (!this.canPoll()) {
      return { updates: [], retryAfterMs: null }
    }
    const controller = new AbortController()
    this.inFlight?.abort()
    this.inFlight = controller
    const now = this.now()
    if (options.force === true) {
      this.lastChecked.clear()
    }
    try {
      const records = this.pollableRecords(await this.activity.list())

      // Seed never-checked records. Fast-tier records are due immediately
      // because their state can change at any moment; settled history is
      // spread across its own delay so the first tick is not a stampede.
      if (options.force !== true) {
        for (const record of records) {
          if (this.lastChecked.has(record.id)) {
            continue
          }
          const delay = confirmationPollDelayFor(record, now)
          const offset =
            delay === CONFIRMATION_POLL_FAST_MS
              ? delay
              : Math.floor(delay * ActivityPoller.spreadFraction(record.id))
          this.lastChecked.set(record.id, now - offset)
        }
      }

      const schedule = confirmationSchedule(records, this.lastChecked, now)
      // A forced refresh ignores the schedule: the user asked now.
      const due =
        options.force === true
          ? records.map((record) => record.id)
          : [...dueRecordIds(schedule, now)]
      const tierById = new Map(
        schedule.map((entry) => [entry.recordId, entry.tier]),
      )

      // Fast records first, then oldest due first, then cap the batch.
      const ordered = due
        .map((id) => ({
          id,
          fast: tierById.get(id) === 'fast',
          dueAt:
            schedule.find((entry) => entry.recordId === id)?.dueAt ?? now,
        }))
        .sort((left, right) => {
          if (left.fast !== right.fast) {
            return left.fast ? -1 : 1
          }
          return left.dueAt - right.dueAt
        })
        .slice(0, ActivityPoller.MAX_READS_PER_TICK)
        .map((entry) => entry.id)

      const dueIds = new Set(ordered)
      // Remember the attempt for every record read so a failing read still backs
      // off instead of hammering a node that keeps refusing.
      for (const id of dueIds) {
        this.lastChecked.set(id, now)
      }
      return await refreshConfirmations({
        activity: this.activity,
        client: this.client,
        resolveClient: this.resolveClient,
        profiles: this.profiles,
        now: this.now,
        signal: controller.signal,
        dueRecordIds: dueIds,
        onUpdate: this.onUpdate,
      })
    } finally {
      if (this.inFlight === controller) {
        this.inFlight = null
      }
    }
  }

  private readonly handleVisibility = (): void => {
    if (!this.running) {
      return
    }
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
    if (!this.running || !this.canPoll()) {
      return
    }
    this.timer = this.scheduler.setTimeout(() => {
      this.timer = null
      void this.tick()
    }, Math.max(0, delayMs))
  }

  private async tick(): Promise<void> {
    if (!this.running || !this.canPoll() || this.ticking) {
      return
    }
    this.ticking = true
    try {
      const result = await this.pollOnce()
      if (!this.running || !this.canPoll()) {
        return
      }
      const records = this.pollableRecords(await this.activity.list())
      // Wake at the earliest record that is actually due, not at the shortest
      // delay across every record. That is what stopped one fast payment from
      // pinning all historical confirmations to the fast cadence.
      const schedule = confirmationSchedule(records, this.lastChecked, this.now())
      const earliest = nextConfirmationDueAt(schedule)
      const next =
        result.retryAfterMs ??
        (earliest === null ? null : Math.max(0, earliest - this.now()))
      this.schedule(next ?? CONFIRMATION_POLL_SLOW_MS)
    } catch (error) {
      this.onError?.(error)
      if (this.running && this.canPoll()) {
        this.schedule(CONFIRMATION_POLL_SLOW_MS)
      }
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
