import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppContextValue } from '../../app/appContext'
import { isRecord } from '../../lib/isRecord'
import { MAX_U64, tryWireHex } from '../../lib/helm/hex'
import { normalizeNodeProfile } from '../../lib/helm/profile'
import type { BoundNodeProfile, Hex32, NodeProfile } from '../../lib/helm/types'
import type {
  AccountRecord,
  ActivityRecord,
  CachedBalance,
  SettingsRepository,
  WalletRepositories,
} from '../../lib/storage/db'
import {
  INCOMING_ACTIVITY_KEY,
  REVISED_INCOMING_ACTIVITY_KEY,
  accountAddresses,
} from '../../lib/storage/db'
import {
  collectMempoolActivity,
  type MempoolActivityItem,
  type MempoolNodeEntries,
} from '../../lib/workflows/mempool'
export const MAX_INCOMING_OBSERVATIONS = 100
export type SentActivityItem = {
  kind: 'sent'
  id: string
  at: string
  record: ActivityRecord
}
export type ReceivedActivityItem = {
  kind: 'received'
  id: string
  at: string
  accountId: string
  accountName: string
  accountAddress: string
  amount: string
  txHash: string
  outputIndex: number
  current: boolean
  /** True for v1 observations without network provenance. */
  legacy: boolean
  nodeProfileId?: string
  networkId?: Hex32
}
export type WalletActivityItem =
  SentActivityItem | ReceivedActivityItem | MempoolActivityItem
export type IncomingObservation = {
  nodeProfileId: string
  networkId: Hex32
  accountId: string
  accountAddress: Hex32
  txHash: Hex32
  outputIndex: number
  amount: string
  firstSeenAt: string
}
export type LegacyIncomingObservation = {
  accountId: string
  accountAddress: string
  txHash: string
  outputIndex: number
  amount: string
  firstSeenAt: string
}
export type IncomingObservationMap = Record<string, IncomingObservation>
export type LegacyIncomingObservationMap = Record<
  string,
  LegacyIncomingObservation
>
export type WalletActivity = {
  items: WalletActivityItem[]
  loading: boolean
  error: string | null
  pendingError: string | null
  retry: () => void
}
export function incomingKey(
  networkId: string,
  accountId: string,
  txHash: string,
  outputIndex: number,
): string {
  return `${networkId}|${accountId}|${txHash}:${outputIndex}`
}
const canonicalHex32 = (value: unknown): Hex32 | undefined =>
  tryWireHex(value, 32, 'value')
const nonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0
function isCanonicalAmount(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value))
    return false
  try {
    return BigInt(value) <= MAX_U64
  } catch {
    return false
  }
}
const OBSERVATION_KEYS = [
  'nodeProfileId',
  'networkId',
  'accountId',
  'accountAddress',
  'txHash',
  'outputIndex',
  'amount',
  'firstSeenAt',
]
  .sort()
  .join(',')
function normalizeIncomingObservation(
  value: unknown,
  key: string,
): IncomingObservation | undefined {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(',') !== OBSERVATION_KEYS
  )
    return undefined
  const {
    nodeProfileId,
    accountId,
    accountAddress,
    txHash,
    outputIndex,
    amount,
    firstSeenAt,
  } = value
  if (
    !nonEmptyString(nodeProfileId) ||
    !nonEmptyString(accountId) ||
    !nonEmptyString(firstSeenAt) ||
    !Number.isInteger(outputIndex) ||
    (outputIndex as number) < 0 ||
    (outputIndex as number) > 255 ||
    !isCanonicalAmount(amount)
  )
    return undefined
  const networkId = canonicalHex32(value.networkId)
  const address = canonicalHex32(accountAddress)
  const hash = canonicalHex32(txHash)
  const index = outputIndex as number
  if (
    !networkId ||
    !address ||
    !hash ||
    incomingKey(networkId, accountId, hash, index) !== key
  )
    return undefined
  return {
    nodeProfileId,
    networkId,
    accountId,
    accountAddress: address,
    txHash: hash,
    outputIndex: index,
    amount,
    firstSeenAt,
  }
}
function isLegacyObservation(
  value: unknown,
): value is LegacyIncomingObservation {
  return (
    isRecord(value) &&
    typeof value.accountId === 'string' &&
    typeof value.accountAddress === 'string' &&
    typeof value.txHash === 'string' &&
    typeof value.outputIndex === 'number' &&
    typeof value.amount === 'string' &&
    typeof value.firstSeenAt === 'string'
  )
}
function limitObservations(
  observations: IncomingObservationMap,
): IncomingObservationMap {
  return Object.fromEntries(
    Object.entries(observations)
      .sort((left, right) =>
        right[1].firstSeenAt.localeCompare(left[1].firstSeenAt),
      )
      .slice(0, MAX_INCOMING_OBSERVATIONS),
  )
}
async function readEntries<T>(
  settings: SettingsRepository | undefined,
  settingsKey: string,
  normalize: (value: unknown, key: string) => T | undefined,
): Promise<Record<string, T>> {
  if (settings === undefined) return {}
  try {
    const value = await settings.get(settingsKey)
    if (!isRecord(value)) return {}
    const entries: Record<string, T> = {}
    for (const [key, entry] of Object.entries(value)) {
      const normalized = normalize(entry, key)
      if (normalized !== undefined) entries[key] = normalized
    }
    return entries
  } catch {
    return {}
  }
}
export async function readIncomingObservations(
  settings: SettingsRepository | undefined,
): Promise<IncomingObservationMap> {
  return limitObservations(
    await readEntries(
      settings,
      REVISED_INCOMING_ACTIVITY_KEY,
      normalizeIncomingObservation,
    ),
  )
}
export function readLegacyIncomingObservations(
  settings: SettingsRepository | undefined,
): Promise<LegacyIncomingObservationMap> {
  return readEntries(settings, INCOMING_ACTIVITY_KEY, (entry) =>
    isLegacyObservation(entry) ? entry : undefined,
  )
}
function earliestFirstSeenAt(left: string, right: string): string {
  const leftTime = Date.parse(left)
  const rightTime = Date.parse(right)
  if (
    Number.isFinite(leftTime) &&
    Number.isFinite(rightTime) &&
    leftTime !== rightTime
  ) {
    return leftTime < rightTime ? left : right
  }
  return left.localeCompare(right) <= 0 ? left : right
}
function boundProfileScope(profile: NodeProfile): BoundNodeProfile | undefined {
  try {
    const normalized = normalizeNodeProfile(profile)
    return normalized.network === undefined
      ? undefined
      : { ...normalized, network: normalized.network }
  } catch {
    return undefined
  }
}
export type CollectIncomingOptions = {
  caches: readonly CachedBalance[]
  accounts: readonly AccountRecord[]
  profiles: readonly NodeProfile[]
  /** Locally recorded payments, used for network-scoped change suppression. */
  records: readonly ActivityRecord[]
  stored: IncomingObservationMap
  now: () => number
}
export type CollectIncomingResult = {
  observations: IncomingObservationMap
  currentKeys: Set<string>
}
/**
 * Builds the network-scoped received-output ledger. The node exposes current
 * UTXOs, not transaction history, so an output is recorded the first time this
 * wallet sees it under a matching bound profile and kept after it is spent.
 */
export function collectIncomingObservations({
  caches,
  accounts,
  profiles,
  records,
  stored,
  now,
}: CollectIncomingOptions): CollectIncomingResult {
  const accountById = new Map(accounts.map((account) => [account.id, account]))
  const profileById = new Map<string, BoundNodeProfile>()
  for (const profile of profiles) {
    const bound = boundProfileScope(profile)
    if (bound !== undefined) profileById.set(bound.id, bound)
  }
  const sentScopeKeys = new Set<string>()
  for (const record of records) {
    const networkId = canonicalHex32(record.networkId)
    const txHash = canonicalHex32(record.transactionHash)
    if (networkId !== undefined && txHash !== undefined)
      sentScopeKeys.add(`${networkId}|${txHash}`)
  }
  const isChange = (networkId: string, txHash: string, outputIndex: number) =>
    outputIndex === 1 && sentScopeKeys.has(`${networkId}|${txHash}`)
  const observations: IncomingObservationMap = {}
  for (const [key, entry] of Object.entries(stored)) {
    const normalized = normalizeIncomingObservation(entry, key)
    if (
      normalized === undefined ||
      !accountById.has(normalized.accountId) ||
      isChange(normalized.networkId, normalized.txHash, normalized.outputIndex)
    )
      continue
    observations[key] = normalized
  }
  const currentKeys = new Set<string>()
  const timestamp = new Date(now()).toISOString()
  for (const cache of caches) {
    const networkId = canonicalHex32(cache.networkId)
    const profile = profileById.get(cache.nodeProfileId)
    const account = accountById.get(cache.accountId)
    if (
      networkId === undefined ||
      profile === undefined ||
      profile.network.networkId !== networkId ||
      account === undefined
    )
      continue
    const addressByCommitment = new Map(
      accountAddresses(account).map((address) => [address.address, address]),
    )
    for (const entry of cache.utxos) {
      const { output } = entry
      if (
        output.version !== 1 ||
        typeof output.amount !== 'bigint' ||
        output.amount < 0n ||
        output.amount > MAX_U64
      )
        continue
      const txHash = canonicalHex32(entry.id.tx_hash)
      const outputIndex = entry.id.index
      if (
        txHash === undefined ||
        !Number.isInteger(outputIndex) ||
        outputIndex < 0 ||
        outputIndex > 255 ||
        isChange(networkId, txHash, outputIndex)
      )
        continue
      const ownedAddress = addressByCommitment.get(output.commitment)
      if (ownedAddress === undefined || output.data !== ownedAddress.data)
        continue
      const key = incomingKey(networkId, account.id, txHash, outputIndex)
      currentKeys.add(key)
      const amount = output.amount.toString()
      const existing = observations[key]
      observations[key] =
        existing === undefined
          ? {
              nodeProfileId: profile.id,
              networkId,
              accountId: account.id,
              accountAddress: ownedAddress.address,
              txHash,
              outputIndex,
              amount,
              firstSeenAt: timestamp,
            }
          : {
              ...existing,
              amount,
              firstSeenAt: earliestFirstSeenAt(existing.firstSeenAt, timestamp),
            }
    }
  }
  const limited = limitObservations(observations)
  return {
    observations: limited,
    currentKeys: new Set(
      [...currentKeys].filter((key) => limited[key] !== undefined),
    ),
  }
}
function sentItems(
  records: readonly ActivityRecord[],
  scope: 'selected' | 'all',
  selectedAccountId: string | null,
): SentActivityItem[] {
  return records
    .filter(
      (record) => scope === 'all' || record.accountId === selectedAccountId,
    )
    .map((record) => ({
      kind: 'sent',
      id: `sent|${record.id}`,
      at: record.createdAt,
      record,
    }))
}
function receivedItems(
  observations: IncomingObservationMap,
  legacyObservations: LegacyIncomingObservationMap,
  currentKeys: ReadonlySet<string>,
  accounts: readonly AccountRecord[],
  scope: 'selected' | 'all',
  selectedAccountId: string | null,
): ReceivedActivityItem[] {
  const accountById = new Map(accounts.map((account) => [account.id, account]))
  const toItem =
    (legacy: boolean) =>
    ([key, entry]: [
      string,
      IncomingObservation | LegacyIncomingObservation,
    ]): ReceivedActivityItem | null => {
      const account = accountById.get(entry.accountId)
      if (
        account === undefined ||
        (scope !== 'all' && entry.accountId !== selectedAccountId)
      )
        return null
      const item: ReceivedActivityItem = {
        kind: 'received',
        id: `received|${legacy ? 'legacy|' : ''}${key}`,
        at: entry.firstSeenAt,
        accountId: entry.accountId,
        accountName: account.name,
        accountAddress: entry.accountAddress,
        amount: entry.amount,
        txHash: entry.txHash,
        outputIndex: entry.outputIndex,
        current: legacy ? false : currentKeys.has(key),
        legacy,
      }
      if ('nodeProfileId' in entry) {
        item.nodeProfileId = entry.nodeProfileId
        item.networkId = entry.networkId
      }
      return item
    }
  return [
    ...Object.entries(observations).map(toItem(false)),
    ...Object.entries(legacyObservations).map(toItem(true)),
  ].filter((item): item is ReceivedActivityItem => item !== null)
}
const activitySnapshots = new WeakMap<
  WalletRepositories,
  Map<string, WalletActivityItem[]>
>()
const MAX_ACTIVITY_SNAPSHOTS = 8
function activitySnapshotKey(
  scope: 'selected' | 'all',
  selectedAccountId: string | null,
  accounts: readonly AccountRecord[],
  profiles: readonly NodeProfile[],
): string {
  return JSON.stringify([
    scope,
    selectedAccountId,
    accounts.map((account) => [
      account.id,
      account.name,
      account.address,
      account.publicKeyHex,
    ]),
    profiles.map((profile) => {
      const bound = boundProfileScope(profile)
      return [
        profile.id,
        profile.baseUrl,
        bound?.network.networkId ?? null,
        bound?.network.genesisHash ?? null,
      ]
    }),
  ])
}
function snapshotStore(
  repos: WalletRepositories,
): Map<string, WalletActivityItem[]> {
  let store = activitySnapshots.get(repos)
  if (store === undefined) {
    store = new Map()
    activitySnapshots.set(repos, store)
  }
  return store
}
function readActivitySnapshot(
  repos: WalletRepositories,
  key: string,
): WalletActivityItem[] | undefined {
  return activitySnapshots.get(repos)?.get(key)
}
function writeActivitySnapshot(
  repos: WalletRepositories,
  key: string,
  items: WalletActivityItem[],
): void {
  const store = snapshotStore(repos)
  store.delete(key)
  store.set(key, items)
  while (store.size > MAX_ACTIVITY_SNAPSHOTS) {
    const oldest = store.keys().next().value
    if (oldest === undefined) break
    store.delete(oldest)
  }
}
function clearActivitySnapshots(repos: WalletRepositories): void {
  activitySnapshots.delete(repos)
}
export function useWalletActivity(
  app: AppContextValue,
  scope: 'selected' | 'all' = 'all',
  cacheRevision: string = '',
): WalletActivity {
  const {
    services,
    accounts,
    selectedAccount,
    activityVersion,
    balanceVersion,
    vaultStatus,
    profiles,
    online,
  } = app
  const active = services !== null && vaultStatus?.locked !== true
  const snapshotKey =
    services === null
      ? ''
      : activitySnapshotKey(
          scope,
          selectedAccount?.id ?? null,
          accounts,
          profiles,
        )
  const [items, setItems] = useState<WalletActivityItem[]>(() =>
    services === null
      ? []
      : (readActivitySnapshot(services.repos, snapshotKey) ?? []),
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pendingError, setPendingError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const scopeTokenRef = useRef(0)
  const retry = useCallback(() => setRetryToken((value) => value + 1), [])
  useEffect(() => {
    if (!active && services !== null) clearActivitySnapshots(services.repos)
  }, [active, services])
  useEffect(() => {
    if (!active || services === null) return
    let cancelled = false
    const scopeToken = ++scopeTokenRef.current
    const controller = new AbortController()
    const stale = () => cancelled || scopeTokenRef.current !== scopeToken
    const mempoolReader = services.mempool
    const boundProfiles = profiles.flatMap((profile) => {
      const bound = boundProfileScope(profile)
      return bound === undefined ? [] : [bound]
    })
    const mempoolRequest =
      online &&
      mempoolReader !== undefined &&
      boundProfiles.length > 0 &&
      accounts.length > 0
        ? Promise.all(
            boundProfiles.map(async (profile) => {
              try {
                const entries = await mempoolReader.read(profile, {
                  signal: controller.signal,
                })
                return { profile, entries }
              } catch {
                return null
              }
            }),
          )
        : Promise.resolve(null)
    void (async () => {
      setLoading(true)
      try {
        const records = await services.repos.activity.list()
        const caches =
          services.repos.cache === undefined
            ? []
            : await services.repos.cache.list()
        const [legacyStored, stored] = await Promise.all([
          readLegacyIncomingObservations(services.repos.settings),
          readIncomingObservations(services.repos.settings),
        ])
        if (stale()) return
        const { observations, currentKeys } = collectIncomingObservations({
          caches,
          accounts,
          profiles,
          records,
          stored,
          now: Date.now,
        })
        if (
          services.repos.settings !== undefined &&
          caches.length > 0 &&
          JSON.stringify(observations) !== JSON.stringify(stored)
        ) {
          await services.repos.settings
            .put(REVISED_INCOMING_ACTIVITY_KEY, observations)
            .catch(() => undefined)
        }
        if (stale()) return
        const mempoolResults = await mempoolRequest
        if (stale()) return
        let pending: MempoolActivityItem[] = []
        let pendingWarning: string | null = null
        if (mempoolResults !== null) {
          const nodes: MempoolNodeEntries[] = []
          let failed = false
          for (const result of mempoolResults) {
            if (result === null) failed = true
            else
              nodes.push({ profile: result.profile, entries: result.entries })
          }
          pending = collectMempoolActivity({
            nodes,
            accounts,
            records,
            caches,
            now: Date.now(),
          })
          if (failed)
            pendingWarning =
              'Some pending transactions could not be checked. Refresh to try again.'
        }
        const selectedId = selectedAccount?.id ?? null
        const scopedPending =
          scope === 'all'
            ? pending
            : pending.filter((item) => item.accountId === selectedId)
        const nextItems = [
          ...sentItems(records, scope, selectedId),
          ...receivedItems(
            observations,
            legacyStored,
            currentKeys,
            accounts,
            scope,
            selectedId,
          ),
          ...scopedPending,
        ].sort(
          (left, right) =>
            right.at.localeCompare(left.at) || left.id.localeCompare(right.id),
        )
        writeActivitySnapshot(services.repos, snapshotKey, nextItems)
        setItems(nextItems)
        setError(null)
        setPendingError(pendingWarning)
      } catch {
        if (!stale()) {
          setError('Activity could not be read from this browser.')
          setPendingError(null)
        }
      } finally {
        if (!stale()) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [
    accounts,
    active,
    activityVersion,
    balanceVersion,
    cacheRevision,
    online,
    profiles,
    scope,
    selectedAccount?.id,
    services,
    snapshotKey,
    retryToken,
  ])
  return {
    items: active ? items : [],
    loading: active ? loading : false,
    error: active ? error : null,
    pendingError: active ? pendingError : null,
    retry,
  }
}
