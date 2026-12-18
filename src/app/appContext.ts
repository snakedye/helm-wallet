import { createContext, createElement, useContext, useMemo } from 'react'
import type { Context, ReactNode } from 'react'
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
  mempool?: MempoolReader
}
export interface NodeProfileInput {
  id?: string
  name: string
  baseUrl: string
  networkLabel: string
  network?: NetworkBinding
  expectedProfile?: NodeProfile
}
export interface NodeProfileProbe {
  baseUrl: string
  info: RevisedNodeInfo
  binding: NetworkBinding
}
export interface SessionContextValue {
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
  theme: ThemePreference
  setTheme: (preference: ThemePreference) => void
  unit: UnitPreference
  setUnit: (preference: UnitPreference) => void
  advancedMode: boolean
  setAdvancedMode: (enabled: boolean) => void
  online: boolean
}
export interface ProfilesContextValue {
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
    expectedNetwork: NetworkBinding,
  ) => Promise<NodeProfile>
  deleteProfile: (id: string) => Promise<void>
  profileVersion: number
  nodeConnection: NodeConnectionState
  nodeSyncing: boolean
  nodeInfo: RevisedNodeInfo | null
  nodeError: string | null
  checkConnection: (profile?: NodeProfile) => Promise<void>
}
export interface BalancesContextValue {
  balanceVersion: number
  recipientsVersion: number
  reconciliationReady: boolean
  reconciliationError: string | null
  retryReconciliation: () => Promise<void>
}
export interface ActivityContextValue {
  activityVersion: number
  activityError: string | null
  recoveredActivityCount: number
  reorgWarningIds: readonly string[]
  notifyActivityChanged: () => void
  wakeActivityPoller: () => void
  pollActivityNow: () => Promise<void>
}
export type AppContextValue = SessionContextValue &
  ProfilesContextValue &
  BalancesContextValue &
  ActivityContextValue
export const SessionContext = createContext<SessionContextValue | null>(null)
export const ProfilesContext = createContext<ProfilesContextValue | null>(null)
export const BalancesContext = createContext<BalancesContextValue | null>(null)
export const ActivityContext = createContext<ActivityContextValue | null>(null)
function useRequiredContext<T>(context: Context<T | null>, name: string): T {
  const value = useContext(context)
  if (value === null)
    throw new Error(`${name} must be used inside AppProviders`)
  return value
}
export const useAppSession = () =>
  useRequiredContext(SessionContext, 'useAppSession')
export const useAppProfiles = () =>
  useRequiredContext(ProfilesContext, 'useAppProfiles')
export const useAppBalances = () =>
  useRequiredContext(BalancesContext, 'useAppBalances')
export const useAppActivity = () =>
  useRequiredContext(ActivityContext, 'useAppActivity')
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
