import { describe, expect, it } from 'vitest'

import {
  isBlockingActivityStatus,
  isTrackableConfirmationStatus,
} from '../../src/lib/storage/activity'

describe('activity status helpers', () => {
  it('tracks and blocks orphaned payments until they are resolved', () => {
    expect(isTrackableConfirmationStatus('orphaned')).toBe(true)
    expect(isBlockingActivityStatus('orphaned')).toBe(true)
  })

  it('polls submitted, confirmed, orphaned, and unknown outcomes only', () => {
    for (const status of [
      'submitted',
      'confirmed',
      'orphaned',
      'submission_unknown',
    ] as const)
      expect(isTrackableConfirmationStatus(status)).toBe(true)
    for (const status of ['submitting', 'rejected'] as const)
      expect(isTrackableConfirmationStatus(status)).toBe(false)
  })
})
