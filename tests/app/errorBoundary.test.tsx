import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ErrorBoundary } from '../../src/app/ErrorBoundary'

function Bomb(): never {
  throw new Error('private key material should never be logged')
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  it('shows a generic recovery screen without the thrown message', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    )
    expect(
      screen.getByRole('heading', { name: 'The wallet stopped unexpectedly' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Reload wallet' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/private key material/)).not.toBeInTheDocument()
  })
})
