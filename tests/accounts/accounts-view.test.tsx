import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'

import * as scenario from '../fixtures/accountsScenario'

afterEach(cleanup)

describe('accounts view', () => {
  it('creates an account, stores only encrypted material, and selects it', async () => {
    const user = userEvent.setup()
    const seen: Array<Record<string, unknown>> = []
    const vault = scenario.capturingVault(seen)
    const { app } = scenario.renderEmptyAccounts(vault)
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    await user.type(screen.getByLabelText('Account name'), 'New account')
    await user.click(screen.getByRole('button', { name: 'Create new account' }))
    await waitFor(() => expect(vault.addAccount).toHaveBeenCalledTimes(1))
    expect(seen[0]?.secretKeyHex).toMatch(/^[0-9a-f]{64}$/)
    expect(seen[0]?.address).toMatch(/^[0-9a-f]{64}$/)
    expect(app.refreshAccounts).toHaveBeenCalled()
    expect(app.selectAccount).toHaveBeenCalledWith(seen[0]?.id)
  })

  it('associates create errors and focuses the invalid name field', async () => {
    const user = userEvent.setup()
    const vault = scenario.capturingVault([])
    scenario.renderEmptyAccounts(vault)
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    await user.click(screen.getByRole('button', { name: 'Create new account' }))
    const name = screen.getByLabelText('Account name')
    scenario.expectFocusedValidationError(name, 'name-error')
    expect(screen.getByText('Enter an account name.')).toBeInTheDocument()
    expect(vault.addAccount).not.toHaveBeenCalled()
  })

  it('imports a raw secret only after validation', async () => {
    const user = userEvent.setup()
    const seen: Array<Record<string, unknown>> = []
    const vault = scenario.capturingVault(seen)
    scenario.renderEmptyAccounts(vault)
    await user.click(screen.getByRole('button', { name: 'Import secret' }))
    await user.type(screen.getByLabelText('Account name'), 'Imported')
    await user.type(screen.getByLabelText('Raw secret key'), 'not-a-secret')
    await user.click(screen.getByRole('button', { name: 'Import account' }))
    expect(
      screen.getByText(/exactly 32 bytes of hexadecimal/i),
    ).toBeInTheDocument()
    expect(vault.addAccount).not.toHaveBeenCalled()
    await user.clear(screen.getByLabelText('Raw secret key'))
    await user.type(
      screen.getByLabelText('Raw secret key'),
      `0x${scenario.SECRET.toUpperCase()}`,
    )
    await user.click(screen.getByRole('button', { name: 'Import account' }))
    await waitFor(() => expect(vault.addAccount).toHaveBeenCalledTimes(1))
    expect(seen[0]?.secretKeyHex).toBe(scenario.SECRET)
  })

  it('selects an account and renames it', async () => {
    const user = userEvent.setup()
    const { app, vault } = scenario.renderAccounts()
    await user.click(screen.getByRole('radio', { name: /Savings/ }))
    expect(app.selectAccount).toHaveBeenCalledWith(scenario.ACCOUNT_B.id)
    await user.click(screen.getAllByRole('button', { name: 'Rename' })[0]!)
    const input = screen.getByLabelText('New account name')
    await user.clear(input)
    await user.type(input, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() =>
      expect(vault.renameAccount).toHaveBeenCalledWith(
        scenario.ACCOUNT_A.id,
        'Renamed',
      ),
    )
    expect(app.refreshAccounts).toHaveBeenCalled()
  })

  it('associates rename errors and focuses the invalid name field', async () => {
    const user = userEvent.setup()
    scenario.renderAccounts()
    await user.click(screen.getAllByRole('button', { name: 'Rename' })[0]!)
    const input = screen.getByLabelText('New account name')
    await user.clear(input)
    await user.click(screen.getByRole('button', { name: 'Save name' }))
    scenario.expectFocusedValidationError(input, 'rename-error')
    expect(screen.getByText('Enter an account name.')).toBeInTheDocument()
  })

  it('opens a keyboard-accessible account management disclosure', async () => {
    const user = userEvent.setup()
    scenario.renderAccounts()
    const trigger = screen.getByRole('button', {
      name: 'Manage account Primary',
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveAttribute('aria-controls')
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger).toHaveFocus()
    expect(
      screen.getByRole('button', { name: 'Show private key' }),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Remove account' })).toBeVisible()
    await user.keyboard(' ')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
    expect(
      screen.queryByRole('button', { name: 'Show private key' }),
    ).not.toBeInTheDocument()
  })

  it('does not expose an ambiguous Reveal control', () => {
    scenario.renderAccounts()
    expect(
      screen.queryByRole('button', { name: 'Reveal' }),
    ).not.toBeInTheDocument()
  })

  it('removes an account only after a named, backup-aware confirmation', async () => {
    const user = userEvent.setup()
    const { app, vault } = scenario.renderAccounts()
    const trigger = screen.getByRole('button', {
      name: 'Manage account Primary',
    })
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: 'Remove account' }))
    expect(screen.getByText(/Remove “Primary”/)).toBeInTheDocument()
    expect(
      screen.getByText(/backup file and its password/i),
    ).toBeInTheDocument()
    expect(screen.getByText(/unrecoverable/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(trigger).toHaveFocus())
    await user.click(screen.getByRole('button', { name: 'Remove account' }))
    await user.click(
      screen.getByRole('button', { name: 'Remove account permanently' }),
    )
    await waitFor(() =>
      expect(vault.deleteAccount).toHaveBeenCalledWith(scenario.ACCOUNT_A.id),
    )
    expect(app.refreshAccounts).toHaveBeenCalled()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Manage account Savings' }),
      ).toHaveFocus(),
    )
  })

  it('adds another derived address to an account', async () => {
    const user = userEvent.setup()
    const vault = scenario.vaultAddingAddress()
    const { app } = scenario.renderAccounts({}, vault)
    await user.click(
      screen.getByRole('button', { name: 'Manage account Primary' }),
    )
    await user.click(screen.getByRole('button', { name: 'New address' }))
    await waitFor(() =>
      expect(vault.addAccountAddress).toHaveBeenCalledWith(
        scenario.ACCOUNT_A.id,
      ),
    )
    expect(app.refreshAccounts).toHaveBeenCalled()
  })

  it('reveals the public key from the management panel', async () => {
    const user = userEvent.setup()
    scenario.renderAccounts()
    await user.click(
      screen.getByRole('button', { name: 'Manage account Primary' }),
    )
    expect(
      screen.queryByText(scenario.ACCOUNT_A.publicKeyHex),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show public key' }))
    expect(screen.getByText(scenario.ACCOUNT_A.publicKeyHex)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hide public key' }))
    expect(
      screen.queryByText(scenario.ACCOUNT_A.publicKeyHex),
    ).not.toBeInTheDocument()
  })

  it('shows only the account name, not keys or derived addresses', () => {
    scenario.renderAccounts({
      accounts: [scenario.ACCOUNT_A_WITH_ADDRESS],
      selectedAccount: scenario.ACCOUNT_A_WITH_ADDRESS,
    })
    expect(screen.getByText(scenario.ACCOUNT_A.name)).toBeInTheDocument()
    expect(
      screen.queryByText(new RegExp(scenario.ACCOUNT_A.publicKeyHex)),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(new RegExp(scenario.ACCOUNT_A.publicKeyHex.slice(0, 8))),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(new RegExp(`${'01'.repeat(32)}${'33'.repeat(32)}`)),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(new RegExp(scenario.ACCOUNT_A.address)),
    ).not.toBeInTheDocument()
  })

  it('shows a private key only after the vault password and clears it on close', async () => {
    const user = userEvent.setup()
    const vault = scenario.vaultWithReveal()
    scenario.renderAccounts({}, vault)
    const trigger = screen.getByRole('button', {
      name: 'Manage account Primary',
    })
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: 'Show private key' }))
    const dialog = screen.getByRole('dialog', { name: 'Show private key' })
    expect(screen.queryByTestId('revealed-secret')).not.toBeInTheDocument()
    await user.type(
      within(dialog).getByLabelText('Vault password'),
      'wrong password',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Show private key' }),
    )
    await waitFor(() =>
      expect(
        within(dialog).getByText(/password is incorrect/i),
      ).toBeInTheDocument(),
    )
    expect(screen.queryByTestId('revealed-secret')).not.toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText('Vault password'))
    await user.type(
      within(dialog).getByLabelText('Vault password'),
      'correct horse battery',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Show private key' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('revealed-secret')).toHaveTextContent(
        scenario.SECRET,
      ),
    )
    expect(vault.revealSecret).toHaveBeenCalledWith(
      scenario.ACCOUNT_A.id,
      'correct horse battery',
    )
    await user.click(screen.getByRole('button', { name: 'Hide private key' }))
    expect(screen.queryByTestId('revealed-secret')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })
})
