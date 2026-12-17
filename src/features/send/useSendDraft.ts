import { useEffect, useMemo, useRef, useState } from 'react'

import type { AppContextValue } from '../../app/appContext'
import type { RecipientRecord } from '../../lib/storage/db'
import {
  useAccountBalance,
  type AccountBalance,
} from '../accounts/useAccountBalance'
import { HelmClient } from '../../lib/helm/client'
import {
  ZERO_ADDRESS_DATA,
  formatPaymentAddress,
  parsePaymentAddress,
} from '../../lib/helm/address'
import {
  amountUnitSymbol,
  formatAmount,
  formatAmountInput,
  parseAmount,
} from '../../lib/helm/units'
import {
  applySuggestedFee,
  feeForRate,
  type AppliedFee,
} from '../../lib/workflows/fees'
import {
  WalletWorkflowError,
  preparePayment,
} from '../../lib/workflows/wallet'
import {
  DEFAULT_SWEEP_TTL_MS,
  UtxoSweepCache,
} from '../../lib/workflows/sweep-cache'
import type { PreparedPayment } from '../../lib/workflows/wallet'

export type SendField = 'recipient' | 'amount' | 'fee'

const NO_SAVED_RECIPIENTS: readonly RecipientRecord[] = []

interface ParsedFee {
  ok: true
  micro: bigint
  normalized: string
}

interface FeeError {
  ok: false
  message: string
}

function parseFeeAmount(
  value: string,
  unit: 'helm' | 'micro',
): ParsedFee | FeeError {
  if (value.trim().length === 0) {
    return { ok: true, micro: 0n, normalized: '' }
  }
  const parsed = parseAmount(value, unit)
  if (!parsed.ok) {
    if (parsed.code === 'ZERO') {
      return { ok: true, micro: 0n, normalized: '' }
    }
    return { ok: false, message: parsed.message }
  }
  return { ok: true, micro: parsed.micro, normalized: parsed.normalized }
}

export function sendErrorMessage(error: unknown): string {
  if (error instanceof WalletWorkflowError) {
    switch (error.code) {
      case 'NODE_UNREACHABLE':
        return "Can't reach the wallet service. Refresh, then review the payment again."
      case 'NODE_INCOMPATIBLE':
        return 'The wallet service sent an unexpected response. Refresh before sending.'
      case 'NODE_UNBOUND':
        return "Confirm this profile's network in Settings before sending."
      case 'NODE_MISMATCH':
        return 'The node reports a different network than this profile expects. Reconnect or choose a matching profile in Settings before sending.'
      case 'NODE_SYNCING':
        return 'The node is syncing. Sending is paused until it finishes.'
      case 'STORAGE_FAILURE':
        return 'The wallet could not read or save its local data.'
      case 'PREPARATION_DISABLED':
        return 'Refresh the balance at the top of the screen before sending.'
      case 'BALANCE_INVALIDATED':
        return 'Your balance changed while loading. Review the payment again.'
      case 'INVALID_PAYMENT':
      case 'PLAN_CHANGED':
      case 'PROFILE_CHANGED':
        return error.message
    }
  }
  if (error instanceof Error && error.message.length > 0) {
    return error.message
  }
  return 'The payment could not be prepared.'
}

interface StoredDraft {
  key: string
  prepared: PreparedPayment
}

export interface FeeTier {
  key: 'none' | 'min' | 'median' | 'suggested' | 'max'
  label: string
  rate: number
  micro: bigint
}

/** Rate used when the node reports no usable fee signal at all. */
const DEFAULT_FEE_RATE = 1

/**
 * The slider's stops. Rates are deduplicated; the suggested tier wins when a
 * node reports the same rate for several stops. A zero rate is always "No fee".
 * When the node leaves no room above the suggested rate, the wallet adds a
 * "Max" stop so the fee can still be raised as well as lowered.
 */
export function buildFeeTiers(applied: AppliedFee): FeeTier[] {
  const { estimate, vsize, fee } = applied
  const raw: FeeTier[] = [
    { key: 'none', label: 'No fee', rate: 0, micro: 0n },
    {
      key: 'min',
      label: 'Min',
      rate: estimate.min_fee_rate,
      micro: feeForRate(estimate.min_fee_rate, vsize),
    },
    {
      key: 'median',
      label: 'Median',
      rate: estimate.median_fee_rate,
      micro: feeForRate(estimate.median_fee_rate, vsize),
    },
    {
      key: 'max',
      label: 'Max',
      rate: estimate.max_fee_rate,
      micro: feeForRate(estimate.max_fee_rate, vsize),
    },
    {
      key: 'suggested',
      label: 'Suggested',
      rate: estimate.suggested_fee_rate,
      micro: fee,
    },
  ]

  const byRate = new Map<number, FeeTier>()
  for (const tier of raw) {
    if (tier.rate === 0) {
      if (!byRate.has(0)) {
        byRate.set(0, { key: 'none', label: 'No fee', rate: 0, micro: 0n })
      }
      continue
    }
    byRate.set(tier.rate, tier)
  }

  const highestRate = Math.max(...byRate.keys())
  if (highestRate <= estimate.suggested_fee_rate) {
    const doubled = highestRate > 0 ? highestRate * 2 : DEFAULT_FEE_RATE
    const rate = Number.isFinite(doubled) ? doubled : highestRate
    const label = [...byRate.values()].some((tier) => tier.key === 'max')
      ? 'High'
      : 'Max'
    byRate.set(rate, {
      key: 'max',
      label,
      rate,
      micro: feeForRate(rate, vsize),
    })
  }

  return [...byRate.values()].sort((left, right) => left.rate - right.rate)
}

export interface SendDraft {
  recipient: string
  amount: string
  fee: string
  setRecipient: (value: string) => void
  setAmount: (value: string) => void
  normalizeRecipient: () => boolean
  validateRecipient: () => boolean
  validateAmount: () => boolean
  validateFee: () => boolean
  maxAmount: bigint | null
  prepared: PreparedPayment | null
  reviewStale: boolean
  preparing: boolean
  refreshing: boolean
  error: string | null
  notice: string | null
  recipientError: string | null
  amountError: string | null
  feeError: string | null
  invalidField: SendField | null
  invalidFocusToken: number
  balance: AccountBalance
  canPrepare: boolean
  blockedReason: string | null
  recipientName: string | null
  suggestedFee: AppliedFee | null
  feeTiers: FeeTier[]
  feeTierIndex: number
  feeSuggestionError: string | null
  feeBusy: boolean
  setFeeTier: (index: number) => void
  refreshFeeSuggestion: () => void
  prepare: () => Promise<void>
  refreshNode: () => Promise<void>
  clearPrepared: () => void
  clearDraft: () => void
}

function savedLabel(
  saved: readonly RecipientRecord[],
  value: string,
): RecipientRecord | undefined {
  const needle = value.trim().toLowerCase()
  return needle.length === 0
    ? undefined
    : saved.find((record) => record.label.toLowerCase() === needle)
}

function recipientPayload(record: RecipientRecord): string {
  return formatPaymentAddress({
    data: record.data ?? ZERO_ADDRESS_DATA,
    address: record.address,
  })
}

function addressCommitment(value: string): string {
  try {
    return parsePaymentAddress(value, 'recipient').address
  } catch {
    return value
  }
}

export function useSendDraft(
  app: AppContextValue,
  savedRecipients: readonly RecipientRecord[] = NO_SAVED_RECIPIENTS,
): SendDraft {
  const {
    services,
    selectedAccount,
    selectedProfile,
    profileVersion,
    online,
    nodeConnection,
    nodeSyncing,
    vaultStatus,
    unit,
    reconciliationReady,
    reconciliationError,
  } = app

  const [recipient, setRecipientValue] = useState('')
  const [amount, setAmountValue] = useState('')
  const [fee, setFeeValue] = useState('')
  const [stored, setStored] = useState<StoredDraft | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [recipientError, setRecipientError] = useState<string | null>(null)
  const [amountError, setAmountError] = useState<string | null>(null)
  const [feeError, setFeeError] = useState<string | null>(null)
  const [invalidField, setInvalidField] = useState<SendField | null>(null)
  const [invalidFocusToken, setInvalidFocusToken] = useState(0)
  const [suggestedFee, setSuggestedFee] = useState<AppliedFee | null>(null)
  const [feeTiers, setFeeTiers] = useState<FeeTier[]>([])
  const [feeRate, setFeeRate] = useState<number | null>(null)
  const [feeSuggestionError, setFeeSuggestionError] = useState<string | null>(
    null,
  )
  const [feeRefreshToken, setFeeRefreshToken] = useState(0)
  const [feeBusy, setFeeBusy] = useState(false)
  const balance = useAccountBalance(
    selectedAccount,
    selectedProfile,
    profileVersion,
  )
  const balanceRef = useRef(balance)
  balanceRef.current = balance
  const feeTouchedRef = useRef(false)
  const feeRateRef = useRef<number | null>(null)
  feeRateRef.current = feeRate

  const accountId = selectedAccount?.id ?? null
  const profileId = selectedProfile?.id ?? null
  const prepareAbort = useRef<AbortController | null>(null)
  const feeAbort = useRef<AbortController | null>(null)
  const identityRef = useRef('')
  identityRef.current = `${accountId ?? ''}|${profileId ?? ''}|${profileVersion}`

  // One short-lived sweep shared by fee suggestion and review inside a single
  // draft. Cleared whenever the account, node profile, or its version changes so
  // a plan can never be built on another node's outputs.
  const sweepCacheRef = useRef<UtxoSweepCache | null>(null)
  if (sweepCacheRef.current === null) {
    sweepCacheRef.current = new UtxoSweepCache({
      ttlMs: DEFAULT_SWEEP_TTL_MS,
    })
  }
  const sweepIdentityRef = useRef(identityRef.current)
  if (sweepIdentityRef.current !== identityRef.current) {
    sweepIdentityRef.current = identityRef.current
    sweepCacheRef.current.clear()
  }

  useEffect(() => {
    return () => {
      prepareAbort.current?.abort()
      feeAbort.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (vaultStatus?.locked !== true) {
      return
    }
    prepareAbort.current?.abort()
    prepareAbort.current = null
    feeAbort.current?.abort()
    feeAbort.current = null
    setRecipientValue('')
    setAmountValue('')
    setFeeValue('')
    setStored(null)
    setError(null)
    setNotice(null)
    setRecipientError(null)
    setAmountError(null)
    setFeeError(null)
    setInvalidField(null)
    setSuggestedFee(null)
    setFeeTiers([])
    setFeeRate(null)
    setFeeSuggestionError(null)
    feeTouchedRef.current = false
  }, [vaultStatus?.locked])

  const unboundProfile =
    selectedProfile !== null && selectedProfile.network === undefined
  const blocked =
    nodeConnection !== 'ready' || nodeSyncing === true || unboundProfile

  const currentKey = `${accountId ?? ''}|${profileId ?? ''}|${profileVersion}|${recipient}|${amount}|${fee}`
  const prepared = stored?.key === currentKey ? stored.prepared : null
  const reviewStale = stored !== null && prepared === null
  const hasCache = balance.cachedBalance !== undefined
  const spendableBlocked =
    hasCache && balance.componentsKnown !== true
  const spendable =
    hasCache && balance.componentsKnown === true
      ? balance.spendableAmount
      : null
  const maxAmount = useMemo(() => {
    if (spendable === null) {
      return null
    }
    const parsedFee = parseFeeAmount(fee, unit)
    const remaining =
      BigInt(spendable) - (parsedFee.ok ? parsedFee.micro : 0n)
    return remaining > 0n ? remaining : 0n
  }, [fee, spendable, unit])
  const canPrepare = useMemo(
    () =>
      services !== null &&
      selectedAccount !== null &&
      selectedProfile !== null &&
      balance.canPrepare &&
      online &&
      !blocked &&
      !preparing &&
      recipient.trim().length > 0 &&
      amount.trim().length > 0,
    [
      amount,
      balance.canPrepare,
      blocked,
      online,
      preparing,
      recipient,
      selectedAccount,
      selectedProfile,
      services,
    ],
  )

  const blockedReason = useMemo(() => {
    if (selectedAccount === null) {
      return 'Add an account before sending.'
    }
    if (selectedProfile === null) {
      return 'Sending is unavailable until this wallet is connected.'
    }
    if (!online) {
      return "You're offline. Sending is paused until you reconnect."
    }
    if (nodeConnection === 'unbound' || unboundProfile) {
      return "Confirm this profile's network in Settings before sending."
    }
    if (nodeConnection === 'mismatch') {
      return 'The node reports a different network than this profile expects. Reconnect or choose a matching profile in Settings before sending.'
    }
    if (nodeConnection === 'syncing' || nodeSyncing === true) {
      return 'The node is syncing. Sending is paused until it finishes.'
    }
    if (nodeConnection === 'checking' || nodeConnection === 'idle') {
      return 'Checking the connection. Sending returns in a moment.'
    }
    if (nodeConnection === 'unreachable') {
      return "Can't reach the wallet service. Refresh before sending."
    }
    if (nodeConnection === 'incompatible') {
      return 'The wallet service sent an unexpected response. Refresh before sending.'
    }
    if (reconciliationError !== null) {
      return 'Interrupted payments could not be checked. Retry from Home before sending.'
    }
    if (!reconciliationReady) {
      return 'Checking for interrupted payments before sending is available.'
    }
    if (balance.freshness === 'stale') {
      return 'Refresh the balance at the top of the screen before sending.'
    }
    if (spendableBlocked) {
      return 'Refresh the balance at the top of the screen before sending.'
    }
    if (!balance.canPrepare) {
      return 'Waiting for the balance to load before sending.'
    }
    return null
  }, [
    balance.canPrepare,
    balance.freshness,
    nodeConnection,
    nodeSyncing,
    online,
    reconciliationError,
    reconciliationReady,
    selectedAccount,
    selectedProfile,
    spendableBlocked,
    unboundProfile,
  ])

  function setRecipient(value: string): void {
    const record = savedLabel(savedRecipients, value)
    setRecipientValue(record === undefined ? value : recipientPayload(record))
    if (value.trim().length > 0) {
      setFeeBusy(true)
    }
    setRecipientError(null)
    setInvalidField(null)
    setError(null)
    setSuggestedFee(null)
  }

  function setAmount(value: string): void {
    setAmountValue(value)
    if (value.trim().length > 0) {
      setFeeBusy(true)
    }
    setAmountError(null)
    setInvalidField(null)
    setError(null)
    setSuggestedFee(null)
  }

  function setFeeTier(index: number): void {
    const tier = feeTiers[index]
    if (tier === undefined) {
      return
    }
    feeTouchedRef.current = true
    setFeeRate(tier.rate)
    setFeeValue(formatAmountInput(tier.micro, unit))
    setFeeError(null)
    setInvalidField(null)
    setError(null)
  }

  function refreshFeeSuggestion(): void {
    setFeeRefreshToken((token) => token + 1)
  }

  function normalizeRecipient(): boolean {
    const record = savedLabel(savedRecipients, recipient)
    if (record === undefined) {
      return false
    }
    setFeeBusy(true)
    setRecipientValue(recipientPayload(record))
    setRecipientError(null)
    return true
  }

  function validateRecipient(): boolean {
    const record = savedLabel(savedRecipients, recipient)
    const value = record === undefined ? recipient.trim() : recipientPayload(record)
    if (value.length === 0) {
      setRecipientError('Enter an address or pick a saved name.')
      return false
    }
    try {
      parsePaymentAddress(value, 'recipient')
    } catch {
      setRecipientError(
        'Enter a 64-character address, a 128-character data-tagged address, or pick a saved name.',
      )
      return false
    }
    setRecipientError(null)
    return true
  }

  function validateAmount(): boolean {
    const parsed = parseAmount(amount, unit)
    if (!parsed.ok) {
      setAmountError(parsed.message)
      return false
    }
    const parsedFee = parseFeeAmount(fee, unit)
    if (spendableBlocked) {
      setAmountError('Refresh the balance at the top of the screen before sending.')
      return false
    }
    if (spendable !== null) {
      const available = BigInt(spendable)
      const feeMicro = parsedFee.ok ? parsedFee.micro : 0n
      const total = parsed.micro + feeMicro
      if (total > available) {
        const remaining = available > feeMicro ? available - feeMicro : 0n
        setAmountError(
          feeMicro > 0n
            ? `Amount plus fee is more than your balance. Use ${formatAmount(remaining, unit)} ${amountUnitSymbol(unit)} or less.`
            : `Use ${formatAmount(remaining, unit)} ${amountUnitSymbol(unit)} or less. This is more than your balance.`,
        )
        return false
      }
    }
    setAmountError(null)
    return true
  }

  function validateFee(): boolean {
    const parsed = parseFeeAmount(fee, unit)
    if (!parsed.ok) {
      setFeeError(parsed.message)
      return false
    }
    if (spendable !== null && parsed.micro > BigInt(spendable)) {
      setFeeError(
        `Use ${formatAmount(spendable, unit)} ${amountUnitSymbol(unit)} or less for the fee.`,
      )
      return false
    }
    setFeeError(null)
    return true
  }

  // A new recipient or amount is a new payment: start from the suggested fee
  // again. Connection-state changes keep the draft and fee selection intact so
  // a compatible reconnect can resume the same payment.
  const feeDraftKey = `${accountId ?? ''}|${profileId ?? ''}|${profileVersion}|${recipient}|${amount}|${unit}`
  const feeResetKey = `${feeDraftKey}|${feeRefreshToken}`
  const feeResetKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (feeResetKeyRef.current === feeResetKey) {
      return
    }
    feeResetKeyRef.current = feeResetKey
    feeTouchedRef.current = false
    setFeeRate(null)
    setFeeTiers([])
    setFeeValue('')
    setFeeError(null)
    setFeeSuggestionError(null)
  }, [feeResetKey])

  useEffect(() => {
    if (
      !online ||
      blocked ||
      services === null ||
      selectedAccount === null ||
      selectedProfile === null
    ) {
      setFeeBusy(false)
      return
    }

    const parsed = parseAmount(amount, unit)
    const record = savedLabel(savedRecipients, recipient)
    const recipientValue =
      record === undefined ? recipient.trim() : recipientPayload(record)
    let recipientOk = false
    try {
      parsePaymentAddress(recipientValue, 'recipient')
      recipientOk = true
    } catch {
      recipientOk = false
    }
    if (!parsed.ok || !recipientOk) {
      setFeeBusy(false)
      return
    }

    let cancelled = false
    let timedOut = false
    const controller = new AbortController()
    feeAbort.current?.abort()
    feeAbort.current = controller
    const expectedIdentity = identityRef.current
    setFeeBusy(true)

    const timeout = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 10_000)

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const currentBalance = balanceRef.current
          if (
            currentBalance.freshness !== 'fresh' ||
            currentBalance.componentsKnown !== true
          ) {
            const refreshed = await currentBalance.refresh()
            if (refreshed.cache === undefined) {
              if (!cancelled) {
                setFeeSuggestionError(
                  refreshed.error ??
                    'The balance could not be refreshed for the fee suggestion.',
                )
              }
              return
            }
          }
          if (
            cancelled ||
            controller.signal.aborted ||
            identityRef.current !== expectedIdentity
          ) {
            return
          }

          const parsedAddress = parsePaymentAddress(
            recipientValue,
            'recipient',
          )
          const applied = await applySuggestedFee({
            account: selectedAccount,
            nodeProfile: selectedProfile,
            recipient: parsedAddress.address,
            recipientData: parsedAddress.data,
            amount: parsed.micro,
            client: new HelmClient({ nodeUrl: selectedProfile.baseUrl }),
            signal: controller.signal,
            ...(sweepCacheRef.current === null
              ? {}
              : { sweepCache: sweepCacheRef.current }),
          })
          if (
            cancelled ||
            controller.signal.aborted ||
            identityRef.current !== expectedIdentity
          ) {
            return
          }

          setSuggestedFee(applied)
          const tiers = buildFeeTiers(applied)
          setFeeTiers(tiers)
          const preferred =
            tiers.find(
              (tier) => tier.rate === applied.estimate.suggested_fee_rate,
            ) ?? tiers[0] ?? null
          const current =
            tiers.find((tier) => tier.rate === feeRateRef.current) ??
            preferred
          const selected = feeTouchedRef.current ? current : preferred
          if (selected !== null) {
            setFeeRate(selected.rate)
            setFeeValue(formatAmountInput(selected.micro, unit))
            setFeeError(null)
          }
        } catch (caught) {
          if (!cancelled && !controller.signal.aborted) {
            setFeeSuggestionError(sendErrorMessage(caught))
          } else if (!cancelled && timedOut) {
            setFeeSuggestionError(
              'The suggested fee is taking too long. Refresh, or send with no fee.',
            )
          }
        } finally {
          window.clearTimeout(timeout)
          if (!cancelled) {
            setFeeBusy(false)
          }
          if (feeAbort.current === controller) {
            feeAbort.current = null
          }
        }
      })()
    }, 500)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.clearTimeout(timeout)
      controller.abort()
      if (feeAbort.current === controller) {
        feeAbort.current = null
      }
    }
  }, [
    amount,
    blocked,
    feeRefreshToken,
    online,
    recipient,
    savedRecipients,
    selectedAccount,
    selectedProfile,
    services,
    unit,
  ])

  async function prepare(): Promise<void> {
    if (
      services === null ||
      selectedAccount === null ||
      selectedProfile === null
    ) {
      setError('Select an account and a connection first.')
      return
    }
    if (feeBusy) {
      setNotice('Finding the suggested fee. Try again in a moment.')
      return
    }
    if (!online) {
      setError("You're offline. Reconnect before sending.")
      return
    }
    if (blocked || blockedReason !== null) {
      setError(blockedReason ?? 'Sending is unavailable right now.')
      return
    }

    setError(null)
    setNotice(null)
    setRecipientError(null)
    setAmountError(null)
    setFeeError(null)
    setInvalidField(null)

    const record = savedLabel(savedRecipients, recipient)
    const recipientValue =
      record === undefined ? recipient.trim() : recipientPayload(record)
    let parsedAddress: ReturnType<typeof parsePaymentAddress> | null = null
    let nextRecipientError: string | null = null
    try {
      parsedAddress = parsePaymentAddress(recipientValue, 'recipient')
    } catch {
      nextRecipientError =
        'Enter a 64-character address, a 128-character data-tagged address, or pick a saved name.'
    }

    const parsed = parseAmount(amount, unit)
    let nextAmountError: string | null = null
    let parsedAmount = 0n
    if (!parsed.ok) {
      nextAmountError = parsed.message
    } else {
      parsedAmount = parsed.micro
    }

    const parsedFee = parseFeeAmount(fee, unit)
    let nextFeeError: string | null = null
    let parsedFeeAmount = 0n
    if (!parsedFee.ok) {
      nextFeeError = parsedFee.message
    } else {
      parsedFeeAmount = parsedFee.micro
    }

    if (spendableBlocked) {
      nextAmountError = 'Refresh the balance at the top of the screen before sending.'
    } else if (spendable !== null) {
      const available = BigInt(spendable)
      if (parsedFee.ok && parsedFeeAmount > available) {
        nextFeeError = `Use ${formatAmount(available, unit)} ${amountUnitSymbol(unit)} or less for the fee.`
      } else if (parsed.ok && parsedFee.ok) {
        const total = parsedAmount + parsedFeeAmount
        if (total > available) {
          const remaining =
            available > parsedFeeAmount ? available - parsedFeeAmount : 0n
          nextAmountError =
            parsedFeeAmount > 0n
              ? `Amount plus fee is more than your balance. Use ${formatAmount(remaining, unit)} ${amountUnitSymbol(unit)} or less.`
              : `Use ${formatAmount(remaining, unit)} ${amountUnitSymbol(unit)} or less. This is more than your balance.`
        }
      }
    }

    if (
      nextRecipientError !== null ||
      nextAmountError !== null ||
      nextFeeError !== null
    ) {
      setRecipientError(nextRecipientError)
      setAmountError(nextAmountError)
      setFeeError(nextFeeError)
      setInvalidField(
        nextRecipientError !== null
          ? 'recipient'
          : nextAmountError !== null
            ? 'amount'
            : 'fee',
      )
      setInvalidFocusToken((token) => token + 1)
      return
    }
    if (parsedAddress === null || !parsed.ok || !parsedFee.ok) {
      return
    }
    setPreparing(true)
    prepareAbort.current?.abort()
    const controller = new AbortController()
    prepareAbort.current = controller

    try {
      const next = await preparePayment({
        account: selectedAccount,
        nodeProfile: selectedProfile,
        recipient: parsedAddress.address,
        recipientData: parsedAddress.data,
        amount: parsedAmount,
        fee: parsedFeeAmount,
        client: new HelmClient({ nodeUrl: selectedProfile.baseUrl }),
        cache: services.repos.cache,
        reconciliation: services.repos.reconciliation,
        signal: controller.signal,
        ...(sweepCacheRef.current === null
          ? {}
          : { sweepCache: sweepCacheRef.current }),
      })
      if (controller.signal.aborted) {
        return
      }
      setFeeValue(parsedFee.normalized)
      setStored({
        key: `${selectedAccount.id}|${selectedProfile.id}|${profileVersion}|${recipient}|${amount}|${parsedFee.normalized}`,
        prepared: next,
      })
      await balance.reload()
      setNotice('Payment ready to review.')
    } catch (caught) {
      if (!controller.signal.aborted) {
        setError(sendErrorMessage(caught))
      }
    } finally {
      if (prepareAbort.current === controller) {
        prepareAbort.current = null
      }
      setPreparing(false)
    }
  }

  async function refreshNode(): Promise<void> {
    if (services === null || selectedAccount === null || selectedProfile === null) {
      setError('Select an account and a connection first.')
      return
    }
    if (!online) {
      setError("You're offline. Reconnect before refreshing.")
      return
    }
    setError(null)
    setNotice(null)
    const result = await balance.refresh()
    if (result.superseded) {
      return
    }
    if (result.cache === undefined) {
      setError(
        result.error ??
          'The balance changed or could not be refreshed. Try again.',
      )
      return
    }
    setNotice('Balance refreshed.')
    await app.checkConnection(selectedProfile)
  }

  function clearPrepared(): void {
    setStored(null)
    setError(null)
    setNotice(null)
    setRecipientError(null)
    setAmountError(null)
    setFeeError(null)
    setInvalidField(null)
  }

  function clearDraft(): void {
    prepareAbort.current?.abort()
    prepareAbort.current = null
    feeAbort.current?.abort()
    feeAbort.current = null
    setRecipientValue('')
    setAmountValue('')
    setFeeValue('')
    setStored(null)
    setError(null)
    setNotice(null)
    setRecipientError(null)
    setAmountError(null)
    setFeeError(null)
    setInvalidField(null)
    setPreparing(false)
    setSuggestedFee(null)
    setFeeTiers([])
    setFeeRate(null)
    setFeeSuggestionError(null)
    feeTouchedRef.current = false
  }

  const record = savedLabel(savedRecipients, recipient)
  const resolvedAddress = (
    record === undefined ? recipient.trim() : recipientPayload(record)
  ).toLowerCase()
  const resolvedCommitment =
    record === undefined ? addressCommitment(resolvedAddress) : record.address
  const recipientName =
    savedRecipients.find((item) => item.address === resolvedCommitment)?.label ??
    null
  const selectedFeeTier =
    feeRate === null
      ? null
      : (feeTiers.find((tier) => tier.rate === feeRate) ?? null)
  const feeTierIndex =
    selectedFeeTier === null ? 0 : feeTiers.indexOf(selectedFeeTier)

  return {
    recipient,
    amount,
    fee,
    setRecipient,
    setAmount,
    normalizeRecipient,
    validateRecipient,
    validateAmount,
    validateFee,
    maxAmount,
    prepared,
    reviewStale,
    preparing,
    refreshing: balance.refreshing,
    error,
    notice,
    recipientError,
    amountError,
    feeError,
    invalidField,
    invalidFocusToken,
    balance,
    canPrepare,
    blockedReason,
    recipientName,
    suggestedFee,
    feeTiers,
    feeTierIndex,
    feeSuggestionError,
    feeBusy,
    setFeeTier,
    refreshFeeSuggestion,
    prepare,
    refreshNode,
    clearPrepared,
    clearDraft,
  }
}
