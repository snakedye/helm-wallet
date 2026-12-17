import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useApp } from '../../app/appContext'
import { AddressMark } from '../../app/AddressMark'
import { Amount } from '../../app/Amount'
import { Icon } from '../../app/icons'
import { formatExactTime } from '../../app/time'
import { useDialogFocus } from '../../app/useDialogFocus'
import { ZERO_ADDRESS_DATA, formatPaymentAddress } from '../../lib/helm/address'
import { HelmClient } from '../../lib/helm/client'
import { isHelmAbortError, isHelmHttpError } from '../../lib/helm/errors'
import { tryWireHex } from '../../lib/helm/hex'
import type { BoundNodeProfile, Hex32, NodeProfile } from '../../lib/helm/types'
import { readBoundNodeInfo } from '../../lib/workflows/wallet'
import { copyAddress } from '../receive/copyAddress'
import { DetailRow, MonoValue, Notice, PendingPill } from './ActivityUi'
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

type SettlementTarget = { profile: BoundNodeProfile; txHash: Hex32 }
type SettlementContext = {
  revised: boolean
  scope: string
  guardKey: string
  target: SettlementTarget | null
}
type SettlementUnavailableReason =
  'noncanonical' | 'conflict' | 'missing' | 'failed'
type SettlementStateBase = {
  requestKey: string
  scope: string
  guardKey: string
}
type SettlementState = SettlementStateBase &
  (
    | { status: 'idle' | 'loading' }
    | { status: 'canonical'; confirmations: bigint; creditedWork: bigint }
    | { status: 'unavailable'; reason: SettlementUnavailableReason }
  )
const NO_SETTLEMENT: SettlementContext = {
  revised: false,
  scope: '',
  guardKey: '',
  target: null,
}
const IDLE_SETTLEMENT: SettlementState = {
  status: 'idle',
  requestKey: '',
  scope: '',
  guardKey: '',
}

const unavailableSettlement = (
  requestKey: string,
  scope: string,
  guardKey: string,
  reason: SettlementUnavailableReason,
): SettlementState => ({
  status: 'unavailable',
  requestKey,
  scope,
  guardKey,
  reason,
})

function visibleSettlement(
  settlement: SettlementState,
  openKey: string | null,
  context: SettlementContext,
): SettlementState | null {
  if (!context.revised || openKey === null) return null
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

const canonicalTransactionHash = (value: unknown): Hex32 | undefined =>
  tryWireHex(value, 32, 'transaction hash')

function parseConfirmations(value: string): bigint | undefined {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) return undefined
  try {
    return BigInt(value)
  } catch {
    return undefined
  }
}

const profileScope = (profile: BoundNodeProfile | undefined): string =>
  profile === undefined
    ? ''
    : `${profile.id}|${profile.baseUrl}|${profile.network.networkId}|${profile.network.genesisHash}`

const settlementTarget = (
  profile: BoundNodeProfile | undefined,
  txHash: Hex32 | undefined,
): SettlementTarget | null =>
  profile !== undefined && txHash !== undefined ? { profile, txHash } : null

function makeSettlementContext(
  prefix: string,
  profileId: string | undefined,
  networkId: string | undefined,
  txHash: Hex32 | undefined,
  profile: BoundNodeProfile | undefined,
  state: string,
): SettlementContext {
  const scope = `${prefix}|${profileId ?? ''}|${networkId ?? ''}|${txHash ?? ''}|${profileScope(profile)}`
  return {
    revised: true,
    scope,
    guardKey: `${scope}|${state}`,
    target: settlementTarget(profile, txHash),
  }
}

function settlementContextFor(
  item: WalletActivityItem | null,
  profiles: readonly NodeProfile[],
  reorgObserved = false,
): SettlementContext {
  if (item === null || item.kind === 'mempool') return NO_SETTLEMENT
  if (item.kind === 'sent') {
    const record = item.record
    if (isLegacyActivityRecord(record)) return NO_SETTLEMENT
    const txHash = canonicalTransactionHash(record.transactionHash)
    const profile = resolveOriginatingBoundProfile(
      record.nodeProfileId,
      record.networkId,
      profiles,
    )
    return makeSettlementContext(
      'sent',
      record.nodeProfileId,
      record.networkId,
      txHash,
      profile,
      `${record.status}|${reorgObserved ? 'reorg' : 'stable'}`,
    )
  }
  if (item.legacy || canonicalNetworkId(item.networkId) === undefined)
    return NO_SETTLEMENT
  const txHash = canonicalTransactionHash(item.txHash)
  const profile = resolveOriginatingBoundProfile(
    item.nodeProfileId,
    item.networkId,
    profiles,
  )
  return makeSettlementContext(
    'received',
    item.nodeProfileId,
    item.networkId,
    txHash,
    profile,
    `${item.current ? 'current' : 'spent'}|${item.outputIndex}`,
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
  const open = item !== null
  const openKey = item === null ? null : `${item.kind}|${item.id}`
  const confirmationHistoryRef = useRef({
    key: null as string | null,
    count: null as bigint | null,
    reorg: false,
  })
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
    const dropped =
      sameItem &&
      sentConfirmations !== null &&
      previous.count !== null &&
      sentConfirmations < previous.count
    const warned =
      sentRecordForGuard !== null &&
      app.reorgWarningIds.includes(sentRecordForGuard.id)
    confirmationHistoryRef.current = {
      key: openKey,
      count: sentConfirmations,
      reorg: (sameItem && previous.reorg) || dropped || warned,
    }
  }
  const reorgObserved = confirmationHistoryRef.current.reorg
  const settlementContext = settlementContextFor(
    item,
    app.profiles,
    reorgObserved,
  )
  const { scope: contextScope, guardKey: contextGuardKey } = settlementContext
  const contextRef = useRef(settlementContext)
  contextRef.current = settlementContext
  const [settlement, setSettlement] = useState<SettlementState>(IDLE_SETTLEMENT)
  const activeRef = useRef<{
    token: number
    guardKey: string
    controller: AbortController
  } | null>(null)
  const tokenRef = useRef(0)

  useEffect(() => {
    if (openKey === null) {
      setSettlement(IDLE_SETTLEMENT)
      return
    }
    const requestKey = openKey
    const { target, scope, guardKey } = contextRef.current
    const token = ++tokenRef.current
    const controller = new AbortController()
    if (target === null) {
      setSettlement(
        unavailableSettlement(requestKey, scope, guardKey, 'missing'),
      )
      return () => controller.abort()
    }
    activeRef.current = { token, guardKey, controller }
    setSettlement({ status: 'loading', requestKey, scope, guardKey })
    let cancelled = false
    const current = () =>
      !cancelled &&
      !controller.signal.aborted &&
      activeRef.current?.token === token &&
      contextRef.current.guardKey === guardKey
    void Promise.resolve().then(async () => {
      if (!current()) return
      try {
        const client = new HelmClient({ nodeUrl: target.profile.baseUrl })
        await readBoundNodeInfo(client, target.profile, {
          signal: controller.signal,
          allowSyncing: true,
        })
        if (!current()) return
        const result = await client.getTransactionSettlement(target.txHash, {
          signal: controller.signal,
        })
        if (!current()) return
        activeRef.current = null
        setSettlement(
          result.canonical
            ? {
                status: 'canonical',
                requestKey,
                scope,
                guardKey,
                confirmations: result.confirmations,
                creditedWork: result.credited_work,
              }
            : unavailableSettlement(
                requestKey,
                scope,
                guardKey,
                'noncanonical',
              ),
        )
      } catch (error) {
        if (!current() || isHelmAbortError(error)) return
        activeRef.current = null
        setSettlement(
          unavailableSettlement(
            requestKey,
            scope,
            guardKey,
            isHelmHttpError(error) && error.status === 404
              ? 'missing'
              : 'failed',
          ),
        )
      }
    })
    return () => {
      cancelled = true
      controller.abort()
      if (activeRef.current?.token === token) activeRef.current = null
    }
  }, [openKey])

  useEffect(() => {
    if (openKey === null) return
    const active = activeRef.current
    if (active !== null) {
      if (active.guardKey === contextGuardKey) return
      active.controller.abort()
      activeRef.current = null
      setSettlement(
        unavailableSettlement(
          openKey,
          contextScope,
          contextGuardKey,
          'conflict',
        ),
      )
      return
    }
    setSettlement((current) => {
      if (current.requestKey !== openKey) return current
      if (
        current.scope === contextScope &&
        current.guardKey === contextGuardKey
      )
        return current
      return unavailableSettlement(
        openKey,
        contextScope,
        contextGuardKey,
        'conflict',
      )
    })
  }, [openKey, contextGuardKey, contextScope])

  const panelRef = useDialogFocus(open, onClose, closeRef)
  if (item === null) return null
  const mempool = item.kind === 'mempool' ? item : null
  const sentRecord = item.kind === 'sent' ? item.record : null
  const received = item.kind === 'received' ? item : null
  const sent = sentRecord !== null || mempool?.direction === 'sent'
  const legacy =
    received !== null
      ? received.legacy || canonicalNetworkId(received.networkId) === undefined
      : sentRecord !== null && isLegacyActivityRecord(sentRecord)
  const status = sentRecord?.status ?? null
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
    sentRecord !== null || mempool !== null
      ? formatPaymentAddress({
          data:
            sentRecord?.recipientData ??
            mempool?.recipientData ??
            ZERO_ADDRESS_DATA,
          address: sentRecord?.recipient ?? mempool?.address ?? '',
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
  const label =
    mempool !== null
      ? sent
        ? 'Pending payment'
        : 'Pending incoming funds'
      : sent
        ? 'Sent payment'
        : 'Received funds'

  const rows: Array<[string, ReactNode]> = [
    ['Direction', sent ? 'Sent from this wallet' : 'Received by this wallet'],
    [
      'Amount',
      <Amount micro={amount} size="small" sign={sent ? 'minus' : 'plus'} />,
    ],
  ]
  if (sent) {
    rows.push(
      ['Fee', <Amount micro={fee} size="small" tone="muted" />],
      ['Total', <Amount micro={BigInt(amount) + BigInt(fee)} size="small" />],
      ['From', account?.name ?? accountId ?? 'Unknown account'],
      ['To', <MonoValue>{paymentAddress}</MonoValue>],
    )
  } else {
    rows.push(
      ['Account', accountName],
      ['Address', <MonoValue>{address}</MonoValue>],
    )
    if (received !== null)
      rows.push([
        'Output',
        <span className="tabular-nums">{received.outputIndex}</span>,
      ])
    if (mempool !== null)
      rows.push(['Fee', <Amount micro={fee} size="small" tone="muted" />])
  }
  if (sent && mempool !== null) {
    rows.push(['Seen', formatExactTime(mempool.at)])
  } else if (sent && sentRecord !== null) {
    rows.push(
      ['Created', formatExactTime(sentRecord.createdAt)],
      ['Last updated', formatExactTime(sentRecord.updatedAt)],
    )
    if (sentRecord.status === 'confirmed' && canonicalSettlement === null) {
      rows.push([
        'Confirmations',
        <span className="tabular-nums">{sentRecord.confirmations}</span>,
      ])
    }
  } else {
    rows.push([
      mempool === null ? 'First seen' : 'Seen',
      formatExactTime(observedAt),
    ])
  }
  if (settlementContext.revised && currentSettlement !== null) {
    if (canonicalSettlement !== null) {
      rows.push([
        'Confirmations',
        <span className="tabular-nums">
          {canonicalSettlement.confirmations.toString()}
        </span>,
      ])
    }
    rows.push([
      'Credited work',
      canonicalSettlement !== null ? (
        <span className="font-mono text-[12px] leading-5 break-all tabular-nums">
          {canonicalSettlement.creditedWork.toString()}
        </span>
      ) : currentSettlement.status === 'unavailable' ? (
        <span className="text-muted">Unavailable</span>
      ) : (
        <span role="status" className="text-muted">
          Checking settlement…
        </span>
      ),
    ])
  }
  if (app.advancedMode && profileId !== null)
    rows.push(['Node', profile?.name ?? profileId])
  rows.push(['Transaction hash', <HashValue value={transactionHash} />])

  const statusLine =
    mempool !== null || (status !== null && isPending(status)) ? (
      <PendingPill roomy />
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
    )

  return createPortal(
    <div
      className="fixed inset-0 z-50 grid place-items-end bg-ink/40 p-0 sm:place-items-center sm:p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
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
            <p className="text-[12px] font-medium text-muted">{label}</p>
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
          {statusLine}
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
          {rows.map(([rowLabel, value]) => (
            <DetailRow key={rowLabel} label={rowLabel}>
              {value}
            </DetailRow>
          ))}
        </dl>
        {mempool === null ? null : (
          <Notice>
            {sent
              ? 'This payment is waiting in the node mempool. It is not confirmed yet; do not send it again while it waits.'
              : 'This incoming transaction is waiting in the node mempool. It is not confirmed and is not part of your balance yet.'}
          </Notice>
        )}
        {sentRecord?.status === 'submission_unknown' ? (
          <Notice>
            The service did not confirm this payment. Do not send it again.
            Check with the recipient before retrying.
          </Notice>
        ) : null}
        {sentRecord?.status === 'orphaned' ? (
          <Notice>
            This payment is not on the canonical chain. It may have been
            reorganized out. Do not resend it until the activity status is
            clear.
          </Notice>
        ) : null}
        {sentRecord?.status === 'rejected' &&
        sentRecord.failureMessage !== undefined ? (
          <Notice tone="danger">{sentRecord.failureMessage}</Notice>
        ) : null}
        {reorgWarning && sentRecord?.status !== 'orphaned' ? (
          <Notice>
            The confirmation count went down. The payment may have been
            reorganized.
          </Notice>
        ) : null}
        {received === null ? null : (
          <p className="mt-4 text-[12px] leading-5 text-muted">
            Helm exposes current unspent outputs, not full history. “First seen”
            is when this wallet observed the funds, not the original payment
            time.
          </p>
        )}
      </div>
    </div>,
    document.body,
  )
}
