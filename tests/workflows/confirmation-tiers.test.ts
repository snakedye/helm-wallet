import { describe, expect, it } from 'vitest'

import {
  CONFIRMATION_POLL_FAST_MS,
  confirmationSchedule,
  confirmationPollDelayFor,
  dueRecordIds,
  isFastTier,
  nextConfirmationDueAt,
} from '../../src/lib/workflows/activity'
import type { ActivityRecord } from '../../src/lib/storage/db'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const NETWORK_ID = '11'.repeat(32)

function minutesAgo(minutes: number): string {
  return new Date(NOW - minutes * 60_000).toISOString()
}

function record(
  status: ActivityRecord['status'],
  updatedMinutesAgo: number,
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id: `rec-${status}-${updatedMinutesAgo}`,
    planFingerprint: '11'.repeat(32),
    transactionHash: '22'.repeat(32),
    accountId: 'account-1',
    nodeProfileId: 'dedicated',
    networkId: NETWORK_ID,
    recipient: '33'.repeat(32),
    amount: '1000',
    fee: '0',
    status,
    confirmations: status === 'confirmed' ? '1' : '0',
    createdAt: minutesAgo(updatedMinutesAgo + 1),
    updatedAt: minutesAgo(updatedMinutesAgo),
    ...overrides,
  }
}

describe('confirmation tiering', () => {
  it('keeps in-flight statuses fast at any age', () => {
    for (const status of ['submitted', 'submission_unknown', 'orphaned'] as const) {
      expect(confirmationPollDelayFor(record(status, 0), NOW)).toBe(CONFIRMATION_POLL_FAST_MS)
      expect(confirmationPollDelayFor(record(status, 10_080), NOW)).toBe(
        CONFIRMATION_POLL_FAST_MS,
      )
      expect(isFastTier(record(status, 10_080), NOW)).toBe(true)
    }
  })

  it('applies the confirmed slow buckets from updatedAt', () => {
    expect(confirmationPollDelayFor(record('confirmed', 2), NOW)).toBe(10_000)
    expect(confirmationPollDelayFor(record('confirmed', 10), NOW)).toBe(60_000)
    expect(confirmationPollDelayFor(record('confirmed', 40), NOW)).toBe(180_000)
    expect(confirmationPollDelayFor(record('confirmed', 150), NOW)).toBe(600_000)
    expect(confirmationPollDelayFor(record('confirmed', 240), NOW)).toBe(900_000)
  })

  it('uses half-open bucket boundaries', () => {
    expect(confirmationPollDelayFor(record('confirmed', 5), NOW)).toBe(60_000)
    expect(confirmationPollDelayFor(record('confirmed', 30), NOW)).toBe(180_000)
    expect(confirmationPollDelayFor(record('confirmed', 120), NOW)).toBe(600_000)
    expect(confirmationPollDelayFor(record('confirmed', 240), NOW)).toBe(900_000)
    // Just inside each boundary stays in the previous bucket.
    expect(confirmationPollDelayFor(record('confirmed', 4.99), NOW)).toBe(10_000)
    expect(confirmationPollDelayFor(record('confirmed', 29.99), NOW)).toBe(60_000)
    expect(confirmationPollDelayFor(record('confirmed', 119.99), NOW)).toBe(180_000)
    expect(confirmationPollDelayFor(record('confirmed', 239.99), NOW)).toBe(600_000)
  })

  it('ignores createdAt entirely', () => {
    const staleButFreshlyUpdated = record('confirmed', 2, { createdAt: minutesAgo(10_080) })
    expect(isFastTier(staleButFreshlyUpdated, NOW)).toBe(true)
    const freshButOldUpdate = record('confirmed', 600, { createdAt: minutesAgo(1) })
    expect(isFastTier(freshButOldUpdate, NOW)).toBe(false)
  })

  it('skips statuses that are not trackable and legacy unscoped records', () => {
    expect(confirmationSchedule([record('rejected', 1)], new Map(), NOW)).toHaveLength(0)
    expect(confirmationSchedule([record('submitting', 1)], new Map(), NOW)).toHaveLength(0)
    expect(
      confirmationSchedule(
        [record('submitted', 1, { networkId: undefined })],
        new Map(),
        NOW,
      ),
    ).toHaveLength(0)
  })

  it('marks the age source on every entry', () => {
    const schedule = confirmationSchedule([record('confirmed', 10)], new Map(), NOW)
    expect(schedule[0]?.ageSource).toBe('updatedAt')
    expect(schedule[0]?.tier).toBe('slow')
    expect(schedule[0]?.delayMs).toBe(60_000)
  })
})

describe('per-record due scheduling', () => {
  it('does not let one fast record pin every old confirmed record', () => {
    const records = [
      record('submitted', 0, { id: 'fast-one' }),
      ...Array.from({ length: 500 }, (_, index) =>
        record('confirmed', 10_080, { id: `old-${index}` }),
      ),
    ]
    const schedule = confirmationSchedule(records, new Map(), NOW)

    // Every record is due immediately when never checked.
    expect(dueRecordIds(schedule, NOW).size).toBe(501)
    expect(nextConfirmationDueAt(schedule)).toBe(NOW)

    // After one read, the fast record is due again in 10 s and the old ones in 15 min.
    const checked = new Map(records.map((item) => [item.id, NOW]))
    const nextSchedule = confirmationSchedule(records, checked, NOW)
    expect(nextConfirmationDueAt(nextSchedule)).toBe(NOW + 10_000)

    const atThirtySeconds = dueRecordIds(nextSchedule, NOW + 30_000)
    expect([...atThirtySeconds]).toEqual(['fast-one'])
    expect(nextConfirmationDueAt(nextSchedule)).toBe(NOW + 10_000)
  })

  it('honours a per-record last-checked time', () => {
    const item = record('confirmed', 40, { id: 'slow-one' })
    const schedule = confirmationSchedule([item], new Map([['slow-one', NOW]]), NOW)
    expect(schedule[0]?.dueAt).toBe(NOW + 180_000)
    expect(dueRecordIds(schedule, NOW + 179_999).size).toBe(0)
    expect(dueRecordIds(schedule, NOW + 180_000).size).toBe(1)
  })

  it('returns null when nothing is trackable', () => {
    expect(nextConfirmationDueAt(confirmationSchedule([], new Map(), NOW))).toBe(null)
  })

  it('ignores legacy records without network scope', () => {
    const legacy = record('submitted', 0, { id: 'legacy', networkId: undefined })
    expect(confirmationSchedule([legacy], new Map(), NOW)).toEqual([])
    expect(nextConfirmationDueAt(confirmationSchedule([legacy], new Map(), NOW))).toBe(null)
  })
})
