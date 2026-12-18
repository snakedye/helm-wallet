import type { ActivityRecord, ActivityStatus } from './db'
/** Internal flag: HTTP 201 acceptance makes a later zero-confirmation regression keep `submitted`. */
export type TrackedActivityRecord = ActivityRecord & {
  broadcastAccepted?: boolean
}
export const BLOCKING_ACTIVITY_STATUSES = [
  'submitting',
  'submitted',
  'confirmed',
  'orphaned',
  'submission_unknown',
] as const satisfies readonly ActivityStatus[]
export const TRACKABLE_CONFIRMATION_STATUSES = [
  'submitted',
  'confirmed',
  'orphaned',
  'submission_unknown',
] as const satisfies readonly ActivityStatus[]
export const TERMINAL_ACTIVITY_STATUSES = [
  'rejected',
] as const satisfies readonly ActivityStatus[]
const includes = (
  statuses: readonly ActivityStatus[],
  status: ActivityStatus,
): boolean => statuses.includes(status)
export const isBlockingActivityStatus = (status: ActivityStatus): boolean =>
  includes(BLOCKING_ACTIVITY_STATUSES, status)
/** Polling is only meaningful once a broadcast was attempted. */
export const isTrackableConfirmationStatus = (
  status: ActivityStatus,
): boolean => includes(TRACKABLE_CONFIRMATION_STATUSES, status)
export const isTerminalActivityStatus = (status: ActivityStatus): boolean =>
  includes(TERMINAL_ACTIVITY_STATUSES, status)
export const hasBroadcastAcceptance = (record: ActivityRecord): boolean =>
  (record as TrackedActivityRecord).broadcastAccepted === true
