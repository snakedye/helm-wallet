import { CodedError } from '../CodedError'
import type { HelmClient } from '../helm/client'
import { ZERO_ADDRESS_DATA } from '../helm/address'
import { isHelmAbortError, isHelmTransportError } from '../helm/errors'
import { MAX_U64, assertHex } from '../helm/hex'
import {
  planPayment,
  type PlanPaymentInput,
  type SenderAddress,
} from '../helm/payment'
import {
  connectionState,
  nodeProfilesEqual,
  normalizeNodeProfile,
} from '../helm/profile'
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
export type WalletHelmClient = Pick<HelmClient, 'getInfo' | 'getAddressUtxos'>
export type NodeConnectionState =
  'ready' | 'syncing' | 'unbound' | 'mismatch' | 'unreachable' | 'incompatible'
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
/** A typed, UI-safe failure from refresh or payment preparation. */
export class WalletWorkflowError extends CodedError<WalletWorkflowErrorCode> {
  override name = 'WalletWorkflowError'
}
const wfError = (
  code: WalletWorkflowErrorCode,
  message: string,
  cause?: unknown,
) =>
  new WalletWorkflowError(
    message,
    code,
    cause === undefined ? undefined : { cause },
  )
export interface RefreshAccountOptions {
  client: WalletHelmClient
  cache: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  sweepCache?: UtxoSweepCache // optional shared sweep; omitted on the verification path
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
  ownedV1Outpoints: OutputId[] // all owned V1 outpoints, including mempool-spent ones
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
  client: WalletHelmClient
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  sweepCache?: UtxoSweepCache // never meaningful for verification
}
export interface RefetchPlanOptions {
  client: WalletHelmClient
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  now?: () => number
  signal?: AbortSignal
  currentProfile?: NodeProfile
}
export interface ReadAccountBalanceOptions {
  sweepCache?: UtxoSweepCache // shares a sweep within one send draft; never used by verification
  scope?: SweepCacheScope // profile/network scope; profiles or networks must never share a sweep
  nodeIdentity?: string
  network?: NetworkBinding
  profileId?: string // legacy direct-caller scope
}
interface UtxoFetchOptions {
  client: WalletHelmClient
  accountId: string
  nodeProfile: BoundNodeProfile
  cache?: CacheRepository
  reconciliation?: BalanceReconciliationRepository
  epoch: number
  now: () => number
  signal?: AbortSignal
  sweepCache?: UtxoSweepCache // shares a recent sweep with fee suggestion; omitted by verification
}
export interface BoundNodeInfoRead {
  profile: BoundNodeProfile
  info: RevisedNodeInfo
}
export interface ReadBoundNodeInfoOptions {
  signal?: AbortSignal
  allowSyncing?: boolean // background reads may proceed while syncing; balance/preparation/signing stay blocked
}
type Reconciliation = BalanceReconciliationRepository | undefined
const DECIMAL_U64 = /^(0|[1-9][0-9]*)$/
const UTXO_PAGE_LIMIT = 1000
const MAX_UTXO_PAGES_PER_ADDRESS = 100
const isTransportFailure = (error: unknown) =>
  isHelmTransportError(error) || isHelmAbortError(error)
function isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true ||
    isHelmAbortError(error) ||
    (error instanceof WalletWorkflowError && isHelmAbortError(error.cause))
  )
}
const nodeErrors = {
  unreachable: [
    'NODE_UNREACHABLE',
    'The Helm node could not be reached; cached state is stale.',
  ],
  unbound: [
    'NODE_UNBOUND',
    "Confirm this node profile's network before continuing.",
  ],
  mismatch: [
    'NODE_MISMATCH',
    'The node reports a different network than this profile; cached state is stale.',
  ],
  syncing: ['NODE_SYNCING', 'The Helm node is syncing; cached state is stale.'],
  incompatible: [
    'NODE_INCOMPATIBLE',
    'The Helm node response is incompatible; cached state is stale.',
  ],
} as const satisfies Record<
  FailedNodeState,
  readonly [WalletWorkflowErrorCode, string]
>
function nodeError(
  state: FailedNodeState,
  cause?: unknown,
): WalletWorkflowError {
  const [code, message] = nodeErrors[state]
  return wfError(code, message, cause)
}
export const nodeReadError = (error: unknown): WalletWorkflowError =>
  nodeError(isTransportFailure(error) ? 'unreachable' : 'incompatible', error)
function connectionFlags(state: NodeConnectionState) {
  return {
    reachable: state !== 'unreachable' && state !== 'unbound',
    compatible:
      state === 'ready' || state === 'syncing' || state === 'mismatch',
    ready: state === 'ready',
  }
}
function normalizeWalletProfile(profile: NodeProfile): NodeProfile {
  try {
    return normalizeNodeProfile(profile)
  } catch (error) {
    throw wfError('INVALID_PAYMENT', 'The node profile is invalid.', error)
  }
}
function normalizeBoundProfile(profile: NodeProfile): BoundNodeProfile {
  const normalized = normalizeWalletProfile(profile)
  if (normalized.network === undefined) throw nodeError('unbound')
  return { ...normalized, network: normalized.network }
}
const signalOptions = (signal: AbortSignal | undefined) =>
  signal === undefined ? {} : { signal }
/** Fetches fresh revised `/info` matching the profile's binding; syncing is rejected unless allowSyncing. */
export async function readBoundNodeInfo(
  client: Pick<WalletHelmClient, 'getInfo'>,
  profileInput: NodeProfile,
  options: ReadBoundNodeInfoOptions = {},
): Promise<BoundNodeInfoRead> {
  const profile = normalizeBoundProfile(profileInput)
  let info: RevisedNodeInfo
  try {
    info = await client.getInfo(signalOptions(options.signal))
  } catch (error) {
    throw nodeReadError(error)
  }
  const state = connectionState(profile.network, info)
  if (state !== 'ready' && !(state === 'syncing' && options.allowSyncing))
    throw nodeError(state)
  return { profile, info }
}
async function readEpoch(
  reconciliation: Reconciliation,
  accountId: string,
  nodeProfileId: string,
): Promise<number> {
  if (reconciliation === undefined) return 0
  return (await reconciliation.get(accountId, nodeProfileId))?.epoch ?? 0
}
async function isInvalidated(
  reconciliation: Reconciliation,
  accountId: string,
  nodeProfileId: string,
  epoch: number,
): Promise<boolean> {
  return (
    reconciliation !== undefined &&
    (await readEpoch(reconciliation, accountId, nodeProfileId)) !== epoch
  )
}
async function storeStale(
  cache: CacheRepository,
  accountId: string,
  nodeProfileId: string,
  networkId: Hex32,
): Promise<CachedBalance | undefined> {
  const existing = await cache.get(accountId, nodeProfileId, networkId)
  if (existing === undefined || existing.stale === true) return existing
  const record: CachedBalance = { ...existing, stale: true }
  try {
    await cache.put(record)
  } catch (error) {
    throw wfError(
      'STORAGE_FAILURE',
      'The wallet could not mark cached node data stale.',
      error,
    )
  }
  return record
}
const staleOrCached = (
  cache: CacheRepository,
  key: readonly [string, string, Hex32],
  signal: AbortSignal | undefined,
  cause: unknown,
) =>
  isAbortFailure(cause, signal) ? cache.get(...key) : storeStale(cache, ...key)
const balanceTooLarge = (cause?: unknown) =>
  wfError(
    'BALANCE_TOO_LARGE',
    'This account has too many outputs to list safely.',
    cause,
  )
const isBalanceTooLargeError = (error: unknown): error is WalletWorkflowError =>
  error instanceof WalletWorkflowError && error.code === 'BALANCE_TOO_LARGE'
const isNodeWorkflowError = (error: WalletWorkflowError) =>
  Object.values(nodeErrors).some(([code]) => error.code === code)
const toSpendableEntry = (entry: WalletOutputEntry): OutputEntry => ({
  id: entry.id,
  output: {
    version: 1,
    amount: entry.output.amount,
    data: entry.output.data,
    commitment: entry.output.commitment,
  },
})
function sweepScopeForOptions(
  options: ReadAccountBalanceOptions,
): SweepCacheScope {
  if (options.scope !== undefined) return options.scope
  return {
    ...(options.profileId === undefined
      ? {}
      : { profileId: options.profileId }),
    ...(options.nodeIdentity === undefined
      ? {}
      : { nodeIdentity: options.nodeIdentity }),
    ...(options.network === undefined ? {} : { network: options.network }),
  }
}
/** Pages all owned addresses into truthful balance components; non-advancing cursor/page cap fails closed. Only fee suggestion/review pass a sweepCache; verification never does. */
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
    if (shared !== null)
      return {
        ...shared,
        spendableUtxos: [...shared.spendableUtxos],
        ownedV1Outpoints: [...(shared.ownedV1Outpoints ?? [])],
      }
  }
  let balance = 0n,
    spendable = 0n,
    mempoolSpent = 0n,
    unsupported = 0n
  const spendableUtxos: OutputEntry[] = [],
    ownedV1Outpoints: OutputId[] = []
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
          entry.output.data !== address.data ||
          entry.pending
        )
          continue
        const key = `${entry.id.tx_hash}:${entry.id.index}`
        if (seen.has(key)) continue
        seen.add(key)
        balance += entry.output.amount
        if (entry.output.version !== 1) {
          unsupported += entry.output.amount
          continue
        }
        ownedV1Outpoints.push({
          tx_hash: entry.id.tx_hash,
          index: entry.id.index,
        })
        if (entry.spent_in_mempool) mempoolSpent += entry.output.amount
        else {
          spendable += entry.output.amount
          spendableUtxos.push(toSpendableEntry(entry))
        }
      }
      if (page.next_cursor === null) break
      if (page.next_cursor === cursor) throw balanceTooLarge()
      cursor = page.next_cursor
      if (++pageNumber >= MAX_UTXO_PAGES_PER_ADDRESS) throw balanceTooLarge()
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
    // Whole breakdown is cached, so a hit reports the same Mempool-spent and Unsupported components.
    sweepCache.write(sweepKey, breakdown)
  }
  return breakdown
}
/** Refreshes one account against a bound profile; failures mark only matching cached amounts stale. */
export async function refreshAccount(
  account: Pick<AccountRecord, 'id' | 'address' | 'additionalAddresses'>,
  nodeProfile: NodeProfile,
  options: RefreshAccountOptions,
): Promise<RefreshResult> {
  const now = options.now ?? Date.now
  const network = normalizeWalletProfile(nodeProfile).network
  if (network === undefined)
    return {
      state: 'unbound',
      ...connectionFlags('unbound'),
      invalidatedDuringRead: false,
      cache: undefined,
      error: nodeError('unbound'),
    }
  const key = [account.id, nodeProfile.id, network.networkId] as const
  const epoch = await readEpoch(
    options.reconciliation,
    account.id,
    nodeProfile.id,
  )
  const ready = { state: 'ready', reachable: true, compatible: true } as const
  const superseded = async (): Promise<RefreshResult> => ({
    ...ready,
    ready: false,
    invalidatedDuringRead: true,
    cache: await options.cache.get(...key),
  })
  const failure = async (
    state: FailedNodeState,
    cause?: unknown,
  ): Promise<RefreshResult> => ({
    state,
    ...connectionFlags(state),
    invalidatedDuringRead: false,
    cache: await staleOrCached(options.cache, key, options.signal, cause),
    error: nodeError(state, cause),
  })
  let info: RevisedNodeInfo
  try {
    info = await options.client.getInfo(signalOptions(options.signal))
  } catch (error) {
    return failure(
      isTransportFailure(error) ? 'unreachable' : 'incompatible',
      error,
    )
  }
  if (options.signal?.aborted) return superseded()
  const state = connectionState(network, info)
  if (state !== 'ready') return failure(state)
  try {
    const breakdown = await sweepBalance(
      options,
      accountAddresses(account),
      nodeProfile,
      network,
    )
    if (
      isAbortFailure(undefined, options.signal) ||
      (await isInvalidated(
        options.reconciliation,
        account.id,
        nodeProfile.id,
        epoch,
      ))
    ) {
      return superseded()
    }
    const cache = balanceSnapshot(breakdown, key, epoch, now)
    // Always write. Home uses fetchedAt even when the UTXOs have not changed.
    try {
      await options.cache.put(cache)
    } catch (cause) {
      return {
        ...ready,
        ready: true,
        invalidatedDuringRead: false,
        cache,
        error: wfError(
          'STORAGE_FAILURE',
          'The wallet could not cache the refreshed balance.',
          cause,
        ),
      }
    }
    return { ...ready, ready: true, invalidatedDuringRead: false, cache }
  } catch (error) {
    if (!isBalanceTooLargeError(error)) {
      return failure(
        isTransportFailure(error) ? 'unreachable' : 'incompatible',
        error,
      )
    }
    return {
      ...ready,
      ready: false,
      invalidatedDuringRead: false,
      cache: await staleOrCached(options.cache, key, options.signal, error),
      error,
    }
  }
}
export function sweepBalance(
  options: Pick<UtxoFetchOptions, 'client' | 'signal' | 'sweepCache'>,
  addresses: readonly { address: Hex32; data: Hex32 }[],
  profile: NodeProfile,
  network: NetworkBinding,
) {
  return readAccountBalance(options.client, addresses, options.signal, {
    sweepCache: options.sweepCache,
    scope: { profileId: profile.id, baseUrl: profile.baseUrl, network },
  })
}
function balanceSnapshot(
  breakdown: BalanceBreakdown,
  [accountId, nodeProfileId, networkId]: readonly [string, string, Hex32],
  epoch: number,
  now: () => number,
): CachedBalance {
  return {
    accountId,
    nodeProfileId,
    networkId,
    componentsKnown: true,
    stale: false,
    epoch,
    amount: breakdown.balance.toString(),
    spendableAmount: breakdown.spendable.toString(),
    mempoolSpentAmount: breakdown.mempoolSpent.toString(),
    unsupportedAmount: breakdown.unsupported.toString(),
    utxos: breakdown.spendableUtxos,
    ownedV1Outpoints: breakdown.ownedV1Outpoints,
    fetchedAt: new Date(now()).toISOString(),
  }
}
/** Cached data permits preparation only after a ready refresh with a matching network binding. */
export function isPreparationEnabled(
  cache: CachedBalance | undefined,
  epoch: number,
  networkId?: Hex32,
): boolean {
  return (
    cache !== undefined &&
    cache.stale === false &&
    cache.componentsKnown === true &&
    cache.epoch === epoch &&
    cache.networkId !== undefined &&
    (networkId === undefined || cache.networkId === networkId)
  )
}
function parseU64(value: Amount | string, allowZero: boolean): Amount {
  const parsed =
    typeof value === 'bigint'
      ? value
      : typeof value === 'string' && DECIMAL_U64.test(value)
        ? BigInt(value)
        : undefined
  if (
    parsed === undefined ||
    parsed > MAX_U64 ||
    parsed < (allowZero ? 0n : 1n)
  ) {
    throw wfError(
      'INVALID_PAYMENT',
      allowZero
        ? 'fee must be a non-negative unsigned 64-bit integer'
        : 'payment amount must be a positive unsigned 64-bit integer',
    )
  }
  return parsed
}
const normalizeAmount = (value: Amount | string) => parseU64(value, false)
const normalizeFee = (value: Amount | string | undefined) =>
  value === undefined ? 0n : parseU64(value, true)
async function fetchFreshUtxos(
  options: UtxoFetchOptions,
  addresses: readonly { address: Hex32; data: Hex32 }[],
): Promise<OutputEntry[]> {
  let breakdown: BalanceBreakdown
  try {
    await readBoundNodeInfo(
      options.client,
      options.nodeProfile,
      signalOptions(options.signal),
    )
    if (isAbortFailure(undefined, options.signal))
      throw nodeError('unreachable')
    breakdown = await sweepBalance(
      options,
      addresses,
      options.nodeProfile,
      options.nodeProfile.network,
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
    if (isBalanceTooLargeError(error)) throw error
    if (error instanceof WalletWorkflowError && isNodeWorkflowError(error))
      throw error
    throw nodeReadError(error)
  }
  if (isAbortFailure(undefined, options.signal)) throw nodeError('unreachable')
  if (
    await isInvalidated(
      options.reconciliation,
      options.accountId,
      options.nodeProfile.id,
      options.epoch,
    )
  ) {
    throw wfError(
      'BALANCE_INVALIDATED',
      'The balance changed while node data was loading. Review the payment again.',
    )
  }
  if (options.cache !== undefined) {
    try {
      const next = balanceSnapshot(
        breakdown,
        [
          options.accountId,
          options.nodeProfile.id,
          options.nodeProfile.network.networkId,
        ],
        options.epoch,
        options.now,
      )
      // Always write, for the same freshness reason as the refresh path above.
      await options.cache.put(next)
    } catch (error) {
      throw wfError(
        'STORAGE_FAILURE',
        'The wallet could not cache the refreshed UTXOs.',
        error,
      )
    }
  }
  return breakdown.spendableUtxos
}
export function planWalletPayment(input: PlanPaymentInput): TransactionPlan {
  try {
    return planPayment(input)
  } catch (error) {
    throw wfError(
      'INVALID_PAYMENT',
      error instanceof Error
        ? error.message
        : 'The payment could not be planned.',
      error,
    )
  }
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
interface PreparedInputs {
  nodeProfile: BoundNodeProfile
  senderAddress: Hex32
  recipient: Hex32
  recipientData: Hex32
  addresses: AccountAddressRecord[]
}
function normalizePreparedInputs(input: PreparePaymentInput): PreparedInputs {
  try {
    const normalized = normalizeNodeProfile(input.nodeProfile)
    const senderAddress = assertHex(input.account.address, 32, 'sender address')
    const recipient = assertHex(input.recipient, 32, 'recipient')
    const recipientData =
      input.recipientData === undefined
        ? ZERO_ADDRESS_DATA
        : assertHex(input.recipientData, 32, 'recipient data')
    const addresses = accountAddresses(input.account)
    if (normalized.network === undefined) throw nodeError('unbound')
    return {
      nodeProfile: { ...normalized, network: normalized.network },
      senderAddress,
      recipient,
      recipientData,
      addresses,
    }
  } catch (error) {
    if (error instanceof WalletWorkflowError) throw error
    throw wfError(
      'INVALID_PAYMENT',
      'The account, node profile, or recipient is invalid.',
      error,
    )
  }
}
/** Fetches fresh bound UTXOs and builds the reviewable plan; a stale cache blocks preparation. */
export async function preparePayment(
  input: PreparePaymentInput,
): Promise<PreparedPayment> {
  const now = input.now ?? Date.now
  const { nodeProfile, senderAddress, recipient, recipientData, addresses } =
    normalizePreparedInputs(input)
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
    if (
      cached !== undefined &&
      !isPreparationEnabled(cached, epoch, networkId)
    ) {
      throw wfError(
        'PREPARATION_DISABLED',
        'Refresh the node before preparing another payment.',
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
      ...(input.sweepCache === undefined
        ? {}
        : { sweepCache: input.sweepCache }),
    },
    addresses,
  )
  const plan = planWalletPayment({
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
function resolveCurrentProfile(
  currentProfile: NodeProfile | undefined,
  planProfile: BoundNodeProfile,
): BoundNodeProfile {
  if (currentProfile === undefined) return planProfile
  let current: NodeProfile
  try {
    current = normalizeNodeProfile(currentProfile)
  } catch (error) {
    throw wfError(
      'PROFILE_CHANGED',
      'The node profile changed; review the payment again.',
      error,
    )
  }
  if (
    current.network === undefined ||
    !nodeProfilesEqual(current, planProfile)
  ) {
    throw wfError(
      'PROFILE_CHANGED',
      'The node profile changed; review the payment again.',
    )
  }
  return { ...current, network: current.network }
}
async function requireEpoch(
  reconciliation: Reconciliation,
  accountId: string,
  nodeProfileId: string,
  expected: number,
): Promise<number> {
  if (reconciliation === undefined) return expected
  let epoch: number
  try {
    epoch = await readEpoch(reconciliation, accountId, nodeProfileId)
  } catch (error) {
    throw wfError(
      'STORAGE_FAILURE',
      'The wallet could not read the balance state.',
      error,
    )
  }
  if (epoch !== expected) {
    throw wfError(
      'BALANCE_INVALIDATED',
      'The balance changed while node data was loading. Review the payment again.',
    )
  }
  return epoch
}
/** Refetches bound UTXOs before signing and replans; any input change invalidates review. */
export async function refetchAndVerifyPlan(
  prepared: PreparedPayment,
  options: RefetchPlanOptions,
): Promise<PreparedPayment> {
  const now = options.now ?? Date.now
  const { plan } = prepared
  const nextProfile = resolveCurrentProfile(
    options.currentProfile,
    plan.nodeProfile,
  )
  const epoch = await requireEpoch(
    options.reconciliation,
    plan.accountId,
    plan.nodeProfile.id,
    prepared.epoch,
  )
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
  const nextPlan = planWalletPayment({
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
  if (nextPlan.fingerprint !== plan.fingerprint) {
    throw wfError(
      'PLAN_CHANGED',
      'The available UTXOs changed; review the payment again.',
    )
  }
  const reviewedAt = new Date(now()).toISOString()
  return {
    plan: nextPlan,
    senderAddresses: prepared.senderAddresses,
    utxos,
    epoch,
    review: reviewOf(nextPlan, prepared.review.senderAddress, reviewedAt),
    preparedAt: reviewedAt,
  }
}
