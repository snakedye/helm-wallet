import 'fake-indexeddb/auto'
import { StrictMode } from 'react'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '../../src/app/AppShell'
import { AppProviders } from '../../src/app/providers'
import { deleteWalletDatabase } from '../../src/lib/storage/db'
const DB_NAME = 'helm-vault-flow-test'
const PASSWORD = 'correct horse battery'
const user = userEvent.setup()
function stubDownloadCapture(blobs: Blob[]) {
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob)
    return 'blob:backup'
  })
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
    () => undefined,
  )
}
async function createWallet(setupTimeout?: number, createdTimeout?: number) {
  await screen.findByRole(
    'heading',
    { name: 'Set up Helm Wallet' },
    { timeout: setupTimeout },
  )
  await user.type(screen.getByLabelText('Vault password'), PASSWORD)
  await user.type(screen.getByLabelText('Confirm password'), PASSWORD)
  await user.click(screen.getByRole('button', { name: 'Create wallet' }))
  await screen.findByRole(
    'heading',
    { name: 'Wallet created' },
    { timeout: createdTimeout },
  )
}
async function unlock(nextHeading?: string, timeout?: number) {
  await screen.findByRole('heading', { name: 'Unlock your wallet' })
  await user.type(screen.getByLabelText('Vault password'), PASSWORD)
  await user.click(screen.getByRole('button', { name: 'Unlock' }))
  if (nextHeading)
    await screen.findByRole('heading', { name: nextHeading }, { timeout })
}
beforeEach(async () => {
  localStorage.clear()
  window.location.hash = '#/'
  await deleteWalletDatabase(DB_NAME)
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ dedicatedNode: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  )
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await deleteWalletDatabase(DB_NAME)
})
describe('vault lifecycle through the app', () => {
  it('creates, unlocks, backs up, deletes, restores, and unlocks again', async () => {
    const tree = (
      <AppProviders databaseName={DB_NAME}>
        <AppShell />
      </AppProviders>
    )
    render(<StrictMode>{tree}</StrictMode>)
    await createWallet(5_000, 10_000)
    const address = screen.getByText(/^[0-9a-f]{64}$/).textContent
    expect(address).toMatch(/^[0-9a-f]{64}$/)
    await unlock('Home', 10_000)
    const blobs: Blob[] = []
    stubDownloadCapture(blobs)
    await user.click(screen.getAllByRole('link', { name: 'Settings' })[0])
    await screen.findByRole('heading', { name: 'Encrypted backup' })
    await user.click(screen.getByRole('button', { name: 'Download backup' }))
    await screen.findByText(/backup download started/i)
    expect(blobs).toHaveLength(1)
    const serialized = await blobs[0]!.text()
    expect(serialized.length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Delete vault' }))
    const deleteDialog = await screen.findByRole('dialog', {
      name: 'Delete this vault',
    })
    await user.type(
      within(deleteDialog).getByLabelText('Vault password'),
      PASSWORD,
    )
    await user.type(
      within(deleteDialog).getByLabelText('Type DELETE to confirm'),
      'DELETE',
    )
    await user.click(
      within(deleteDialog).getByRole('button', { name: 'Delete vault' }),
    )
    await screen.findByRole(
      'heading',
      { name: 'Set up Helm Wallet' },
      { timeout: 10_000 },
    )
    await user.click(screen.getByRole('button', { name: 'Restore backup' }))
    await screen.findByRole('heading', { name: 'Restore an encrypted backup' })
    await user.upload(
      screen.getByLabelText('Backup file'),
      new File([serialized], 'backup.helm-wallet.json', {
        type: 'application/json',
      }),
    )
    await user.type(screen.getByLabelText('Backup password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Restore wallet' }))
    await screen.findByRole(
      'heading',
      { name: 'Wallet restored' },
      { timeout: 10_000 },
    )
    expect(screen.getByText(/1 account restored/i)).toBeInTheDocument()
    await unlock('Encrypted backup', 10_000)
    await user.click(screen.getAllByRole('link', { name: 'Receive' })[0]!)
    await screen.findByRole('heading', { name: 'Receive' })
    await waitFor(() =>
      expect(screen.getByTestId('receive-address')).toHaveTextContent(
        address as string,
      ),
    )
  }, 15_000)
  it('resets a locked vault without the password', async () => {
    render(
      <AppProviders databaseName={DB_NAME}>
        <AppShell />
      </AppProviders>,
    )
    await createWallet()
    await unlock('Home')
    await user.click(screen.getByRole('button', { name: /Lock/ }))
    await screen.findByRole('heading', { name: 'Unlock your wallet' })
    await user.click(screen.getByRole('button', { name: 'Reset local wallet' }))
    const resetDialog = await screen.findByRole('dialog', {
      name: 'Reset local wallet',
    })
    await user.type(
      within(resetDialog).getByLabelText('Type RESET to confirm'),
      'RESET',
    )
    await user.click(
      within(resetDialog).getByRole('button', { name: 'Reset local wallet' }),
    )
    await screen.findByRole(
      'heading',
      { name: 'Set up Helm Wallet' },
      { timeout: 10_000 },
    )
  })
})
