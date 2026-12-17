import { useCallback, useEffect, useRef, useState } from 'react'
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
  type PreparedPayment,
} from '../../lib/workflows/wallet'
import {
  DEFAULT_SWEEP_TTL_MS,
  UtxoSweepCache,
} from '../../lib/workflows/sweep-cache'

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
  if (value.trim().length === 0) return { ok: true, micro: 0n, normalized: '' }
  const parsed = parseAmount(value, unit)
  if (!parsed.ok) {
    if (parsed.code === 'ZERO') return { ok: true, micro: 0n, normalized: '' }
    return { ok: false, message: parsed.message }
  }
  return { ok: true, micro: parsed.micro, normalized: parsed.normalized }
}
const SEND_ERROR_MESSAGES: Record<string, string> = {
  NODE_UNREACHABLE:
    "Can't reach the wallet service. Refresh, then review the payment again.",
  NODE_INCOMPATIBLE:
    'The wallet service sent an unexpected response. Refresh before sending.',
  NODE_UNBOUND: "Confirm this profile's network in Settings before sending.",
  NODE_MISMATCH:
    'The node reports a different network than this profile expects. Reconnect or choose a matching profile in Settings before sending.',
  NODE_SYNCING: 'The node is syncing. Sending is paused until it finishes.',
  STORAGE_FAILURE: 'The wallet could not read or save its local data.',
  PREPARATION_DISABLED:
    'Refresh the balance at the top of the screen before sending.',
  BALANCE_INVALIDATED:
    'Your balance changed while loading. Review the payment again.',
}
export function sendErrorMessage(error: unknown): string {
  if (error instanceof WalletWorkflowError)
    return SEND_ERROR_MESSAGES[error.code] ?? error.message
  if (error instanceof Error && error.message.length > 0) return error.message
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
      if (!byRate.has(0))
        byRate.set(0, { key: 'none', label: 'No fee', rate: 0, micro: 0n })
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
type FieldErrors = Record<SendField, string | null>
const NO_ERRORS: FieldErrors = { recipient: null, amount: null, fee: null }
const INVALID_RECIPIENT =
  'Enter a 64-character address, a 128-character data-tagged address, or pick a saved name.'
const REFRESH_BALANCE =
  'Refresh the balance at the top of the screen before sending.'
const UNBOUND_MESSAGE =
  "Confirm this profile's network in Settings before sending."
const MISMATCH_MESSAGE =
  'The node reports a different network than this profile expects. Reconnect or choose a matching profile in Settings before sending.'
const SYNCING_MESSAGE =
  'The node is syncing. Sending is paused until it finishes.'
const CHECKING_MESSAGE = 'Checking the connection. Sending returns in a moment.'
const CONNECTION_MESSAGES: Record<string, string> = {
  unbound: UNBOUND_MESSAGE,
  mismatch: MISMATCH_MESSAGE,
  syncing: SYNCING_MESSAGE,
  checking: CHECKING_MESSAGE,
  idle: CHECKING_MESSAGE,
  unreachable: "Can't reach the wallet service. Refresh before sending.",
  incompatible:
    'The wallet service sent an unexpected response. Refresh before sending.',
}
const savedLabel = (saved: readonly RecipientRecord[], value: string) => {
  const needle = value.trim().toLowerCase()
  return needle.length === 0
    ? undefined
    : saved.find((record) => record.label.toLowerCase() === needle)
}
const recipientPayload = (record: RecipientRecord) =>
  formatPaymentAddress({
    data: record.data ?? ZERO_ADDRESS_DATA,
    address: record.address,
  })
function parseRecipient(value: string) {
  try {
    return parsePaymentAddress(value, 'recipient')
  } catch {
    return null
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
  const [errors, setErrors] = useState<FieldErrors>(NO_ERRORS)
  const [stored, setStored] = useState<StoredDraft | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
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
  if (sweepCacheRef.current === null)
    sweepCacheRef.current = new UtxoSweepCache({ ttlMs: DEFAULT_SWEEP_TTL_MS })
  const sweepIdentityRef = useRef(identityRef.current)
  if (sweepIdentityRef.current !== identityRef.current) {
    sweepIdentityRef.current = identityRef.current
    sweepCacheRef.current.clear()
  }
  useEffect(
    () => () => {
      prepareAbort.current?.abort()
      feeAbort.current?.abort()
    },
    [],
  )

  const clearDraft = useCallback(() => {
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
    setErrors(NO_ERRORS)
    setInvalidField(null)
    setPreparing(false)
    setSuggestedFee(null)
    setFeeTiers([])
    setFeeRate(null)
    setFeeSuggestionError(null)
    feeTouchedRef.current = false
  }, [])
  useEffect(() => {
    if (vaultStatus?.locked) clearDraft()
  }, [vaultStatus?.locked, clearDraft])

  const unboundProfile =
    selectedProfile !== null && selectedProfile.network === undefined
  const blocked =
    nodeConnection !== 'ready' || nodeSyncing === true || unboundProfile
  const currentKey = `${accountId ?? ''}|${profileId ?? ''}|${profileVersion}|${recipient}|${amount}|${fee}`
  const prepared = stored?.key === currentKey ? stored.prepared : null
  const reviewStale = stored !== null && prepared === null
  const hasCache = balance.cachedBalance !== undefined
  const spendableBlocked = hasCache && balance.componentsKnown !== true
  const spendable =
    hasCache &&
    balance.componentsKnown === true &&
    balance.spendableAmount !== null
      ? BigInt(balance.spendableAmount)
      : null
  const parsedFeeForMax = parseFeeAmount(fee, unit)
  const maxRemaining =
    spendable === null
      ? null
      : spendable - (parsedFeeForMax.ok ? parsedFeeForMax.micro : 0n)
  const maxAmount =
    maxRemaining === null ? null : maxRemaining > 0n ? maxRemaining : 0n
  const canPrepare =
    services !== null &&
    selectedAccount !== null &&
    selectedProfile !== null &&
    balance.canPrepare &&
    online &&
    !blocked &&
    !preparing &&
    recipient.trim().length > 0 &&
    amount.trim().length > 0

  let blockedReason: string | null = null
  if (selectedAccount === null) blockedReason = 'Add an account before sending.'
  else if (selectedProfile === null)
    blockedReason = 'Sending is unavailable until this wallet is connected.'
  else if (!online)
    blockedReason = "You're offline. Sending is paused until you reconnect."
  else if (nodeConnection === 'unbound' || unboundProfile)
    blockedReason = UNBOUND_MESSAGE
  else if (nodeConnection === 'mismatch') blockedReason = MISMATCH_MESSAGE
  else if (nodeConnection === 'syncing' || nodeSyncing === true)
    blockedReason = SYNCING_MESSAGE
  else if (CONNECTION_MESSAGES[nodeConnection] !== undefined)
    blockedReason = CONNECTION_MESSAGES[nodeConnection]
  else if (reconciliationError !== null)
    blockedReason =
      'Interrupted payments could not be checked. Retry from Home before sending.'
  else if (!reconciliationReady)
    blockedReason =
      'Checking for interrupted payments before sending is available.'
  else if (balance.freshness === 'stale' || spendableBlocked)
    blockedReason = REFRESH_BALANCE
  else if (!balance.canPrepare)
    blockedReason = 'Waiting for the balance to load before sending.'

  const clearErrors = useCallback(
    (...fields: SendField[]) =>
      setErrors((current) => {
        if (fields.every((field) => current[field] === null)) return current
        const next = { ...current }
        for (const field of fields) next[field] = null
        return next
      }),
    [],
  )
  const setFieldError = useCallback(
    (field: SendField, message: string | null) =>
      setErrors((current) => ({ ...current, [field]: message })),
    [],
  )
  const resetFeedback = () => {
    setInvalidField(null)
    setError(null)
    setSuggestedFee(null)
  }
  function setRecipient(value: string): void {
    const record = savedLabel(savedRecipients, value)
    setRecipientValue(record === undefined ? value : recipientPayload(record))
    if (value.trim().length > 0) setFeeBusy(true)
    clearErrors('recipient')
    resetFeedback()
  }
  function setAmount(value: string): void {
    setAmountValue(value)
    if (value.trim().length > 0) setFeeBusy(true)
    clearErrors('amount')
    resetFeedback()
  }
  function setFeeTier(index: number): void {
    const tier = feeTiers[index]
    if (tier === undefined) return
    feeTouchedRef.current = true
    setFeeRate(tier.rate)
    setFeeValue(formatAmountInput(tier.micro, unit))
    clearErrors('fee')
    setInvalidField(null)
    setError(null)
  }
  const refreshFeeSuggestion = () => setFeeRefreshToken((token) => token + 1)
  const record = savedLabel(savedRecipients, recipient)
  const recipientValue =
    record === undefined ? recipient.trim() : recipientPayload(record)
  const resolvedAddress = recipientValue.toLowerCase()
  const resolvedCommitment =
    record === undefined
      ? (parseRecipient(resolvedAddress)?.address ?? resolvedAddress)
      : record.address
  function normalizeRecipient(): boolean {
    if (record === undefined) return false
    setFeeBusy(true)
    setRecipientValue(recipientPayload(record))
    clearErrors('recipient')
    return true
  }
  function validateRecipient(): boolean {
    const message =
      recipientValue.length === 0
        ? 'Enter an address or pick a saved name.'
        : parseRecipient(recipientValue) === null
          ? INVALID_RECIPIENT
          : null
    setFieldError('recipient', message)
    return message === null
  }
  const formatLimit = (micro: bigint) =>
    `${formatAmount(micro, unit)} ${amountUnitSymbol(unit)}`
  function amountLimitError(value: bigint, feeMicro: bigint): string | null {
    if (spendable === null || value + feeMicro <= spendable) return null
    const limit = formatLimit(spendable > feeMicro ? spendable - feeMicro : 0n)
    return feeMicro > 0n
      ? `Amount plus fee is more than your balance. Use ${limit} or less.`
      : `Use ${limit} or less. This is more than your balance.`
  }
  function feeLimitError(value: bigint): string | null {
    if (spendable === null || value <= spendable) return null
    return `Use ${formatLimit(spendable)} or less for the fee.`
  }
  function validateAmount(): boolean {
    const parsed = parseAmount(amount, unit)
    const parsedFee = parseFeeAmount(fee, unit)
    const message = !parsed.ok
      ? parsed.message
      : spendableBlocked
        ? REFRESH_BALANCE
        : amountLimitError(parsed.micro, parsedFee.ok ? parsedFee.micro : 0n)
    setFieldError('amount', message)
    return message === null
  }
  function validateFee(): boolean {
    const parsed = parseFeeAmount(fee, unit)
    const message = parsed.ok ? feeLimitError(parsed.micro) : parsed.message
    setFieldError('fee', message)
    return message === null
  }

  // A new recipient or amount is a new payment: start from the suggested fee
  // again. Connection-state changes keep the draft and fee selection intact so
  // a compatible reconnect can resume the same payment.
  const feeResetKey = `${accountId ?? ''}|${profileId ?? ''}|${profileVersion}|${recipient}|${amount}|${unit}|${feeRefreshToken}`
  const feeResetKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (feeResetKeyRef.current === feeResetKey) return
    feeResetKeyRef.current = feeResetKey
    feeTouchedRef.current = false
    setFeeRate(null)
    setFeeTiers([])
    setFeeValue('')
    clearErrors('fee')
    setFeeSuggestionError(null)
  }, [feeResetKey, clearErrors])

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
    const parsedAddress = parseRecipient(recipientValue)
    if (!parsed.ok || parsedAddress === null) {
      setFeeBusy(false)
      return
    }
    const controller = new AbortController()
    feeAbort.current?.abort()
    feeAbort.current = controller
    const expectedIdentity = identityRef.current
    const sweep = sweepCacheRef.current
    let cancelled = false
    let timedOut = false
    setFeeBusy(true)
    const timeout = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 10_000)
    const stale = () =>
      cancelled ||
      controller.signal.aborted ||
      identityRef.current !== expectedIdentity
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
              if (!cancelled)
                setFeeSuggestionError(
                  refreshed.error ??
                    'The balance could not be refreshed for the fee suggestion.',
                )
              return
            }
          }
          if (stale()) return
          const applied = await applySuggestedFee({
            account: selectedAccount,
            nodeProfile: selectedProfile,
            recipient: parsedAddress.address,
            recipientData: parsedAddress.data,
            amount: parsed.micro,
            client: new HelmClient({ nodeUrl: selectedProfile.baseUrl }),
            signal: controller.signal,
            ...(sweep === null ? {} : { sweepCache: sweep }),
          })
          if (stale()) return
          setSuggestedFee(applied)
          const tiers = buildFeeTiers(applied)
          setFeeTiers(tiers)
          const preferred =
            tiers.find(
              (tier) => tier.rate === applied.estimate.suggested_fee_rate,
            ) ??
            tiers[0] ??
            null
          const current =
            tiers.find((tier) => tier.rate === feeRateRef.current) ?? preferred
          const selected = feeTouchedRef.current ? current : preferred
          if (selected !== null) {
            setFeeRate(selected.rate)
            setFeeValue(formatAmountInput(selected.micro, unit))
            clearErrors('fee')
          }
        } catch (caught) {
          if (!cancelled && !controller.signal.aborted)
            setFeeSuggestionError(sendErrorMessage(caught))
          else if (!cancelled && timedOut)
            setFeeSuggestionError(
              'The suggested fee is taking too long. Refresh, or send with no fee.',
            )
        } finally {
          window.clearTimeout(timeout)
          if (!cancelled) setFeeBusy(false)
          if (feeAbort.current === controller) feeAbort.current = null
        }
      })()
    }, 500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.clearTimeout(timeout)
      controller.abort()
      if (feeAbort.current === controller) feeAbort.current = null
    }
  }, [
    amount,
    blocked,
    feeRefreshToken,
    online,
    recipientValue,
    selectedAccount,
    selectedProfile,
    services,
    unit,
    clearErrors,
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
    setErrors(NO_ERRORS)
    setInvalidField(null)
    const parsedAddress = parseRecipient(recipientValue)
    const nextRecipientError = parsedAddress === null ? INVALID_RECIPIENT : null
    const parsed = parseAmount(amount, unit)
    const parsedFee = parseFeeAmount(fee, unit)
    const nextFeeError = !parsedFee.ok
      ? parsedFee.message
      : spendableBlocked
        ? null
        : feeLimitError(parsedFee.micro)
    const nextAmountError = spendableBlocked
      ? REFRESH_BALANCE
      : !parsed.ok
        ? parsed.message
        : parsedFee.ok && nextFeeError === null
          ? amountLimitError(parsed.micro, parsedFee.micro)
          : null
    if (
      nextRecipientError !== null ||
      nextAmountError !== null ||
      nextFeeError !== null
    ) {
      setErrors({
        recipient: nextRecipientError,
        amount: nextAmountError,
        fee: nextFeeError,
      })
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
    if (parsedAddress === null || !parsed.ok || !parsedFee.ok) return
    setPreparing(true)
    prepareAbort.current?.abort()
    const controller = new AbortController()
    prepareAbort.current = controller
    try {
      const sweep = sweepCacheRef.current
      const next = await preparePayment({
        account: selectedAccount,
        nodeProfile: selectedProfile,
        recipient: parsedAddress.address,
        recipientData: parsedAddress.data,
        amount: parsed.micro,
        fee: parsedFee.micro,
        client: new HelmClient({ nodeUrl: selectedProfile.baseUrl }),
        cache: services.repos.cache,
        reconciliation: services.repos.reconciliation,
        signal: controller.signal,
        ...(sweep === null ? {} : { sweepCache: sweep }),
      })
      if (controller.signal.aborted) return
      setFeeValue(parsedFee.normalized)
      setStored({
        key: `${selectedAccount.id}|${selectedProfile.id}|${profileVersion}|${recipient}|${amount}|${parsedFee.normalized}`,
        prepared: next,
      })
      await balance.reload()
      setNotice('Payment ready to review.')
    } catch (caught) {
      if (!controller.signal.aborted) setError(sendErrorMessage(caught))
    } finally {
      if (prepareAbort.current === controller) prepareAbort.current = null
      setPreparing(false)
    }
  }

  async function refreshNode(): Promise<void> {
    if (
      services === null ||
      selectedAccount === null ||
      selectedProfile === null
    ) {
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
    if (result.superseded) return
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
    setErrors(NO_ERRORS)
    setInvalidField(null)
  }

  const recipientName =
    savedRecipients.find((item) => item.address === resolvedCommitment)
      ?.label ?? null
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
    recipientError: errors.recipient,
    amountError: errors.amount,
    feeError: errors.fee,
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
