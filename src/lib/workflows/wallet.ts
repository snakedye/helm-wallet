import type { HelmClient } from '../helm/client'
import { ZERO_ADDRESS_DATA } from '../helm/address'
import {
  isHelmAbortError,
  isHelmTransportError,
} from '../helm/errors'
import { MAX_U64, assertHex } from '../helm/hex'
import { planPayment, type SenderAddress } from '../helm/payment'
import { normalizeNodeProfile } from '../helm/profile'
import type { NodeInfo } from '../helm/schemas'
import type {
  Amount,
  Hex32,
  NodeProfile,
  Output,
  OutputEntry,
  TransactionPlan,
  UtxoPage,
  WalletOutputEntry,
} from '../helm/types'
import { isNodeRequiresReindex } from '../helm/errors'
import {
  accountAddresses,
  type AccountAddressRecord,
  type AccountRecord,
  type BalanceReconciliationRepository,
  type CacheRepository,
  type CachedBalance,
} from '../storage/db'
import { UtxoSweepCache } from './sweep-cache'

/** The subset of the Helm client used by the wallet workflow. */
export interface WalletHelmClient {
  getInfo(options?: { signal?: AbortSignal }): Promise<NodeInfo>
  getAddressUtxos(
    address: string,
    query?: { limit?: number; cursor?: string },
    options?: { signal?: AbortSignal },
  ): Promise<UtxoPage>
}

export type NodeConnectionState =
  | 'unreachable'
  | 'incompatible'
  | 'quarantined'
  | 'ready'

export type WalletWorkflowErrorCode =
  | 'NODE_UNREACHABLE'
  | 'NODE_INCOMPATIBLE'
  | 'NODE_REQUIRES_REINDEX'
  | 'BALANCE_TOO_LARGE'
  | 'STORAGE_FAILURE'
  | 'PREPARATION_DISABLED'
  | 'BALANCE_INVALIDATED'
  | 'INVALID_PAYMENT'
  | 'PLAN_CHANGED'
  | 'PROFILE_CHANGED'

export interface WalletWorkflowErrorOptions {
  cause?: unknown
}

/** A typed, UI-safe failure from refresh or payment preparation. */
export class WalletWorkflowError extends Error {
  readonly code: WalletWorkflowErrorCode

  constructor(
    message: string,
    code: WalletWorkflowErrorCode,
    options?: WalletWorkflowErrorOptions,
  ) {
    super(message, options)
    this.name = 'WalletWorkflowError'
    this.code = code
  }
}

export interface RefreshAccountOptions {
  client: WalletHelmClient
  cache: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  /** Optional shared sweep; omitted on the verification path. */
  sweepCache?: UtxoSweepCache
}

export interface RefreshResult {
  state: NodeConnectionState
  reachable: boolean
  compatible: boolean
  ready: boolean
  invalidatedDuringRead: boolean
  cache: CachedBalance | undefined
  error?: WalletWorkflowError
}

export interface BalanceBreakdown {
  balance: bigint
  spendable: bigint
  mempoolSpent: bigint
  unsupported: bigint
  spendableUtxos: OutputEntry[]
}

export interface PaymentReview {
  accountId: string
  senderAddress: Hex32
  recipient: Hex32
  recipientData: Hex32
  amount: string
  fee: string
  nodeProfileId: string
  nodeName: string
  networkLabel: string
  selectedUtxos: OutputEntry[]
  outputs: Output[]
  fingerprint: Hex32
  reviewedAt: string
}

export interface PreparedPayment {
  plan: TransactionPlan
  review: PaymentReview
  utxos: OutputEntry[]
  senderAddresses: SenderAddress[]
  preparedAt: string
  epoch: number
}

export interface PreparePaymentInput {
  account: Pick<AccountRecord, 'id' | 'address' | 'additionalAddresses'>
  nodeProfile: NodeProfile
  recipient: Hex32
  recipientData?: Hex32
  amount: Amount | string
  fee?: Amount | string
  client: Pick<WalletHelmClient, 'getAddressUtxos'>
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  /** Shared sweep from fee suggestion. Never meaningful for verification. */
  sweepCache?: UtxoSweepCache
}

export interface RefetchPlanOptions {
  client: Pick<WalletHelmClient, 'getAddressUtxos'>
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  currentProfile?: NodeProfile
}

interface UtxoFetchOptions {
  client: Pick<WalletHelmClient, 'getAddressUtxos'>
  accountId: string
  nodeProfileId: string
  cache?: CacheRepository
  epoch: number
  now: () => number
  signal?: AbortSignal
  /** Shares a recent sweep with fee suggestion; omitted by verification. */
  sweepCache?: UtxoSweepCache
}

const DECIMAL_U64 = /^(0|[1-9][0-9]*)$/

function isTransportFailure(error: unknown): boolean {
  return isHelmTransportError(error) || isHelmAbortError(error)
}

function nodeErrorMessage(
  state: Exclude<NodeConnectionState, 'ready'>,
): string {
  if (state === 'unreachable') {
    return 'The Helm node could not be reached; cached state is stale.'
  }
  if (state === 'quarantined') {
    return 'The node requires a reindex before balances can be read.'
  }
  return 'The Helm node response is incompatible; cached state is stale.'
}

function nodeErrorCode(
  state: Exclude<NodeConnectionState, 'ready'>,
): WalletWorkflowErrorCode {
  if (state === 'unreachable') {
    return 'NODE_UNREACHABLE'
  }
  if (state === 'quarantined') {
    return 'NODE_REQUIRES_REINDEX'
  }
  return 'NODE_INCOMPATIBLE'
}

function connectionFlags(state: NodeConnectionState): {
  reachable: boolean
  compatible: boolean
  ready: boolean
} {
  return {
    reachable: state !== 'unreachable',
    compatible: state === 'ready' || state === 'quarantined',
    ready: state === 'ready',
  }
}

async function readEpoch(
  reconciliation: BalanceReconciliationRepository | undefined,
  accountId: string,
  nodeProfileId: string,
): Promise<number> {
  if (reconciliation === undefined) {
    return 0
  }
  return (await reconciliation.get(accountId, nodeProfileId))?.epoch ?? 0
}

async function isInvalidated(
  reconciliation: BalanceReconciliationRepository | undefined,
  accountId: string,
  nodeProfileId: string,
  epoch: number,
): Promise<boolean> {
  if (reconciliation === undefined) {
    return false
  }
  return (await readEpoch(reconciliation, accountId, nodeProfileId)) !== epoch
}

async function storeStale(
  cache: CacheRepository,
  accountId: string,
  nodeProfileId: string,
): Promise<CachedBalance | undefined> {
  const existing = await cache.get(accountId, nodeProfileId)
  if (existing === undefined) {
    return undefined
  }
  if (existing.stale === true) {
    return existing
  }
  const record: CachedBalance = { ...existing, stale: true }
  try {
    await cache.put(record)
  } catch (error) {
    throw new WalletWorkflowError(
      'The wallet could not mark cached node data stale.',
      'STORAGE_FAILURE',
      { cause: error },
    )
  }
  return record
}

const UTXO_PAGE_LIMIT = 1000
const MAX_UTXO_PAGES_PER_ADDRESS = 100

function balanceTooLarge(cause?: unknown): WalletWorkflowError {
  return new WalletWorkflowError(
    'This account has too many outputs to list safely.',
    'BALANCE_TOO_LARGE',
    cause === undefined ? undefined : { cause },
  )
}

function isBalanceTooLargeError(
  error: unknown,
): error is WalletWorkflowError {
  return (
    error instanceof WalletWorkflowError && error.code === 'BALANCE_TOO_LARGE'
  )
}

function toSpendableEntry(entry: WalletOutputEntry): OutputEntry {
  return {
    id: entry.id,
    output: {
      version: 1,
      amount: entry.output.amount,
      data: entry.output.data,
      commitment: entry.output.commitment,
    },
  }
}

export interface ReadAccountBalanceOptions {
  /** Shares a recent sweep within one send draft. Never used by verification. */
  sweepCache?: UtxoSweepCache
  /** Identifies the node, so a sweep can never be shared across profiles. */
  nodeIdentity?: string
}

/**
 * Pages every owned address and splits current outputs into truthful balance
 * components. A non-advancing cursor or the page cap fails closed: a truncated
 * total is never reported as complete.
 *
 * A warm `sweepCache` short-circuits the network read. Only fee suggestion and
 * payment review pass one; the pre-broadcast verification never does.
 */
export async function readAccountBalance(
  client: Pick<WalletHelmClient, 'getAddressUtxos'>,
  addresses: readonly { address: Hex32; data: Hex32 }[],
  signal?: AbortSignal,
  options: ReadAccountBalanceOptions = {},
): Promise<BalanceBreakdown> {
  const sweepKey =
    options.sweepCache === undefined
      ? null
      : UtxoSweepCache.keyFor(addresses, options.nodeIdentity ?? '')
  if (options.sweepCache !== undefined && sweepKey !== null) {
    const shared = options.sweepCache.read(sweepKey)
    if (shared !== null) {
      return { ...shared, spendableUtxos: [...shared.spendableUtxos] }
    }
  }

  let balance = 0n
  let spendable = 0n
  let mempoolSpent = 0n
  let unsupported = 0n
  const spendableUtxos: OutputEntry[] = []
  const seen = new Set<string>()

  for (const address of addresses) {
    let cursor: string | undefined
    for (let pageNumber = 0; pageNumber < MAX_UTXO_PAGES_PER_ADDRESS;) {
      const page = await client.getAddressUtxos(
        address.address,
        cursor === undefined
          ? { limit: UTXO_PAGE_LIMIT }
          : { limit: UTXO_PAGE_LIMIT, cursor },
        { signal },
      )
      for (const entry of page.items) {
        if (
          entry.output.commitment !== address.address ||
          entry.output.data !== address.data
        ) {
          continue
        }
        const key = `${entry.id.tx_hash}:${entry.id.index}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        balance += entry.output.amount
        if (entry.output.version !== 1) {
          unsupported += entry.output.amount
        } else if (entry.spent_in_mempool) {
          mempoolSpent += entry.output.amount
        } else {
          spendable += entry.output.amount
          spendableUtxos.push(toSpendableEntry(entry))
        }
      }
      if (page.next_cursor === null) {
        break
      }
      if (page.next_cursor === cursor) {
        throw balanceTooLarge()
      }
      cursor = page.next_cursor
      pageNumber += 1
      if (pageNumber >= MAX_UTXO_PAGES_PER_ADDRESS) {
        throw balanceTooLarge()
      }
    }
  }

  const breakdown: BalanceBreakdown = {
    balance,
    spendable,
    mempoolSpent,
    unsupported,
    spendableUtxos,
  }
  if (options.sweepCache !== undefined && sweepKey !== null) {
    // The whole breakdown is cached, so a later hit reports the same Mempool-spent
    // and Unsupported components this network read just measured.
    options.sweepCache.write(sweepKey, breakdown)
  }
  return breakdown
}

/**
 * Refreshes one account against a node through the AW-003 client. Any transport
 * failure leaves the previously cached amounts stale and disables preparation.
 * No direct node fetch is performed here.
 */
export async function refreshAccount(
  account: Pick<AccountRecord, 'id' | 'address' | 'additionalAddresses'>,
  nodeProfile: NodeProfile,
  options: RefreshAccountOptions,
): Promise<RefreshResult> {
  const now = options.now ?? Date.now
  const epoch = await readEpoch(
    options.reconciliation,
    account.id,
    nodeProfile.id,
  )

  try {
    const info = await options.client.getInfo({ signal: options.signal })
    if (info.status === 'quarantined') {
      return await failedRefresh(
        options,
        account.id,
        nodeProfile.id,
        'quarantined',
      )
    }
  } catch (error) {
    const state = isTransportFailure(error) ? 'unreachable' : 'incompatible'
    return await failedRefresh(options, account.id, nodeProfile.id, state, error)
  }

  try {
    const breakdown = await readAccountBalance(
      options.client,
      accountAddresses(account),
      options.signal,
      options.sweepCache === undefined
        ? { nodeIdentity: nodeProfile.baseUrl }
        : {
            sweepCache: options.sweepCache,
            nodeIdentity: nodeProfile.baseUrl,
          },
    )
    let cache: CachedBalance = {
      accountId: account.id,
      nodeProfileId: nodeProfile.id,
      amount: breakdown.balance.toString(),
      spendableAmount: breakdown.spendable.toString(),
      mempoolSpentAmount: breakdown.mempoolSpent.toString(),
      unsupportedAmount: breakdown.unsupported.toString(),
      componentsKnown: true,
      utxos: breakdown.spendableUtxos,
      fetchedAt: new Date(now()).toISOString(),
      stale: false,
      epoch,
    }
    try {
      // Always write: `fetchedAt` is what Home shows as "Updated", and skipping
      // an unchanged write froze that timestamp, making a healthy wallet look
      // stale. The per-write clone cost is not worth a false freshness warning.
      await options.cache.put(cache)
    } catch (error) {
      return {
        state: 'ready',
        reachable: true,
        compatible: true,
        ready: true,
        invalidatedDuringRead: false,
        cache,
        error: new WalletWorkflowError(
          'The wallet could not cache the refreshed balance.',
          'STORAGE_FAILURE',
          { cause: error },
        ),
      }
    }
    const invalidated = await isInvalidated(
      options.reconciliation,
      account.id,
      nodeProfile.id,
      epoch,
    )
    if (invalidated) {
      cache = { ...cache, stale: true }
      try {
        await options.cache.put(cache)
      } catch (error) {
        return {
          state: 'ready',
          reachable: true,
          compatible: true,
          ready: false,
          invalidatedDuringRead: true,
          cache,
          error: new WalletWorkflowError(
            'The wallet could not mark the invalidated balance stale.',
            'STORAGE_FAILURE',
            { cause: error },
          ),
        }
      }
    }
    return {
      state: 'ready',
      reachable: true,
      compatible: true,
      ready: true,
      invalidatedDuringRead: invalidated,
      cache,
    }
  } catch (error) {
    if (isBalanceTooLargeError(error)) {
      const cache = await storeStale(
        options.cache,
        account.id,
        nodeProfile.id,
      )
      return {
        state: 'ready',
        reachable: true,
        compatible: true,
        ready: false,
        invalidatedDuringRead: false,
        cache,
        error,
      }
    }
    const state: Exclude<NodeConnectionState, 'ready'> = isNodeRequiresReindex(
      error,
    )
      ? 'quarantined'
      : isTransportFailure(error)
        ? 'unreachable'
        : 'incompatible'
    return await failedRefresh(
      options,
      account.id,
      nodeProfile.id,
      state,
      error,
    )
  }
}

async function failedRefresh(
  options: RefreshAccountOptions,
  accountId: string,
  nodeProfileId: string,
  state: Exclude<NodeConnectionState, 'ready'>,
  cause?: unknown,
): Promise<RefreshResult> {
  const cache = await storeStale(options.cache, accountId, nodeProfileId)
  return {
    state,
    ...connectionFlags(state),
    invalidatedDuringRead: false,
    cache,
    error: new WalletWorkflowError(
      nodeErrorMessage(state),
      nodeErrorCode(state),
      cause === undefined ? undefined : { cause },
    ),
  }
}

/** Cached data permits preparation only after a successful ready refresh. */
export function isPreparationEnabled(
  cache: CachedBalance | undefined,
  epoch: number,
): boolean {
  return (
    cache !== undefined &&
    cache.stale === false &&
    cache.componentsKnown === true &&
    cache.epoch === epoch
  )
}

function normalizeAmount(value: Amount | string): Amount {
  let parsed: bigint
  if (typeof value === 'bigint') {
    parsed = value
  } else if (typeof value === 'string' && DECIMAL_U64.test(value)) {
    parsed = BigInt(value)
  } else {
    throw new WalletWorkflowError(
      'payment amount must be a positive unsigned 64-bit integer',
      'INVALID_PAYMENT',
    )
  }

  if (parsed <= 0n || parsed > MAX_U64) {
    throw new WalletWorkflowError(
      'payment amount must be a positive unsigned 64-bit integer',
      'INVALID_PAYMENT',
    )
  }
  return parsed
}

function normalizeFee(value: Amount | string | undefined): Amount {
  if (value === undefined) {
    return 0n
  }
  let parsed: bigint
  if (typeof value === 'bigint') {
    parsed = value
  } else if (typeof value === 'string' && DECIMAL_U64.test(value)) {
    parsed = BigInt(value)
  } else {
    throw new WalletWorkflowError(
      'fee must be a non-negative unsigned 64-bit integer',
      'INVALID_PAYMENT',
    )
  }

  if (parsed < 0n || parsed > MAX_U64) {
    throw new WalletWorkflowError(
      'fee must be a non-negative unsigned 64-bit integer',
      'INVALID_PAYMENT',
    )
  }
  return parsed
}

async function fetchFreshUtxos(
  options: UtxoFetchOptions,
  addresses: readonly { address: Hex32; data: Hex32 }[],
): Promise<OutputEntry[]> {
  let breakdown: BalanceBreakdown
  try {
    breakdown = await readAccountBalance(
      options.client,
      addresses,
      options.signal,
      options.sweepCache === undefined
        ? {}
        : {
            sweepCache: options.sweepCache,
            nodeIdentity: options.nodeProfileId,
          },
    )
  } catch (error) {
    if (options.cache !== undefined && !isHelmAbortError(error)) {
      await storeStale(
        options.cache,
        options.accountId,
        options.nodeProfileId,
      )
    }
    const state: Exclude<NodeConnectionState, 'ready'> = isNodeRequiresReindex(
      error,
    )
      ? 'quarantined'
      : isTransportFailure(error)
        ? 'unreachable'
        : 'incompatible'
    if (isBalanceTooLargeError(error)) {
      throw error
    }
    throw new WalletWorkflowError(nodeErrorMessage(state), nodeErrorCode(state), {
      cause: error,
    })
  }

  if (options.cache !== undefined) {
    try {
      const next: CachedBalance = {
        accountId: options.accountId,
        nodeProfileId: options.nodeProfileId,
        amount: breakdown.balance.toString(),
        spendableAmount: breakdown.spendable.toString(),
        mempoolSpentAmount: breakdown.mempoolSpent.toString(),
        unsupportedAmount: breakdown.unsupported.toString(),
        componentsKnown: true,
        utxos: breakdown.spendableUtxos,
        fetchedAt: new Date(options.now()).toISOString(),
        stale: false,
        epoch: options.epoch,
      }
      // Always write, for the same freshness reason as the refresh path above.
      await options.cache.put(next)
    } catch (error) {
      throw new WalletWorkflowError(
        'The wallet could not cache the refreshed UTXOs.',
        'STORAGE_FAILURE',
        { cause: error },
      )
    }
  }
  return breakdown.spendableUtxos
}

function reviewOf(
  plan: TransactionPlan,
  senderAddress: Hex32,
  reviewedAt: string,
): PaymentReview {
  return {
    accountId: plan.accountId,
    senderAddress,
    recipient: plan.recipient,
    recipientData: plan.recipientData ?? ZERO_ADDRESS_DATA,
    amount: plan.amount.toString(),
    fee: plan.fee.toString(),
    nodeProfileId: plan.nodeProfile.id,
    nodeName: plan.nodeProfile.name,
    networkLabel: plan.nodeProfile.networkLabel,
    selectedUtxos: plan.selectedUtxos,
    outputs: plan.outputs,
    fingerprint: plan.fingerprint,
    reviewedAt,
  }
}

/**
 * Fetches fresh UTXOs and builds the reviewable payment plan. A stale cache
 * from a failed refresh blocks preparation until the node is refreshed.
 */
export async function preparePayment(
  input: PreparePaymentInput,
): Promise<PreparedPayment> {
  const now = input.now ?? Date.now
  let nodeProfile: NodeProfile
  let senderAddress: Hex32
  let recipient: Hex32
  let recipientData: Hex32
  let addresses: AccountAddressRecord[]
  try {
    nodeProfile = normalizeNodeProfile(input.nodeProfile)
    senderAddress = assertHex(input.account.address, 32, 'sender address')
    recipient = assertHex(input.recipient, 32, 'recipient')
    recipientData =
      input.recipientData === undefined
        ? ZERO_ADDRESS_DATA
        : assertHex(input.recipientData, 32, 'recipient data')
    addresses = accountAddresses(input.account)
  } catch (error) {
    throw new WalletWorkflowError(
      'The account, node profile, or recipient is invalid.',
      'INVALID_PAYMENT',
      { cause: error },
    )
  }
  const senderAddresses: SenderAddress[] = addresses.map((address) => ({
    address: address.address,
    data: address.data,
  }))

  const epoch = await readEpoch(
    input.reconciliation,
    input.account.id,
    nodeProfile.id,
  )

  if (input.cache !== undefined) {
    const cached = await input.cache.get(input.account.id, nodeProfile.id)
    if (cached !== undefined && !isPreparationEnabled(cached, epoch)) {
      throw new WalletWorkflowError(
        'Refresh the node before preparing another payment.',
        'PREPARATION_DISABLED',
      )
    }
  }

  const amount = normalizeAmount(input.amount)
  const fee = normalizeFee(input.fee)
  const utxos = await fetchFreshUtxos(
    {
      client: input.client,
      accountId: input.account.id,
      nodeProfileId: nodeProfile.id,
      cache: input.cache,
      epoch,
      now,
      signal: input.signal,
      ...(input.sweepCache === undefined ? {} : { sweepCache: input.sweepCache }),
    },
    addresses,
  )
  if (
    await isInvalidated(
      input.reconciliation,
      input.account.id,
      nodeProfile.id,
      epoch,
    )
  ) {
    if (input.cache !== undefined) {
      await storeStale(input.cache, input.account.id, nodeProfile.id)
    }
    throw new WalletWorkflowError(
      'The balance changed while node data was loading. Review the payment again.',
      'BALANCE_INVALIDATED',
    )
  }

  let plan: TransactionPlan
  try {
    plan = planPayment({
      accountId: input.account.id,
      nodeProfile,
      senderAddress,
      senderAddresses,
      recipient,
      recipientData,
      amount,
      fee,
      utxos,
    })
  } catch (error) {
    throw new WalletWorkflowError(
      error instanceof Error ? error.message : 'The payment could not be planned.',
      'INVALID_PAYMENT',
      { cause: error },
    )
  }

  const preparedAt = new Date(now()).toISOString()
  return {
    plan,
    review: reviewOf(plan, senderAddress, preparedAt),
    utxos,
    senderAddresses,
    preparedAt,
    epoch,
  }
}

/**
 * Refetches UTXOs before signing and replans the same payment. Any change to
 * the selected inputs produces a different fingerprint and invalidates review.
 */
export async function refetchAndVerifyPlan(
  prepared: PreparedPayment,
  options: RefetchPlanOptions,
): Promise<PreparedPayment> {
  const now = options.now ?? Date.now
  const { plan } = prepared
  let nextProfile = plan.nodeProfile
  if (options.currentProfile !== undefined) {
    let current: NodeProfile
    try {
      current = normalizeNodeProfile(options.currentProfile)
    } catch (error) {
      throw new WalletWorkflowError(
        'The node profile changed; review the payment again.',
        'PROFILE_CHANGED',
        { cause: error },
      )
    }
    const currentNetwork = current.network
    if (
      current.id !== plan.nodeProfile.id ||
      current.name !== plan.nodeProfile.name ||
      current.baseUrl !== plan.nodeProfile.baseUrl ||
      current.networkLabel !== plan.nodeProfile.networkLabel ||
      current.dedicated !== plan.nodeProfile.dedicated ||
      currentNetwork === undefined ||
      currentNetwork.networkId !== plan.nodeProfile.network.networkId ||
      currentNetwork.genesisHash !== plan.nodeProfile.network.genesisHash
    ) {
      throw new WalletWorkflowError(
        'The node profile changed; review the payment again.',
        'PROFILE_CHANGED',
      )
    }
    nextProfile = { ...current, network: currentNetwork }
  }
  const epoch =
    options.reconciliation === undefined
      ? prepared.epoch
      : await readEpoch(
          options.reconciliation,
          plan.accountId,
          plan.nodeProfile.id,
        )
  const utxos = await fetchFreshUtxos(
    {
      client: options.client,
      accountId: plan.accountId,
      nodeProfileId: plan.nodeProfile.id,
      cache: options.cache,
      epoch,
      now,
      signal: options.signal,
    },
    prepared.senderAddresses,
  )
  if (
    await isInvalidated(
      options.reconciliation,
      plan.accountId,
      plan.nodeProfile.id,
      epoch,
    )
  ) {
    if (options.cache !== undefined) {
      await storeStale(options.cache, plan.accountId, plan.nodeProfile.id)
    }
    throw new WalletWorkflowError(
      'The balance changed while node data was loading. Review the payment again.',
      'BALANCE_INVALIDATED',
    )
  }

  let nextPlan: TransactionPlan
  try {
    nextPlan = planPayment({
      accountId: plan.accountId,
      nodeProfile: nextProfile,
      senderAddress: prepared.review.senderAddress,
      senderAddresses: prepared.senderAddresses,
      recipient: plan.recipient,
      recipientData: plan.recipientData,
      amount: plan.amount,
      fee: plan.fee,
      utxos,
    })
  } catch (error) {
    throw new WalletWorkflowError(
      error instanceof Error ? error.message : 'The payment could not be planned.',
      'INVALID_PAYMENT',
      { cause: error },
    )
  }

  if (nextPlan.fingerprint !== plan.fingerprint) {
    throw new WalletWorkflowError(
      'The available UTXOs changed; review the payment again.',
      'PLAN_CHANGED',
    )
  }

  const reviewedAt = new Date(now()).toISOString()
  return {
    plan: nextPlan,
    review: reviewOf(nextPlan, prepared.review.senderAddress, reviewedAt),
    utxos,
    senderAddresses: prepared.senderAddresses,
    preparedAt: reviewedAt,
    epoch,
  }
}

/** Marks cached values for a profile stale after switching nodes. */
export async function invalidateNodeCaches(
  cache: CacheRepository,
  nodeProfileId: string,
): Promise<void> {
  await cache.markStaleForNode(nodeProfileId)
}

/** Convenience alias for callers that only need the fingerprint check. */
export async function refetchFingerprint(
  prepared: PreparedPayment,
  options: RefetchPlanOptions,
): Promise<Hex32> {
  const verified = await refetchAndVerifyPlan(prepared, options)
  return verified.review.fingerprint
}

// Keep the concrete client type in the public surface without requiring an
// import at call sites that only accept the narrow workflow interface.
export type HelmClientLike = Pick<HelmClient, 'getInfo' | 'getAddressUtxos'>
