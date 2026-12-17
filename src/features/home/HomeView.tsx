import { useCallback, useEffect, useRef, useState } from 'react'

import { useApp } from '../../app/appContext'
import { AddressMark } from '../../app/AddressMark'
import { Amount } from '../../app/Amount'
import { Icon } from '../../app/icons'
import { RelativeTime } from '../../app/RelativeTime'
import { useViewRefresh } from '../../app/refresh'
import { formatExactTime, useNow } from '../../app/time'
import { shortAddress } from '../../lib/helm/units'
import type { ActivityRecord } from '../../lib/storage/db'
import { useAccountBalance } from '../accounts/useAccountBalance'
import {
  LEGACY_NETWORK_LABEL,
  isLegacyActivityRecord,
} from '../activity/status'
import { TransactionDetailDialog } from '../activity/TransactionDetailDialog'
import { useWalletActivity } from '../activity/useWalletActivity'
import type { WalletActivityItem } from '../activity/useWalletActivity'
import { copyAddress } from '../receive/copyAddress'
import { checkBackupReminder } from '../vault/backupReminder'

/**
 * How long a balance may sit before the timestamp reads as stale. This must
 * stay comfortably beyond the slowest confirmation-poll step (15 minutes);
 * otherwise a healthy, backed-off idle wallet looks broken permanently.
 */
const BALANCE_STALE_AFTER_MS = 20 * 60_000
const RECENT_LIMIT = 4

/** Keeps fast reads from flashing a skeleton; slow reads show one after 200ms. */
function useDelayedFlag(value: boolean, delayMs = 200): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!value) {
      return
    }
    const timer = window.setTimeout(() => setShown(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [delayMs, value])
  return value && shown
}

function statusLabel(record: ActivityRecord): {
  text: string
  tone: 'muted' | 'warning' | 'danger' | 'pending'
} {
  switch (record.status) {
    case 'submitted':
    case 'submitting':
      return { text: 'Pending', tone: 'pending' }
    case 'confirmed':
      return { text: 'Confirmed', tone: 'muted' }
    case 'orphaned':
      return { text: 'Orphaned', tone: 'warning' }
    case 'rejected':
      return { text: 'Rejected', tone: 'danger' }
    case 'submission_unknown':
      return { text: 'Outcome unknown', tone: 'warning' }
    default:
      return { text: 'Pending', tone: 'pending' }
  }
}

function ActivityRow({
  item,
  index,
  onSelect,
}: {
  item: WalletActivityItem
  index: number
  onSelect: () => void
}) {
  const mempool = item.kind === 'mempool'
  const sent = item.kind === 'sent' || (mempool && item.direction === 'sent')
  const status = item.kind === 'sent' ? statusLabel(item.record) : null
  const legacySent =
    item.kind === 'sent' && isLegacyActivityRecord(item.record)
  const pending = mempool || (sent && status?.tone === 'pending')
  const amount = item.kind === 'sent' ? item.record.amount : item.amount
  const address =
    item.kind === 'sent'
      ? item.record.recipient
      : item.kind === 'received'
        ? item.accountAddress
        : item.address
  const label = sent
    ? `To ${shortAddress(address)}`
    : `Received into ${item.accountName}`
  return (
    <li
      className="stagger-row"
      style={{ animationDelay: `${Math.min(index, 5) * 30}ms` }}
    >
      <a
        href="#/activity"
        aria-haspopup="dialog"
        onClick={(event) => {
          event.preventDefault()
          onSelect()
        }}
        className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2.5 transition-colors hover:bg-surface-muted/40"
      >
        <AddressMark address={address} size={34} tone="ink" />
        <span className="min-w-0 flex-1 basis-[8rem]">
          <span className="flex flex-wrap items-center gap-1.5 text-[14px] font-medium text-ink">
            <Icon
              name={sent ? 'arrow-up-right' : 'arrow-down-left'}
              size={13}
              className="text-muted"
            />
            {label}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
            {mempool ? (
              <span>In mempool</span>
            ) : sent ? (
              <RelativeTime value={item.at} />
            ) : (
              <span title="First seen by this wallet. Not the original payment time.">
                First seen <RelativeTime value={item.at} />
              </span>
            )}
            <span aria-hidden="true">·</span>
            {legacySent ? (
              <>
                <span className="text-muted">{LEGACY_NETWORK_LABEL}</span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            {pending ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-1.5 py-0.5 text-[12px] font-semibold text-warning">
                <span aria-hidden="true" className="size-1 rounded-full bg-current" />
                Pending
              </span>
            ) : sent ? (
              <span
                className={
                  status?.tone === 'danger'
                    ? 'text-danger'
                    : status?.tone === 'warning'
                      ? 'text-warning'
                      : 'text-muted'
                }
              >
                {status?.text}
              </span>
            ) : (
              <span className="text-muted">
                {item.kind === 'received' && item.legacy
                  ? LEGACY_NETWORK_LABEL
                  : item.kind === 'received' && item.current
                    ? 'In balance'
                    : item.kind === 'received'
                      ? 'Spent'
                      : null}
              </span>
            )}
          </span>
        </span>
        <Amount
          micro={amount}
          size="body"
          sign={sent ? 'minus' : 'plus'}
          className="ml-auto shrink-0"
        />
      </a>
    </li>
  )
}

function BalanceSkeleton() {
  return (
    <div aria-hidden="true" className="skeleton-fade grid gap-3">
      <span className="skeleton block h-[52px] w-[240px] max-w-full rounded-[8px]" />
      <span className="skeleton block h-4 w-32 rounded" />
    </div>
  )
}

export function HomeView() {
  const app = useApp()
  const {
    services,
    vaultStatus,
    accounts,
    selectedAccount,
    selectedProfile,
    profileVersion,
    nodeConnection,
    nodeSyncing,
    nodeInfo,
    nodeError,
    checkConnection,
    online,
    reconciliationError,
    retryReconciliation,
    advancedMode,
  } = useApp()

  const balance = useAccountBalance(
    selectedAccount,
    selectedProfile,
    profileVersion,
  )
  const now = useNow(30_000)
  const walletActivity = useWalletActivity(
    app,
    'selected',
    balance.fetchedAt ?? '',
  )
  const [backupReminderActive, setBackupReminderActive] = useState(false)
  const [backupDismissed, setBackupDismissed] = useState(false)
  const [copyMessage, setCopyMessage] = useState<string | null>(null)
  const [detail, setDetail] = useState<WalletActivityItem | null>(null)
  const refreshRef = useRef(balance.refresh)
  const initialRefresh = useRef<string | null>(null)

  useEffect(() => {
    refreshRef.current = balance.refresh
  }, [balance.refresh])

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
    if (services === null || vaultStatus?.locked === true) {
      return
    }
    let cancelled = false
    const refreshReminder = async () => {
      try {
        const status = await checkBackupReminder(
          services.repos.settings,
          services.vault,
        )
        if (!cancelled) {
          setBackupReminderActive(status.active)
        }
      } catch {
        if (!cancelled) {
          setBackupReminderActive(false)
        }
      }
    }
    void refreshReminder()
    const unsubscribe = services.sync.subscribe((message) => {
      if (
        message.type === 'accounts' ||
        message.type === 'deleted' ||
        message.type === 'sync'
      ) {
        void refreshReminder()
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [accounts.length, services, vaultStatus?.locked])

  useEffect(() => {
    if (
      !online ||
      selectedAccount === null ||
      selectedProfile === null ||
      vaultStatus?.locked === true
    ) {
      return
    }
    const key = `${selectedAccount.id}|${selectedProfile.id}|${profileVersion}`
    if (
      initialRefresh.current !== key &&
      balance.freshness !== 'loading'
    ) {
      initialRefresh.current = key
      // Opening the wallet, unlocking, or switching account/profile refreshes
      // the balance from the node immediately, even when a cached value is
      // already visible. The cache stays on screen until the new read lands.
      void Promise.all([
        refreshRef.current(),
        checkConnection(selectedProfile),
      ])
    }
    const refreshIfVisible = () => {
      if (document.visibilityState !== 'visible') {
        return
      }
      void Promise.all([
        refreshRef.current(),
        selectedProfile === null
          ? Promise.resolve()
          : checkConnection(selectedProfile),
      ])
    }
    const timer = window.setInterval(refreshIfVisible, 60_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshIfVisible()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [
    balance.freshness,
    checkConnection,
    online,
    profileVersion,
    selectedAccount,
    selectedProfile,
    vaultStatus?.locked,
  ])

  const loading = balance.freshness === 'loading'
  const spendableKnown =
    balance.componentsKnown === true && balance.spendableAmount !== null
  const balanceKnown = balance.balanceAmount !== null
  const showBalanceSkeleton = useDelayedFlag(loading && !balanceKnown)
  const showActivitySkeleton = useDelayedFlag(walletActivity.loading)
  const recentActivity = walletActivity.items.slice(0, RECENT_LIMIT)

  // Home shows the balance and the connection behind it, so the header
  // refresh reloads both. A failed payment recovery is retried first, since
  // balances stay unknown until it succeeds.
  const runRefresh = useCallback(async () => {
    if (reconciliationError !== null) {
      await retryReconciliation()
    }
    await refreshRef.current()
    if (selectedProfile !== null) {
      await checkConnection(selectedProfile)
    }
  }, [checkConnection, reconciliationError, retryReconciliation, selectedProfile])

  useViewRefresh(
    'home',
    selectedAccount === null
      ? null
      : {
          label: 'Refresh balance',
          run: runRefresh,
          busy: balance.refreshing || nodeConnection === 'checking',
        },
  )

  if (selectedAccount === null) {
    return (
      <div className="py-8">
        <h2 className="text-[24px] font-semibold tracking-[-0.02em]">
          Your wallet is ready
        </h2>
        <p className="mt-2 max-w-md text-[14px] leading-6 text-muted">
          Add an account to see a balance and receive ɛ.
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

  const accountAddress = selectedAccount.address
  const fetchedAt = balance.fetchedAt
  const fetchedTime = fetchedAt === null ? null : Date.parse(fetchedAt)
  const staleByTime =
    fetchedTime !== null && now - fetchedTime > BALANCE_STALE_AFTER_MS
  const serviceIssue =
    nodeConnection === 'unreachable' || nodeConnection === 'incompatible'
  const showError = !online || serviceIssue || balance.error !== null
  const hasFunds =
    balanceKnown && BigInt(balance.balanceAmount ?? '0') > 0n
  const mempoolSpentShown =
    balance.mempoolSpentAmount !== null &&
    BigInt(balance.mempoolSpentAmount) > 0n
  const unsupportedShown =
    balance.unsupportedAmount !== null &&
    BigInt(balance.unsupportedAmount) > 0n
  const spendableUnavailable =
    balanceKnown && !spendableKnown && balance.freshness !== 'loading'
  const balanceTone =
    showError || balance.freshness === 'stale' || !spendableKnown
      ? 'warning'
      : 'accent'
  const errorMessage = !online
    ? 'You’re offline. Showing the last known balance.'
    : nodeConnection === 'unreachable'
      ? "Can't reach the wallet service."
      : nodeConnection === 'incompatible'
        ? 'The wallet service sent an unexpected response.'
        : balance.error

  async function copyOwnAddress(): Promise<void> {
    try {
      await copyAddress(accountAddress)
      setCopyMessage('Address copied.')
    } catch {
      setCopyMessage('The address could not be copied.')
    }
  }

  return (
    <div className="grid gap-7">
      <TransactionDetailDialog item={detail} onClose={() => setDetail(null)} />

      {backupReminderActive && !backupDismissed ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-line bg-surface px-3.5 py-3">
          <div className="min-w-0">
            <p className="text-[13px] font-medium">Back up your wallet</p>
            <p className="mt-0.5 hidden text-[12px] leading-5 text-muted sm:block">
              Save an encrypted copy you can restore later.
            </p>
          </div>
          <div className="flex items-center gap-1">
            <a
              href="#/settings"
              className="inline-flex min-h-11 items-center rounded-[8px] border border-control-line px-3 text-[13px] font-medium text-ink hover:bg-surface-muted"
            >
              Back up
            </a>
            <button
              type="button"
              aria-label="Dismiss backup reminder"
              onClick={() => setBackupDismissed(true)}
              className="grid size-11 place-items-center rounded-[8px] text-muted hover:bg-surface-muted hover:text-ink"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        </div>
      ) : null}

      {nodeConnection === 'mismatch' ? (
        <div className="rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
          <p className="font-medium">Network mismatch</p>
          <p className="mt-0.5">
            This node reports a different network than this profile expects.
            Balances and sending are blocked until you reconnect to the expected
            network or choose a matching profile in Settings.
          </p>
        </div>
      ) : nodeConnection === 'unbound' ||
        (selectedProfile !== null &&
          selectedProfile.network === undefined) ? (
        <div className="rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
          <p className="font-medium">Network not confirmed</p>
          <p className="mt-0.5">
            This profile&rsquo;s network is not confirmed. Go to Settings and
            choose Confirm network before reading balances or sending.
          </p>
        </div>
      ) : nodeConnection === 'syncing' || nodeSyncing ? (
        <div className="rounded-[10px] border border-line bg-surface px-3.5 py-3 text-[13px] leading-5 text-muted">
          The node is syncing. Balances may lag until it reaches the chain tip,
          and sending is paused until sync finishes.
        </div>
      ) : null}

      <section aria-labelledby="home-balance-heading">
        <div className="flex items-center justify-between gap-3">
          <h2
            id="home-balance-heading"
            className="text-[13px] font-medium text-muted"
          >
            Spendable balance
          </h2>
          <button
            type="button"
            onClick={() => {
              void copyOwnAddress()
            }}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-[8px] px-2 text-[12px] text-muted transition-colors hover:text-ink"
            aria-label={`Copy address ${shortAddress(selectedAccount.address)}`}
          >
            {shortAddress(selectedAccount.address)}
            <Icon name="copy" size={13} />
          </button>
        </div>

        <div
          data-testid="home-balance-amount"
          className="mt-2 min-h-[56px] balance-in"
          aria-busy={loading}
        >
          {showBalanceSkeleton ? (
            <BalanceSkeleton />
          ) : spendableKnown ? (
            <div key={balance.spendableAmount ?? 'none'} className="balance-swap">
              <Amount
                micro={balance.spendableAmount}
                size="hero"
                tone={balanceTone}
              />
            </div>
          ) : spendableUnavailable ? (
            <div className="balance-in">
              <p
                className="text-[28px] leading-9 font-semibold tracking-[-0.02em] text-warning"
                aria-label="Spendable balance unavailable"
              >
                Spendable unavailable
              </p>
              <p className="mt-1 text-[13px] leading-5 text-muted">
                Refresh at the top of the screen to verify this balance after
                the wallet update.
              </p>
            </div>
          ) : (
            <div className="balance-in">
              <p
                className="text-[28px] leading-9 font-semibold tracking-[-0.02em] text-warning"
                aria-label="Balance unavailable"
              >
                Balance unavailable
              </p>
              <p className="mt-1 text-[13px] leading-5 text-muted">
                {balance.freshness === 'unknown'
                  ? 'Refresh at the top of the screen to load your balance.'
                  : 'Reading the balance…'}
              </p>
            </div>
          )}
        </div>

        {balanceKnown ? (
          <dl
            data-testid="home-balance-components"
            className="mt-4 grid gap-1.5 border-t border-line pt-3 text-[13px] leading-5"
          >
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted">Balance</dt>
              <dd>
                <Amount micro={balance.balanceAmount} size="body" />
              </dd>
            </div>
            {mempoolSpentShown ? (
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-muted">
                  Committed to pending payments
                </dt>
                <dd>
                  <Amount micro={balance.mempoolSpentAmount} size="body" />
                </dd>
              </div>
            ) : null}
            {unsupportedShown ? (
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-muted">
                  In outputs this wallet cannot spend
                </dt>
                <dd>
                  <Amount micro={balance.unsupportedAmount} size="body" />
                </dd>
              </div>
            ) : null}
            {spendableUnavailable ? (
              <div>
                <dt className="sr-only">Spendable status</dt>
                <dd className="text-warning">
                  Spendable balance is unavailable until the next refresh.
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
          {fetchedAt === null ? (
            <span>Not updated yet</span>
          ) : (
            <span
              className={staleByTime && !showError ? 'text-warning' : undefined}
              title={formatExactTime(fetchedAt)}
            >
              Updated <RelativeTime value={fetchedAt} now={now} />
            </span>
          )}
        </div>

        {showError ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
            <span aria-hidden="true" className="size-2 rounded-full bg-current" />
            {errorMessage}
          </div>
        ) : null}

        {copyMessage === null ? null : (
          <p role="status" className="mt-2 text-[12px] text-muted">
            {copyMessage}
          </p>
        )}

        <div className="mt-5 grid grid-cols-2 gap-2">
          <a
            href="#/send"
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-[10px] bg-accent px-4 text-[15px] font-semibold text-accent-ink transition-colors hover:bg-accent/90"
          >
            <Icon name="arrow-up-right" size={17} />
            Send
          </a>
          <a
            href="#/receive"
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-[10px] border border-control-line bg-surface px-4 text-[15px] font-semibold text-ink transition-colors hover:bg-surface-muted"
          >
            <Icon name="arrow-down-left" size={17} />
            Receive
          </a>
        </div>
      </section>

      <section aria-labelledby="home-activity-heading">
        <div className="flex items-end justify-between gap-3">
          <h2
            id="home-activity-heading"
            className="text-[15px] font-medium text-ink"
          >
            Recent activity
          </h2>
          <a
            href="#/activity"
            className="inline-flex min-h-11 items-center px-2 text-[13px] font-medium text-muted underline-offset-2 hover:text-ink hover:underline"
          >
            View all
          </a>
        </div>

        {showActivitySkeleton ? (
          <div className="skeleton-fade mt-2" aria-hidden="true">
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="flex items-center gap-3 border-b border-line py-3"
              >
                <span className="skeleton size-[34px] rounded-[9px]" />
                <span className="grid flex-1 gap-1.5">
                  <span className="skeleton h-3.5 w-36 rounded" />
                  <span className="skeleton h-3 w-24 rounded" />
                </span>
                <span className="skeleton h-4 w-16 rounded" />
              </div>
            ))}
          </div>
        ) : walletActivity.error !== null ? (
          <div className="mt-2 border-b border-line py-3">
            <p className="text-[13px] text-muted">
              Activity unavailable. Refresh at the top of the screen to try
              again.
            </p>
          </div>
        ) : recentActivity.length === 0 ? (
          <div className="mt-3 rounded-[12px] border border-dashed border-line px-4 py-6 text-center">
            <span className="mx-auto grid size-10 place-items-center rounded-full bg-surface-muted text-muted">
              <Icon
                name={hasFunds ? 'arrow-up-right' : 'arrow-down-left'}
                size={18}
              />
            </span>
            <p className="mt-3 text-[14px] font-medium">
              {hasFunds ? 'No activity yet' : 'Receive your first ɛ'}
            </p>
            <p className="mx-auto mt-1 max-w-xs text-[12px] leading-5 text-muted">
              {hasFunds
                ? 'Payments you send and receive will appear here.'
                : 'Share your address. Money in and out will appear here.'}
            </p>
            {hasFunds ? null : (
              <a
                href="#/receive"
                className="mt-4 inline-flex min-h-11 items-center rounded-[9px] border border-control-line px-3 text-[13px] font-medium text-ink hover:bg-surface-muted"
              >
                Show my address
              </a>
            )}
          </div>
        ) : (
          <ul className="mt-1">
            {recentActivity.map((item, index) => (
              <ActivityRow
                key={item.id}
                item={item}
                index={index}
                onSelect={() => setDetail(item)}
              />
            ))}
          </ul>
        )}
      </section>

      {advancedMode ? (
        <section aria-labelledby="home-advanced-heading" className="pb-2">
          <h2
            id="home-advanced-heading"
            className="text-[13px] font-medium text-muted"
          >
            Advanced
          </h2>
          <details className="mt-2 rounded-[10px] border border-line">
            <summary className="min-h-11 cursor-pointer px-3.5 py-3 text-[13px] font-medium">
              Connection and cache details
            </summary>
            <dl className="grid gap-2 border-t border-line px-3.5 py-3 text-[12px]">
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Status</dt>
                <dd>{nodeConnection}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Profile</dt>
                <dd>{selectedProfile?.name ?? 'None'}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Tip height</dt>
                <dd className="tabular-nums">
                  {nodeInfo === null ? 'Not loaded' : nodeInfo.tip_height.toString()}
                </dd>
              </div>
              {nodeError === null ? null : (
                <div>
                  <dt className="text-muted">Last error</dt>
                  <dd className="text-warning">{nodeError}</dd>
                </div>
              )}
              {reconciliationError === null ? null : (
                <div>
                  <dt className="text-muted">Recovery</dt>
                  <dd className="text-danger">{reconciliationError}</dd>
                </div>
              )}
            </dl>
          </details>
        </section>
      ) : null}
    </div>
  )
}
