import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RelativeTime } from '../../src/app/RelativeTime'
import { formatRelativeTime } from '../../src/app/time'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('relative time formatting', () => {
  it('reuses one Intl.RelativeTimeFormat across calls', () => {
    const construct = vi.spyOn(Intl, 'RelativeTimeFormat')
    for (const minutes of [10, 20, 30]) {
      formatRelativeTime(new Date(Date.now() - minutes * 60_000).toISOString())
    }
    // Built lazily at most once, never per call.
    expect(construct.mock.calls.length).toBeLessThanOrEqual(1)
    construct.mockRestore()
  })
  it('still formats minutes, hours, and days', () => {
    const now = Date.parse('2026-12-10T12:00:00.000Z')
    expect(formatRelativeTime('2026-12-10T11:50:00.000Z', now)).toMatch(/10/)
    expect(formatRelativeTime('2026-12-10T09:00:00.000Z', now)).toMatch(/3/)
    expect(formatRelativeTime('2026-12-05T12:00:00.000Z', now)).toMatch(/5/)
  })
})

describe('shared relative clock', () => {
  it('shares one interval across many rows', async () => {
    const setInterval = vi.spyOn(globalThis, 'setInterval')
    render(
      <div>
        {Array.from({ length: 8 }, (_, index) => (
          <RelativeTime
            key={index}
            value={new Date(Date.now() - index * 60_000).toISOString()}
          />
        ))}
      </div>,
    )
    await waitFor(() =>
      expect(screen.getAllByText(/ago|now/).length).toBeGreaterThan(0),
    )
    // Allow React's development double-invoke, but keep the count independent of rows.
    const count = setInterval.mock.calls.length
    expect(count).toBeLessThanOrEqual(2)
    expect(count).toBeLessThan(8)
    setInterval.mockRestore()
  })
  it('honours an explicit now prop without needing the clock', () => {
    render(
      <RelativeTime
        value="2026-12-10T11:00:00.000Z"
        now={Date.parse('2026-12-10T12:00:00.000Z')}
      />,
    )
    expect(screen.getByText(/hour/)).toBeInTheDocument()
  })
})
