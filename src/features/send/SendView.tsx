import { useCallback, useEffect, useRef, useState } from 'react'

import { useApp } from '../../app/appContext'
import { Amount } from '../../app/Amount'
import { Icon } from '../../app/icons'
import { RelativeTime } from '../../app/RelativeTime'
import { useViewRefresh } from '../../app/refresh'
import { InlineNotice } from '../../app/ui'
import {
  amountUnitSymbol,
  formatAmount,
  formatAmountInput,
} from '../../lib/helm/units'
import {
  ZERO_ADDRESS_DATA,
  formatPaymentAddress,
} from '../../lib/helm/address'
import { PaymentReview } from './PaymentReview'
import { RecipientManagerDialog } from './RecipientManagerDialog'
import { ScanAddressDialog } from './ScanAddressDialog'
import { SubmissionResultView } from './SubmissionResultView'
import { usePaymentSubmission } from './usePaymentSubmission'
import { useSendDraft } from './useSendDraft'
import { useRecentRecipients, useRecipients } from './useRecipients'

const FIELD_CLASS =
  'min-h-12 w-full rounded-[10px] border border-control-line bg-surface px-3 text-[16px] text-ink placeholder:text-muted/60 transition-[border-color,box-shadow] duration-150 hover:border-ink/50 focus:border-focus sm:text-[15px]'

const ACTION_CLASS =
  'inline-flex min-h-11 items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface-muted hover:text-ink'

function FieldError({
  id,
  children,
}: {
  id: string
  children: string
}) {
  return (
    <p
      id={id}
      role="alert"
      className="error-in flex items-start gap-1.5 pt-1.5 text-[13px] leading-[18px] font-medium text-danger"
    >
      <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  )
}

function BlockedNotice({
  message,
  showSettings,
  className,
}: {
  message: string
  showSettings: boolean
  className?: string
}) {
  return (
    <InlineNotice tone="warning" className={className}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span>{message}</span>
        {showSettings ? (
          <a
            href="#/settings"
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-[8px] px-1 text-[13px] font-semibold text-warning underline underline-offset-2 hover:text-ink"
          >
            Settings
          </a>
        ) : null}
      </div>
    </InlineNotice>
  )
}

export function SendView() {
  const app = useApp()
  const recipients = useRecipients(app)
  const recent = useRecentRecipients(app, recipients.items)
  const draft = useSendDraft(app, recipients.items)
  const submission = usePaymentSubmission(app)
  const {
    selectedAccount,
    selectedProfile,
    online,
    nodeConnection,
    nodeSyncing,
    vaultStatus,
    unit,
    checkConnection,
  } = app
  const recipientRef = useRef<HTMLInputElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const feeRef = useRef<HTMLInputElement>(null)
  const idleCheckRef = useRef<string | null>(null)
  const [focusAfterReset, setFocusAfterReset] = useState(0)
  const [scanOpen, setScanOpen] = useState(false)
  const [savedOpen, setSavedOpen] = useState(false)
  const [pasteMessage, setPasteMessage] = useState<string | null>(null)
  const [slowBalance, setSlowBalance] = useState(false)
  const draftRef = useRef(draft)

  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  // Send reads the balance, the connection, and the suggested fee, so the
  // header refresh reloads all three. It withdraws while a payment is being
  // reviewed, because a refresh would invalidate the plan the user is about
  // to sign.
  const runRefresh = useCallback(async () => {
    await draftRef.current.refreshNode()
    draftRef.current.refreshFeeSuggestion()
  }, [])

  const refreshable =
    selectedAccount !== null &&
    selectedProfile !== null &&
    draft.prepared === null

  useViewRefresh(
    'send',
    refreshable
      ? {
          label: 'Refresh balance',
          run: runRefresh,
          busy: draft.refreshing,
        }
      : null,
  )

  useEffect(() => {
    if (draft.invalidField === 'fee') {
      const timer = window.setTimeout(() => feeRef.current?.focus(), 0)
      return () => window.clearTimeout(timer)
    }
    if (draft.invalidField === 'recipient') {
      recipientRef.current?.focus()
    } else if (draft.invalidField === 'amount') {
      amountRef.current?.focus()
    }
  }, [draft.invalidField, draft.invalidFocusToken])

  useEffect(() => {
    if (focusAfterReset > 0) {
      recipientRef.current?.focus()
    }
  }, [focusAfterReset])

  useEffect(() => {
    if (draft.balance.freshness !== 'loading') {
      setSlowBalance(false)
      return
    }
    const timer = window.setTimeout(() => setSlowBalance(true), 5000)
    return () => window.clearTimeout(timer)
  }, [draft.balance.fetchedAt, draft.balance.freshness])

  // Opening Send directly, or returning after selecting or confirming a
  // profile, can leave the connection in its initial idle state. Start the
  // normal provider connection check once so the view cannot stay stuck on
  // "Checking the connection" until a manual refresh.
  useEffect(() => {
    if (
      selectedAccount === null ||
      selectedProfile === null ||
      !online ||
      vaultStatus?.locked === true ||
      nodeConnection !== 'idle'
    ) {
      if (nodeConnection !== 'idle') {
        idleCheckRef.current = null
      }
      return
    }
    const key = `${selectedProfile.id}|${selectedProfile.baseUrl}|${selectedProfile.network?.networkId ?? ''}|${selectedProfile.network?.genesisHash ?? ''}`
    if (idleCheckRef.current === key) {
      return
    }
    idleCheckRef.current = key
    void checkConnection(selectedProfile)
  }, [
    checkConnection,
    nodeConnection,
    online,
    selectedAccount,
    selectedProfile,
    vaultStatus?.locked,
  ])

  if (selectedAccount === null) {
    return (
      <div className="py-6">
        <h2 className="text-[24px] font-semibold tracking-[-0.02em]">
          Add an account to send ɛ
        </h2>
        <p className="mt-2 max-w-md text-[14px] leading-6 text-muted">
          Accounts are free and stay in this browser.
        </p>
        <a
          href="#/accounts"
          className="mt-5 inline-flex min-h-11 items-center rounded-[10px] bg-accent px-4 text-[14px] font-semibold text-accent-ink"
        >
          Add an account
        </a>
      </div>
    )
  }

  if (selectedProfile === null) {
    return (
      <div className="py-6">
        <h2 className="text-[24px] font-semibold tracking-[-0.02em]">
          Sending is unavailable
        </h2>
        <p className="mt-2 max-w-md text-[14px] leading-6 text-muted">
          This wallet is not connected to its service yet. Ask the person who
          set up this wallet to finish connecting it.
        </p>
      </div>
    )
  }

  if (submission.result !== null) {
    return (
      <SubmissionResultView
        result={submission.result}
        recipientLabel={draft.recipientName}
        onReset={() => {
          submission.reset()
          draft.clearDraft()
          setFocusAfterReset((value) => value + 1)
        }}
        onEdit={() => {
          submission.reset()
          draft.clearPrepared()
          setFocusAfterReset((value) => value + 1)
        }}
        onSaveRecipient={async (label) => {
          const record = submission.result!.record
          await recipients.create(
            label,
            formatPaymentAddress({
              data: record.recipientData ?? ZERO_ADDRESS_DATA,
              address: record.recipient,
            }),
          )
        }}
      />
    )
  }

  const settingsConnection =
    nodeSyncing ||
    selectedProfile.network === undefined ||
    nodeConnection === 'idle' ||
    nodeConnection === 'unbound' ||
    nodeConnection === 'mismatch' ||
    nodeConnection === 'syncing' ||
    nodeConnection === 'checking' ||
    nodeConnection === 'unreachable' ||
    nodeConnection === 'incompatible'
  const showSettingsLink = online && settingsConnection

  if (draft.prepared !== null) {
    return (
      <PaymentReview
        prepared={draft.prepared}
        recipientLabel={draft.recipientName}
        onBack={() => {
          submission.reset()
          draft.clearPrepared()
          setFocusAfterReset((value) => value + 1)
        }}
        actions={
          <>
            {draft.blockedReason === null ? null : (
              <BlockedNotice
                message={draft.blockedReason}
                showSettings={showSettingsLink}
              />
            )}
            {submission.error === null ? null : (
              <p
                role="alert"
                className="rounded-[10px] border border-danger/30 bg-danger-soft px-3.5 py-3 text-[13px] leading-5 text-danger"
              >
                {submission.error}
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                if (draft.blockedReason !== null) {
                  return
                }
                void submission.submit(draft.prepared!)
              }}
              disabled={submission.submitting || draft.blockedReason !== null}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-[10px] bg-accent px-4 text-[15px] font-semibold text-accent-ink transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submission.submitting ? (
                <span
                  aria-hidden="true"
                  className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
                />
              ) : (
                <Icon name="shield" size={16} />
              )}
              {submission.submitting
                ? 'Sending…'
                : submission.error === null
                  ? 'Send'
                  : 'Retry send'}
            </button>
          </>
        }
      />
    )
  }

  const available = draft.balance.spendableAmount
  const maxAmount = draft.maxAmount
  const connectionBlocked =
    nodeConnection !== 'ready' ||
    nodeSyncing === true ||
    selectedProfile.network === undefined
  const stale = draft.balance.freshness === 'stale'
  const selectedFeeTier =
    draft.feeTiers[draft.feeTierIndex] ?? null
  const selectedFeeMicro = selectedFeeTier?.micro ?? 0n
  const feeRateLabel =
    draft.feeBusy
      ? 'Finding suggested fee…'
      : selectedFeeTier === null
        ? 'No fee'
        : selectedFeeTier.rate === 0
          ? 'No fee'
          : `${selectedFeeTier.label} · ${selectedFeeTier.rate} per vB`
  const feeValueText =
    selectedFeeTier === null || selectedFeeTier.rate === 0
      ? 'No fee'
      : `${selectedFeeTier.label}, ${formatAmount(selectedFeeTier.micro, unit)} ${amountUnitSymbol(unit)} at ${selectedFeeTier.rate} per vB`
  const showBlockedNotice =
    draft.blockedReason !== null &&
    (connectionBlocked ||
      (!stale &&
        !(
          online &&
          !connectionBlocked &&
          draft.balance.freshness === 'loading'
        )))

  function chooseRecipient(value: string): void {
    draft.setRecipient(value)
    setSavedOpen(false)
    setPasteMessage(null)
    window.setTimeout(() => amountRef.current?.focus(), 0)
  }

  async function pasteAddress(): Promise<void> {
    setPasteMessage(null)
    try {
      const text = await navigator.clipboard.readText()
      if (text.trim().length === 0) {
        setPasteMessage('The clipboard is empty.')
        return
      }
      draft.setRecipient(text.trim())
      window.setTimeout(() => amountRef.current?.focus(), 0)
    } catch {
      setPasteMessage(
        'Clipboard access is blocked. Paste with your keyboard instead.',
      )
    }
  }

  return (
    <div className={focusAfterReset > 0 ? 'view-in-back' : undefined}>
      <h2 className="text-[24px] leading-8 font-semibold tracking-[-0.02em]">
        Send ɛ
      </h2>

      <form
        className="mt-3 grid gap-3 sm:mt-4 sm:gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          void draft.prepare()
        }}
        noValidate
      >
        {showBlockedNotice ? (
          <BlockedNotice
            message={draft.blockedReason!}
            showSettings={showSettingsLink}
            className="notice-in"
          />
        ) : null}

        {draft.error === null ? null : (
          <InlineNotice tone="danger" className="notice-in">
            <span>{draft.error}</span>
          </InlineNotice>
        )}

        {draft.notice === null ? null : (
          <p role="status" className="text-[13px] leading-5 text-muted">
            {draft.notice}
          </p>
        )}

        <div>
          <label htmlFor="send-to" className="text-[13px] font-medium text-ink">
            To
          </label>
          <input
            ref={recipientRef}
            id="send-to"
            value={draft.recipient}
            onChange={(event) => draft.setRecipient(event.target.value)}
            onBlur={() => {
              if (draft.recipient.trim().length === 0) {
                return
              }
              if (!draft.normalizeRecipient()) {
                draft.validateRecipient()
              }
            }}
            className={`${FIELD_CLASS} mt-1.5 min-h-[52px]`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="next"
            aria-invalid={draft.recipientError !== null}
            aria-describedby={
              draft.recipientError === null ? undefined : 'send-to-error'
            }
            placeholder="Address or saved name"
          />
          <div className="mt-0.5 flex flex-wrap items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                void pasteAddress()
              }}
              className={ACTION_CLASS}
            >
              <Icon name="copy" size={14} />
              Paste
            </button>
            <button
              type="button"
              onClick={() => setScanOpen(true)}
              className={ACTION_CLASS}
            >
              <Icon name="qr" size={14} />
              Scan
            </button>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={savedOpen}
              aria-label={
                recipients.items.length === 0
                  ? 'Saved recipients'
                  : `Saved recipients, ${recipients.items.length} saved`
              }
              onClick={() => setSavedOpen(true)}
              className={ACTION_CLASS}
            >
              <Icon name="wallet" size={14} />
              Saved
              {recipients.items.length === 0 ? null : (
                <span className="tabular-nums text-[12px] text-muted/80">
                  {recipients.items.length}
                </span>
              )}
            </button>
          </div>
          <div className="min-h-[20px]">
            {draft.recipientError === null ? null : (
              <FieldError id="send-to-error">{draft.recipientError}</FieldError>
            )}
            {draft.recipientError === null && pasteMessage !== null ? (
              <p role="status" className="pt-1.5 text-[13px] text-muted">
                {pasteMessage}
              </p>
            ) : null}
          </div>
        </div>

        <div>
          <label
            htmlFor="send-amount"
            className="text-[13px] font-medium text-ink"
          >
            Amount
          </label>
          <div className="relative mt-1.5">
            <input
              ref={amountRef}
              id="send-amount"
              value={draft.amount}
              onChange={(event) => draft.setAmount(event.target.value)}
              onBlur={() => {
                if (draft.amount.trim().length > 0) {
                  draft.validateAmount()
                }
              }}
              className={`${FIELD_CLASS} min-h-14 pr-[7.25rem] tabular-nums text-[32px] leading-10 font-medium tracking-[-0.02em] sm:min-h-16 sm:text-[36px] sm:leading-[44px]`}
              inputMode={unit === 'micro' ? 'numeric' : 'decimal'}
              autoComplete="off"
              enterKeyHint="done"
              aria-invalid={draft.amountError !== null}
              aria-describedby={
                draft.amountError === null ? undefined : 'send-amount-error'
              }
              placeholder={unit === 'micro' ? '1000000' : '0.00'}
            />
            <div className="absolute inset-y-0 right-2 flex items-center gap-2">
              <span aria-hidden="true" className="text-[16px] text-muted">
                {amountUnitSymbol(unit)}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (maxAmount !== null) {
                    draft.setAmount(formatAmountInput(maxAmount, unit))
                  }
                }}
                disabled={
                  maxAmount === null ||
                  maxAmount <= 0n ||
                  draft.feeBusy
                }
                className="inline-flex min-h-11 items-center rounded-[8px] border border-line px-2.5 text-[12px] font-semibold text-ink transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40"
              >
                Max
              </button>
            </div>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] leading-5 text-muted">
            <span>Available</span>
            {available === null ? (
              draft.balance.freshness === 'loading' ? (
                <span
                  aria-hidden="true"
                  className="skeleton-fade skeleton inline-block h-3.5 w-16 rounded"
                />
              ) : (
                <span>—</span>
              )
            ) : (
              <Amount
                micro={available}
                size="small"
                tone={stale ? 'warning' : 'muted'}
              />
            )}
            {available === null &&
            draft.balance.freshness === 'loading' &&
            slowBalance ? (
              <span role="status" className="text-[12px] text-muted">
                Still loading…
              </span>
            ) : null}
          </div>
          {stale ? (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-5 text-warning">
              <span>
                Refresh the balance at the top of the screen before sending.
                {draft.balance.fetchedAt === null ? null : (
                  <span className="text-warning/80">
                    {' '}
                    Updated{' '}
                    <RelativeTime value={draft.balance.fetchedAt} />
                  </span>
                )}
              </span>
            </p>
          ) : null}
          <div className="min-h-[20px]">
            {draft.amountError === null ? null : (
              <FieldError id="send-amount-error">
                {draft.amountError}
              </FieldError>
            )}
          </div>
        </div>

        <div className="border-t border-line pt-2 sm:pt-3" data-testid="send-fee">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <label
              htmlFor="send-fee-rate"
              className="text-[13px] font-medium text-ink"
            >
              Fee
            </label>
            <span
              aria-live="polite"
              className="text-[12px] text-muted"
            >
              {feeRateLabel}
            </span>
          </div>

          <div className="mt-1.5 flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <input
                ref={feeRef}
                id="send-fee-rate"
                type="range"
                min={0}
                max={Math.max(0, draft.feeTiers.length - 1)}
                step={1}
                value={draft.feeTierIndex}
                onChange={(event) =>
                  draft.setFeeTier(Number(event.target.value))
                }
                disabled={draft.feeBusy || draft.feeTiers.length < 2}
                className="fee-range w-full"
                aria-label="Fee rate"
                aria-valuetext={feeValueText}
                aria-invalid={draft.feeError !== null}
                aria-describedby={
                  draft.feeError === null
                    ? 'send-fee-help'
                    : 'send-fee-help send-fee-error'
                }
              />
              <div className="mt-0.5 flex justify-between gap-2 text-[12px] leading-4 text-muted">
                <span>{draft.feeTiers[0]?.label ?? 'No fee'}</span>
                <span>
                  {draft.feeTiers[draft.feeTiers.length - 1]?.label ?? ''}
                </span>
              </div>
            </div>
            <div className="shrink-0 text-right" data-testid="send-fee-amount">
              <Amount micro={selectedFeeMicro} size="fee" />
            </div>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <p
              id="send-fee-help"
              role={draft.feeSuggestionError === null ? undefined : 'alert'}
              className="text-[12px] leading-5 text-muted"
            >
              {draft.feeBusy
                ? 'This can take a moment.'
                : draft.feeSuggestionError === null
                  ? selectedFeeTier === null
                    ? 'Enter a recipient and amount to choose a fee.'
                    : 'Paid to whoever confirms the payment.'
                  : draft.feeSuggestionError}
            </p>
          </div>
          {draft.feeError === null ? null : (
            <FieldError id="send-fee-error">{draft.feeError}</FieldError>
          )}
        </div>

        <div>
          <button
            type="submit"
            disabled={
              draft.preparing ||
              draft.blockedReason !== null ||
              draft.feeBusy
            }
            className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-accent px-4 text-[15px] font-semibold text-accent-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_1px_2px_rgb(9_20_18/0.12)] transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {draft.preparing ? (
              <span
                aria-hidden="true"
                className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
              />
            ) : null}
            {draft.preparing
              ? 'Preparing…'
              : 'Review'}
          </button>

          <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
            <Icon name="lock" size={14} />
            Signed on this device
          </p>
        </div>
      </form>

      <ScanAddressDialog
        open={scanOpen}
        locked={vaultStatus?.locked === true}
        onClose={() => setScanOpen(false)}
        onScanned={(address) => {
          setScanOpen(false)
          chooseRecipient(address)
        }}
      />

      <RecipientManagerDialog
        open={savedOpen}
        items={recipients.items}
        loading={recipients.loading}
        recent={recent}
        error={recipients.error}
        onClose={() => setSavedOpen(false)}
        onSelect={chooseRecipient}
        onEnterAddress={() => {
          setSavedOpen(false)
          window.setTimeout(() => recipientRef.current?.focus(), 0)
        }}
        onRename={async (record, label) => {
          await recipients.update(record, label)
        }}
        onRemove={async (record) => {
          await recipients.remove(record)
        }}
      />
    </div>
  )
}
