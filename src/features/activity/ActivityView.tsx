import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useApp } from '../../app/appContext'
import { AddressMark } from '../../app/AddressMark'
import { Amount } from '../../app/Amount'
import { HelpTip } from '../../app/HelpTip'
import { Icon } from '../../app/icons'
import { RelativeTime } from '../../app/RelativeTime'
import { useViewRefresh } from '../../app/refresh'
import { formatExactTime, useNow } from '../../app/time'
import { Button } from '../../app/ui'
import { shortAddress } from '../../lib/helm/units'
import type { ActivityStatus } from '../../lib/storage/db'
import { useAccountBalance } from '../accounts/useAccountBalance'
import {
  LEGACY_NETWORK_LABEL,
  STATUS_CLASS,
  STATUS_TEXT,
  isLegacyActivityRecord,
  isPending,
} from './status'
import { TransactionDetailDialog } from './TransactionDetailDialog'
import { useWalletActivity } from './useWalletActivity'
import type { WalletActivityItem } from './useWalletActivity'

/** Rows rendered before "Show more": a 500-row list cost a 319 ms long task. */
const ACTIVITY_PAGE_SIZE = 50

export function ActivityView() {
  const app = useApp()
  const {
    activityError,
    recoveredActivityCount,
    reorgWarningIds,
    online,
    pollActivityNow,
    checkConnection,
    selectedAccount,
    selectedProfile,
    profileVersion,
  } = app
  const balance = useAccountBalance(
    selectedAccount,
    selectedProfile,
    profileVersion,
  )
  const walletActivity = useWalletActivity(
    app,
    'all',
    balance.fetchedAt ?? '',
  )
  const now = useNow(30_000)
  const [announcement, setAnnouncement] = useState('')
  const [visibleCount, setVisibleCount] = useState(ACTIVITY_PAGE_SIZE)
  const [detail, setDetail] = useState<WalletActivityItem | null>(null)
  const [polling, setPolling] = useState(false)
  const previousStatuses = useRef<Map<string, ActivityStatus>>(new Map())
  const balanceRefreshRef = useRef(balance.refresh)
  const activityRetryRef = useRef(walletActivity.retry)

  useEffect(() => {
    balanceRefreshRef.current = balance.refresh
  }, [balance.refresh])

  useEffect(() => {
    activityRetryRef.current = walletActivity.retry
  }, [walletActivity.retry])

  useEffect(() => {
    if (detail === null) {
      return
    }
    const current = walletActivity.items.find(
      (item) => item.id === detail.id,
    )
    if (current !== undefined && current !== detail) {
      setDetail(current)
    }
  }, [detail, walletActivity.items])

  useEffect(() => {
    const sent = walletActivity.items.filter(
      (item): item is Extract<WalletActivityItem, { kind: 'sent' }> =>
        item.kind === 'sent',
    )
    const previous = previousStatuses.current
    const justConfirmed = sent.filter(
      (item) =>
        item.record.status === 'confirmed' &&
        previous.has(item.record.id) &&
        previous.get(item.record.id) !== 'confirmed',
    )
    previousStatuses.current = new Map(
      sent.map((item) => [item.record.id, item.record.status]),
    )
    if (justConfirmed.length > 0) {
      const message =
        justConfirmed.length === 1
          ? 'Payment confirmed.'
          : `${justConfirmed.length} payments confirmed.`
      const timer = window.setTimeout(() => setAnnouncement(message), 0)
      return () => window.clearTimeout(timer)
    }
  }, [walletActivity.items])

  // One pass instead of three filters on every render of a long list.
  const { sentCount, receivedCount, pendingCount } = useMemo(() => {
    let sent = 0
    let received = 0
    let pending = 0
    for (const item of walletActivity.items) {
      if (
        item.kind === 'sent' ||
        (item.kind === 'mempool' && item.direction === 'sent')
      ) {
        sent += 1
      }
      if (
        item.kind === 'received' ||
        (item.kind === 'mempool' && item.direction === 'received')
      ) {
        received += 1
      }
      if (
        item.kind === 'mempool' ||
        (item.kind === 'sent' && isPending(item.record.status))
      ) {
        pending += 1
      }
    }
    return { sentCount: sent, receivedCount: received, pendingCount: pending }
  }, [walletActivity.items])

  // Activity shows locally recorded payments, their confirmation counts, and
  // the incoming funds held in the cached output set, so the header refresh
  // reloads all three.
  const runRefresh = useCallback(async () => {
    activityRetryRef.current()
    setPolling(true)
    try {
      await pollActivityNow()
      if (selectedAccount !== null && selectedProfile !== null) {
        await balanceRefreshRef.current()
      }
      if (selectedProfile !== null) {
        await checkConnection(selectedProfile)
      }
    } finally {
      setPolling(false)
    }
  }, [checkConnection, pollActivityNow, selectedAccount, selectedProfile])

  useViewRefresh('activity', {
    label: 'Refresh activity',
    run: runRefresh,
    busy: walletActivity.loading || polling || balance.refreshing,
  })

  return (
    <div>
      <div className="relative flex items-center">
        <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Activity</h2>
        <HelpTip label="About wallet activity">
          Activity shows payments sent from this browser, incoming funds this
          wallet has seen, and pending payments reported by the node. Received
          entries show when this wallet first saw the funds.
        </HelpTip>
      </div>
      <p className="text-[13px] leading-5 text-muted">This wallet shows a partial transaction history.</p>

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {recoveredActivityCount > 0 ? (
        <p className="mt-4 rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
          {recoveredActivityCount}{' '}
          {recoveredActivityCount === 1
            ? 'interrupted payment was'
            : 'interrupted payments were'}{' '}
          marked outcome unknown at startup. Nothing was resent.
        </p>
      ) : null}

      {!online ? (
        <p className="mt-4 text-[13px] leading-5 text-muted">
          You&rsquo;re offline. Confirmation checks and balance refresh are
          paused until you reconnect.
        </p>
      ) : null}

      {activityError === null ? null : (
        <p className="mt-4 text-[13px] leading-5 text-warning">{activityError}</p>
      )}

      {walletActivity.error === null ? null : (
        <p className="mt-4 rounded-[10px] border border-danger/30 bg-danger-soft px-3.5 py-3 text-[13px] leading-5 text-danger">
          {walletActivity.error} Refresh at the top of the screen to try again.
        </p>
      )}

      {walletActivity.pendingError === null ? null : (
        <p className="mt-4 text-[13px] leading-5 text-warning">
          {walletActivity.pendingError}
        </p>
      )}

      {walletActivity.items.length === 0 &&
      walletActivity.error === null ? (
        <div className="mt-8 rounded-[14px] border border-dashed border-line px-5 py-10 text-center">
          <span className="mx-auto grid size-11 place-items-center rounded-full bg-surface-muted text-muted">
            <Icon name="activity" size={20} />
          </span>
          <p className="mt-3 text-[15px] font-medium">No activity yet</p>
          <p className="mx-auto mt-1 max-w-sm text-[13px] leading-5 text-muted">
            Send a payment or share your receive address.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <a
              href="#/send"
              className="inline-flex min-h-11 items-center rounded-[9px] bg-accent px-3.5 text-[13px] font-semibold text-accent-ink"
            >
              Send ɛ
            </a>
            <a
              href="#/receive"
              className="inline-flex min-h-11 items-center rounded-[9px] border border-control-line px-3.5 text-[13px] font-medium text-ink hover:bg-surface-muted"
            >
              Receive
            </a>
          </div>
        </div>
      ) : null}

      {walletActivity.items.length === 0 ? null : (
        <>
          <p className="mt-5 text-[12px] text-muted">
            {receivedCount} received · {sentCount} sent
            {pendingCount > 0 ? ` · ${pendingCount} pending` : ''}
          </p>
          <ul className="mt-1">
            {walletActivity.items.slice(0, visibleCount).map((item) => {
              if (item.kind === 'received') {
                return (
                  <li key={item.id} className="border-b border-line py-4">
                    <a
                      href="#/activity"
                      aria-haspopup="dialog"
                      onClick={(event) => {
                        event.preventDefault()
                        setDetail(item)
                      }}
                      className="flex w-full items-start gap-3 text-left"
                    >
                      <AddressMark
                        address={item.accountAddress}
                        size={38}
                        tone="ink"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <p className="flex min-w-0 flex-1 basis-[8rem] items-center gap-1.5 text-[14px] font-medium">
                            <Icon
                              name="arrow-down-left"
                              size={13}
                              className="text-muted"
                            />
                            Received into {item.accountName}
                          </p>
                          <Amount
                            micro={item.amount}
                            size="body"
                            sign="plus"
                            className="ml-auto shrink-0"
                          />
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                          <span title="First seen by this wallet. Not the original payment time.">
                            First seen <RelativeTime value={item.at} now={now} />
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="text-muted">
                            {item.legacy
                              ? LEGACY_NETWORK_LABEL
                              : item.current
                                ? 'In balance'
                                : 'Spent'}
                          </span>
                        </div>
                      </div>
                    </a>
                  </li>
                )
              }

              if (item.kind === 'mempool') {
                const sent = item.direction === 'sent'
                return (
                  <li key={item.id} className="border-b border-line py-4">
                    <a
                      href="#/activity"
                      aria-haspopup="dialog"
                      onClick={(event) => {
                        event.preventDefault()
                        setDetail(item)
                      }}
                      className="flex w-full items-start gap-3 text-left"
                    >
                      <AddressMark
                        address={item.address}
                        size={38}
                        tone="ink"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <p className="flex min-w-0 flex-1 basis-[8rem] items-center gap-1.5 text-[14px] font-medium">
                            <Icon
                              name={
                                sent ? 'arrow-up-right' : 'arrow-down-left'
                              }
                              size={13}
                              className="text-muted"
                            />
                            {sent
                              ? `To ${shortAddress(item.address)}`
                              : `Received into ${item.accountName}`}
                          </p>
                          <Amount
                            micro={item.amount}
                            size="body"
                            sign={sent ? 'minus' : 'plus'}
                            className="ml-auto shrink-0"
                          />
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                          <span>In mempool</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-1.5 py-0.5 text-[12px] font-semibold text-warning">
                            <span
                              aria-hidden="true"
                              className="size-1 rounded-full bg-current"
                            />
                            Pending
                          </span>
                        </div>
                      </div>
                    </a>
                  </li>
                )
              }

              const record = item.record
              const legacySent = isLegacyActivityRecord(record)
              const reorgWarning = reorgWarningIds.includes(record.id)
              return (
                <li key={item.id} className="border-b border-line py-4">
                  <a
                    href="#/activity"
                    aria-haspopup="dialog"
                    onClick={(event) => {
                      event.preventDefault()
                      setDetail(item)
                    }}
                    className="flex w-full items-start gap-3 text-left"
                  >
                    <AddressMark
                      address={record.recipient}
                      size={38}
                      tone="ink"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <p className="flex min-w-0 flex-1 basis-[8rem] items-center gap-1.5 text-[14px] font-medium">
                          <Icon
                            name="arrow-up-right"
                            size={13}
                            className="text-muted"
                          />
                          To {shortAddress(record.recipient)}
                        </p>
                        <Amount
                          micro={record.amount}
                          size="body"
                          sign="minus"
                          className="ml-auto shrink-0"
                        />
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                        <RelativeTime value={record.createdAt} now={now} />
                        <span aria-hidden="true">·</span>
                        {legacySent ? (
                          <>
                            <span className="text-muted">
                              {LEGACY_NETWORK_LABEL}
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        ) : null}
                        {isPending(record.status) ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-1.5 py-0.5 text-[12px] font-semibold text-warning">
                            <span
                              aria-hidden="true"
                              className="size-1 rounded-full bg-current"
                            />
                            Pending
                          </span>
                        ) : (
                          <span
                            className={STATUS_CLASS[record.status]}
                            title={formatExactTime(record.createdAt)}
                          >
                            {STATUS_TEXT[record.status]}
                          </span>
                        )}
                        {record.status === 'confirmed' ? (
                          <span className="text-muted">
                            · {record.confirmations} confirmation
                            {record.confirmations === '1' ? '' : 's'}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </a>

                  {reorgWarning && record.status !== 'orphaned' ? (
                    <p className="mt-2 text-[12px] leading-5 text-warning">
                      The confirmation count went down. The payment may have
                      been reorganized.
                    </p>
                  ) : null}

                  {record.status === 'submission_unknown' ? (
                    <p className="mt-2 text-[12px] leading-5 text-warning">
                      The service did not confirm this payment. Do not send it
                      again. Check with the recipient before retrying.
                    </p>
                  ) : null}

                  {record.status === 'orphaned' ? (
                    <p className="mt-2 text-[12px] leading-5 text-warning">
                      This payment is not on the canonical chain. It may have
                      been reorganized out; do not resend it until the activity
                      status is clear.
                    </p>
                  ) : null}

                  {record.status === 'rejected' &&
                  record.failureMessage !== undefined ? (
                    <p className="mt-2 text-[12px] leading-5 text-danger">
                      {record.failureMessage}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {walletActivity.items.length > visibleCount ? (
            <div className="mt-4 flex flex-col items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setVisibleCount((count) => count + ACTIVITY_PAGE_SIZE)
                }
              >
                Show {Math.min(
                  ACTIVITY_PAGE_SIZE,
                  walletActivity.items.length - visibleCount,
                )}{' '}
                more
              </Button>
              <p className="text-[12px] text-muted" aria-live="polite">
                Showing {Math.min(visibleCount, walletActivity.items.length)} of{' '}
                {walletActivity.items.length}
              </p>
            </div>
          ) : null}
        </>
      )}

      <TransactionDetailDialog
        item={detail}
        onClose={() => setDetail(null)}
      />
    </div>
  )
}
