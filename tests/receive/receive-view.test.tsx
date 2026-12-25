import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ReceiveView } from '../../src/features/receive/ReceiveView'
import { makeAppContext } from '../app/appFixture'
import {
  appWithVault,
  makeVaultMock,
  renderWithApp,
} from '../vault/component-fixtures'

const ADDRESS = '12'.repeat(32)
const ACCOUNT = {
  id: 'account-1',
  name: 'Primary',
  publicKeyHex: '34'.repeat(32),
  address: ADDRESS,
  createdAt: '2026-01-01T00:00:00.000Z',
}
const PROFILE = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
}
const selectedApp = (account = ACCOUNT) =>
  makeAppContext({
    selectedAccountId: account.id,
    selectedAccount: account,
    selectedProfile: PROFILE,
    selectedProfileId: PROFILE.id,
    profiles: [PROFILE],
  })
const stubClipboard = (writeText: () => Promise<void>) =>
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('receive view', () => {
  it('renders the address text and a QR with the same payload', async () => {
    const user = userEvent.setup(),
      writeText = vi.fn(async () => undefined)
    stubClipboard(writeText)
    renderWithApp(<ReceiveView />, selectedApp().app)
    const address = screen.getByTestId('receive-address')
    expect(address).toHaveTextContent(ADDRESS)
    expect(address).toHaveClass('select-all')
    expect(
      screen.getByRole('img', { name: new RegExp(ADDRESS) }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Receive helm' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/helm-testnet/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy address' }))
    expect(writeText).toHaveBeenCalledWith(ADDRESS)
    expect(screen.getByText(/Address copied/)).toBeInTheDocument()
  })
  it('switches between derived addresses and shares the data-tagged payload', async () => {
    const user = userEvent.setup(),
      data = '01'.repeat(32),
      derived = '99'.repeat(32)
    const account = {
      ...ACCOUNT,
      additionalAddresses: [
        {
          id: 'address-2',
          data,
          address: derived,
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    }
    renderWithApp(<ReceiveView />, selectedApp(account).app)
    expect(screen.getByTestId('receive-address')).toHaveTextContent(ADDRESS)
    await user.click(
      screen.getByRole('button', { name: /Change receive address/ }),
    )
    await user.click(screen.getByRole('radio', { name: /Address 2/ }))
    expect(screen.getByTestId('receive-address')).toHaveTextContent(
      `${data}${derived}`,
    )
    expect(
      screen.getByRole('img', { name: new RegExp(`${data}${derived}`) }),
    ).toBeInTheDocument()
  })
  it('generates another address from the reload button', async () => {
    const user = userEvent.setup(),
      vault = makeVaultMock()
    const { app } = appWithVault(vault, {
      accounts: [ACCOUNT],
      selectedAccountId: ACCOUNT.id,
      selectedAccount: ACCOUNT,
    })
    renderWithApp(<ReceiveView />, app)
    await user.click(
      screen.getByRole('button', { name: 'Generate new address' }),
    )
    await waitFor(() =>
      expect(vault.addAccountAddress).toHaveBeenCalledWith(ACCOUNT.id),
    )
    expect(app.refreshAccounts).toHaveBeenCalled()
  })
  it('keeps QR, address, and copy together with the caution after the action', () => {
    renderWithApp(<ReceiveView />, selectedApp().app)
    expect(
      screen.getByRole('heading', { name: 'Receive helm' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: new RegExp(ADDRESS) }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('receive-address')).toHaveTextContent(ADDRESS)
    const copy = screen.getByRole('button', { name: 'Copy address' }),
      caution = screen.getByText(/Verify the address with the sender/)
    expect(
      copy.compareDocumentPosition(caution) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
  it('shows a copy error without hiding the address', async () => {
    const user = userEvent.setup()
    stubClipboard(
      vi.fn(async () => {
        throw new Error('Clipboard blocked')
      }),
    )
    renderWithApp(<ReceiveView />, selectedApp().app)
    await user.click(screen.getByRole('button', { name: 'Copy address' }))
    expect(screen.getByText('Clipboard blocked')).toBeInTheDocument()
    expect(screen.getByTestId('receive-address')).toHaveTextContent(ADDRESS)
  })
  it('prompts for account selection when none exists', () => {
    renderWithApp(<ReceiveView />, makeAppContext().app)
    expect(
      screen.getByRole('heading', { name: 'Add an account to receive helm' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Add an account' }),
    ).toHaveAttribute('href', '#/accounts')
  })
})
