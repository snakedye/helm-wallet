import { createContext, createElement, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'

import type { AccountRecord, WalletRepositories } from '../lib/storage/db'
import type { VaultSyncBus } from '../lib/storage/sync'
import type { LockReason } from '../lib/vault/lock'
import type { VaultService, VaultStatus } from '../lib/vault/service'
import type { RevisedNodeInfo } from '../lib/helm/schemas'
import type {
  BoundNodeProfile,
  MempoolEntry,
  NetworkBinding,
  NodeProfile,
} from '../lib/helm/types'
import type { NodeConnectionState } from '../features/settings/connection'
import type { RuntimeConfig } from './runtimeConfig'
import type { ThemePreference } from './theme'
import type { UnitPreference } from './unit'

export const SELECTED_ACCOUNT_KEY = 'helm.selectedAccount.v1'

export type AppStatus = 'loading' | 'ready' | 'error'

/** Reads the pending transactions reported by one bound node profile. */
export interface MempoolReader {
  read(
    profile: BoundNodeProfile,
    options?: { signal?: AbortSignal },
  ): Promise<MempoolEntry[]>
}

export interface WalletServices {
  db: IDBDatabase
  repos: WalletRepositories
  vault: VaultService
  sync: VaultSyncBus
  /** Optional so lightweight component fixtures can omit node reads. */
  mempool?: MempoolReader
}

export interface NodeProfileInput {
  id?: string
  name: string
  baseUrl: string
  networkLabel: string
  /** Binding accepted after reviewing a fresh /info probe. */
  network?: NetworkBinding
  /** Snapshot of the profile when an edit began, used for conflict checks. */
  expectedProfile?: NodeProfile
}

export interface NodeProfileProbe {
  baseUrl: string
  info: RevisedNodeInfo
  binding: NetworkBinding
}

export interface AppContextValue {
  status: AppStatus
  startupError: string | null
  runtimeConfig: RuntimeConfig | null
  runtimeConfigError: string | null
  runtimeConfigLoading: boolean
  reloadRuntimeConfig: () => Promise<void>
  services: WalletServices | null
  vaultStatus: VaultStatus | null
  lockReason: LockReason | null
  refreshVaultStatus: () => Promise<void>
  accounts: AccountRecord[]
  selectedAccountId: string | null
  selectedAccount: AccountRecord | null
  selectAccount: (id: string | null) => void
  refreshAccounts: () => Promise<void>
  profiles: NodeProfile[]
  dedicatedProfile: NodeProfile | null
  selectedProfileId: string | null
  selectedProfile: NodeProfile | null
  selectProfile: (id: string | null) => Promise<void>
  probeProfile: (
    input: { baseUrl: string },
    options?: { signal?: AbortSignal },
  ) => Promise<NodeProfileProbe>
  saveProfile: (input: NodeProfileInput) => Promise<NodeProfile>
  confirmProfileNetwork: (
    id: string,
    expectedNetwork?: NetworkBinding,
  ) => Promise<NodeProfile>
  deleteProfile: (id: string) => Promise<void>
  profileVersion: number
  nodeConnection: NodeConnectionState
  nodeSyncing: boolean
  nodeInfo: RevisedNodeInfo | null
  nodeError: string | null
  checkConnection: (profile?: NodeProfile) => Promise<void>
  theme: ThemePreference
  setTheme: (preference: ThemePreference) => void
  unit: UnitPreference
  setUnit: (preference: UnitPreference) => void
  advancedMode: boolean
  setAdvancedMode: (enabled: boolean) => void
  online: boolean
  balanceVersion: number
  recipientsVersion: number
  reconciliationReady: boolean
  reconciliationError: string | null
  retryReconciliation: () => Promise<void>
  activityVersion: number
  activityError: string | null
  recoveredActivityCount: number
  reorgWarningIds: readonly string[]
  notifyActivityChanged: () => void
  wakeActivityPoller: () => void
  pollActivityNow: () => Promise<void>
}

/**
 * Narrow slices of the app context. A balance version bump must not re-render a
 * component that only cares about the theme, so consumers can subscribe to the
 * slice they actually read. `useApp()` remains the full view for existing code.
 */
export type SessionContextValue = Pick<
  AppContextValue,
  | 'status'
  | 'startupError'
  | 'runtimeConfig'
  | 'runtimeConfigError'
  | 'runtimeConfigLoading'
  | 'reloadRuntimeConfig'
  | 'services'
  | 'vaultStatus'
  | 'lockReason'
  | 'refreshVaultStatus'
  | 'accounts'
  | 'selectedAccountId'
  | 'selectedAccount'
  | 'selectAccount'
  | 'refreshAccounts'
  | 'theme'
  | 'setTheme'
  | 'unit'
  | 'setUnit'
  | 'advancedMode'
  | 'setAdvancedMode'
  | 'online'
>

export type ProfilesContextValue = Pick<
  AppContextValue,
  | 'profiles'
  | 'dedicatedProfile'
  | 'selectedProfileId'
  | 'selectedProfile'
  | 'selectProfile'
  | 'probeProfile'
  | 'saveProfile'
  | 'confirmProfileNetwork'
  | 'deleteProfile'
  | 'profileVersion'
  | 'nodeConnection'
  | 'nodeSyncing'
  | 'nodeInfo'
  | 'nodeError'
  | 'checkConnection'
>

export type BalancesContextValue = Pick<
  AppContextValue,
  | 'balanceVersion'
  | 'recipientsVersion'
  | 'reconciliationReady'
  | 'reconciliationError'
  | 'retryReconciliation'
>

export type ActivityContextValue = Pick<
  AppContextValue,
  | 'activityVersion'
  | 'activityError'
  | 'recoveredActivityCount'
  | 'reorgWarningIds'
  | 'notifyActivityChanged'
  | 'wakeActivityPoller'
  | 'pollActivityNow'
>

export const SessionContext = createContext<SessionContextValue | null>(null)
export const ProfilesContext = createContext<ProfilesContextValue | null>(null)
export const BalancesContext = createContext<BalancesContextValue | null>(null)
export const ActivityContext = createContext<ActivityContextValue | null>(null)

/**
 * Narrow hooks read only their own slice. They deliberately do NOT fall back to a
 * combined context: `useContext` subscribes even when the value is unused, so a
 * fallback would re-render every narrow consumer on any change and defeat the
 * split. Fixtures provide all four slices through `AppContextHarness`.
 */
export function useAppSession(): SessionContextValue {
  const value = useContext(SessionContext)
  if (value === null) {
    throw new Error('useAppSession must be used inside AppProviders')
  }
  return value
}

export function useAppProfiles(): ProfilesContextValue {
  const value = useContext(ProfilesContext)
  if (value === null) {
    throw new Error('useAppProfiles must be used inside AppProviders')
  }
  return value
}

export function useAppBalances(): BalancesContextValue {
  const value = useContext(BalancesContext)
  if (value === null) {
    throw new Error('useAppBalances must be used inside AppProviders')
  }
  return value
}

export function useAppActivity(): ActivityContextValue {
  const value = useContext(ActivityContext)
  if (value === null) {
    throw new Error('useAppActivity must be used inside AppProviders')
  }
  return value
}

/**
 * Provides every slice from one full value. Test fixtures use this so components
 * can read narrow hooks without a fixture having to build four objects by hand.
 * Production never needs it: `AppProviders` publishes the slices directly.
 */
export function AppContextHarness({
  value,
  children,
}: {
  value: AppContextValue
  children: ReactNode
}) {
  return createElement(
    SessionContext.Provider,
    { value },
    createElement(
      ProfilesContext.Provider,
      { value },
      createElement(
        BalancesContext.Provider,
        { value },
        createElement(ActivityContext.Provider, { value }, children),
      ),
    ),
  )
}

/**
 * Full composed view. Kept for existing call sites; it still re-renders when any
 * slice changes, so prefer a narrow hook on hot paths.
 */
export function useApp(): AppContextValue {
  const session = useAppSession()
  const profiles = useAppProfiles()
  const balances = useAppBalances()
  const activity = useAppActivity()
  return useMemo(
    () => ({ ...session, ...profiles, ...balances, ...activity }),
    [session, profiles, balances, activity],
  )
}
