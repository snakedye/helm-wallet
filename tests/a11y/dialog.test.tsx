import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { TransactionDetailDialog } from '../../src/features/activity/TransactionDetailDialog'
import type { WalletActivityItem } from '../../src/features/activity/useWalletActivity'
import { ResetDialog } from '../../src/features/vault/dialogs'
import { makeAppContext } from '../app/appFixture'
import { wireInfo } from '../fixtures/wallet'
import { NODE_PROFILE } from '../workflows/fixtures'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const renderDialog = (
  app: ReturnType<typeof makeAppContext>['app'],
  content: ReactNode,
) => render(<AppContextHarness value={app}>{content}</AppContextHarness>)
function FocusHarness({
  app,
}: {
  app: ReturnType<typeof makeAppContext>['app']
}) {
  const [open, setOpen] = useState(false)
  return (
    <AppContextHarness value={app}>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <ResetDialog open={open} onClose={() => setOpen(false)} />
    </AppContextHarness>
  )
}
function DetailHarness({ item }: { item: WalletActivityItem }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open details
      </button>
      <TransactionDetailDialog
        item={open ? item : null}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
const LEGACY_BASE = {
  planFingerprint: 'aa'.repeat(32),
  transactionHash: 'bb'.repeat(32),
  accountId: 'account-1',
  nodeProfileId: 'node-1',
  recipient: 'cc'.repeat(32),
  amount: '400',
  fee: '0',
  status: 'submitted',
  confirmations: '0',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
}
const activity = (
  id: string,
  record: Record<string, unknown>,
): WalletActivityItem => ({
  kind: 'sent',
  id: `sent|${id}`,
  at: '2026-12-01T10:00:00.000Z',
  record: { id, ...LEGACY_BASE, ...record } as Extract<
    WalletActivityItem,
    { kind: 'sent' }
  >['record'],
})
const legacyItem = (id: string) => activity(id, {})

describe('dialog keyboard behavior', () => {
  it('focuses the first control and traps Tab inside the dialog', async () => {
    const user = userEvent.setup(),
      { app } = makeAppContext()
    renderDialog(app, <ResetDialog open onClose={vi.fn()} />)
    const input = screen.getByLabelText('Type RESET to confirm')
    expect(input).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.tab()
    expect(input).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  })
  it('restores focus to the previously active element on close', async () => {
    const user = userEvent.setup(),
      { app } = makeAppContext()
    renderDialog(app, <FocusHarness app={app} />)
    const trigger = screen.getByRole('button', { name: 'Open dialog' })
    await user.click(trigger)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })
  it('focuses the close control, closes with Escape, and restores focus for transaction details', async () => {
    const user = userEvent.setup(),
      { app } = makeAppContext()
    renderDialog(app, <DetailHarness item={legacyItem('legacy')} />)
    const trigger = screen.getByRole('button', { name: 'Open details' })
    await user.click(trigger)
    const dialog = await screen.findByRole('dialog', {
      name: 'Transaction details',
    })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(
      within(dialog).getByRole('button', { name: 'Close transaction details' }),
    ).toHaveFocus()
    expect(within(dialog).getByText('Legacy network')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(
      screen.queryByRole('dialog', { name: 'Transaction details' }),
    ).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })
  it('moves focus into the first or last control when the panel itself is focused', async () => {
    const user = userEvent.setup(),
      { app } = makeAppContext()
    renderDialog(
      app,
      <TransactionDetailDialog
        item={legacyItem('legacy-panel-focus')}
        onClose={vi.fn()}
      />,
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Transaction details',
    })
    expect(dialog).toHaveAttribute('tabindex', '-1')
    dialog.focus()
    expect(dialog).toHaveFocus()
    await user.tab()
    expect(
      screen.getByRole('button', { name: 'Close transaction details' }),
    ).toHaveFocus()
    dialog.focus()
    expect(dialog).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'Copy hash' })).toHaveFocus()
  })
  it('wraps a long credited work value with break-all', async () => {
    const work = (1n << 300n).toString()
    expect(work.length).toBeGreaterThan(64)
    const txHash = 'bb'.repeat(32)
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === '/api/helm/info'
          ? json(wireInfo(12))
          : json({
              tx_hash: txHash,
              canonical: true,
              block_hash: 'dd'.repeat(32),
              confirmations: 4,
              credited_work: work,
              included_height: 12,
            }),
      ),
    )
    const { app } = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    })
    const item = activity('revised', {
      transactionHash: txHash,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      status: 'confirmed',
      confirmations: '4',
    })
    renderDialog(app, <TransactionDetailDialog onClose={vi.fn()} item={item} />)
    const dialog = await screen.findByRole('dialog', {
      name: 'Transaction details',
    })
    const creditedWork = await within(dialog).findByText(work)
    expect(creditedWork).toHaveClass('break-all')
    expect(creditedWork.tagName).toBe('SPAN')
  })
})
