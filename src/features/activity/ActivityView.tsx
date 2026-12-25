import { UnitText } from '../../app/UnitMark'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useApp } from '../../app/appContext'
import { AddressMark } from '../../app/AddressMark'
import { Amount } from '../../app/Amount'
import { HelpTip } from '../../app/HelpTip'
import { Icon } from '../../app/icons'
import { RelativeTime } from '../../app/RelativeTime'
import { useViewRefresh } from '../../app/refresh'
import { formatExactTime, useNow } from '../../app/time'
import { Button } from '../../app/ui'
import { useDelayedFlag } from '../../app/useDelayedFlag'
import { shortAddress } from '../../lib/helm/units'
import type { ActivityStatus } from '../../lib/storage/db'
import { useAccountBalance } from '../accounts/useAccountBalance'
import { ActivitySkeleton, Dot, Notice, PendingPill } from './ActivityUi'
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
const ROW_LINK =
  'flex min-h-11 w-full items-center gap-3 py-3 text-left transition-colors hover:bg-surface-muted/40'
const ROW_LINE = 'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1'
const ROW_TITLE =
  'flex min-w-0 flex-1 basis-[8rem] items-center gap-1.5 text-[14px] font-medium'
const ROW_META =
  'mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted'
function ActivityRowLink({
  address,
  title,
  amount,
  sign,
  meta,
  onOpen,
}: {
  address: string
  title: ReactNode
  amount: string
  sign: 'plus' | 'minus'
  meta: ReactNode
  onOpen: () => void
}) {
  return (
    <a
      href="#/activity"
      aria-haspopup="dialog"
      className={ROW_LINK}
      onClick={(event) => {
        event.preventDefault()
        onOpen()
      }}
    >
      <AddressMark address={address} size={38} tone="ink" />
      <div className="min-w-0 flex-1">
        <div className={ROW_LINE}>
          <p className={ROW_TITLE}>{title}</p>
          <Amount
            micro={amount}
            size="body"
            sign={sign}
            className="ml-auto shrink-0"
          />
        </div>
        <div className={ROW_META}>{meta}</div>
      </div>
    </a>
  )
}
function ActivityRow({
  item,
  now,
  reorgWarning,
  onOpen,
}: {
  item: WalletActivityItem
  now: number
  reorgWarning: boolean
  onOpen: () => void
}) {
  let address: string
  let title: ReactNode
  let amount: string
  let sign: 'plus' | 'minus'
  let meta: ReactNode
  let notices: ReactNode = null
  if (item.kind === 'received') {
    address = item.accountAddress
    amount = item.amount
    sign = 'plus'
    title = (
      <>
        <Icon name="arrow-down-left" size={13} className="text-muted" />
        Received into {item.accountName}
      </>
    )
    meta = (
      <>
        <span title="First seen by this wallet, not payment time.">
          First seen <RelativeTime value={item.at} now={now} />
        </span>
        <Dot />
        <span className="text-muted">
          {item.legacy
            ? LEGACY_NETWORK_LABEL
            : item.current
              ? 'In balance'
              : 'Spent'}
        </span>
      </>
    )
  } else if (item.kind === 'mempool') {
    const sent = item.direction === 'sent'
    address = item.address
    amount = item.amount
    sign = sent ? 'minus' : 'plus'
    title = (
      <>
        <Icon
          name={sent ? 'arrow-up-right' : 'arrow-down-left'}
          size={13}
          className="text-muted"
        />
        {sent
          ? `To ${shortAddress(item.address)}`
          : `Received into ${item.accountName}`}
      </>
    )
    meta = (
      <>
        <span>In mempool</span>
        <Dot />
        <PendingPill />
      </>
    )
  } else {
    const record = item.record
    address = record.recipient
    amount = record.amount
    sign = 'minus'
    title = (
      <>
        <Icon name="arrow-up-right" size={13} className="text-muted" />
        To {shortAddress(record.recipient)}
      </>
    )
    meta = (
      <>
        <RelativeTime value={record.createdAt} now={now} />
        <Dot />
        {isLegacyActivityRecord(record) ? (
          <>
            <span className="text-muted">{LEGACY_NETWORK_LABEL}</span>
            <Dot />
          </>
        ) : null}
        {isPending(record.status) ? (
          <PendingPill />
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
      </>
    )
    notices = (
      <>
        {reorgWarning && record.status !== 'orphaned' && (
          <Notice variant="row">
            The confirmation count went down. The payment may have been
            reorganized.
          </Notice>
        )}
        {record.status === 'submission_unknown' && (
          <Notice variant="row">
            The service did not confirm this payment. Do not send it again.
            Check with the recipient before retrying.
          </Notice>
        )}
        {record.status === 'orphaned' && (
          <Notice variant="row">
            This payment is not on the canonical chain. It may have been
            reorganized out; do not resend it until the activity status is
            clear.
          </Notice>
        )}
        {record.status === 'rejected' &&
          record.failureMessage !== undefined && (
            <Notice variant="row" tone="danger">
              {record.failureMessage}
            </Notice>
          )}
      </>
    )
  }
  return (
    <li className="border-b border-line [&>*:last-child:not(a)]:pb-3">
      <ActivityRowLink
        address={address}
        title={title}
        amount={amount}
        sign={sign}
        meta={meta}
        onOpen={onOpen}
      />
      {notices}
    </li>
  )
}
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
  const walletActivity = useWalletActivity(app, 'all', balance.fetchedAt ?? '')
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
    if (detail === null) return
    const current = walletActivity.items.find((item) => item.id === detail.id)
    if (current !== undefined && current !== detail) setDetail(current)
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
      )
        sent += 1
      if (
        item.kind === 'received' ||
        (item.kind === 'mempool' && item.direction === 'received')
      )
        received += 1
      if (
        item.kind === 'mempool' ||
        (item.kind === 'sent' && isPending(item.record.status))
      )
        pending += 1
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
      if (selectedAccount !== null && selectedProfile !== null)
        await balanceRefreshRef.current()
      if (selectedProfile !== null) await checkConnection(selectedProfile)
    } finally {
      setPolling(false)
    }
  }, [checkConnection, pollActivityNow, selectedAccount, selectedProfile])
  useViewRefresh('activity', {
    label: 'Refresh activity',
    run: runRefresh,
    busy: walletActivity.loading || polling || balance.refreshing,
  })
  const items = walletActivity.items
  const showSkeleton = useDelayedFlag(
    walletActivity.loading && items.length === 0,
  )
  return (
    <div>
      <div className="relative flex items-center gap-1">
        <h2 className="page-title">Activity</h2>
        <span className="-my-1.5">
          <HelpTip label="About wallet activity">
            Payments sent here, incoming funds seen by this wallet, and pending
            node payments. Times are when this wallet first saw funds.
          </HelpTip>
        </span>
      </div>
      <p className="mt-1 text-[13px] leading-5 text-muted">
        This wallet shows a partial transaction history.
      </p>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {recoveredActivityCount > 0 ? (
        <Notice>
          {recoveredActivityCount}{' '}
          {recoveredActivityCount === 1
            ? 'interrupted payment was'
            : 'interrupted payments were'}{' '}
          marked outcome unknown at startup. Nothing was resent.
        </Notice>
      ) : null}
      {online ? null : (
        <p className="mt-4 text-[13px] leading-5 text-muted">
          You&rsquo;re offline. Confirmation checks and balance refresh are
          paused until you reconnect.
        </p>
      )}
      {activityError === null ? null : (
        <p className="mt-4 text-[13px] leading-5 text-warning">
          {activityError}
        </p>
      )}
      {walletActivity.error === null ? null : (
        <Notice tone="danger">
          {walletActivity.error} Refresh at the top of the screen to try again.
        </Notice>
      )}
      {walletActivity.pendingError === null ? null : (
        <p className="mt-4 text-[13px] leading-5 text-warning">
          {walletActivity.pendingError}
        </p>
      )}
      {showSkeleton ? <ActivitySkeleton /> : null}
      {!walletActivity.loading &&
      items.length === 0 &&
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
              <UnitText>Send ɛ</UnitText>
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
      {items.length === 0 ? null : (
        <>
          <p className="mt-5 text-[12px] text-muted tabular-nums">
            {receivedCount} received · {sentCount} sent
            {pendingCount > 0 ? ` · ${pendingCount} pending` : ''}
          </p>
          <ul className="mt-1">
            {items.slice(0, visibleCount).map((item) => (
              <ActivityRow
                key={item.id}
                item={item}
                now={now}
                reorgWarning={
                  item.kind === 'sent' &&
                  reorgWarningIds.includes(item.record.id)
                }
                onOpen={() => setDetail(item)}
              />
            ))}
          </ul>
          {items.length > visibleCount ? (
            <div className="mt-4 flex flex-col items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setVisibleCount((count) => count + ACTIVITY_PAGE_SIZE)
                }
              >
                Show {Math.min(ACTIVITY_PAGE_SIZE, items.length - visibleCount)}{' '}
                more
              </Button>
              <p className="text-[12px] tabular-nums text-muted" aria-live="polite">
                Showing {Math.min(visibleCount, items.length)} of {items.length}
              </p>
            </div>
          ) : null}
        </>
      )}
      <TransactionDetailDialog item={detail} onClose={() => setDetail(null)} />
    </div>
  )
}
