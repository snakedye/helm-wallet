import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useApp } from '../../app/appContext'
import { AddressMark } from '../../app/AddressMark'
import { Icon } from '../../app/icons'
import { Button, Card, INPUT_CLASS, InlineNotice } from '../../app/ui'
import {
  clearAccountSecret,
  importAccountRecord,
  newAccountRecord,
} from '../../lib/vault/accounts'
import type { VaultService } from '../../lib/vault/service'
import { vaultErrorMessage } from '../vault/vaultErrorMessage'
import { AccountForm } from './AccountForm'
import type { AccountFormInput } from './AccountForm'
import { RevealSecretDialog } from './RevealSecretDialog'
const STORAGE_NOT_READY = 'The encrypted wallet storage is not ready yet.'
const PANEL_CLASS = 'rounded-[12px] border border-line bg-surface-muted/40 p-4'
export function AccountsView() {
  const {
    accounts,
    selectedAccountId,
    selectAccount,
    refreshAccounts,
    services,
  } = useApp()
  const [mode, setMode] = useState<'create' | 'import' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [renameId, setRenameId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [managementId, setManagementId] = useState<string | null>(null)
  const [publicKeyId, setPublicKeyId] = useState<string | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [revealId, setRevealId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const managementRefs = useRef(new Map<string, HTMLButtonElement>())
  const renameInputRef = useRef<HTMLInputElement>(null)
  const sectionHeadingRef = useRef<HTMLHeadingElement>(null)
  const focusTimerRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (focusTimerRef.current !== null)
        window.clearTimeout(focusTimerRef.current)
    },
    [],
  )
  useEffect(() => {
    if (renameId !== null) renameInputRef.current?.focus()
  }, [renameId])
  /**
   * Dialog and confirmation cleanup runs during the same commit that removes
   * them. Deferring one tick lets focus land on the disclosure trigger rather
   * than the inert element that opened the dialog.
   */
  function focusLater(target: () => HTMLElement | null | undefined) {
    if (focusTimerRef.current !== null)
      window.clearTimeout(focusTimerRef.current)
    focusTimerRef.current = window.setTimeout(() => {
      focusTimerRef.current = null
      target()?.focus()
    }, 0)
  }
  function focusManagement(id: string) {
    focusLater(() => managementRefs.current.get(id))
  }
  async function run(
    id: string,
    action: (vault: VaultService) => Promise<unknown>,
    onSuccess?: () => void,
  ): Promise<void> {
    if (services === null) {
      setActionError(STORAGE_NOT_READY)
      return
    }
    setBusyId(id)
    setActionError(null)
    try {
      await action(services.vault)
      await refreshAccounts()
      onSuccess?.()
    } catch (caught) {
      setActionError(vaultErrorMessage(caught))
    } finally {
      setBusyId(null)
    }
  }
  async function handleAdd(input: AccountFormInput): Promise<void> {
    if (services === null || mode === null) throw new Error(STORAGE_NOT_READY)
    const record =
      mode === 'create'
        ? await newAccountRecord(input.name)
        : await importAccountRecord(input.name, input.secretKeyHex ?? '')
    try {
      await services.vault.addAccount(record)
      await refreshAccounts()
      selectAccount(record.id)
      setMode(null)
      setActionError(null)
    } finally {
      clearAccountSecret(record)
    }
  }
  function handleRename(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault()
    if (services === null) {
      setActionError(STORAGE_NOT_READY)
      return
    }
    const name = renameValue.trim()
    if (name.length === 0) {
      setRenameError('Enter an account name.')
      renameInputRef.current?.focus()
      return
    }
    setRenameError(null)
    void run(
      id,
      (vault) => vault.renameAccount(id, name),
      () => {
        setRenameId(null)
        focusManagement(id)
      },
    )
  }
  function handleDelete(id: string) {
    const nextAccount = accounts.find((account) => account.id !== id)
    void run(
      id,
      (vault) => vault.deleteAccount(id),
      () => {
        setDeleteId(null)
        if (nextAccount === undefined)
          focusLater(() => sectionHeadingRef.current)
        else focusManagement(nextAccount.id)
      },
    )
  }
  function toggleMode(next: 'create' | 'import') {
    setMode(mode === next ? null : next)
    setActionError(null)
  }
  const revealAccount =
    accounts.find((account) => account.id === revealId) ?? null
  return (
    <div className="grid gap-4">
      <div>
        <h2
          ref={sectionHeadingRef}
          tabIndex={-1}
          className="page-title outline-none"
        >
          Independent accounts
        </h2>
        <p className="mt-1 text-sm text-muted">
          Choose the account for payments and deposits.
        </p>
      </div>
      <Card padding="none">
        <div className="p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-2 sm:max-w-sm">
            {(
              [
                ['create', 'plus', 'Create account'],
                ['import', 'download', 'Import secret'],
              ] as const
            ).map(([value, icon, label]) => (
              <Button
                key={value}
                type="button"
                size="compact"
                variant={mode === value ? 'primary' : 'secondary'}
                aria-pressed={mode === value}
                onClick={() => toggleMode(value)}
              >
                <Icon name={icon} size={15} />
                {label}
              </Button>
            ))}
          </div>
        </div>
        {actionError === null ? null : (
          <div className="px-5 pb-5">
            <InlineNotice tone="danger">{actionError}</InlineNotice>
          </div>
        )}
        {mode === null ? null : (
          <div className="px-5 pb-5">
            <div className={PANEL_CLASS}>
              <h3 className="text-sm font-semibold">
                {mode === 'create'
                  ? 'Create a new account'
                  : 'Import an account'}
              </h3>
              <div className="mt-3">
                <AccountForm
                  key={mode}
                  mode={mode}
                  submitLabel={
                    mode === 'create' ? 'Create new account' : 'Import account'
                  }
                  onSubmit={handleAdd}
                  onCancel={() => setMode(null)}
                />
              </div>
            </div>
          </div>
        )}
        {accounts.length === 0 ? (
          <div className="border-t border-line p-5">
            <InlineNotice tone="info">
              No accounts exist yet. Create one or restore a raw secret.
            </InlineNotice>
          </div>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {accounts.map((account) => {
              const selected = account.id === selectedAccountId
              const managementOpen = managementId === account.id
              const busy = busyId === account.id
              const managementPanelId = `account-management-${account.id}`
              const renameErrorId = `rename-error-${account.id}`
              return (
                <li key={account.id} className="p-4 sm:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start">
                    <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3">
                      <input
                        type="radio"
                        name="selected-account"
                        className="size-5 accent-[var(--accent)]"
                        checked={selected}
                        onChange={() => selectAccount(account.id)}
                      />
                      <AddressMark address={account.address} size={40} />
                      <span className="min-w-0">
                        <span className="block break-all font-medium">
                          {account.name}
                        </span>
                      </span>
                    </label>
                    <div className="grid grid-cols-2 gap-2 sm:ml-auto sm:flex sm:justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setRenameId(account.id)
                          setRenameValue(account.name)
                          setRenameError(null)
                          setActionError(null)
                        }}
                      >
                        <Icon name="pencil" size={14} />
                        Rename
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        ref={(node) => {
                          if (node === null)
                            managementRefs.current.delete(account.id)
                          else managementRefs.current.set(account.id, node)
                        }}
                        aria-expanded={managementOpen}
                        aria-controls={managementPanelId}
                        aria-label={`Manage account ${account.name}`}
                        onClick={() => {
                          setManagementId(managementOpen ? null : account.id)
                          setPublicKeyId(null)
                          setDeleteId(null)
                          setActionError(null)
                        }}
                      >
                        <Icon name="settings" size={14} />
                        Manage
                      </Button>
                    </div>
                  </div>
                  <div
                    id={managementPanelId}
                    hidden={!managementOpen}
                    className={`mt-4 ${PANEL_CLASS}`}
                  >
                    <p className="text-sm text-muted">
                      Manage the private key, derived addresses, and removal for
                      “{account.name}”. Every address shares the same key and
                      balance. These actions are separate from everyday
                      selection and renaming.
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:flex-nowrap sm:gap-1.5 sm:overflow-x-auto sm:pb-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="sm:shrink-0 sm:whitespace-nowrap"
                        disabled={busy}
                        onClick={() => {
                          void run(
                            account.id,
                            (vault) => vault.addAccountAddress(account.id),
                            () => focusManagement(account.id),
                          )
                        }}
                      >
                        <Icon name="plus" size={14} />
                        {busy ? 'Adding…' : 'New address'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="sm:shrink-0 sm:whitespace-nowrap"
                        aria-expanded={publicKeyId === account.id}
                        aria-controls={`account-public-key-${account.id}`}
                        onClick={() =>
                          setPublicKeyId((current) =>
                            current === account.id ? null : account.id,
                          )
                        }
                      >
                        <Icon name="key" size={14} />
                        {publicKeyId === account.id
                          ? 'Hide public key'
                          : 'Show public key'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="sm:shrink-0 sm:whitespace-nowrap"
                        onClick={() => {
                          setRevealId(account.id)
                          setActionError(null)
                        }}
                      >
                        <Icon name="eye" size={14} />
                        Show private key
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        className="sm:shrink-0 sm:whitespace-nowrap"
                        onClick={() => {
                          setDeleteId(account.id)
                          setActionError(null)
                        }}
                      >
                        <Icon name="trash" size={14} />
                        Remove account
                      </Button>
                    </div>
                    {publicKeyId === account.id ? (
                      <div
                        id={`account-public-key-${account.id}`}
                        className="mt-3 rounded-[10px] border border-line bg-surface p-3"
                      >
                        <p className="text-xs font-medium text-muted">
                          Public key
                        </p>
                        <p className="mt-1 font-mono text-xs break-all text-ink">
                          {account.publicKeyHex}
                        </p>
                      </div>
                    ) : null}
                    {deleteId === account.id ? (
                      <InlineNotice tone="warning" className="mt-3" live>
                        <p>
                          Remove “{account.name}”? Without a backup file and its
                          password, this account&apos;s key is unrecoverable.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="danger"
                            disabled={busy}
                            onClick={() => handleDelete(account.id)}
                          >
                            {busy ? 'Removing…' : 'Remove account permanently'}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => {
                              setDeleteId(null)
                              focusManagement(account.id)
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </InlineNotice>
                    ) : null}
                  </div>
                  {renameId === account.id ? (
                    <form
                      onSubmit={(event) => handleRename(event, account.id)}
                      className="mt-4 flex flex-wrap items-end gap-2 border-t border-line pt-4"
                    >
                      <div className="min-w-0 flex-1">
                        <label
                          htmlFor={`rename-${account.id}`}
                          className="text-sm font-medium"
                        >
                          New account name
                        </label>
                        <input
                          id={`rename-${account.id}`}
                          ref={renameInputRef}
                          value={renameValue}
                          onChange={(event) => {
                            setRenameValue(event.target.value)
                            setRenameError(null)
                          }}
                          className={INPUT_CLASS}
                          autoComplete="off"
                          aria-invalid={renameError !== null}
                          aria-describedby={
                            renameError === null ? undefined : renameErrorId
                          }
                        />
                        {renameError === null ? null : (
                          <p
                            id={renameErrorId}
                            className="mt-1 text-sm text-danger"
                          >
                            {renameError}
                          </p>
                        )}
                      </div>
                      <Button type="submit" size="sm" disabled={busy}>
                        {busy ? 'Saving…' : 'Save name'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setRenameId(null)
                          setRenameError(null)
                          focusManagement(account.id)
                        }}
                      >
                        Cancel
                      </Button>
                    </form>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </Card>
      <RevealSecretDialog
        account={revealAccount}
        open={revealId !== null}
        onClose={() => {
          if (revealId !== null) {
            setRevealId(null)
            focusManagement(revealId)
          }
        }}
      />
    </div>
  )
}
