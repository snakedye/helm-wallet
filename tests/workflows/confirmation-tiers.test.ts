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
const minutesAgo = (minutes: number): string =>
  new Date(NOW - minutes * 60_000).toISOString()
const record = (
  status: ActivityRecord['status'],
  age: number,
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord => ({
  id: `rec-${status}-${age}`,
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
  createdAt: minutesAgo(age + 1),
  updatedAt: minutesAgo(age),
  ...overrides,
})
describe('confirmation tiering', () => {
  it('keeps in-flight statuses fast at any age', () => {
    for (const status of [
      'submitted',
      'submission_unknown',
      'orphaned',
    ] as const) {
      expect(confirmationPollDelayFor(record(status, 0), NOW)).toBe(
        CONFIRMATION_POLL_FAST_MS,
      )
      expect(confirmationPollDelayFor(record(status, 10_080), NOW)).toBe(
        CONFIRMATION_POLL_FAST_MS,
      )
      expect(isFastTier(record(status, 10_080), NOW)).toBe(true)
    }
  })
  it.each([
    [2, 10_000],
    [10, 60_000],
    [40, 180_000],
    [150, 600_000],
    [240, 900_000],
  ] as const)(
    'applies the confirmed slow bucket at %i minutes',
    (minutes, delay) => {
      expect(confirmationPollDelayFor(record('confirmed', minutes), NOW)).toBe(
        delay,
      )
    },
  )
  it.each([
    [5, 60_000],
    [30, 180_000],
    [120, 600_000],
    [240, 900_000],
    [4.99, 10_000],
    [29.99, 60_000],
    [119.99, 180_000],
    [239.99, 600_000],
  ] as const)(
    'uses half-open bucket boundary at %s minutes',
    (minutes, delay) => {
      expect(confirmationPollDelayFor(record('confirmed', minutes), NOW)).toBe(
        delay,
      )
    },
  )
  it('ignores createdAt entirely', () => {
    expect(
      isFastTier(
        record('confirmed', 2, { createdAt: minutesAgo(10_080) }),
        NOW,
      ),
    ).toBe(true)
    expect(
      isFastTier(record('confirmed', 600, { createdAt: minutesAgo(1) }), NOW),
    ).toBe(false)
  })
  it('skips statuses that are not trackable and legacy unscoped records', () => {
    for (const item of [
      record('rejected', 1),
      record('submitting', 1),
      record('submitted', 1, { networkId: undefined }),
    ])
      expect(confirmationSchedule([item], new Map(), NOW)).toHaveLength(0)
  })
  it('marks the age source on every entry', () => {
    const [entry] = confirmationSchedule(
      [record('confirmed', 10)],
      new Map(),
      NOW,
    )
    expect(entry).toMatchObject({
      ageSource: 'updatedAt',
      tier: 'slow',
      delayMs: 60_000,
    })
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
    expect(dueRecordIds(schedule, NOW).size).toBe(501)
    expect(nextConfirmationDueAt(schedule)).toBe(NOW)
    const checked = new Map(records.map((item) => [item.id, NOW]))
    const nextSchedule = confirmationSchedule(records, checked, NOW)
    expect(nextConfirmationDueAt(nextSchedule)).toBe(NOW + 10_000)
    expect([...dueRecordIds(nextSchedule, NOW + 30_000)]).toEqual(['fast-one'])
    expect(nextConfirmationDueAt(nextSchedule)).toBe(NOW + 10_000)
  })
  it('honours a per-record last-checked time', () => {
    const item = record('confirmed', 40, { id: 'slow-one' })
    const schedule = confirmationSchedule(
      [item],
      new Map([['slow-one', NOW]]),
      NOW,
    )
    expect(schedule[0]?.dueAt).toBe(NOW + 180_000)
    expect(dueRecordIds(schedule, NOW + 179_999).size).toBe(0)
    expect(dueRecordIds(schedule, NOW + 180_000).size).toBe(1)
  })
  it('returns null when nothing is trackable', () => {
    expect(
      nextConfirmationDueAt(confirmationSchedule([], new Map(), NOW)),
    ).toBe(null)
  })
  it('ignores legacy records without network scope', () => {
    const legacy = record('submitted', 0, {
      id: 'legacy',
      networkId: undefined,
    })
    expect(confirmationSchedule([legacy], new Map(), NOW)).toEqual([])
    expect(
      nextConfirmationDueAt(confirmationSchedule([legacy], new Map(), NOW)),
    ).toBe(null)
  })
})
