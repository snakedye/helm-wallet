import { useState } from 'react'

import { useApp } from '../../app/appContext'
import { AddressMark } from '../../app/AddressMark'
import { Icon } from '../../app/icons'
import { Button, ButtonLink, InlineNotice } from '../../app/ui'
import { formatPaymentAddress } from '../../lib/helm/address'
import { accountAddresses } from '../../lib/storage/db'
import { DialogShell } from '../vault/dialogs'
import { QrCode } from './QrCode'
import { copyAddress } from './copyAddress'

export function ReceiveView() {
  const { selectedAccount, services, refreshAccounts } = useApp()
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [addressDialogOpen, setAddressDialogOpen] = useState(false)
  const [addingAddress, setAddingAddress] = useState(false)
  const [selection, setSelection] = useState<{
    accountId: string
    addressId: string
  } | null>(null)

  if (selectedAccount === null) {
    return (
      <div className="py-6">
        <h2 className="text-[24px] font-semibold tracking-[-0.02em]">
          Add an account to receive ɛ
        </h2>
        <p className="mt-2 text-[14px] leading-6 text-muted">
          Accounts are free and stay in this browser.
        </p>
        <ButtonLink href="#/accounts" className="mt-5">
          Add an account
        </ButtonLink>
      </div>
    )
  }

  const addresses = accountAddresses(selectedAccount)
  const selectedAddress =
    addresses.find(
      (address) =>
        selection?.accountId === selectedAccount.id &&
        address.id === selection.addressId,
    ) ?? addresses[0]!
  const paymentAddress = formatPaymentAddress(selectedAddress)

  async function handleNewAddress() {
    if (services === null || selectedAccount === null) {
      setError('The encrypted wallet storage is not ready yet.')
      return
    }
    setAddingAddress(true)
    setError(null)
    try {
      const updated = await services.vault.addAccountAddress(selectedAccount.id)
      const latest = updated.additionalAddresses?.at(-1)
      await refreshAccounts()
      if (latest !== undefined) {
        setSelection({
          accountId: selectedAccount.id,
          addressId: latest.id,
        })
      }
      setMessage(null)
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'A new address could not be created.',
      )
    } finally {
      setAddingAddress(false)
    }
  }

  async function handleCopy(address: string) {
    setMessage(null)
    setError(null)
    try {
      await copyAddress(address)
      setMessage('Address copied.')
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'The address could not be copied.',
      )
    }
  }

  return (
    <div className="mx-auto w-full max-w-[480px]">
      <div className="flex flex-col items-center text-center">
        <AddressMark address={selectedAddress.address} size={56} tone="ink" />
        <h2 className="mt-3 text-[22px] font-semibold tracking-[-0.02em]">
          Receive ɛ
        </h2>
        <p className="mt-1 max-w-sm text-[13px] leading-5 text-muted">
          Share this address to receive ɛ.
        </p>
      </div>

      <div className="mt-6 grid place-items-center rounded-[14px] border border-line bg-white p-3">
        <QrCode
          value={paymentAddress}
          label={`QR code for account address ${paymentAddress}`}
        />
      </div>

      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={addressDialogOpen}
        onClick={() => setAddressDialogOpen(true)}
        className="mt-4 w-full rounded-[12px] border border-line bg-surface-muted/50 p-3.5 text-left transition-colors hover:border-control-line/70 hover:bg-surface-muted/70"
      >
        <span className="sr-only">Change receive address. </span>
        <span className="flex items-center justify-between gap-3">
          <span className="text-[12px] font-medium text-muted">Address</span>
          <span className="text-[12px] text-muted">
            {paymentAddress.length === 64 ? '64 characters' : '128 characters'}
          </span>
        </span>
        <span
          data-testid="receive-address"
          className="mt-1.5 block select-all font-mono text-[13px] leading-6 break-all text-ink"
        >
          {paymentAddress}
        </span>
      </button>

      <div className="mt-3 flex gap-2">
        <Button
          type="button"
          className="min-h-11 flex-1"
          onClick={() => {
            void handleCopy(paymentAddress)
          }}
        >
          <Icon name="copy" size={16} />
          Copy address
        </Button>
        <button
          type="button"
          aria-label="Generate new address"
          title="Generate new address"
          aria-busy={addingAddress}
          disabled={addingAddress}
          onClick={() => {
            void handleNewAddress()
          }}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-[10px] border border-control-line bg-surface text-ink transition-colors hover:border-ink/55 hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Icon name="refresh" size={18} />
        </button>
      </div>

      <DialogShell
        open={addressDialogOpen}
        title="Change address"
        description="Choose the address to receive ɛ. Every address shares the same balance."
        onClose={() => setAddressDialogOpen(false)}
      >
        <div
          role="radiogroup"
          aria-label="Receive addresses"
          className="grid gap-1.5"
        >
          {addresses.map((address, index) => (
            <label
              key={address.id}
              className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[8px] px-1 py-1.5 hover:bg-surface-muted"
            >
              <input
                type="radio"
                name="receive-address"
                className="mt-1 size-5 accent-[var(--accent)]"
                checked={address.id === selectedAddress.id}
                onChange={() => {
                  setSelection({
                    accountId: selectedAccount.id,
                    addressId: address.id,
                  })
                  setMessage(null)
                  setError(null)
                  setAddressDialogOpen(false)
                }}
              />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-ink">
                  {index === 0 ? 'Primary' : `Address ${index + 1}`}
                </span>
                <span className="mt-0.5 block font-mono text-[12px] leading-4 break-all text-muted">
                  {formatPaymentAddress(address)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </DialogShell>

      {message === null ? null : (
        <InlineNotice tone="success" className="mt-3" live>
          {message}
        </InlineNotice>
      )}
      {error === null ? null : (
        <InlineNotice tone="danger" className="mt-3">
          {error}
        </InlineNotice>
      )}

      <p className="mt-5 flex gap-2 px-1 text-[12px] leading-5 text-muted">
        <Icon name="shield" size={14} className="mt-0.5" />
        <span>
          Verify the address with the sender before they pay.
        </span>
      </p>
    </div>
  )
}
