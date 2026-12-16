import { useCallback, useEffect, useRef, useState } from 'react'

import type { AppContextValue } from '../../app/appContext'
import { MAX_U64, assertWireHex } from '../../lib/helm/hex'
import { normalizeNodeProfile } from '../../lib/helm/profile'
import type {
  BoundNodeProfile,
  Hex32,
  NodeProfile,
} from '../../lib/helm/types'
import type {
  AccountRecord,
  ActivityRecord,
  CachedBalance,
  SettingsRepository,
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

export interface SentActivityItem {
  kind: 'sent'
  id: string
  at: string
  record: ActivityRecord
}

export interface ReceivedActivityItem {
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
  | SentActivityItem
  | ReceivedActivityItem
  | MempoolActivityItem

export interface IncomingObservation {
  nodeProfileId: string
  networkId: Hex32
  accountId: string
  accountAddress: Hex32
  txHash: Hex32
  outputIndex: number
  amount: string
  firstSeenAt: string
}

export interface LegacyIncomingObservation {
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

export interface WalletActivity {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalHex32(value: unknown): Hex32 | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    return assertWireHex(value, 32, 'value')
  } catch {
    return undefined
  }
}

function isCanonicalAmount(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    return false
  }
  try {
    const parsed = BigInt(value)
    return parsed >= 0n && parsed <= MAX_U64
  } catch {
    return false
  }
}

const INCOMING_OBSERVATION_KEYS = [
  'nodeProfileId',
  'networkId',
  'accountId',
  'accountAddress',
  'txHash',
  'outputIndex',
  'amount',
  'firstSeenAt',
].sort().join(',')

function normalizeIncomingObservation(
  value: unknown,
  key: string,
): IncomingObservation | undefined {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(',') !== INCOMING_OBSERVATION_KEYS
  ) {
    return undefined
  }
  if (
    typeof value.nodeProfileId !== 'string' ||
    value.nodeProfileId.length === 0 ||
    typeof value.accountId !== 'string' ||
    value.accountId.length === 0 ||
    typeof value.firstSeenAt !== 'string' ||
    value.firstSeenAt.length === 0 ||
    !Number.isInteger(value.outputIndex) ||
    (value.outputIndex as number) < 0 ||
    (value.outputIndex as number) > 255 ||
    !isCanonicalAmount(value.amount)
  ) {
    return undefined
  }
  const networkId = canonicalHex32(value.networkId)
  const accountAddress = canonicalHex32(value.accountAddress)
  const txHash = canonicalHex32(value.txHash)
  if (
    networkId === undefined ||
    accountAddress === undefined ||
    txHash === undefined
  ) {
    return undefined
  }
  const outputIndex = value.outputIndex as number
  if (
    incomingKey(networkId, value.accountId, txHash, outputIndex) !== key
  ) {
    return undefined
  }
  return {
    nodeProfileId: value.nodeProfileId,
    networkId,
    accountId: value.accountId,
    accountAddress,
    txHash,
    outputIndex,
    amount: value.amount,
    firstSeenAt: value.firstSeenAt,
  }
}

function isLegacyObservation(
  value: unknown,
): value is LegacyIncomingObservation {
  if (!isRecord(value)) {
    return false
  }
  return (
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
  const ordered = Object.entries(observations)
    .sort((left, right) =>
      right[1].firstSeenAt.localeCompare(left[1].firstSeenAt),
    )
    .slice(0, MAX_INCOMING_OBSERVATIONS)
  return Object.fromEntries(ordered)
}

export async function readIncomingObservations(
  settings: SettingsRepository | undefined,
): Promise<IncomingObservationMap> {
  if (settings === undefined) {
    return {}
  }
  try {
    const value = await settings.get(REVISED_INCOMING_ACTIVITY_KEY)
    if (!isRecord(value)) {
      return {}
    }
    const observations: IncomingObservationMap = {}
    for (const [key, entry] of Object.entries(value)) {
      const observation = normalizeIncomingObservation(entry, key)
      if (observation !== undefined) {
        observations[key] = observation
      }
    }
    return limitObservations(observations)
  } catch {
    return {}
  }
}

export async function readLegacyIncomingObservations(
  settings: SettingsRepository | undefined,
): Promise<LegacyIncomingObservationMap> {
  if (settings === undefined) {
    return {}
  }
  try {
    const value = await settings.get(INCOMING_ACTIVITY_KEY)
    if (!isRecord(value)) {
      return {}
    }
    const observations: LegacyIncomingObservationMap = {}
    for (const [key, entry] of Object.entries(value)) {
      if (isLegacyObservation(entry)) {
        observations[key] = entry
      }
    }
    return observations
  } catch {
    return {}
  }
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

function boundProfileScope(
  profile: NodeProfile,
): BoundNodeProfile | undefined {
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(profile)
  } catch {
    return undefined
  }
  if (normalized.network === undefined) {
    return undefined
  }
  return { ...normalized, network: normalized.network }
}

export interface CollectIncomingOptions {
  caches: readonly CachedBalance[]
  accounts: readonly AccountRecord[]
  profiles: readonly NodeProfile[]
  /** Locally recorded payments, used for network-scoped change suppression. */
  records: readonly ActivityRecord[]
  stored: IncomingObservationMap
  now: () => number
}

export interface CollectIncomingResult {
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
    if (bound !== undefined) {
      profileById.set(bound.id, bound)
    }
  }

  const sentScopeKeys = new Set<string>()
  for (const record of records) {
    const networkId = canonicalHex32(record.networkId)
    const txHash = canonicalHex32(record.transactionHash)
    if (networkId === undefined || txHash === undefined) {
      continue
    }
    sentScopeKeys.add(`${networkId}|${txHash}`)
  }

  const observations: IncomingObservationMap = {}
  for (const [key, entry] of Object.entries(stored)) {
    const normalized = normalizeIncomingObservation(entry, key)
    if (normalized === undefined) {
      continue
    }
    const isOurChange =
      sentScopeKeys.has(`${normalized.networkId}|${normalized.txHash}`) &&
      normalized.outputIndex === 1
    if (accountById.has(normalized.accountId) && !isOurChange) {
      observations[key] = normalized
    }
  }

  const currentKeys = new Set<string>()
  const timestamp = new Date(now()).toISOString()

  for (const cache of caches) {
    const networkId = canonicalHex32(cache.networkId)
    if (networkId === undefined) {
      continue
    }
    const profile = profileById.get(cache.nodeProfileId)
    if (profile === undefined || profile.network.networkId !== networkId) {
      continue
    }
    const account = accountById.get(cache.accountId)
    if (account === undefined) {
      continue
    }
    const addresses = accountAddresses(account)
    const addressByCommitment = new Map(
      addresses.map((address) => [address.address, address]),
    )
    for (const entry of cache.utxos) {
      if (
        entry.output.version !== 1 ||
        typeof entry.output.amount !== 'bigint' ||
        entry.output.amount < 0n ||
        entry.output.amount > MAX_U64
      ) {
        continue
      }
      const txHash = canonicalHex32(entry.id.tx_hash)
      const outputIndex = entry.id.index
      if (
        txHash === undefined ||
        !Number.isInteger(outputIndex) ||
        outputIndex < 0 ||
        outputIndex > 255
      ) {
        continue
      }
      const isOurChange =
        sentScopeKeys.has(`${networkId}|${txHash}`) && outputIndex === 1
      const ownedAddress = addressByCommitment.get(entry.output.commitment)
      if (
        isOurChange ||
        ownedAddress === undefined ||
        entry.output.data !== ownedAddress.data
      ) {
        continue
      }
      const key = incomingKey(networkId, account.id, txHash, outputIndex)
      currentKeys.add(key)
      const existing = observations[key]
      if (existing === undefined) {
        observations[key] = {
          nodeProfileId: profile.id,
          networkId,
          accountId: account.id,
          accountAddress: ownedAddress.address,
          txHash,
          outputIndex,
          amount: entry.output.amount.toString(),
          firstSeenAt: timestamp,
        }
      } else {
        observations[key] = {
          ...existing,
          amount: entry.output.amount.toString(),
          firstSeenAt: earliestFirstSeenAt(
            existing.firstSeenAt,
            timestamp,
          ),
        }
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
      (record) =>
        scope === 'all' || record.accountId === selectedAccountId,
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
  const scoped = (
    entry: { accountId: string },
  ): boolean => scope === 'all' || entry.accountId === selectedAccountId

  const scopedItems = Object.entries(observations)
    .filter(([, entry]) => scoped(entry))
    .map(([key, entry]): ReceivedActivityItem | null => {
      const account = accountById.get(entry.accountId)
      if (account === undefined) {
        return null
      }
      return {
        kind: 'received',
        id: `received|${key}`,
        at: entry.firstSeenAt,
        accountId: entry.accountId,
        accountName: account.name,
        accountAddress: entry.accountAddress,
        amount: entry.amount,
        txHash: entry.txHash,
        outputIndex: entry.outputIndex,
        current: currentKeys.has(key),
        legacy: false,
        nodeProfileId: entry.nodeProfileId,
        networkId: entry.networkId,
      }
    })

  const legacyItems = Object.entries(legacyObservations)
    .filter(([, entry]) => scoped(entry))
    .map(([key, entry]): ReceivedActivityItem | null => {
      const account = accountById.get(entry.accountId)
      if (account === undefined) {
        return null
      }
      return {
        kind: 'received',
        id: `received|legacy|${key}`,
        at: entry.firstSeenAt,
        accountId: entry.accountId,
        accountName: account.name,
        accountAddress: entry.accountAddress,
        amount: entry.amount,
        txHash: entry.txHash,
        outputIndex: entry.outputIndex,
        current: false,
        legacy: true,
      }
    })

  return [...scopedItems, ...legacyItems].filter(
    (item): item is ReceivedActivityItem => item !== null,
  )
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
  const [items, setItems] = useState<WalletActivityItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pendingError, setPendingError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const scopeTokenRef = useRef(0)
  const retry = useCallback(() => {
    setRetryToken((value) => value + 1)
  }, [])

  const active = services !== null && vaultStatus?.locked !== true

  useEffect(() => {
    if (!active || services === null) {
      return
    }
    let cancelled = false
    const scopeToken = ++scopeTokenRef.current
    const controller = new AbortController()
    const mempoolReader = services.mempool
    const boundProfiles: BoundNodeProfile[] = []
    for (const profile of profiles) {
      const bound = boundProfileScope(profile)
      if (bound !== undefined) {
        boundProfiles.push(bound)
      }
    }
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
        if (cancelled || scopeTokenRef.current !== scopeToken) {
          return
        }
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
          if (cancelled || scopeTokenRef.current !== scopeToken) {
            return
          }
          await services.repos.settings
            .put(REVISED_INCOMING_ACTIVITY_KEY, observations)
            .catch(() => undefined)
        }
        if (cancelled || scopeTokenRef.current !== scopeToken) {
          return
        }

        const mempoolResults = await mempoolRequest
        if (cancelled || scopeTokenRef.current !== scopeToken) {
          return
        }
        let pending: MempoolActivityItem[] = []
        let pendingWarning: string | null = null
        if (mempoolResults !== null) {
          const nodes: MempoolNodeEntries[] = []
          let failed = false
          for (const result of mempoolResults) {
            if (result === null) {
              failed = true
              continue
            }
            nodes.push({ profile: result.profile, entries: result.entries })
          }
          pending = collectMempoolActivity({
            nodes,
            accounts,
            records,
            caches,
            now: Date.now(),
          })
          if (failed) {
            pendingWarning =
              'Some pending transactions could not be checked. Refresh to try again.'
          }
        }
        const scopedPending =
          scope === 'all'
            ? pending
            : pending.filter(
                (item) => item.accountId === selectedAccount?.id,
              )

        const merged = [
          ...sentItems(records, scope, selectedAccount?.id ?? null),
          ...receivedItems(
            observations,
            legacyStored,
            currentKeys,
            accounts,
            scope,
            selectedAccount?.id ?? null,
          ),
          ...scopedPending,
        ].sort(
          (left, right) =>
            right.at.localeCompare(left.at) ||
            left.id.localeCompare(right.id),
        )
        setItems(merged)
        setError(null)
        setPendingError(pendingWarning)
      } catch {
        if (!cancelled && scopeTokenRef.current === scopeToken) {
          setError('Activity could not be read from this browser.')
          setPendingError(null)
        }
      } finally {
        if (!cancelled && scopeTokenRef.current === scopeToken) {
          setLoading(false)
        }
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
