import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DeleteVaultDialog,
  ResetDialog,
} from '../../src/features/vault/dialogs'
import { VaultError } from '../../src/lib/vault/crypto'
import {
  appWithVault,
  makeVaultMock,
  renderWithApp,
} from './component-fixtures'
const user = userEvent.setup()
afterEach(cleanup)
describe('delete and reset dialogs', () => {
  it.each([
    [
      'deletes only after the password and typed confirmation',
      'correct horse battery',
      false,
    ],
    ['keeps the vault when the password is wrong', 'wrong password', true],
  ])('%s', async (_, password, wrong) => {
    const vault = wrong
      ? makeVaultMock({
          deleteVault: vi.fn(async () => {
            throw new VaultError('internal detail', 'DECRYPT_FAILED')
          }),
        })
      : makeVaultMock()
    const onClose = vi.fn()
    const { app } = appWithVault(vault)
    renderWithApp(<DeleteVaultDialog open onClose={onClose} />, app)
    const deleteButton = screen.getByRole('button', { name: 'Delete vault' })
    if (!wrong) expect(deleteButton).toBeDisabled()
    await user.type(screen.getByLabelText('Vault password'), password)
    await user.type(screen.getByLabelText('Type DELETE to confirm'), 'DELETE')
    await user.click(deleteButton)
    if (wrong) {
      await waitFor(() =>
        expect(screen.getByText(/password is incorrect/i)).toBeInTheDocument(),
      )
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.queryByText(/internal detail/)).not.toBeInTheDocument()
    } else {
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      expect(vault.deleteVault).toHaveBeenCalledWith({
        password,
        confirmation: 'DELETE',
      })
      expect(app.refreshVaultStatus).toHaveBeenCalled()
    }
  })
  it('resets with a typed RESET and no password', async () => {
    const vault = makeVaultMock()
    const onClose = vi.fn()
    const { app } = appWithVault(vault)
    renderWithApp(<ResetDialog open onClose={onClose} />, app)
    await user.type(screen.getByLabelText('Type RESET to confirm'), 'RESET')
    await user.click(screen.getByRole('button', { name: 'Reset local wallet' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(vault.resetVault).toHaveBeenCalledWith({ confirmation: 'RESET' })
    expect(app.refreshVaultStatus).toHaveBeenCalled()
  })
  it('closes on Escape', async () => {
    const onClose = vi.fn()
    renderWithApp(
      <ResetDialog open onClose={onClose} />,
      appWithVault(makeVaultMock()).app,
    )
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
