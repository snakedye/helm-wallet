import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  createRepositories,
  openWalletDatabase,
  type AccountRecord,
} from '../lib/storage/db'
import { createVaultSync } from '../lib/storage/sync'
import type { LockReason } from '../lib/vault/lock'
import { VaultService, type VaultStatus } from '../lib/vault/service'
import { HelmClient } from '../lib/helm/client'
import { HelmTransportError } from '../lib/helm/errors'
import { normalizeNodeProfile } from '../lib/helm/profile'
import type { RevisedNodeInfo } from '../lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../lib/helm/types'
import { readBoundMempool } from '../lib/workflows/mempool'
import { recoverAbandonedSubmissions } from '../lib/workflows/submission'
import {
  ActivityPoller,
  resolveConfirmationProfile,
} from '../lib/workflows/activity'
import {
  checkNodeConnection,
  type NodeConnectionState,
} from '../features/settings/connection'
import {
  deleteCustomProfile,
  dedicatedProfileFromConfig,
  loadCustomProfiles,
  loadSelectedProfileId,
  networkBindingFromInfo,
  networkBindingsEqual,
  newProfileId,
  ProfileStoreError,
  saveCustomProfile,
  saveSelectedProfileId,
} from '../features/settings/profileStore'
import { validateNodeUrl } from '../features/settings/urlValidation'
import {
  loadAdvancedMode,
  saveAdvancedMode,
} from '../features/settings/advancedMode'
import {
  ActivityContext,
  BalancesContext,
  ProfilesContext,
  SELECTED_ACCOUNT_KEY,
  SessionContext,
} from './appContext'
import type {
  ActivityContextValue,
  AppStatus,
  BalancesContextValue,
  NodeProfileInput,
  NodeProfileProbe,
  ProfilesContextValue,
  SessionContextValue,
  WalletServices,
} from './appContext'
import {
  loadRuntimeConfig,
  runtimeConfigErrorMessage,
  type RuntimeConfig,
} from './runtimeConfig'
import {
  applyTheme,
  readThemePreference,
  resolveTheme,
  systemPrefersDark,
  writeThemePreference,
  type ThemePreference,
} from './theme'
import {
  readUnitPreference,
  writeUnitPreference,
  type UnitPreference,
} from './unit'
import { useOnlineStatus } from './useOnlineStatus'
interface ConnectionSnapshot {
  profileId: string | null
  state: NodeConnectionState
  info: RevisedNodeInfo | null
  syncing: boolean
  error: string | null
}
const connectionSnapshot = (
  profileId: string | null,
  state: NodeConnectionState,
  info: RevisedNodeInfo | null = null,
  syncing = false,
  error: string | null = null,
): ConnectionSnapshot => ({ profileId, state, info, syncing, error })
const idleConnection = (profileId: string | null) =>
  connectionSnapshot(profileId, 'idle')
const NETWORK_CHANGED =
  'This endpoint is on a different network. Add a new node profile instead.'
const networkChanged = (message = NETWORK_CHANGED) =>
  new ProfileStoreError(message, 'NETWORK_CHANGED')
const POLL_ERROR =
  'Confirmation polling failed. The node or profile may be unavailable.'
const RECOVERY_ERROR =
  'Interrupted payment recovery could not be completed. Balances remain unknown until the next refresh.'
const unavailableClientError = async (): Promise<never> => {
  throw new HelmTransportError(
    'The node profile for this activity is unavailable.',
  )
}
const fallbackActivityClient = {
  getInfo: unavailableClientError,
  getTransactionStatus: unavailableClientError,
}
const BALANCE_EVENTS = new Set(['balance', 'accounts', 'sync', 'deleted'])
const ACTIVITY_EVENTS = new Set(['accounts', 'sync', 'deleted'])
const RECIPIENT_EVENTS = new Set(['recipients', 'accounts', 'deleted'])
export function AppProviders({
  children,
  databaseName,
  recoveryGate,
}: {
  children: ReactNode
  databaseName?: string
  /** Test seam awaited before submission recovery starts; production leaves it undefined. */
  recoveryGate?: Promise<void>
}) {
  const [status, setStatus] = useState<AppStatus>('loading')
  const [startupError, setStartupError] = useState<string | null>(null)
  const [runtimeConfig, setRuntimeConfig] = useState<RuntimeConfig | null>(null)
  const [runtimeConfigError, setRuntimeConfigError] = useState<string | null>(
    null,
  )
  const [runtimeConfigLoading, setRuntimeConfigLoading] = useState(true)
  const [services, setServices] = useState<WalletServices | null>(null)
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null)
  const [lockReason, setLockReason] = useState<LockReason | null>(null)
  const [accounts, setAccounts] = useState<AccountRecord[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    null,
  )
  const [selectionHydrated, setSelectionHydrated] = useState(false)
  const [theme, setThemeState] = useState<ThemePreference>(() =>
    readThemePreference(),
  )
  const [unit, setUnitState] = useState<UnitPreference>(() =>
    readUnitPreference(),
  )
  const [advancedMode, setAdvancedModeState] = useState(false)
  const [balanceVersion, setBalanceVersion] = useState(0)
  const [recipientsVersion, setRecipientsVersion] = useState(0)
  const [reconciliationReady, setReconciliationReady] = useState(false)
  const [reconciliationError, setReconciliationError] = useState<string | null>(
    null,
  )
  const [activityVersion, setActivityVersion] = useState(0)
  const [activityError, setActivityError] = useState<string | null>(null)
  const [recoveredActivityCount, setRecoveredActivityCount] = useState(0)
  const [reorgWarningIds, setReorgWarningIds] = useState<string[]>([])
  const [customProfiles, setCustomProfiles] = useState<NodeProfile[]>([])
  const [selectedProfileIdState, setSelectedProfileIdState] = useState<
    string | null
  >(null)
  const [profileHydrated, setProfileHydrated] = useState(false)
  const [profileVersion, setProfileVersion] = useState(0)
  const [connection, setConnection] = useState<ConnectionSnapshot>(() =>
    idleConnection(null),
  )
  const servicesRef = useRef<WalletServices | null>(null)
  const checkRef = useRef<{
    controller: AbortController
    profileId: string
  } | null>(null)
  const activityPollerRef = useRef<ActivityPoller | null>(null)
  const online = useOnlineStatus()
  const cancelConnectionCheck = useCallback((profileId?: string) => {
    const active = checkRef.current
    if (
      active === null ||
      (profileId !== undefined && active.profileId !== profileId)
    )
      return false
    checkRef.current = null
    active.controller.abort()
    return true
  }, [])
  const refreshAccounts = useCallback(async () => {
    const current = servicesRef.current
    if (current === null) return
    try {
      const list = await current.repos.accounts.list()
      setAccounts(list)
      setSelectedAccountId((previous) =>
        list.some((account) => account.id === previous)
          ? previous
          : (list[0]?.id ?? null),
      )
      setVaultStatus((previous) =>
        previous === null
          ? previous
          : { ...previous, accountCount: list.length },
      )
    } catch {
      // Keep the last known public account list; the failing operation surfaces storage errors.
    }
  }, [])
  const reloadProfiles = useCallback(async () => {
    const current = servicesRef.current
    if (current === null) return
    try {
      const [custom, selected] = await Promise.all([
        loadCustomProfiles(current.repos.settings),
        loadSelectedProfileId(current.repos.settings),
      ])
      const selectedBefore = customProfiles.find(
        (profile) => profile.id === selectedProfileIdState,
      )
      const selectedAfter = custom.find((profile) => profile.id === selected)
      setCustomProfiles(custom)
      setSelectedProfileIdState(selected)
      setProfileVersion((version) => version + 1)
      if (
        selected !== selectedProfileIdState ||
        JSON.stringify(selectedBefore) !== JSON.stringify(selectedAfter)
      ) {
        cancelConnectionCheck()
        setConnection((previous) => idleConnection(previous.profileId))
      }
    } catch {
      // Keep the last known profile list; the next user action can retry.
    }
  }, [cancelConnectionCheck, customProfiles, selectedProfileIdState])
  const refreshVaultStatus = useCallback(async () => {
    const current = servicesRef.current
    if (current === null) return
    try {
      setVaultStatus(await current.vault.status())
    } catch {
      // Preserve the prior status; the calling view can show its own error.
    }
  }, [])
  const reloadRuntimeConfig = useCallback(async () => {
    setRuntimeConfigLoading(true)
    try {
      setRuntimeConfig(await loadRuntimeConfig())
      setRuntimeConfigError(null)
    } catch (error) {
      setRuntimeConfigError(runtimeConfigErrorMessage(error))
    } finally {
      setRuntimeConfigLoading(false)
    }
  }, [])
  const reconcile = useCallback(
    async (
      current: WalletServices,
      mode: 'boot' | 'retry',
      gate?: Promise<void>,
    ) => {
      setReconciliationReady(false)
      try {
        if (gate) await gate
        if (current !== servicesRef.current) return
        const recovered = await recoverAbandonedSubmissions({
          activity: current.repos.activity,
        })
        if (current !== servicesRef.current) return
        setReconciliationReady(true)
        setReconciliationError(null)
        if (mode === 'retry' || recovered.length)
          setBalanceVersion((version) => version + 1)
        if (recovered.length) {
          setRecoveredActivityCount(recovered.length)
          setActivityVersion((version) => version + 1)
          current.sync.post({ type: 'sync', at: Date.now() })
        }
      } catch {
        if (current !== servicesRef.current) return
        setReconciliationReady(false)
        setReconciliationError(RECOVERY_ERROR)
      }
    },
    [],
  )
  useEffect(() => {
    let cancelled = false
    let db: IDBDatabase | null = null
    let vault: VaultService | null = null
    let syncBus: ReturnType<typeof createVaultSync> | null = null
    void reloadRuntimeConfig()
    async function boot(): Promise<void> {
      try {
        const openedDb = await openWalletDatabase(
          databaseName === undefined ? {} : { name: databaseName },
        )
        if (cancelled) return void openedDb.close()
        db = openedDb
        const sync = createVaultSync()
        syncBus = sync
        const openedVault = await VaultService.open({
          db: openedDb,
          sync,
          onLock: (reason) => {
            setLockReason(reason)
            setVaultStatus((previous) =>
              previous === null ? previous : { ...previous, locked: true },
            )
          },
          onDelete: () => {
            setLockReason('delete')
            setVaultStatus({ exists: false, locked: true, accountCount: 0 })
            setAccounts([])
            setSelectedAccountId(null)
          },
          onAccountsChanged: () => void refreshAccounts(),
        })
        if (cancelled) {
          await openedVault.close()
          openedDb.close()
          return
        }
        vault = openedVault
        const repos = createRepositories(openedDb)
        const openedServices: WalletServices = {
          db: openedDb,
          repos,
          vault: openedVault,
          sync,
          mempool: {
            read: (profile, options) =>
              readBoundMempool(
                new HelmClient({ nodeUrl: profile.baseUrl }),
                profile,
                options,
              ),
          },
        }
        servicesRef.current = openedServices
        const [
          nextStatus,
          savedSelection,
          list,
          savedProfiles,
          savedProfileId,
          savedAdvancedMode,
        ] = await Promise.all([
          openedVault.status(),
          repos.settings.get(SELECTED_ACCOUNT_KEY),
          repos.accounts.list(),
          loadCustomProfiles(repos.settings),
          loadSelectedProfileId(repos.settings),
          loadAdvancedMode(repos.settings),
        ])
        if (cancelled) return
        setServices(openedServices)
        setVaultStatus(nextStatus)
        setAccounts(list)
        setCustomProfiles(savedProfiles)
        setSelectedProfileIdState(savedProfileId)
        setAdvancedModeState(savedAdvancedMode)
        setProfileHydrated(true)
        const savedId =
          typeof savedSelection === 'string' ? savedSelection : null
        setSelectedAccountId(
          savedId !== null && list.some((account) => account.id === savedId)
            ? savedId
            : (list[0]?.id ?? null),
        )
        setSelectionHydrated(true)
        setStatus('ready')
        // Recovery runs once under its Web Lock and never retries an ambiguous outcome.
        void reconcile(openedServices, 'boot', recoveryGate)
      } catch {
        if (cancelled) return
        setStartupError(
          'The encrypted wallet storage could not be opened. Check that this browser allows IndexedDB for this origin, then reload.',
        )
        setStatus('error')
      }
    }
    void boot()
    return () => {
      cancelled = true
      servicesRef.current = null
      if (vault !== null) void vault.close()
      if (db !== null) db.close()
      syncBus?.close()
      syncBus = null
    }
  }, [
    databaseName,
    reconcile,
    recoveryGate,
    reloadRuntimeConfig,
    refreshAccounts,
  ])
  useEffect(() => {
    if (!selectionHydrated || services === null) return
    void services.repos.settings
      .put(SELECTED_ACCOUNT_KEY, selectedAccountId)
      .catch(() => undefined)
  }, [selectedAccountId, selectionHydrated, services])
  useEffect(() => () => checkRef.current?.controller.abort(), [])
  useEffect(() => {
    const media =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null
    const apply = () =>
      applyTheme(resolveTheme(theme, media?.matches ?? systemPrefersDark()))
    apply()
    if (media === null || theme !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])
  const setTheme = useCallback((preference: ThemePreference) => {
    setThemeState(preference)
    writeThemePreference(preference)
  }, [])
  const setUnit = useCallback((preference: UnitPreference) => {
    setUnitState(preference)
    writeUnitPreference(preference)
  }, [])
  const setAdvancedMode = useCallback((enabled: boolean) => {
    setAdvancedModeState(enabled)
    const current = servicesRef.current
    if (current !== null)
      void saveAdvancedMode(current.repos.settings, enabled).catch(
        () => undefined,
      )
  }, [])
  const selectAccount = useCallback(
    (id: string | null) => setSelectedAccountId(id),
    [],
  )
  const retryReconciliation = useCallback(async () => {
    const current = servicesRef.current
    if (current) await reconcile(current, 'retry')
  }, [reconcile])
  const notifyActivityChanged = useCallback(() => {
    setActivityVersion((version) => version + 1)
    setBalanceVersion((version) => version + 1)
    activityPollerRef.current?.wake()
    servicesRef.current?.sync.post({ type: 'sync', at: Date.now() })
  }, [])
  useEffect(() => {
    if (services === null) return
    return services.sync.subscribe((message) => {
      if (BALANCE_EVENTS.has(message.type))
        setBalanceVersion((version) => version + 1)
      if (ACTIVITY_EVENTS.has(message.type))
        setActivityVersion((version) => version + 1)
      if (RECIPIENT_EVENTS.has(message.type))
        setRecipientsVersion((version) => version + 1)
      if (message.type === 'accounts' || message.type === 'sync')
        void reloadProfiles()
    })
  }, [reloadProfiles, services])
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    // One visible transition fires focus, pageshow, and visibilitychange in quick succession; coalesce them.
    let pending: ReturnType<typeof setTimeout> | null = null
    const scheduleRecheck = () => {
      if (pending !== null) return
      pending = setTimeout(() => {
        pending = null
        setBalanceVersion((version) => version + 1)
        if (reconciliationError !== null) void retryReconciliation()
      }, 0)
    }
    const handleVisibility = () =>
      document.visibilityState === 'visible' && scheduleRecheck()
    window.addEventListener('focus', scheduleRecheck)
    window.addEventListener('pageshow', scheduleRecheck)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      if (pending !== null) clearTimeout(pending)
      window.removeEventListener('focus', scheduleRecheck)
      window.removeEventListener('pageshow', scheduleRecheck)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [reconciliationError, retryReconciliation])
  useEffect(() => {
    if (!vaultStatus || !vaultStatus.exists || vaultStatus.locked) return
    setBalanceVersion((version) => version + 1)
    if (reconciliationError !== null) void retryReconciliation()
  }, [reconciliationError, retryReconciliation, vaultStatus])
  const wakeActivityPoller = useCallback(
    () => activityPollerRef.current?.wake(),
    [],
  )
  const pollActivityNow = useCallback(async () => {
    const poller = activityPollerRef.current
    if (poller === null) return
    try {
      // An explicit refresh must always read, not wait for the slow tier.
      await poller.pollOnce({ force: true, discardMissing: true })
    } catch {
      setActivityError(POLL_ERROR)
    }
  }, [])
  const dedicatedProfile = useMemo(
    () => dedicatedProfileFromConfig(runtimeConfig),
    [runtimeConfig],
  )
  const profiles = useMemo(
    () =>
      dedicatedProfile === null
        ? customProfiles
        : [
            dedicatedProfile,
            ...customProfiles.filter(
              (profile) => profile.id !== dedicatedProfile.id,
            ),
          ],
    [customProfiles, dedicatedProfile],
  )
  const selectedProfileId = useMemo(() => {
    if (
      selectedProfileIdState !== null &&
      profiles.some((profile) => profile.id === selectedProfileIdState)
    ) {
      return selectedProfileIdState
    }
    return dedicatedProfile?.id ?? profiles[0]?.id ?? null
  }, [dedicatedProfile, profiles, selectedProfileIdState])
  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId],
  )
  useEffect(() => {
    if (!profileHydrated || services === null) return
    void saveSelectedProfileId(
      services.repos.settings,
      selectedProfileId,
    ).catch(() => undefined)
  }, [profileHydrated, selectedProfileId, services])
  const markProfileStale = useCallback(async (id: string | null) => {
    const current = servicesRef.current
    if (current === null || id === null) return
    try {
      await Promise.all([
        current.repos.cache.markStaleForNode(id),
        current.repos.reconciliation.bumpForNode(id, 'profile', Date.now),
      ])
    } catch {
      // A cache cleanup failure must not hide the profile change; the next refresh marks stale normally.
    }
  }, [])
  const persistSelectedProfile = useCallback(async (id: string | null) => {
    const current = servicesRef.current
    if (current !== null)
      await saveSelectedProfileId(current.repos.settings, id)
  }, [])
  const selectProfile = useCallback(
    async (id: string | null) => {
      if (id !== null && !profiles.some((profile) => profile.id === id)) {
        throw new Error('That node profile does not exist.')
      }
      const previous = selectedProfile?.id ?? null
      await persistSelectedProfile(id)
      await Promise.all([markProfileStale(previous), markProfileStale(id)])
      if (id !== previous) {
        cancelConnectionCheck()
        setConnection(idleConnection(id))
      }
      setSelectedProfileIdState(id)
      setProfileVersion((version) => version + 1)
      servicesRef.current?.sync.post({ type: 'sync', at: Date.now() })
    },
    [
      cancelConnectionCheck,
      markProfileStale,
      persistSelectedProfile,
      profiles,
      selectedProfile,
    ],
  )
  const probeProfile = useCallback(
    async (
      input: { baseUrl: string },
      options: { signal?: AbortSignal } = {},
    ): Promise<NodeProfileProbe> => {
      const validated = validateNodeUrl(input.baseUrl)
      if (!validated.ok) throw new Error(validated.message)
      const info = await new HelmClient({ nodeUrl: validated.baseUrl }).getInfo(
        options.signal === undefined ? {} : { signal: options.signal },
      )
      return {
        baseUrl: validated.baseUrl,
        info,
        binding: networkBindingFromInfo(info),
      }
    },
    [],
  )
  const publishProfiles = useCallback((next: NodeProfile[], id: string) => {
    setCustomProfiles(next)
    setConnection((previous) =>
      previous.profileId === id
        ? idleConnection(next.some((profile) => profile.id === id) ? id : null)
        : previous,
    )
    setProfileVersion((version) => version + 1)
    servicesRef.current?.sync.post({ type: 'sync', at: Date.now() })
  }, [])
  const saveProfile = useCallback(
    async (input: NodeProfileInput): Promise<NodeProfile> => {
      const name = input.name.trim()
      const networkLabel = input.networkLabel.trim()
      if (name.length === 0) throw new Error('Enter a profile name.')
      if (networkLabel.length === 0) throw new Error('Enter a network label.')
      const validated = validateNodeUrl(input.baseUrl)
      if (!validated.ok) throw new Error(validated.message)
      let id: string
      let snapshot: NodeProfile | undefined
      if (input.id === undefined) {
        id = newProfileId()
      } else {
        id = input.id
        if (id === dedicatedProfile?.id)
          throw new Error(
            'The dedicated profile is built in and cannot be edited.',
          )
        if (!customProfiles.some((profile) => profile.id === id)) {
          throw new Error(
            'That node profile no longer exists. Reload and try again.',
          )
        }
        if (input.expectedProfile === undefined)
          throw new ProfileStoreError(
            'Reload the node profile before saving it.',
            'CONFLICT',
          )
        try {
          snapshot = normalizeNodeProfile(input.expectedProfile)
        } catch {
          throw new ProfileStoreError(
            'The node profile changed in another tab. Try again.',
            'CONFLICT',
          )
        }
        if (snapshot.id !== id)
          throw new ProfileStoreError(
            'The node profile target changed. Reload and try again.',
            'CONFLICT',
          )
      }
      let network = input.network
      if (snapshot?.network !== undefined) {
        if (validated.baseUrl !== snapshot.baseUrl) {
          if (network === undefined) {
            throw new ProfileStoreError(
              'Confirm the endpoint network before saving this profile.',
              'INVALID_PROFILE',
            )
          }
          if (!networkBindingsEqual(snapshot.network, network))
            throw networkChanged()
        } else {
          if (
            network !== undefined &&
            !networkBindingsEqual(snapshot.network, network)
          )
            throw networkChanged()
          network = snapshot.network
        }
      }
      const needsProbe =
        input.network !== undefined ||
        snapshot === undefined ||
        snapshot.network === undefined ||
        validated.baseUrl !== snapshot.baseUrl
      if (network !== undefined && needsProbe) {
        const probe = await probeProfile({ baseUrl: validated.baseUrl })
        if (!networkBindingsEqual(network, probe.binding))
          throw networkChanged()
        network = probe.binding
      }
      const profile = normalizeNodeProfile({
        id,
        name,
        baseUrl: validated.baseUrl,
        networkLabel,
        dedicated: false,
        ...(network === undefined ? {} : { network }),
      })
      const previous = selectedProfile?.id ?? null
      const shouldSelect = input.id === undefined || selectedProfileId === id
      const current = servicesRef.current
      const next =
        current === null
          ? input.id === undefined
            ? [...customProfiles, profile]
            : customProfiles.map((item) => (item.id === id ? profile : item))
          : await saveCustomProfile(current.repos.settings, profile, snapshot)
      if (shouldSelect && selectedProfileId !== id)
        await persistSelectedProfile(id)
      cancelConnectionCheck(id)
      if (input.id === undefined && previous !== null)
        cancelConnectionCheck(previous)
      if (input.id === undefined && previous !== null && previous !== id)
        await Promise.all([markProfileStale(previous), markProfileStale(id)])
      else await markProfileStale(id)
      if (shouldSelect) setSelectedProfileIdState(id)
      publishProfiles(next, id)
      return profile
    },
    [
      cancelConnectionCheck,
      publishProfiles,
      customProfiles,
      dedicatedProfile?.id,
      markProfileStale,
      persistSelectedProfile,
      probeProfile,
      selectedProfile,
      selectedProfileId,
    ],
  )
  const confirmProfileNetwork = useCallback(
    async (
      id: string,
      expectedNetwork: NetworkBinding,
    ): Promise<NodeProfile> => {
      if (id === dedicatedProfile?.id)
        throw new Error(
          'The dedicated profile uses the built-in Helm 0.3 network binding.',
        )
      const snapshot = customProfiles.find((profile) => profile.id === id)
      if (snapshot === undefined)
        throw new Error('That node profile does not exist.')
      if (snapshot.network !== undefined)
        throw new Error('This profile already has a confirmed network binding.')
      const probe = await probeProfile({ baseUrl: snapshot.baseUrl })
      if (!networkBindingsEqual(expectedNetwork, probe.binding)) {
        throw networkChanged(
          'The node now reports a different network than the one you reviewed. Check the node and try again.',
        )
      }
      const profile = normalizeNodeProfile({
        ...snapshot,
        network: probe.binding,
      })
      const current = servicesRef.current
      const next =
        current === null
          ? customProfiles.map((item) => (item.id === id ? profile : item))
          : await saveCustomProfile(current.repos.settings, profile, snapshot)
      cancelConnectionCheck(id)
      await markProfileStale(id)
      publishProfiles(next, id)
      return profile
    },
    [
      cancelConnectionCheck,
      publishProfiles,
      customProfiles,
      dedicatedProfile?.id,
      markProfileStale,
      probeProfile,
    ],
  )
  const deleteProfile = useCallback(
    async (id: string) => {
      if (!customProfiles.some((profile) => profile.id === id)) {
        throw new Error('That node profile is built in or does not exist.')
      }
      const current = servicesRef.current
      const next =
        current === null
          ? customProfiles.filter((profile) => profile.id !== id)
          : await deleteCustomProfile(current.repos.settings, id)
      const fallback = dedicatedProfile?.id ?? next[0]?.id ?? null
      const wasSelected = selectedProfileId === id
      if (wasSelected) await persistSelectedProfile(fallback)
      cancelConnectionCheck(id)
      if (wasSelected) {
        await Promise.all([markProfileStale(id), markProfileStale(fallback)])
        setSelectedProfileIdState(null)
      } else {
        await markProfileStale(id)
      }
      publishProfiles(next, id)
    },
    [
      cancelConnectionCheck,
      publishProfiles,
      customProfiles,
      dedicatedProfile?.id,
      markProfileStale,
      persistSelectedProfile,
      selectedProfileId,
    ],
  )
  const checkConnection = useCallback(
    async (profile?: NodeProfile) => {
      const target = profile ?? selectedProfile
      if (target === null) {
        cancelConnectionCheck()
        setConnection(
          connectionSnapshot(
            null,
            'incompatible',
            null,
            false,
            'Select a node profile first.',
          ),
        )
        return
      }
      checkRef.current?.controller.abort()
      const controller = new AbortController()
      checkRef.current = { controller, profileId: target.id }
      setConnection((previous) =>
        connectionSnapshot(
          target.id,
          'checking',
          previous.profileId === target.id ? previous.info : null,
          previous.profileId === target.id ? previous.syncing : false,
          null,
        ),
      )
      const result = await checkNodeConnection(
        new HelmClient({ nodeUrl: target.baseUrl }),
        target,
        {
          signal: controller.signal,
        },
      )
      if (controller.signal.aborted) return
      if (checkRef.current?.controller === controller) checkRef.current = null
      setConnection(
        connectionSnapshot(
          target.id,
          result.state,
          result.info,
          result.syncing,
          result.error,
        ),
      )
    },
    [cancelConnectionCheck, selectedProfile],
  )
  const activeConnection = useMemo<ConnectionSnapshot>(() => {
    const expected = selectedProfile?.id ?? null
    return connection.profileId === expected
      ? connection
      : idleConnection(expected)
  }, [connection, selectedProfile?.id])
  useEffect(() => {
    if (
      services === null ||
      vaultStatus?.exists !== true ||
      vaultStatus.locked ||
      !online
    )
      return
    const notifyActivityChange = () => {
      setActivityVersion((version) => version + 1)
      setBalanceVersion((version) => version + 1)
      setActivityError(null)
      services.sync.post({ type: 'sync', at: Date.now() })
    }
    const poller = new ActivityPoller({
      activity: services.repos.activity,
      client: fallbackActivityClient,
      profiles,
      // Locking mid-session stops polling without waiting for effect teardown.
      isLocked: () => vaultStatus.locked,
      resolveClient: (record) => {
        const profile = resolveConfirmationProfile(record, profiles)
        return profile === undefined
          ? null
          : new HelmClient({ nodeUrl: profile.baseUrl })
      },
      onDiscard: notifyActivityChange,
      onUpdate: (update) => {
        notifyActivityChange()
        if (update.chainReorgWarning)
          setReorgWarningIds((ids) =>
            ids.includes(update.id) ? ids : [...ids, update.id],
          )
      },
      onError: () => setActivityError(POLL_ERROR),
    })
    activityPollerRef.current = poller
    poller.start()
    return () => {
      poller.stop()
      if (activityPollerRef.current === poller) activityPollerRef.current = null
    }
  }, [online, profiles, services, vaultStatus?.exists, vaultStatus?.locked])
  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId],
  )
  // Each slice has its own memo so a version bump in one cannot re-render another.
  const sessionSlice = useMemo<SessionContextValue>(
    () => ({
      status,
      startupError,
      runtimeConfig,
      runtimeConfigError,
      runtimeConfigLoading,
      reloadRuntimeConfig,
      services,
      vaultStatus,
      lockReason,
      refreshVaultStatus,
      accounts,
      selectedAccountId,
      selectedAccount,
      selectAccount,
      refreshAccounts,
      theme,
      setTheme,
      unit,
      setUnit,
      advancedMode,
      setAdvancedMode,
      online,
    }),
    [
      advancedMode,
      accounts,
      lockReason,
      online,
      refreshAccounts,
      refreshVaultStatus,
      reloadRuntimeConfig,
      runtimeConfig,
      runtimeConfigError,
      runtimeConfigLoading,
      selectAccount,
      selectedAccount,
      selectedAccountId,
      services,
      setAdvancedMode,
      setTheme,
      setUnit,
      startupError,
      status,
      theme,
      unit,
      vaultStatus,
    ],
  )
  const profilesSlice = useMemo<ProfilesContextValue>(
    () => ({
      profiles,
      dedicatedProfile,
      selectedProfileId,
      selectedProfile,
      selectProfile,
      probeProfile,
      saveProfile,
      confirmProfileNetwork,
      deleteProfile,
      profileVersion,
      checkConnection,
      nodeConnection: activeConnection.state,
      nodeSyncing: activeConnection.syncing,
      nodeInfo: activeConnection.info,
      nodeError: activeConnection.error,
    }),
    [
      activeConnection,
      checkConnection,
      confirmProfileNetwork,
      dedicatedProfile,
      deleteProfile,
      probeProfile,
      profileVersion,
      profiles,
      saveProfile,
      selectProfile,
      selectedProfile,
      selectedProfileId,
    ],
  )
  const balancesSlice = useMemo<BalancesContextValue>(
    () => ({
      balanceVersion,
      recipientsVersion,
      reconciliationReady,
      reconciliationError,
      retryReconciliation,
    }),
    [
      balanceVersion,
      recipientsVersion,
      reconciliationError,
      reconciliationReady,
      retryReconciliation,
    ],
  )
  const activitySlice = useMemo<ActivityContextValue>(
    () => ({
      activityVersion,
      activityError,
      recoveredActivityCount,
      reorgWarningIds,
      notifyActivityChanged,
      wakeActivityPoller,
      pollActivityNow,
    }),
    [
      activityError,
      activityVersion,
      notifyActivityChanged,
      pollActivityNow,
      recoveredActivityCount,
      reorgWarningIds,
      wakeActivityPoller,
    ],
  )
  // Production never provides a combined AppContext; narrow hooks must stay isolated.
  return (
    <SessionContext.Provider value={sessionSlice}>
      <ProfilesContext.Provider value={profilesSlice}>
        <BalancesContext.Provider value={balancesSlice}>
          <ActivityContext.Provider value={activitySlice}>
            {children}
          </ActivityContext.Provider>
        </BalancesContext.Provider>
      </ProfilesContext.Provider>
    </SessionContext.Provider>
  )
}
