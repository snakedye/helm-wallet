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
import { HelmClient } from '../../lib/helm/client'
import { isHelmAbortError, isHelmHttpError } from '../../lib/helm/errors'
import { tryWireHex } from '../../lib/helm/hex'
import type {
  BoundNodeProfile,
  Hex32,
  NodeProfile,
} from '../../lib/helm/types'
import { readBoundNodeInfo } from '../../lib/workflows/wallet'
import { copyAddress } from '../receive/copyAddress'
import {
  LEGACY_NETWORK_LABEL,
  STATUS_CLASS,
  STATUS_TEXT,
  canonicalNetworkId,
  isLegacyActivityRecord,
  isPending,
  resolveOriginatingBoundProfile,
} from './status'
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

interface SettlementTarget {
  profile: BoundNodeProfile
  txHash: Hex32
}

interface SettlementContext {
  revised: boolean
  scope: string
  guardKey: string
  target: SettlementTarget | null
}

type SettlementUnavailableReason =
  | 'noncanonical'
  | 'conflict'
  | 'missing'
  | 'failed'

interface SettlementStateBase {
  requestKey: string
  scope: string
  guardKey: string
}

type SettlementState =
  | ({ status: 'idle' } & SettlementStateBase)
  | ({ status: 'loading' } & SettlementStateBase)
  | ({
      status: 'canonical'
      confirmations: bigint
      creditedWork: bigint
    } & SettlementStateBase)
  | ({
      status: 'unavailable'
      reason: SettlementUnavailableReason
    } & SettlementStateBase)

function unavailableSettlement(
  requestKey: string,
  scope: string,
  guardKey: string,
  reason: SettlementUnavailableReason,
): SettlementState {
  return { status: 'unavailable', requestKey, scope, guardKey, reason }
}

function visibleSettlement(
  settlement: SettlementState,
  openKey: string | null,
  context: SettlementContext,
): SettlementState | null {
  if (!context.revised || openKey === null) {
    return null
  }
  if (settlement.requestKey !== openKey) {
    return {
      status: 'loading',
      requestKey: openKey,
      scope: context.scope,
      guardKey: context.guardKey,
    }
  }
  if (
    settlement.scope !== context.scope ||
    settlement.guardKey !== context.guardKey
  ) {
    return unavailableSettlement(
      openKey,
      context.scope,
      context.guardKey,
      'conflict',
    )
  }
  return settlement
}

function canonicalTransactionHash(value: unknown): Hex32 | undefined {
  return tryWireHex(value, 32, 'transaction hash')
}

function parseConfirmations(value: string): bigint | undefined {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) {
    return undefined
  }
  try {
    return BigInt(value)
  } catch {
    return undefined
  }
}

function profileScope(profile: BoundNodeProfile | undefined): string {
  return profile === undefined
    ? ''
    : `${profile.id}|${profile.baseUrl}|${profile.network.networkId}|${profile.network.genesisHash}`
}

function settlementTarget(
  profile: BoundNodeProfile | undefined,
  txHash: Hex32 | undefined,
): SettlementTarget | null {
  return profile !== undefined && txHash !== undefined
    ? { profile, txHash }
    : null
}

function settlementContextFor(
  item: WalletActivityItem | null,
  profiles: readonly NodeProfile[],
  reorgObserved = false,
): SettlementContext {
  if (item === null || item.kind === 'mempool') {
    return { revised: false, scope: '', guardKey: '', target: null }
  }
  if (item.kind === 'sent') {
    const record = item.record
    if (isLegacyActivityRecord(record)) {
      return { revised: false, scope: '', guardKey: '', target: null }
    }
    const txHash = canonicalTransactionHash(record.transactionHash)
    const profile = resolveOriginatingBoundProfile(
      record.nodeProfileId,
      record.networkId,
      profiles,
    )
    const scope = `sent|${record.nodeProfileId}|${record.networkId ?? ''}|${txHash ?? ''}|${profileScope(profile)}`
    return {
      revised: true,
      scope,
      guardKey: `${scope}|${record.status}|${reorgObserved ? 'reorg' : 'stable'}`,
      target: settlementTarget(profile, txHash),
    }
  }
  if (item.legacy || canonicalNetworkId(item.networkId) === undefined) {
    return { revised: false, scope: '', guardKey: '', target: null }
  }
  const txHash = canonicalTransactionHash(item.txHash)
  const profile = resolveOriginatingBoundProfile(
    item.nodeProfileId,
    item.networkId,
    profiles,
  )
  const scope = `received|${item.nodeProfileId ?? ''}|${item.networkId ?? ''}|${txHash ?? ''}|${profileScope(profile)}`
  return {
    revised: true,
    scope,
    guardKey: `${scope}|${item.current ? 'current' : 'spent'}|${item.outputIndex}`,
    target: settlementTarget(profile, txHash),
  }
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
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const open = item !== null
  const openKey = item === null ? null : `${item.kind}|${item.id}`
  const confirmationHistoryRef = useRef<{
    key: string | null
    count: bigint | null
    reorg: boolean
  }>({ key: null, count: null, reorg: false })
  const sentRecordForGuard =
    item !== null && item.kind === 'sent' ? item.record : null
  const sentConfirmations =
    sentRecordForGuard === null
      ? null
      : (parseConfirmations(sentRecordForGuard.confirmations) ?? null)
  if (openKey === null) {
    confirmationHistoryRef.current = { key: null, count: null, reorg: false }
  } else {
    const previous = confirmationHistoryRef.current
    const sameItem = previous.key === openKey
    let reorg = sameItem ? previous.reorg : false
    if (
      sameItem &&
      sentConfirmations !== null &&
      previous.count !== null &&
      sentConfirmations < previous.count
    ) {
      reorg = true
    }
    if (
      sentRecordForGuard !== null &&
      app.reorgWarningIds.includes(sentRecordForGuard.id)
    ) {
      reorg = true
    }
    confirmationHistoryRef.current = {
      key: openKey,
      count: sentConfirmations,
      reorg,
    }
  }
  const reorgObserved = confirmationHistoryRef.current.reorg
  const settlementContext = settlementContextFor(
    item,
    app.profiles,
    reorgObserved,
  )
  const settlementTargetRef = useRef<SettlementTarget | null>(null)
  const settlementScopeRef = useRef('')
  const settlementGuardRef = useRef('')
  settlementTargetRef.current = settlementContext.target
  settlementScopeRef.current = settlementContext.scope
  settlementGuardRef.current = settlementContext.guardKey

  const [settlement, setSettlement] = useState<SettlementState>({
    status: 'idle',
    requestKey: '',
    scope: '',
    guardKey: '',
  })
  const activeSettlementRef = useRef<{
    token: number
    guardKey: string
    controller: AbortController
  } | null>(null)
  const settlementTokenRef = useRef(0)

  useEffect(() => {
    if (openKey === null) {
      setSettlement({
        status: 'idle',
        requestKey: '',
        scope: '',
        guardKey: '',
      })
      return
    }
    const requestKey = openKey
    const target = settlementTargetRef.current
    const scope = settlementScopeRef.current
    const guardKey = settlementGuardRef.current
    const token = ++settlementTokenRef.current
    const controller = new AbortController()

    if (target === null) {
      setSettlement(
        unavailableSettlement(requestKey, scope, guardKey, 'missing'),
      )
      return () => {
        controller.abort()
      }
    }

    activeSettlementRef.current = { token, guardKey, controller }
    setSettlement({ status: 'loading', requestKey, scope, guardKey })
    let cancelled = false
    void Promise.resolve().then(async () => {
      if (cancelled || activeSettlementRef.current?.token !== token) {
        return
      }
      try {
        const client = new HelmClient({ nodeUrl: target.profile.baseUrl })
        await readBoundNodeInfo(client, target.profile, {
          signal: controller.signal,
          allowSyncing: true,
        })
        if (
          cancelled ||
          controller.signal.aborted ||
          activeSettlementRef.current?.token !== token ||
          settlementGuardRef.current !== guardKey
        ) {
          return
        }
        const result = await client.getTransactionSettlement(target.txHash, {
          signal: controller.signal,
        })
        if (
          cancelled ||
          controller.signal.aborted ||
          activeSettlementRef.current?.token !== token ||
          settlementGuardRef.current !== guardKey
        ) {
          return
        }
        activeSettlementRef.current = null
        if (result.canonical) {
          setSettlement({
            status: 'canonical',
            requestKey,
            scope,
            guardKey,
            confirmations: result.confirmations,
            creditedWork: result.credited_work,
          })
        } else {
          setSettlement(
            unavailableSettlement(requestKey, scope, guardKey, 'noncanonical'),
          )
        }
      } catch (error) {
        if (
          cancelled ||
          controller.signal.aborted ||
          activeSettlementRef.current?.token !== token ||
          settlementGuardRef.current !== guardKey ||
          isHelmAbortError(error)
        ) {
          return
        }
        activeSettlementRef.current = null
        setSettlement(
          unavailableSettlement(
            requestKey,
            scope,
            guardKey,
            isHelmHttpError(error) && error.status === 404 ? 'missing' : 'failed',
          ),
        )
      }
    })

    return () => {
      cancelled = true
      controller.abort()
      if (activeSettlementRef.current?.token === token) {
        activeSettlementRef.current = null
      }
    }
  }, [openKey])

  useEffect(() => {
    if (openKey === null) {
      return
    }
    const active = activeSettlementRef.current
    if (active !== null) {
      if (active.guardKey === settlementContext.guardKey) {
        return
      }
      active.controller.abort()
      activeSettlementRef.current = null
      setSettlement(
        unavailableSettlement(
          openKey,
          settlementContext.scope,
          settlementContext.guardKey,
          'conflict',
        ),
      )
      return
    }
    setSettlement((current) => {
      if (current.requestKey !== openKey) {
        return current
      }
      if (
        current.scope === settlementContext.scope &&
        current.guardKey === settlementContext.guardKey
      ) {
        return current
      }
      return unavailableSettlement(
        openKey,
        settlementContext.scope,
        settlementContext.guardKey,
        'conflict',
      )
    })
  }, [openKey, settlementContext.guardKey, settlementContext.scope])

  useEffect(() => {
    if (!open) {
      return
    }
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const timer = window.setTimeout(() => closeRef.current?.focus(), 0)
    const focusable = (): HTMLElement[] => {
      const panel = panelRef.current
      if (panel === null) {
        return []
      }
      return Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      )
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') {
        return
      }
      const items = focusable()
      const panel = panelRef.current
      if (items.length === 0 || panel === null) {
        event.preventDefault()
        panel?.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      const activeIndex =
        active instanceof HTMLElement ? items.indexOf(active) : -1
      const outside = activeIndex === -1
      if (event.shiftKey) {
        if (outside || activeIndex === 0) {
          event.preventDefault()
          last?.focus()
        }
        return
      }
      if (outside || activeIndex === items.length - 1) {
        event.preventDefault()
        first?.focus()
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
  let legacy = false
  if (received !== null) {
    legacy =
      received.legacy || canonicalNetworkId(received.networkId) === undefined
  } else if (sentRecord !== null) {
    legacy = isLegacyActivityRecord(sentRecord)
  }
  const status = sentRecord === null ? null : sentRecord.status
  const accountId = sentRecord?.accountId ?? mempool?.accountId ?? null
  const profileId =
    sentRecord?.nodeProfileId ??
    received?.nodeProfileId ??
    mempool?.nodeProfileId ??
    null
  const account =
    accountId === null
      ? null
      : (app.accounts.find((entry) => entry.id === accountId) ?? null)
  const profile =
    profileId === null
      ? null
      : (app.profiles.find((entry) => entry.id === profileId) ?? null)
  const reorgWarning =
    sentRecord !== null &&
    (app.reorgWarningIds.includes(sentRecord.id) || reorgObserved)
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
  const currentSettlement = visibleSettlement(
    settlement,
    openKey,
    settlementContext,
  )
  const canonicalSettlement =
    currentSettlement?.status === 'canonical' ? currentSettlement : null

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
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="transaction-detail-title"
        tabIndex={-1}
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

        <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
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
              {legacy
                ? LEGACY_NETWORK_LABEL
                : received?.current === true
                  ? 'In balance'
                  : 'Spent'}
            </span>
          ) : (
            <span className={STATUS_CLASS[status]}>{STATUS_TEXT[status]}</span>
          )}
          {legacy && sentRecord !== null ? (
            <>
              <span aria-hidden="true" className="text-muted">
                ·
              </span>
              <span className="text-muted">{LEGACY_NETWORK_LABEL}</span>
            </>
          ) : null}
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
                  {sentRecord.status === 'confirmed' &&
                  canonicalSettlement === null ? (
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
          {settlementContext.revised && currentSettlement !== null ? (
            <>
              {canonicalSettlement === null ? null : (
                <DetailRow label="Confirmations">
                  <span className="tabular-nums">
                    {canonicalSettlement.confirmations.toString()}
                  </span>
                </DetailRow>
              )}
              <DetailRow label="Credited work">
                {canonicalSettlement !== null ? (
                  <span className="font-mono text-[12px] leading-5 break-all tabular-nums">
                    {canonicalSettlement.creditedWork.toString()}
                  </span>
                ) : currentSettlement.status === 'unavailable' ? (
                  <span className="text-muted">Unavailable</span>
                ) : (
                  <span role="status" className="text-muted">
                    Checking settlement…
                  </span>
                )}
              </DetailRow>
            </>
          ) : null}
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
