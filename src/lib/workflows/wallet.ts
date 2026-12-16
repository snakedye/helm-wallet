import type { HelmClient } from '../helm/client'
import { ZERO_ADDRESS_DATA } from '../helm/address'
import {
  isHelmAbortError,
  isHelmTransportError,
} from '../helm/errors'
import { MAX_U64, assertHex } from '../helm/hex'
import { planPayment, type SenderAddress } from '../helm/payment'
import { normalizeNodeProfile } from '../helm/profile'
import type { RevisedNodeInfo } from '../helm/schemas'
import type {
  Amount,
  BoundNodeProfile,
  Hex32,
  NetworkBinding,
  NodeProfile,
  Output,
  OutputEntry,
  OutputId,
  TransactionPlan,
  UtxoPage,
  WalletOutputEntry,
} from '../helm/types'
import {
  accountAddresses,
  type AccountAddressRecord,
  type AccountRecord,
  type BalanceReconciliationRepository,
  type CacheRepository,
  type CachedBalance,
} from '../storage/db'
import { UtxoSweepCache, type SweepCacheScope } from './sweep-cache'

/** The subset of the Helm client used by the wallet workflow. */
export interface WalletHelmClient {
  getNodeInfo(options?: { signal?: AbortSignal }): Promise<RevisedNodeInfo>
  getAddressUtxos(
    address: string,
    query?: { limit?: number; cursor?: string },
    options?: { signal?: AbortSignal },
  ): Promise<UtxoPage>
}

export type NodeConnectionState =
  | 'ready'
  | 'syncing'
  | 'unbound'
  | 'mismatch'
  | 'unreachable'
  | 'incompatible'

type FailedNodeState = Exclude<NodeConnectionState, 'ready'>

export type WalletWorkflowErrorCode =
  | 'NODE_UNREACHABLE'
  | 'NODE_INCOMPATIBLE'
  | 'NODE_SYNCING'
  | 'NODE_UNBOUND'
  | 'NODE_MISMATCH'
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
  /** All owned V1 outpoints, including those spent in the mempool. */
  ownedV1Outpoints: OutputId[]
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
  client: Pick<WalletHelmClient, 'getNodeInfo' | 'getAddressUtxos'>
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  /** Shared sweep from fee suggestion. Never meaningful for verification. */
  sweepCache?: UtxoSweepCache
}

export interface RefetchPlanOptions {
  client: Pick<WalletHelmClient, 'getNodeInfo' | 'getAddressUtxos'>
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  currentProfile?: NodeProfile
}

interface UtxoFetchOptions {
  client: Pick<WalletHelmClient, 'getNodeInfo' | 'getAddressUtxos'>
  accountId: string
  nodeProfile: BoundNodeProfile
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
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

function isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) {
    return true
  }
  if (isHelmAbortError(error)) {
    return true
  }
  return error instanceof WalletWorkflowError && isHelmAbortError(error.cause)
}

function nodeErrorMessage(state: FailedNodeState): string {
  switch (state) {
    case 'unreachable':
      return 'The Helm node could not be reached; cached state is stale.'
    case 'unbound':
      return "Confirm this node profile's network before continuing."
    case 'mismatch':
      return 'The node reports a different network than this profile; cached state is stale.'
    case 'syncing':
      return 'The Helm node is syncing; cached state is stale.'
    case 'incompatible':
      return 'The Helm node response is incompatible; cached state is stale.'
  }
}

function nodeErrorCode(state: FailedNodeState): WalletWorkflowErrorCode {
  switch (state) {
    case 'unreachable':
      return 'NODE_UNREACHABLE'
    case 'unbound':
      return 'NODE_UNBOUND'
    case 'mismatch':
      return 'NODE_MISMATCH'
    case 'syncing':
      return 'NODE_SYNCING'
    case 'incompatible':
      return 'NODE_INCOMPATIBLE'
  }
}

function nodeError(
  state: FailedNodeState,
  cause?: unknown,
): WalletWorkflowError {
  return new WalletWorkflowError(
    nodeErrorMessage(state),
    nodeErrorCode(state),
    cause === undefined ? undefined : { cause },
  )
}

function connectionFlags(state: NodeConnectionState): {
  reachable: boolean
  compatible: boolean
  ready: boolean
} {
  return {
    reachable: state !== 'unreachable' && state !== 'unbound',
    compatible:
      state === 'ready' || state === 'syncing' || state === 'mismatch',
    ready: state === 'ready',
  }
}

function normalizeBoundProfile(profile: NodeProfile): BoundNodeProfile {
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(profile)
  } catch (error) {
    throw new WalletWorkflowError('The node profile is invalid.', 'INVALID_PAYMENT', {
      cause: error,
    })
  }
  if (normalized.network === undefined) {
    throw nodeError('unbound')
  }
  return { ...normalized, network: normalized.network }
}

function profileNetwork(profile: NodeProfile): NetworkBinding | undefined {
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(profile)
  } catch (error) {
    throw new WalletWorkflowError('The node profile is invalid.', 'INVALID_PAYMENT', {
      cause: error,
    })
  }
  return normalized.network
}

function signalOptions(signal: AbortSignal | undefined): {
  signal?: AbortSignal
} {
  return signal === undefined ? {} : { signal }
}

export interface BoundNodeInfoRead {
  profile: BoundNodeProfile
  info: RevisedNodeInfo
}

/**
 * Fetches fresh revised `/info` and requires it to match the profile's accepted
 * network binding and report a nonsyncing node before financial reads proceed.
 */
export async function readBoundNodeInfo(
  client: Pick<WalletHelmClient, 'getNodeInfo'>,
  profileInput: NodeProfile,
  options: { signal?: AbortSignal } = {},
): Promise<BoundNodeInfoRead> {
  const profile = normalizeBoundProfile(profileInput)
  const network = profile.network
  let info: RevisedNodeInfo
  try {
    info = await client.getNodeInfo(signalOptions(options.signal))
  } catch (error) {
    throw nodeError(
      isTransportFailure(error) ? 'unreachable' : 'incompatible',
      error,
    )
  }
  if (
    info.network_id !== network.networkId ||
    info.genesis_hash !== network.genesisHash
  ) {
    throw nodeError('mismatch')
  }
  if (info.syncing) {
    throw nodeError('syncing')
  }
  return { profile, info }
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
  networkId: Hex32,
): Promise<CachedBalance | undefined> {
  const existing = await cache.get(accountId, nodeProfileId, networkId)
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

function isNodeWorkflowError(error: WalletWorkflowError): boolean {
  return (
    error.code === 'NODE_UNREACHABLE' ||
    error.code === 'NODE_INCOMPATIBLE' ||
    error.code === 'NODE_SYNCING' ||
    error.code === 'NODE_UNBOUND' ||
    error.code === 'NODE_MISMATCH'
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

function sweepScopeForOptions(
  options: ReadAccountBalanceOptions,
): SweepCacheScope {
  if (options.scope !== undefined) {
    return options.scope
  }
  return {
    ...(options.profileId === undefined ? {} : { profileId: options.profileId }),
    ...(options.nodeIdentity === undefined
      ? {}
      : { nodeIdentity: options.nodeIdentity }),
    ...(options.network === undefined ? {} : { network: options.network }),
  }
}

export interface ReadAccountBalanceOptions {
  /** Shares a recent sweep within one send draft. Never used by verification. */
  sweepCache?: UtxoSweepCache
  /** Profile/network scope; profiles or networks must never share a sweep. */
  scope?: SweepCacheScope
  /** Legacy scope inputs retained for direct callers. */
  nodeIdentity?: string
  network?: NetworkBinding
  profileId?: string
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
  const sweepCache = options.sweepCache
  const sweepKey =
    sweepCache === undefined
      ? null
      : UtxoSweepCache.keyFor(addresses, sweepScopeForOptions(options))
  if (sweepCache !== undefined && sweepKey !== null) {
    const shared = sweepCache.read(sweepKey)
    if (shared !== null) {
      return {
        ...shared,
        spendableUtxos: [...shared.spendableUtxos],
        ownedV1Outpoints: [...(shared.ownedV1Outpoints ?? [])],
      }
    }
  }

  let balance = 0n
  let spendable = 0n
  let mempoolSpent = 0n
  let unsupported = 0n
  const spendableUtxos: OutputEntry[] = []
  const ownedV1Outpoints: OutputId[] = []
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
        } else {
          ownedV1Outpoints.push({
            tx_hash: entry.id.tx_hash,
            index: entry.id.index,
          })
          if (entry.spent_in_mempool) {
            mempoolSpent += entry.output.amount
          } else {
            spendable += entry.output.amount
            spendableUtxos.push(toSpendableEntry(entry))
          }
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
    ownedV1Outpoints,
  }
  if (sweepCache !== undefined && sweepKey !== null) {
    // The whole breakdown is cached, so a later hit reports the same Mempool-spent
    // and Unsupported components this network read just measured.
    sweepCache.write(sweepKey, breakdown)
  }
  return breakdown
}

/**
 * Refreshes one account against a bound node profile through the Helm client.
 * Any transport or identity failure leaves only matching cached amounts stale
 * and disables preparation. No direct node fetch is performed here.
 */
export async function refreshAccount(
  account: Pick<AccountRecord, 'id' | 'address' | 'additionalAddresses'>,
  nodeProfile: NodeProfile,
  options: RefreshAccountOptions,
): Promise<RefreshResult> {
  const now = options.now ?? Date.now
  const network = profileNetwork(nodeProfile)
  if (network === undefined) {
    return {
      state: 'unbound',
      ...connectionFlags('unbound'),
      invalidatedDuringRead: false,
      cache: undefined,
      error: nodeError('unbound'),
    }
  }
  const epoch = await readEpoch(
    options.reconciliation,
    account.id,
    nodeProfile.id,
  )

  let info: RevisedNodeInfo
  try {
    info = await options.client.getNodeInfo(signalOptions(options.signal))
  } catch (error) {
    const state: FailedNodeState = isTransportFailure(error)
      ? 'unreachable'
      : 'incompatible'
    if (isAbortFailure(error, options.signal)) {
      const cache = await options.cache.get(
        account.id,
        nodeProfile.id,
        network.networkId,
      )
      return {
        state,
        ...connectionFlags(state),
        invalidatedDuringRead: false,
        cache,
        error: nodeError(state, error),
      }
    }
    return await failedRefresh(
      options,
      account.id,
      nodeProfile.id,
      state,
      network.networkId,
      error,
    )
  }
  if (isAbortFailure(undefined, options.signal)) {
    const cache = await options.cache.get(
      account.id,
      nodeProfile.id,
      network.networkId,
    )
    return {
      state: 'ready',
      reachable: true,
      compatible: true,
      ready: false,
      invalidatedDuringRead: true,
      cache,
    }
  }
  if (
    info.network_id !== network.networkId ||
    info.genesis_hash !== network.genesisHash
  ) {
    return await failedRefresh(
      options,
      account.id,
      nodeProfile.id,
      'mismatch',
      network.networkId,
    )
  }
  if (info.syncing) {
    return await failedRefresh(
      options,
      account.id,
      nodeProfile.id,
      'syncing',
      network.networkId,
    )
  }

  try {
    const breakdown = await readAccountBalance(
      options.client,
      accountAddresses(account),
      options.signal,
      {
        ...(options.sweepCache === undefined
          ? {}
          : { sweepCache: options.sweepCache }),
        scope: {
          profileId: nodeProfile.id,
          baseUrl: nodeProfile.baseUrl,
          network,
        },
      },
    )
    if (isAbortFailure(undefined, options.signal)) {
      const cache = await options.cache.get(
        account.id,
        nodeProfile.id,
        network.networkId,
      )
      return {
        state: 'ready',
        reachable: true,
        compatible: true,
        ready: false,
        invalidatedDuringRead: true,
        cache,
      }
    }
    const invalidated = await isInvalidated(
      options.reconciliation,
      account.id,
      nodeProfile.id,
      epoch,
    )
    if (invalidated) {
      const cache = await options.cache.get(
        account.id,
        nodeProfile.id,
        network.networkId,
      )
      return {
        state: 'ready',
        reachable: true,
        compatible: true,
        ready: false,
        invalidatedDuringRead: true,
        cache,
      }
    }
    const cache: CachedBalance = {
      accountId: account.id,
      nodeProfileId: nodeProfile.id,
      networkId: network.networkId,
      amount: breakdown.balance.toString(),
      spendableAmount: breakdown.spendable.toString(),
      mempoolSpentAmount: breakdown.mempoolSpent.toString(),
      unsupportedAmount: breakdown.unsupported.toString(),
      componentsKnown: true,
      utxos: breakdown.spendableUtxos,
      ownedV1Outpoints: breakdown.ownedV1Outpoints,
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
    return {
      state: 'ready',
      reachable: true,
      compatible: true,
      ready: true,
      invalidatedDuringRead: false,
      cache,
    }
  } catch (error) {
    if (isBalanceTooLargeError(error)) {
      const cache = isAbortFailure(error, options.signal)
        ? await options.cache.get(
            account.id,
            nodeProfile.id,
            network.networkId,
          )
        : await storeStale(
            options.cache,
            account.id,
            nodeProfile.id,
            network.networkId,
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
    const state: FailedNodeState = isTransportFailure(error)
      ? 'unreachable'
      : 'incompatible'
    if (isAbortFailure(error, options.signal)) {
      const cache = await options.cache.get(
        account.id,
        nodeProfile.id,
        network.networkId,
      )
      return {
        state,
        ...connectionFlags(state),
        invalidatedDuringRead: false,
        cache,
        error: nodeError(state, error),
      }
    }
    return await failedRefresh(
      options,
      account.id,
      nodeProfile.id,
      state,
      network.networkId,
      error,
    )
  }
}

async function failedRefresh(
  options: RefreshAccountOptions,
  accountId: string,
  nodeProfileId: string,
  state: FailedNodeState,
  networkId: Hex32,
  cause?: unknown,
): Promise<RefreshResult> {
  const cache = await storeStale(
    options.cache,
    accountId,
    nodeProfileId,
    networkId,
  )
  return {
    state,
    ...connectionFlags(state),
    invalidatedDuringRead: false,
    cache,
    error: nodeError(state, cause),
  }
}

/**
 * Cached data permits preparation only after a successful ready refresh. The
 * row must carry a network binding, and any supplied expected network must match.
 */
export function isPreparationEnabled(
  cache: CachedBalance | undefined,
  epoch: number,
  networkId?: Hex32,
): boolean {
  if (
    cache === undefined ||
    cache.stale !== false ||
    cache.componentsKnown !== true ||
    cache.epoch !== epoch ||
    cache.networkId === undefined
  ) {
    return false
  }
  return networkId === undefined || cache.networkId === networkId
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
    await readBoundNodeInfo(options.client, options.nodeProfile, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (isAbortFailure(undefined, options.signal)) {
      throw nodeError('unreachable')
    }
    breakdown = await readAccountBalance(
      options.client,
      addresses,
      options.signal,
      {
        ...(options.sweepCache === undefined
          ? {}
          : { sweepCache: options.sweepCache }),
        scope: {
          profileId: options.nodeProfile.id,
          baseUrl: options.nodeProfile.baseUrl,
          network: options.nodeProfile.network,
        },
      },
    )
  } catch (error) {
    if (options.cache !== undefined && !isAbortFailure(error, options.signal)) {
      await storeStale(
        options.cache,
        options.accountId,
        options.nodeProfile.id,
        options.nodeProfile.network.networkId,
      )
    }
    if (isBalanceTooLargeError(error)) {
      throw error
    }
    if (error instanceof WalletWorkflowError && isNodeWorkflowError(error)) {
      throw error
    }
    const state: FailedNodeState = isTransportFailure(error)
      ? 'unreachable'
      : 'incompatible'
    throw nodeError(state, error)
  }
  if (isAbortFailure(undefined, options.signal)) {
    throw nodeError('unreachable')
  }
  if (
    await isInvalidated(
      options.reconciliation,
      options.accountId,
      options.nodeProfile.id,
      options.epoch,
    )
  ) {
    throw new WalletWorkflowError(
      'The balance changed while node data was loading. Review the payment again.',
      'BALANCE_INVALIDATED',
    )
  }
  if (options.cache !== undefined) {
    try {
      const next: CachedBalance = {
        accountId: options.accountId,
        nodeProfileId: options.nodeProfile.id,
        networkId: options.nodeProfile.network.networkId,
        amount: breakdown.balance.toString(),
        spendableAmount: breakdown.spendable.toString(),
        mempoolSpentAmount: breakdown.mempoolSpent.toString(),
        unsupportedAmount: breakdown.unsupported.toString(),
        componentsKnown: true,
        utxos: breakdown.spendableUtxos,
        ownedV1Outpoints: breakdown.ownedV1Outpoints,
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
 * Fetches fresh bound UTXOs and builds the reviewable payment plan. A stale
 * cache from a failed refresh blocks preparation until the node is refreshed.
 */
export async function preparePayment(
  input: PreparePaymentInput,
): Promise<PreparedPayment> {
  const now = input.now ?? Date.now
  let nodeProfile: BoundNodeProfile
  let senderAddress: Hex32
  let recipient: Hex32
  let recipientData: Hex32
  let addresses: AccountAddressRecord[]
  try {
    const normalized = normalizeNodeProfile(input.nodeProfile)
    senderAddress = assertHex(input.account.address, 32, 'sender address')
    recipient = assertHex(input.recipient, 32, 'recipient')
    recipientData =
      input.recipientData === undefined
        ? ZERO_ADDRESS_DATA
        : assertHex(input.recipientData, 32, 'recipient data')
    addresses = accountAddresses(input.account)
    if (normalized.network === undefined) {
      throw nodeError('unbound')
    }
    nodeProfile = { ...normalized, network: normalized.network }
  } catch (error) {
    if (error instanceof WalletWorkflowError) {
      throw error
    }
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
  const networkId = nodeProfile.network.networkId

  if (input.cache !== undefined) {
    const cached = await input.cache.get(
      input.account.id,
      nodeProfile.id,
      networkId,
    )
    if (cached !== undefined && !isPreparationEnabled(cached, epoch, networkId)) {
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
      nodeProfile,
      cache: input.cache,
      reconciliation: input.reconciliation,
      epoch,
      now,
      signal: input.signal,
      ...(input.sweepCache === undefined ? {} : { sweepCache: input.sweepCache }),
    },
    addresses,
  )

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
 * Refetches bound UTXOs before signing and replans the same payment. Any change
 * to the selected inputs produces a different fingerprint and invalidates review.
 */
export async function refetchAndVerifyPlan(
  prepared: PreparedPayment,
  options: RefetchPlanOptions,
): Promise<PreparedPayment> {
  const now = options.now ?? Date.now
  const { plan } = prepared
  let nextProfile: BoundNodeProfile = plan.nodeProfile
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
  let epoch: number
  if (options.reconciliation === undefined) {
    epoch = prepared.epoch
  } else {
    try {
      epoch = await readEpoch(
        options.reconciliation,
        plan.accountId,
        plan.nodeProfile.id,
      )
    } catch (error) {
      throw new WalletWorkflowError(
        'The wallet could not read the balance state.',
        'STORAGE_FAILURE',
        { cause: error },
      )
    }
    if (epoch !== prepared.epoch) {
      throw new WalletWorkflowError(
        'The balance changed while node data was loading. Review the payment again.',
        'BALANCE_INVALIDATED',
      )
    }
  }
  const utxos = await fetchFreshUtxos(
    {
      client: options.client,
      accountId: plan.accountId,
      nodeProfile: nextProfile,
      cache: options.cache,
      reconciliation: options.reconciliation,
      epoch,
      now,
      signal: options.signal,
    },
    prepared.senderAddresses,
  )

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
export type HelmClientLike = Pick<
  HelmClient,
  'getNodeInfo' | 'getAddressUtxos'
>
