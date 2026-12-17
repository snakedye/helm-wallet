import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { InlineNotice } from '../../src/app/ui'
import { AccountsView } from '../../src/features/accounts/AccountsView'
import { NodeSettings } from '../../src/features/settings/NodeSettings'
import { NodeView } from '../../src/features/settings/NodeView'
import { SettingsView } from '../../src/features/settings/SettingsView'
import { DeleteVaultDialog } from '../../src/features/vault/dialogs'
import { REVISED_PILOT_BINDING } from '../../src/lib/helm/schemas'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile } from '../../src/lib/helm/types'
import { makeAppContext } from '../app/appFixture'
import {
  appWithVault,
  makeVaultMock,
  renderWithApp,
} from '../vault/component-fixtures'

const ACCOUNT = {
  id: 'account-a',
  name: 'Primary',
  publicKeyHex: 'aa'.repeat(32),
  address: '11'.repeat(32),
  createdAt: '2026-01-01T00:00:00.000Z',
}
const SECRET = '33'.repeat(32)

const PILOT = { ...REVISED_PILOT_BINDING }
const DEDICATED: NodeProfile = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
  network: PILOT,
}
const UNBOUND: NodeProfile = {
  id: 'custom-1',
  name: 'Custom node',
  baseUrl: 'http://127.0.0.1:4444',
  networkLabel: 'local',
  dedicated: false,
}
const NODE_INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 12n,
  profile: 'helm-revised-pilot-v1',
  network_id: PILOT.networkId,
  genesis_hash: PILOT.genesisHash,
  initial_supply: 1_000_000n,
  cumulative_work: 123n,
  tip_solved_difficulty: 1,
  tip_announced_difficulty: 4,
  locked_supply: 0n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: ['peer-a'],
}

afterEach(() => {
  cleanup()
})

function renderAccounts(vault = makeVaultMock()) {
  const { app } = appWithVault(vault, {
    accounts: [ACCOUNT],
    selectedAccountId: ACCOUNT.id,
    selectedAccount: ACCOUNT,
  })
  renderWithApp(<AccountsView />, app)
  return { app, vault }
}

describe('accounts and settings accessibility', () => {
  it('keeps account selection and rename reachable without disclosure noise', () => {
    renderAccounts()

    expect(
      screen.getByRole('radio', { name: /Primary/ }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Account management for Primary' }),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it('returns focus to the account management trigger after closing the key dialog', async () => {
    const user = userEvent.setup()
    renderAccounts(
      makeVaultMock({ revealSecret: vi.fn(async () => SECRET) }),
    )

    const trigger = screen.getByRole('button', { name: 'Account management for Primary' })
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: 'Show private key' }))

    const dialog = screen.getByRole('dialog', { name: 'Show private key' })
    expect(within(dialog).getByLabelText('Vault password')).toHaveFocus()
    expect(screen.queryByTestId('revealed-secret')).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('returns focus to the management trigger when removal is cancelled', async () => {
    const user = userEvent.setup()
    renderAccounts()

    const trigger = screen.getByRole('button', { name: 'Account management for Primary' })
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: 'Remove account' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('keeps destructive dialog focus inside and away from the destructive action', async () => {
    const user = userEvent.setup()
    const { app } = makeAppContext()
    render(
      <AppContextHarness value={app}>
        <DeleteVaultDialog open onClose={vi.fn()} />
      </AppContextHarness>,
    )

    const password = screen.getByLabelText('Vault password')
    const destructive = screen.getByRole('button', { name: 'Delete vault' })
    expect(password).toHaveFocus()
    expect(destructive).not.toHaveFocus()
    expect(destructive).toBeDisabled()

    await user.tab()
    while (
      document.activeElement !== screen.getByRole('button', { name: 'Cancel' })
    ) {
      await user.tab()
    }
    await user.tab()
    expect(screen.getByRole('dialog')).toContainElement(
      document.activeElement as HTMLElement,
    )
  })

  it('uses a single live announcement pattern for notices', () => {
    render(
      <div>
        <InlineNotice tone="info">Informational copy.</InlineNotice>
        <InlineNotice tone="warning">Backup reminder copy.</InlineNotice>
        <InlineNotice tone="danger">An action failed.</InlineNotice>
      </div>,
    )

    expect(screen.queryAllByRole('status')).toHaveLength(0)
    expect(screen.getByRole('alert')).toHaveTextContent('An action failed.')
  })

  it('keeps settings to one polite live region', () => {
    const { app } = makeAppContext()
    const { container } = render(
      <AppContextHarness value={app}>
        <SettingsView />
      </AppContextHarness>,
    )
    expect(
      container.querySelectorAll('[aria-live="polite"], [role="status"]').length,
    ).toBeLessThanOrEqual(1)
  })

  it('moves focus into the network review and keeps explicit confirmation reachable', async () => {
    const user = userEvent.setup()
    const probeProfile = vi.fn(async () => ({
      baseUrl: 'http://127.0.0.1:5555',
      info: NODE_INFO,
      binding: PILOT,
    }))
    const saveProfile = vi.fn(async () => UNBOUND)
    const { app } = makeAppContext({
      profiles: [DEDICATED, UNBOUND],
      dedicatedProfile: DEDICATED,
      selectedProfileId: DEDICATED.id,
      selectedProfile: DEDICATED,
      probeProfile,
      saveProfile,
    })
    render(
      <AppContextHarness value={app}>
        <NodeSettings />
      </AppContextHarness>,
    )

    await user.click(screen.getByRole('button', { name: 'Add node profile' }))
    expect(screen.getByLabelText('Profile name')).toHaveFocus()
    await user.type(screen.getByLabelText('Profile name'), 'Reviewed node')
    await user.type(
      screen.getByLabelText('Node URL'),
      'http://127.0.0.1:5555',
    )
    await user.type(screen.getByLabelText('Network label'), 'local')
    await user.click(screen.getByRole('button', { name: 'Add profile' }))

    const review = await screen.findByRole('group', {
      name: 'Review network',
    })
    const heading = within(review).getByRole('heading', {
      name: 'Review network',
    })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(review).toHaveAttribute('aria-labelledby', heading.id)
    expect(
      screen.getByRole('button', { name: 'Confirm and save' }),
    ).toBeEnabled()
    expect(saveProfile).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Review network' }),
      ).not.toBeInTheDocument(),
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Add node profile' }),
      ).toHaveFocus(),
    )
  })

  it('keeps profile controls keyboard operable and wraps full network identifiers', async () => {
    const user = userEvent.setup()
    const probeProfile = vi.fn(async () => ({
      baseUrl: UNBOUND.baseUrl,
      info: NODE_INFO,
      binding: PILOT,
    }))
    const confirmProfileNetwork = vi.fn(async () => ({
      ...UNBOUND,
      network: PILOT,
    }))
    const { app } = makeAppContext({
      profiles: [DEDICATED, UNBOUND],
      dedicatedProfile: DEDICATED,
      selectedProfileId: DEDICATED.id,
      selectedProfile: DEDICATED,
      probeProfile,
      confirmProfileNetwork,
    })
    render(
      <AppContextHarness value={app}>
        <NodeView />
      </AppContextHarness>,
    )

    const dedicatedItem = screen
      .getByRole('radio', { name: /Dedicated Node/ })
      .closest('li')
    expect(dedicatedItem).not.toBeNull()
    expect(
      within(dedicatedItem!).getByText(PILOT.networkId),
    ).toHaveClass('break-all')
    expect(
      within(dedicatedItem!).getByText(PILOT.genesisHash),
    ).toHaveClass('break-all')

    const confirm = screen.getByRole('button', { name: 'Confirm network' })
    confirm.focus()
    expect(confirm).toHaveFocus()
    await user.keyboard('{Enter}')

    const review = await screen.findByRole('group', {
      name: 'Review network binding',
    })
    const heading = within(review).getByRole('heading', {
      name: 'Review network binding',
    })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(review).toHaveAttribute('aria-labelledby', heading.id)
    expect(within(review).getByText(NODE_INFO.profile)).toBeInTheDocument()
    expect(within(review).getByText(PILOT.networkId)).toHaveClass('break-all')
    expect(within(review).getByText(PILOT.genesisHash)).toHaveClass(
      'break-all',
    )
    expect(confirmProfileNetwork).not.toHaveBeenCalled()
    expect(probeProfile).toHaveBeenCalledWith({ baseUrl: UNBOUND.baseUrl })

    await user.click(screen.getByRole('button', { name: 'Confirm and bind' }))
    await waitFor(() =>
      expect(confirmProfileNetwork).toHaveBeenCalledWith('custom-1', PILOT),
    )
  })

  it('renders a probe failure warning inside a single polite status region on NodeView', async () => {
    const user = userEvent.setup()
    const { app } = makeAppContext({
      profiles: [DEDICATED, UNBOUND],
      dedicatedProfile: DEDICATED,
      selectedProfileId: DEDICATED.id,
      selectedProfile: DEDICATED,
      probeProfile: vi.fn(async () => {
        throw new Error('The Helm node could not be reached.')
      }),
    })
    const { container } = render(
      <AppContextHarness value={app}>
        <NodeView />
      </AppContextHarness>,
    )

    await user.click(screen.getByRole('button', { name: 'Add node profile' }))
    await user.type(screen.getByLabelText('Profile name'), 'Probe fail')
    await user.type(
      screen.getByLabelText('Node URL'),
      'http://127.0.0.1:5555',
    )
    await user.type(screen.getByLabelText('Network label'), 'local')
    await user.click(screen.getByRole('button', { name: 'Add profile' }))

    const warning = await screen.findByRole('group', {
      name: 'Network not confirmed',
    })
    await waitFor(() => expect(warning).toHaveFocus())
    expect(
      within(warning).getByText(/The Helm node could not be reached\./),
    ).toBeInTheDocument()
    expect(warning.firstElementChild).toHaveClass('text-warning')
    expect(warning.firstElementChild).toHaveClass('bg-warning-soft')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      container.querySelectorAll('[aria-live="polite"], [role="status"]').length,
    ).toBe(1)
    expect(screen.getAllByRole('status')).toHaveLength(1)
  })

  it('focuses the save error notice and restores focus when cancelling an edit', async () => {
    const user = userEvent.setup()
    const probeProfile = vi.fn(async () => ({
      baseUrl: 'http://127.0.0.1:5555',
      info: NODE_INFO,
      binding: PILOT,
    }))
    const saveProfile = vi.fn(async () => {
      throw new Error('The node profile could not be saved.')
    })
    const { app } = makeAppContext({
      profiles: [DEDICATED, UNBOUND],
      dedicatedProfile: DEDICATED,
      selectedProfileId: DEDICATED.id,
      selectedProfile: DEDICATED,
      probeProfile,
      saveProfile,
    })
    render(
      <AppContextHarness value={app}>
        <NodeSettings />
      </AppContextHarness>,
    )

    await user.click(screen.getByRole('button', { name: 'Add node profile' }))
    await user.type(screen.getByLabelText('Profile name'), 'Failing save')
    await user.type(
      screen.getByLabelText('Node URL'),
      'http://127.0.0.1:5555',
    )
    await user.type(screen.getByLabelText('Network label'), 'local')
    await user.click(screen.getByRole('button', { name: 'Add profile' }))
    await screen.findByRole('group', { name: 'Review network' })
    await user.click(screen.getByRole('button', { name: 'Confirm and save' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The node profile could not be saved.')
    await waitFor(() => expect(alert.parentElement).toHaveFocus())
    expect(
      screen.queryByRole('group', { name: 'Review network' }),
    ).not.toBeInTheDocument()
    expect(saveProfile).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Add node profile' }),
      ).toHaveFocus(),
    )

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Profile name')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus(),
    )
  })

  it('shows mismatch identities with semantic warning tokens and status announcements', () => {
    const { app } = makeAppContext({
      profiles: [DEDICATED],
      dedicatedProfile: DEDICATED,
      selectedProfileId: DEDICATED.id,
      selectedProfile: DEDICATED,
      nodeConnection: 'mismatch',
      nodeInfo: {
        ...NODE_INFO,
        network_id: 'cc'.repeat(32),
        genesis_hash: 'dd'.repeat(32),
      },
    })
    const { container } = render(
      <AppContextHarness value={app}>
        <NodeView />
      </AppContextHarness>,
    )

    expect(screen.getByRole('status')).toHaveTextContent('Network mismatch')
    const details = screen.getByRole('group', {
      name: 'Expected and reported network',
    })
    expect(details).toHaveClass('text-warning')
    expect(details).toHaveClass('bg-warning-soft')
    expect(within(details).getByText(PILOT.networkId)).toHaveClass('break-all')
    expect(within(details).getByText('cc'.repeat(32))).toHaveClass('break-all')
    expect(within(details).getByText(PILOT.genesisHash)).toHaveClass(
      'break-all',
    )
    expect(within(details).getByText('dd'.repeat(32))).toHaveClass(
      'break-all',
    )
    expect(container.querySelector('[style*="color"]')).toBeNull()
  })
})
