import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useApp } from '../../app/appContext'
import { HelmClient } from '../../lib/helm/client'
import type { Hex32, NodeProfile } from '../../lib/helm/types'
import type {
  AccountRecord,
  CachedBalance,
  WalletRepositories,
} from '../../lib/storage/db'
import {
  refreshAccount,
  type NodeConnectionState,
} from '../../lib/workflows/wallet'

export type BalanceFreshness = 'unknown' | 'loading' | 'fresh' | 'stale'

export interface PendingPaymentCaveat {
  activityId: string
  status: 'submitting' | 'submitted' | 'submission_unknown'
  amount: string
  recipient: string
  createdAt: string
}

export interface BalanceRefreshResult {
  cache: CachedBalance | undefined
  error: string | null
  superseded: boolean
  state?: NodeConnectionState
}

export interface AccountBalance {
  freshness: BalanceFreshness
  amount: string | null
  /** Total Balance across every owned output. */
  balanceAmount: string | null
  /** Actionable V1 balance; null until components are known. */
  spendableAmount: string | null
  mempoolSpentAmount: string | null
  unsupportedAmount: string | null
  componentsKnown: boolean | null
  fetchedAt: string | null
  cachedBalance: CachedBalance | undefined
  pending: PendingPaymentCaveat[]
  error: string | null
  refreshing: boolean
  canPrepare: boolean
  refresh: () => Promise<BalanceRefreshResult>
  reload: () => Promise<void>
}

interface Snapshot {
  key: string
  cache: CachedBalance | undefined
  epoch: number
  pending: PendingPaymentCaveat[]
  error: string | null
}

const EMPTY_SNAPSHOT: Snapshot = {
  key: '',
  cache: undefined,
  epoch: 0,
  pending: [],
  error: null,
}

/**
 * Boot-scoped share of one snapshot read. Several views mount a balance hook at
 * the same time and each used to repeat a full activity scan; the version is part
 * of the key so any invalidation still produces a fresh read.
 *
 * Scoped per repository so two databases in one page (tests, or a reset flow)
 * can never read each other's snapshot.
 */
const SNAPSHOT_TTL_MS = 1_000

interface SnapshotStore {
  cache: Map<string, { snapshot: Snapshot; at: number }>
  inFlight: Map<string, Promise<Snapshot>>
}

const snapshotStores = new WeakMap<WalletRepositories, SnapshotStore>()

function storeFor(repos: WalletRepositories): SnapshotStore {
  const existing = snapshotStores.get(repos)
  if (existing !== undefined) {
    return existing
  }
  const created: SnapshotStore = { cache: new Map(), inFlight: new Map() }
  snapshotStores.set(repos, created)
  return created
}

function snapshotKey(
  accountId: string,
  profileId: string,
  version: string,
): string {
  return `${accountId}|${profileId}|${version}`
}

export async function readSnapshotShared(
  repos: WalletRepositories,
  accountId: string,
  profileId: string,
  version: string,
  networkId: Hex32 | null,
  now: () => number = Date.now,
): Promise<Snapshot> {
  const { cache, inFlight } = storeFor(repos)
  const scope = networkId === null ? 'unbound' : `network:${networkId}`
  const key = snapshotKey(accountId, profileId, `${version}|${scope}`)
  const cached = cache.get(key)
  if (cached !== undefined && now() - cached.at < SNAPSHOT_TTL_MS) {
    return cached.snapshot
  }
  const existing = inFlight.get(key)
  if (existing !== undefined) {
    return existing
  }
  const pending = readSnapshot(repos, accountId, profileId, networkId)
    .then((snapshot) => {
      cache.set(key, { snapshot, at: now() })
      // Keep only the newest version per account/profile.
      for (const other of cache.keys()) {
        if (other !== key && other.startsWith(`${accountId}|${profileId}|`)) {
          cache.delete(other)
        }
      }
      return snapshot
    })
    .finally(() => {
      if (inFlight.get(key) === pending) {
        inFlight.delete(key)
      }
    })
  inFlight.set(key, pending)
  return pending
}

async function readSnapshot(
  repos: WalletRepositories,
  accountId: string,
  profileId: string,
  networkId: Hex32 | null,
): Promise<Snapshot> {
  const cacheRequest =
    networkId === null
      ? Promise.resolve(undefined)
      : repos.cache.get(accountId, profileId, networkId)
  const [cache, epochRecord] = await Promise.all([
    cacheRequest,
    repos.reconciliation.get(accountId, profileId),
  ])
  const epochAgain = await repos.reconciliation.get(accountId, profileId)
  const epoch = Math.max(
    epochRecord?.epoch ?? 0,
    epochAgain?.epoch ?? 0,
  )
  let pending: PendingPaymentCaveat[] = []
  let error: string | null = null
  try {
    // Scoped index read: this hook only ever needs one account's records.
    const records = await repos.activity.listByAccount(accountId)
    pending = records
      .filter((record) => {
        if (
          record.nodeProfileId !== profileId ||
          networkId === null ||
          record.networkId !== networkId
        ) {
          return false
        }
        return (
          record.status === 'submitting' ||
          record.status === 'submitted' ||
          record.status === 'submission_unknown'
        )
      })
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((record) => ({
        activityId: record.id,
        status: record.status as PendingPaymentCaveat['status'],
        amount: record.amount,
        recipient: record.recipient,
        createdAt: record.createdAt,
      }))
  } catch {
    error = 'Local payment records could not be read.'
  }
  return {
    key: '',
    cache,
    epoch,
    pending,
    error,
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : 'The balance could not be refreshed.'
}

export function useAccountBalance(
  account: AccountRecord | null,
  profile: NodeProfile | null,
  profileVersion: number,
): AccountBalance {
  const {
    services,
    activityVersion,
    balanceVersion,
    reconciliationReady,
    vaultStatus,
    online,
    nodeConnection,
    nodeSyncing,
    checkConnection,
  } = useApp()
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState<{
    key: string
    token: number
  } | null>(null)
  const request = useRef(0)
  const refreshRequest = useRef(0)
  const refreshAbort = useRef<AbortController | null>(null)
  const keyRef = useRef('')

  const accountId = account?.id ?? null
  const profileId = profile?.id ?? null
  const profileNetworkId = profile?.network?.networkId ?? null
  const profileGenesisHash = profile?.network?.genesisHash ?? null
  const bindingKey = `${profileNetworkId ?? ''}:${profileGenesisHash ?? ''}`
  const key = `${accountId ?? ''}|${profileId ?? ''}|${profileVersion}|${bindingKey}`
  const snapshotVersion = `${profileVersion}|${bindingKey}|${activityVersion}|${balanceVersion}`

  useEffect(() => {
    keyRef.current = key
    return () => {
      refreshAbort.current?.abort()
      refreshAbort.current = null
    }
  }, [key])

  const current = snapshot.key === key ? snapshot : EMPTY_SNAPSHOT

  const matchingCache = useMemo(() => {
    if (
      accountId === null ||
      profileId === null ||
      profileNetworkId === null
    ) {
      return undefined
    }
    const candidate = current.cache
    if (candidate === undefined) {
      return undefined
    }
    if (
      candidate.accountId !== accountId ||
      candidate.nodeProfileId !== profileId ||
      candidate.networkId !== profileNetworkId
    ) {
      return undefined
    }
    return candidate
  }, [accountId, current.cache, profileId, profileNetworkId])

  const load = useCallback(async (): Promise<void> => {
    const token = ++request.current
    const expectedKey = key
    if (services === null || accountId === null || profileId === null) {
      setSnapshot(EMPTY_SNAPSHOT)
      setLoading(false)
      return
    }
    try {
      const next = await readSnapshotShared(
        services.repos,
        accountId,
        profileId,
        snapshotVersion,
        profileNetworkId,
        Date.now,
      )
      if (request.current === token && keyRef.current === expectedKey) {
        setSnapshot({ ...next, key: expectedKey })
      }
    } catch (error) {
      if (request.current === token && keyRef.current === expectedKey) {
        setSnapshot({
          ...EMPTY_SNAPSHOT,
          key: expectedKey,
          error: errorMessage(error),
        })
      }
    } finally {
      if (request.current === token && keyRef.current === expectedKey) {
        setLoading(false)
      }
    }
  }, [
    accountId,
    key,
    profileId,
    profileNetworkId,
    services,
    snapshotVersion,
  ])

  useEffect(() => {
    const token = ++request.current
    const expectedKey = key
    if (services === null || accountId === null || profileId === null) {
      setSnapshot(EMPTY_SNAPSHOT)
      setLoading(false)
      return
    }
    setLoading(true)
    void readSnapshotShared(
      services.repos,
      accountId,
      profileId,
      snapshotVersion,
      profileNetworkId,
      Date.now,
    )
      .then((next) => {
        if (request.current === token && keyRef.current === expectedKey) {
          setSnapshot({ ...next, key: expectedKey })
        }
      })
      .catch((error) => {
        if (request.current === token && keyRef.current === expectedKey) {
          setSnapshot({
            ...EMPTY_SNAPSHOT,
            key: expectedKey,
            error: errorMessage(error),
          })
        }
      })
      .finally(() => {
        if (request.current === token && keyRef.current === expectedKey) {
          setLoading(false)
        }
      })
    return () => {
      request.current += 1
    }
  }, [
    accountId,
    activityVersion,
    balanceVersion,
    key,
    profileId,
    profileNetworkId,
    profileVersion,
    reconciliationReady,
    services,
    snapshotVersion,
    vaultStatus?.locked,
  ])

  const connectionBlocksFreshness =
    nodeSyncing === true ||
    (nodeConnection !== 'ready' && nodeConnection !== 'idle')

  const freshness = useMemo<BalanceFreshness>(() => {
    if (!reconciliationReady) {
      return 'unknown'
    }
    if (matchingCache === undefined) {
      const awaiting = snapshot.key !== key
      return loading || awaiting ? 'loading' : 'unknown'
    }
    if (
      connectionBlocksFreshness ||
      matchingCache.stale !== false ||
      matchingCache.epoch !== current.epoch
    ) {
      return 'stale'
    }
    return 'fresh'
  }, [
    connectionBlocksFreshness,
    current.epoch,
    key,
    loading,
    matchingCache,
    reconciliationReady,
    snapshot.key,
  ])

  const refresh = useCallback(async (): Promise<BalanceRefreshResult> => {
    if (services === null || account === null || profile === null) {
      return {
        cache: undefined,
        error: 'Select an account and a node profile first.',
        superseded: false,
      }
    }
    const expectedKey = key
    const token = ++request.current
    const refreshToken = ++refreshRequest.current
    refreshAbort.current?.abort()
    const controller = new AbortController()
    refreshAbort.current = controller
    setRefreshing({ key: expectedKey, token })
    const notify = () => {
      services.sync.post({
        type: 'balance',
        at: Date.now(),
        accountId: account.id,
        nodeProfileId: profile.id,
      })
    }
    const networkScope = profile.network?.networkId ?? null
    try {
      const result = await refreshAccount(account, profile, {
        client: new HelmClient({ nodeUrl: profile.baseUrl }),
        cache: services.repos.cache,
        reconciliation: services.repos.reconciliation,
        signal: controller.signal,
      })
      if (
        refreshRequest.current !== refreshToken ||
        keyRef.current !== expectedKey ||
        controller.signal.aborted
      ) {
        return { cache: undefined, error: null, superseded: true }
      }
      if (result.state !== 'ready') {
        void checkConnection(profile)
      }
      if (result.cache !== undefined) {
        notify()
      }
      const next = await readSnapshot(
        services.repos,
        account.id,
        profile.id,
        networkScope,
      )
      if (
        refreshRequest.current !== refreshToken ||
        keyRef.current !== expectedKey ||
        controller.signal.aborted
      ) {
        return { cache: undefined, error: null, superseded: true }
      }
      // A balance read that started before this refresh can resolve after the
      // cache write and would otherwise publish its older, empty snapshot.
      request.current += 1
      if (result.error !== undefined) {
        setSnapshot({ ...next, key: expectedKey, error: result.error.message })
        return {
          cache: undefined,
          error: result.error.message,
          superseded: false,
          state: result.state,
        }
      }
      if (
        result.invalidatedDuringRead ||
        !result.ready ||
        result.cache === undefined
      ) {
        const message = result.invalidatedDuringRead
          ? 'The balance changed while node data was loading. Refresh again.'
          : 'The balance could not be refreshed.'
        setSnapshot({ ...next, key: expectedKey, error: message })
        return {
          cache: undefined,
          error: message,
          superseded: false,
          state: result.state,
        }
      }
      setSnapshot({ ...next, key: expectedKey })
      if (
        result.cache.stale === true ||
        result.cache.epoch !== next.epoch ||
        networkScope === null ||
        result.cache.networkId !== networkScope
      ) {
        return {
          cache: undefined,
          error: null,
          superseded: false,
          state: result.state,
        }
      }
      return {
        cache: result.cache,
        error: null,
        superseded: false,
        state: result.state,
      }
    } catch (error) {
      if (
        refreshRequest.current !== refreshToken ||
        keyRef.current !== expectedKey ||
        controller.signal.aborted
      ) {
        return { cache: undefined, error: null, superseded: true }
      }
      const message = errorMessage(error)
      const next = await readSnapshot(
        services.repos,
        account.id,
        profile.id,
        networkScope,
      ).catch(() => EMPTY_SNAPSHOT)
      notify()
      if (
        keyRef.current === expectedKey &&
        refreshRequest.current === refreshToken
      ) {
        request.current += 1
        setSnapshot({ ...next, key: expectedKey, error: message })
      }
      return { cache: undefined, error: message, superseded: false }
    } finally {
      setRefreshing((active) =>
        active?.token === token ? null : active,
      )
      if (request.current === token && keyRef.current === expectedKey) {
        setLoading(false)
      }
      if (refreshAbort.current === controller) {
        refreshAbort.current = null
      }
    }
  }, [account, checkConnection, key, profile, services])

  const canPrepare =
    services !== null &&
    account !== null &&
    profile !== null &&
    profileNetworkId !== null &&
    reconciliationReady &&
    online &&
    nodeConnection === 'ready' &&
    nodeSyncing !== true &&
    freshness !== 'stale'

  const shownCache =
    freshness === 'fresh' || freshness === 'stale'
      ? matchingCache
      : undefined
  const componentsKnown = shownCache?.componentsKnown ?? null

  return {
    freshness,
    amount: shownCache?.amount ?? null,
    balanceAmount: shownCache?.amount ?? null,
    spendableAmount:
      shownCache !== undefined && shownCache.componentsKnown
        ? shownCache.spendableAmount
        : null,
    mempoolSpentAmount:
      shownCache !== undefined && shownCache.componentsKnown
        ? shownCache.mempoolSpentAmount
        : null,
    unsupportedAmount:
      shownCache !== undefined && shownCache.componentsKnown
        ? shownCache.unsupportedAmount
        : null,
    componentsKnown,
    fetchedAt: shownCache?.fetchedAt ?? null,
    cachedBalance: shownCache,
    pending: current.pending,
    error: current.error,
    refreshing: refreshing?.key === key,
    canPrepare,
    refresh,
    reload: load,
  }
}
