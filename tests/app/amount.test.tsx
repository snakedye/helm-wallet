import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { Amount } from '../../src/app/Amount'
import { AppContextHarness } from '../../src/app/appContext'
import { makeAppContext } from './appFixture'

const renderAmount = (unit: 'helm' | 'micro', micro = '1500000') =>
  render(
    <AppContextHarness value={makeAppContext({ unit }).app}>
      <Amount micro={micro} />
    </AppContextHarness>,
  )

afterEach(() => {
  cleanup()
})

describe('amount rendering', () => {
  it('shows helm by default', () => {
    renderAmount('helm')
    expect(screen.getByRole('img', { name: '1.50 helm' })).toBeInTheDocument()
    expect(screen.getByText('ɛ')).toBeInTheDocument()
  })
  it('shows whole micro-helm when selected', () => {
    renderAmount('micro')
    expect(
      screen.getByRole('img', { name: '1,500,000 micro-helm' }),
    ).toBeInTheDocument()
    expect(screen.getByText('µɛ')).toBeInTheDocument()
  })
})
