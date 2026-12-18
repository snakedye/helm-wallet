import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import type { AppContextValue } from '../../src/app/appContext'
import { SubmissionResultView } from '../../src/features/send/SubmissionResultView'
import type { SubmissionResult } from '../../src/lib/workflows/submission'
import { makeAppContext } from '../app/appFixture'

const RESULT: SubmissionResult = {
  outcome: 'submission_unknown',
  transactionHash: 'aa'.repeat(32),
  record: {
    id: 'activity-1',
    planFingerprint: 'bb'.repeat(32),
    transactionHash: 'aa'.repeat(32),
    accountId: 'account-1',
    nodeProfileId: 'node-1',
    recipient: 'cc'.repeat(32),
    amount: '5000000',
    fee: '0',
    status: 'submission_unknown',
    confirmations: '0',
    createdAt: '2026-12-03T12:00:00.000Z',
    updatedAt: '2026-12-03T12:00:00.000Z',
  },
  persistenceWarning: null,
}

function resultFor(outcome: SubmissionResult['outcome']): SubmissionResult {
  return {
    ...RESULT,
    outcome,
    record: { ...RESULT.record, status: outcome },
  }
}

function appWithActivity(): AppContextValue {
  const base = makeAppContext()
  const services = base.app.services!
  return {
    ...base.app,
    services: {
      ...services,
      repos: {
        ...services.repos,
        activity: {
          get: vi.fn(async () => undefined),
        } as unknown as typeof services.repos.activity,
      },
    },
  }
}

function renderResult(app: AppContextValue, result: SubmissionResult) {
  return render(
    <AppContextHarness value={app}>
      <SubmissionResultView
        result={result}
        recipientLabel={null}
        onReset={vi.fn()}
      />
    </AppContextHarness>,
  )
}

afterEach(() => {
  cleanup()
})

describe('submission result view', () => {
  it('explains an unknown outcome without HTTP jargon or a retry action', () => {
    renderResult(appWithActivity(), RESULT)

    expect(
      screen.getByRole('heading', { name: 'Outcome unknown' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/may have been accepted/i)).toBeInTheDocument()
    expect(screen.getByText(/Don.t retry this payment/i)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View activity' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Send another' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /retry|rebroadcast/i }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/HTTP\s*\d/)).not.toBeInTheDocument()
  })

  it('shows the persistence warning without claiming a retry', () => {
    renderResult(appWithActivity(), {
      ...RESULT,
      persistenceWarning:
        'The submission outcome could not be saved. Do not retry; check Activity after reload.',
    })

    expect(
      screen.getByText(/submission outcome could not be saved/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/HTTP\s*\d/)).not.toBeInTheDocument()
  })

  it('describes a submitted payment as pending, not confirmed', () => {
    renderResult(appWithActivity(), resultFor('submitted'))

    expect(
      screen.getByRole('heading', { name: 'Payment sent' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(
      screen.getByText(/Accepted by the wallet service, not confirmed yet/i),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View activity' }),
    ).toBeInTheDocument()
  })

  it('describes a rejected payment without encouraging a retry', () => {
    renderResult(appWithActivity(), resultFor('rejected'))

    expect(
      screen.getByRole('heading', { name: 'Payment not sent' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Nothing was accepted/i)).toBeInTheDocument()
    expect(screen.queryByText('Pending')).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Send another' }),
    ).toBeInTheDocument()
  })

  it('shows the persisted rejection reason after reload', () => {
    renderResult(appWithActivity(), {
      ...resultFor('rejected'),
      record: {
        ...RESULT.record,
        status: 'rejected',
        failureCode: 'conflict',
        failureMessage:
          'The node rejected this transaction because it conflicts with 77…',
      },
    })

    expect(screen.getByText(/conflicts with 77/i)).toBeInTheDocument()
    expect(screen.queryByText(/^The service rejected this payment/)).toBeNull()
  })

  it('renders orphaned as a reorg, not a rejection', () => {
    renderResult(appWithActivity(), {
      ...RESULT,
      outcome: 'submitted',
      record: { ...RESULT.record, status: 'orphaned' },
    })

    expect(
      screen.getByRole('heading', { name: 'Payment orphaned' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/not on the canonical chain/i)).toBeInTheDocument()
    expect(screen.queryByText(/Nothing was accepted/i)).toBeNull()
  })

  it('announces a confirmed payment', async () => {
    renderResult(appWithActivity(), {
      ...resultFor('submitted'),
      record: { ...RESULT.record, status: 'confirmed' },
    })

    expect(
      screen.getByRole('heading', { name: 'Payment confirmed' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Confirmed')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Payment confirmed.')
  })

  it('announces pending to confirmed when the activity record updates', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ ...RESULT.record, status: 'submitted' })
      .mockResolvedValueOnce({ ...RESULT.record, status: 'confirmed' })
    const base = makeAppContext()
    const services = base.app.services!
    const app: AppContextValue = {
      ...base.app,
      services: {
        ...services,
        repos: {
          ...services.repos,
          activity: { get } as unknown as typeof services.repos.activity,
        },
      },
    }

    const view = render(
      <AppContextHarness value={app}>
        <SubmissionResultView
          result={resultFor('submitted')}
          recipientLabel={null}
          onReset={vi.fn()}
        />
      </AppContextHarness>,
    )

    view.rerender(
      <AppContextHarness value={{ ...app, activityVersion: 1 }}>
        <SubmissionResultView
          result={resultFor('submitted')}
          recipientLabel={null}
          onReset={vi.fn()}
        />
      </AppContextHarness>,
    )

    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Payment confirmed' }),
      ).toBeInTheDocument(),
    )
    expect(screen.getByRole('status')).toHaveTextContent('Payment confirmed.')
  })
})
