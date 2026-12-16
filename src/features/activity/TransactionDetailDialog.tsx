import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'

import { useApp } from '../../app/appContext'
import { AddressMark } from '../../app/AddressMark'
import { Amount } from '../../app/Amount'
import { Icon } from '../../app/icons'
import { formatExactTime } from '../../app/time'
import {
  ZERO_ADDRESS_DATA,
  formatPaymentAddress,
} from '../../lib/helm/address'
import { copyAddress } from '../receive/copyAddress'
import { STATUS_CLASS, STATUS_TEXT, isPending } from './status'
import type { WalletActivityItem } from './useWalletActivity'

function DetailRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="grid gap-1 border-b border-line py-3 last:border-b-0 sm:grid-cols-[8.5rem_1fr] sm:gap-4">
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd className="min-w-0 text-[13px] leading-5 text-ink sm:text-right">
        {children}
      </dd>
    </div>
  )
}

function HashValue({ value }: { value: string }) {
  const [message, setMessage] = useState<string | null>(null)

  async function copy(): Promise<void> {
    try {
      await copyAddress(value)
      setMessage('Transaction hash copied.')
    } catch {
      setMessage('The hash could not be copied.')
    }
  }

  return (
    <div className="grid gap-2 sm:justify-items-end">
      <span className="font-mono text-[12px] leading-5 break-all">{value}</span>
      <button
        type="button"
        onClick={() => {
          void copy()
        }}
        className="inline-flex min-h-11 w-fit items-center gap-1.5 rounded-[7px] px-1 text-[12px] font-medium text-muted hover:text-ink"
      >
        <Icon name="copy" size={13} />
        Copy hash
      </button>
      {message === null ? null : (
        <p role="status" className="text-[12px] text-muted">
          {message}
        </p>
      )}
    </div>
  )
}

/**
 * Full record for one activity row. Lists the transaction fields the wallet
 * knows locally without sending the reader through the Activity list.
 */
export function TransactionDetailDialog({
  item,
  onClose,
}: {
  item: WalletActivityItem | null
  onClose: () => void
}) {
  const app = useApp()
  const closeRef = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const open = item !== null

  useEffect(() => {
    if (!open) {
      return
    }
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const timer = window.setTimeout(() => closeRef.current?.focus(), 0)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKey)
      previousFocus.current?.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      return
    }
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open])

  if (item === null) {
    return null
  }

  const mempool = item.kind === 'mempool' ? item : null
  const sentRecord = item.kind === 'sent' ? item.record : null
  const received = item.kind === 'received' ? item : null
  const sent = sentRecord !== null || mempool?.direction === 'sent'
  const status = sentRecord === null ? null : sentRecord.status
  const accountId = sentRecord?.accountId ?? mempool?.accountId ?? null
  const profileId = sentRecord?.nodeProfileId ?? mempool?.nodeProfileId ?? null
  const account =
    accountId === null
      ? null
      : (app.accounts.find((entry) => entry.id === accountId) ?? null)
  const profile =
    profileId === null
      ? null
      : (app.profiles.find((entry) => entry.id === profileId) ?? null)
  const reorgWarning =
    sentRecord !== null && app.reorgWarningIds.includes(sentRecord.id)
  const amount =
    mempool?.amount ?? sentRecord?.amount ?? received?.amount ?? '0'
  const address =
    sentRecord?.recipient ?? received?.accountAddress ?? mempool?.address ?? ''
  const accountName =
    received?.accountName ?? mempool?.accountName ?? account?.name ?? ''
  const fee = sentRecord?.fee ?? mempool?.fee ?? '0'
  const transactionHash =
    sentRecord?.transactionHash ??
    received?.txHash ??
    mempool?.transactionHash ??
    ''
  const paymentAddress =
    sentRecord !== null
      ? formatPaymentAddress({
          data: sentRecord.recipientData ?? ZERO_ADDRESS_DATA,
          address: sentRecord.recipient,
        })
      : mempool !== null
        ? formatPaymentAddress({
            data: mempool.recipientData ?? ZERO_ADDRESS_DATA,
            address: mempool.address,
          })
        : ''
  const observedAt = mempool?.at ?? received?.at ?? ''

  return createPortal(
    <div
      className="fixed inset-0 z-50 grid place-items-end bg-ink/40 p-0 sm:place-items-center sm:p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="transaction-detail-title"
        className="pop-in max-h-[calc(100dvh-1rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[18px] border border-line bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-lift sm:max-h-[calc(100dvh-2rem)] sm:rounded-[16px] sm:pb-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[12px] font-medium text-muted">
              {mempool !== null
                ? sent
                  ? 'Pending payment'
                  : 'Pending incoming funds'
                : sent
                  ? 'Sent payment'
                  : 'Received funds'}
            </p>
            <h2
              id="transaction-detail-title"
              className="mt-0.5 text-[20px] font-semibold tracking-[-0.02em]"
            >
              Transaction details
            </h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close transaction details"
            onClick={onClose}
            className="grid size-11 shrink-0 place-items-center rounded-[9px] text-muted hover:bg-surface-muted hover:text-ink"
          >
            <Icon name="x" size={17} />
          </button>
        </div>

        <div className="mt-4 flex items-start gap-3">
          <AddressMark address={address} size={42} tone="ink" />
          <div className="min-w-0 flex-1">
            <Amount
              micro={amount}
              size="review"
              sign={sent ? 'minus' : 'plus'}
              tone={sent ? 'default' : 'accent'}
            />
            <p className="mt-1 text-[13px] text-muted">
              {sent
                ? `To ${address.slice(0, 10)}…${address.slice(-10)}`
                : `Into ${accountName}`}
            </p>
          </div>
        </div>

        <div className="mt-3 text-[13px]">
          {mempool !== null || (status !== null && isPending(status)) ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-[12px] font-semibold text-warning">
              <span
                aria-hidden="true"
                className="size-1 rounded-full bg-current"
              />
              Pending
            </span>
          ) : status === null ? (
            <span className="text-muted">
              {received?.legacy === true
                ? 'Legacy network'
                : received?.current === true
                  ? 'In balance'
                  : 'Spent'}
            </span>
          ) : (
            <span className={STATUS_CLASS[status]}>{STATUS_TEXT[status]}</span>
          )}
        </div>

        <dl className="mt-4 border-t border-line">
          <DetailRow label="Direction">
            {sent ? 'Sent from this wallet' : 'Received by this wallet'}
          </DetailRow>
          <DetailRow label="Amount">
            <Amount
              micro={amount}
              size="small"
              sign={sent ? 'minus' : 'plus'}
            />
          </DetailRow>
          {sent ? (
            <>
              <DetailRow label="Fee">
                <Amount micro={fee} size="small" tone="muted" />
              </DetailRow>
              <DetailRow label="Total">
                <Amount
                  micro={BigInt(amount) + BigInt(fee)}
                  size="small"
                />
              </DetailRow>
              <DetailRow label="From">
                {account?.name ?? accountId ?? 'Unknown account'}
              </DetailRow>
              <DetailRow label="To">
                <span className="font-mono text-[12px] break-all">
                  {paymentAddress}
                </span>
              </DetailRow>
            </>
          ) : (
            <>
              <DetailRow label="Account">{accountName}</DetailRow>
              <DetailRow label="Address">
                <span className="font-mono text-[12px] break-all">
                  {address}
                </span>
              </DetailRow>
              {received !== null ? (
                <DetailRow label="Output">
                  <span className="tabular-nums">{received.outputIndex}</span>
                </DetailRow>
              ) : null}
              {mempool !== null ? (
                <DetailRow label="Fee">
                  <Amount micro={fee} size="small" tone="muted" />
                </DetailRow>
              ) : null}
            </>
          )}
          {sent ? (
            <>
              {mempool !== null ? (
                <DetailRow label="Seen">
                  {formatExactTime(mempool.at)}
                </DetailRow>
              ) : sentRecord !== null ? (
                <>
                  <DetailRow label="Created">
                    {formatExactTime(sentRecord.createdAt)}
                  </DetailRow>
                  <DetailRow label="Last updated">
                    {formatExactTime(sentRecord.updatedAt)}
                  </DetailRow>
                  {sentRecord.status === 'confirmed' ? (
                    <DetailRow label="Confirmations">
                      <span className="tabular-nums">
                        {sentRecord.confirmations}
                      </span>
                    </DetailRow>
                  ) : null}
                </>
              ) : null}
            </>
          ) : (
            <DetailRow label={mempool === null ? 'First seen' : 'Seen'}>
              {formatExactTime(observedAt)}
            </DetailRow>
          )}
          {app.advancedMode && profileId !== null ? (
            <DetailRow label="Node">
              {profile?.name ?? profileId}
            </DetailRow>
          ) : null}
          <DetailRow label="Transaction hash">
            <HashValue value={transactionHash} />
          </DetailRow>
        </dl>

        {mempool !== null ? (
          <p className="mt-4 rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
            {sent
              ? 'This payment is waiting in the node mempool. It is not confirmed yet; do not send it again while it waits.'
              : 'This incoming transaction is waiting in the node mempool. It is not confirmed and is not part of your balance yet.'}
          </p>
        ) : null}

        {sentRecord?.status === 'submission_unknown' ? (
          <p className="mt-4 rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
            The service did not confirm this payment. Do not send it again.
            Check with the recipient before retrying.
          </p>
        ) : null}

        {sentRecord?.status === 'orphaned' ? (
          <p className="mt-4 rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
            This payment is not on the canonical chain. It may have been
            reorganized out. Do not resend it until the activity status is
            clear.
          </p>
        ) : null}

        {sentRecord?.status === 'rejected' &&
        sentRecord.failureMessage !== undefined ? (
          <p className="mt-4 rounded-[10px] border border-danger/30 bg-danger-soft px-3.5 py-3 text-[13px] leading-5 text-danger">
            {sentRecord.failureMessage}
          </p>
        ) : null}

        {reorgWarning && sentRecord?.status !== 'orphaned' ? (
          <p className="mt-4 rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
            The confirmation count went down. The payment may have been
            reorganized.
          </p>
        ) : null}

        {received !== null ? (
          <p className="mt-4 text-[12px] leading-5 text-muted">
            Helm exposes current unspent outputs, not full history. “First
            seen” is when this wallet observed the funds, not the original
            payment time.
          </p>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
