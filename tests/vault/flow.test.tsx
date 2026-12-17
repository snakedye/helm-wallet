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

function stubConfig(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ dedicatedNode: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  )
}

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

beforeEach(async () => {
  localStorage.clear()
  window.location.hash = '#/'
  await deleteWalletDatabase(DB_NAME)
  stubConfig()
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await deleteWalletDatabase(DB_NAME)
})

describe('vault lifecycle through the app', () => {
  it('creates, unlocks, backs up, deletes, restores, and unlocks again', async () => {
    const user = userEvent.setup()
    render(
      <StrictMode>
        <AppProviders databaseName={DB_NAME}>
          <AppShell />
        </AppProviders>
      </StrictMode>,
    )

    await screen.findByRole(
      'heading',
      { name: 'Set up Helm Wallet' },
      { timeout: 5_000 },
    )
    await user.type(screen.getByLabelText('Vault password'), PASSWORD)
    await user.type(screen.getByLabelText('Confirm password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Create wallet' }))

    await screen.findByRole(
      'heading',
      { name: 'Wallet created' },
      { timeout: 10_000 },
    )
    const address = screen.getByText(/^[0-9a-f]{64}$/).textContent
    expect(address).toMatch(/^[0-9a-f]{64}$/)

    await screen.findByRole('heading', { name: 'Unlock your wallet' })
    await user.type(screen.getByLabelText('Vault password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await screen.findByRole(
      'heading',
      { name: 'Home' },
      { timeout: 10_000 },
    )

    const blobs: Blob[] = []
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn((blob: Blob) => {
        blobs.push(blob)
        return 'blob:backup'
      }),
      configurable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      configurable: true,
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined,
    )

    await user.click(screen.getAllByRole('link', { name: 'Settings' })[0])
    await screen.findByRole('heading', { name: 'Encrypted backup' })
    await user.click(
      screen.getByRole('button', { name: 'Download backup' }),
    )
    await screen.findByText(/backup download started/i)
    expect(blobs).toHaveLength(1)
    const serialized = await blobText(blobs[0]!)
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
    await screen.findByRole('heading', {
      name: 'Restore an encrypted backup',
    })
    const file = new File([serialized], 'backup.helm-wallet.json', {
      type: 'application/json',
    })
    await user.upload(screen.getByLabelText('Backup file'), file)
    await user.type(screen.getByLabelText('Backup password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Restore wallet' }))

    await screen.findByRole(
      'heading',
      { name: 'Wallet restored' },
      { timeout: 10_000 },
    )
    expect(screen.getByText(/1 account restored/i)).toBeInTheDocument()

    await screen.findByRole('heading', { name: 'Unlock your wallet' })
    await user.type(screen.getByLabelText('Vault password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await screen.findByRole(
      'heading',
      { name: 'Encrypted backup' },
      { timeout: 10_000 },
    )

    await user.click(screen.getAllByRole('link', { name: 'Receive' })[0]!)
    await screen.findByRole('heading', { name: 'Receive' })
    await waitFor(() =>
      expect(screen.getByTestId('receive-address')).toHaveTextContent(
        address as string,
      ),
    )
  }, 15_000)

  it('resets a locked vault without the password', async () => {
    const user = userEvent.setup()
    render(
      <AppProviders databaseName={DB_NAME}>
        <AppShell />
      </AppProviders>,
    )

    await screen.findByRole('heading', { name: 'Set up Helm Wallet' })
    await user.type(screen.getByLabelText('Vault password'), PASSWORD)
    await user.type(screen.getByLabelText('Confirm password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Create wallet' }))
    await screen.findByRole('heading', { name: 'Wallet created' })
    await screen.findByRole('heading', { name: 'Unlock your wallet' })
    await user.type(screen.getByLabelText('Vault password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await screen.findByRole('heading', { name: 'Home' })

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
