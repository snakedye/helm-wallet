import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RestoreView } from '../../src/features/vault/RestoreView'
import { VaultServiceError } from '../../src/lib/vault/service'
import {
  appWithVault,
  makeVaultMock,
  renderWithApp,
} from './component-fixtures'
const PASSWORD = 'correct horse battery'
const ACCOUNT = {
  id: 'account-1',
  name: 'Restored',
  publicKeyHex: 'aa'.repeat(32),
  address: 'bb'.repeat(32),
  createdAt: '2026-01-01T00:00:00.000Z',
}
const user = userEvent.setup()
afterEach(cleanup)
function renderRestore(
  vault = makeVaultMock(),
  mode: 'backup' | 'secret' = 'backup',
  onRestored = vi.fn(),
) {
  const { app } = appWithVault(vault)
  renderWithApp(<RestoreView mode={mode} onRestored={onRestored} />, app)
  return { app, onRestored }
}
async function submitSecret(secret = '11'.repeat(32)) {
  await user.type(screen.getByLabelText('Raw secret key'), secret)
  await user.type(screen.getByLabelText('New vault password'), PASSWORD)
  await user.type(screen.getByLabelText('Confirm password'), PASSWORD)
  await user.click(screen.getByRole('button', { name: 'Restore raw secret' }))
}
describe('restore vault view', () => {
  it('restores an encrypted backup and reports the account count', async () => {
    const vault = makeVaultMock({ restoreBackup: vi.fn(async () => [ACCOUNT]) })
    const { app, onRestored } = renderRestore(vault)
    expect(
      screen.getByText(/requires both the file and its password/i),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/cannot be recovered from the backup alone/i),
    ).toBeInTheDocument()
    await user.upload(
      screen.getByLabelText('Backup file'),
      new File(['{"version":1}'], 'backup.helm-wallet.json', {
        type: 'application/json',
      }),
    )
    await user.type(screen.getByLabelText('Backup password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Restore wallet' }))
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1))
    expect(vault.restoreBackup).toHaveBeenCalledWith({
      serialized: '{"version":1}',
      password: PASSWORD,
    })
    expect(onRestored).toHaveBeenCalledWith('1 account restored.')
    expect(app.refreshVaultStatus).toHaveBeenCalled()
    expect(app.refreshAccounts).toHaveBeenCalled()
  })
  it('rejects restore into an existing vault with a clear message', async () => {
    const vault = makeVaultMock({
      restoreBackup: vi.fn(async () => {
        throw new VaultServiceError('exists', 'VAULT_EXISTS')
      }),
    })
    renderRestore(vault)
    await user.upload(
      screen.getByLabelText('Backup file'),
      new File(['{}'], 'backup.helm-wallet.json'),
    )
    await user.type(screen.getByLabelText('Backup password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Restore wallet' }))
    await waitFor(() =>
      expect(screen.getByText(/wallet already exists/i)).toBeInTheDocument(),
    )
  })
  it('restores a raw secret into a new encrypted vault', async () => {
    const vault = makeVaultMock()
    const { onRestored } = renderRestore(vault, 'secret')
    await user.clear(screen.getByLabelText('Account name'))
    await user.type(screen.getByLabelText('Account name'), 'Imported')
    await submitSecret()
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1))
    expect(vault.importRawSecret).toHaveBeenCalledWith({
      name: 'Imported',
      password: PASSWORD,
      secretKeyHex: '11'.repeat(32),
    })
    expect(onRestored).toHaveBeenCalledWith('Raw-secret account restored.')
    expect(screen.getByLabelText('Raw secret key')).toHaveValue('')
  })
  it('rejects malformed raw secret material before storage', async () => {
    const vault = makeVaultMock()
    renderRestore(vault, 'secret')
    await submitSecret('not-a-secret')
    expect(
      screen.getByText(/exactly 32 bytes of hexadecimal/i),
    ).toBeInTheDocument()
    expect(vault.importRawSecret).not.toHaveBeenCalled()
  })
})
