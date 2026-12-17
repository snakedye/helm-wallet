import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'

import type { AccountRecord } from '../lib/storage/db'
import { createRepositories, openWalletDatabase } from '../lib/storage/db'
import { createVaultSync } from '../lib/storage/sync'
import type { LockReason } from '../lib/vault/lock'
import { VaultService } from '../lib/vault/service'
import type { VaultStatus } from '../lib/vault/service'
import { HelmClient } from '../lib/helm/client'
import { HelmTransportError } from '../lib/helm/errors'
import { normalizeNodeProfile } from '../lib/helm/profile'
import type { RevisedNodeInfo } from '../lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../lib/helm/types'
import { invalidateNodeCaches } from '../lib/workflows/wallet'
import { readBoundMempool } from '../lib/workflows/mempool'
import { recoverAbandonedSubmissions } from '../lib/workflows/submission'
import {
  ActivityPoller,
  resolveConfirmationProfile,
} from '../lib/workflows/activity'
import { checkNodeConnection } from '../features/settings/connection'
import type { NodeConnectionState } from '../features/settings/connection'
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
import { loadRuntimeConfig, runtimeConfigErrorMessage } from './runtimeConfig'
import type { RuntimeConfig } from './runtimeConfig'
import {
  applyTheme,
  readThemePreference,
  resolveTheme,
  systemPrefersDark,
  writeThemePreference,
} from './theme'
import type { ThemePreference } from './theme'
import {
  readUnitPreference,
  writeUnitPreference,
} from './unit'
import type { UnitPreference } from './unit'
import { useOnlineStatus } from './useOnlineStatus'

interface ConnectionSnapshot {
  profileId: string | null
  state: NodeConnectionState
  info: RevisedNodeInfo | null
  syncing: boolean
  error: string | null
}

function idleConnection(profileId: string | null): ConnectionSnapshot {
  return {
    profileId,
    state: 'idle',
    info: null,
    syncing: false,
    error: null,
  }
}

export function AppProviders({
  children,
  databaseName,
  recoveryGate,
}: {
  children: ReactNode
  databaseName?: string
  /**
   * Test and harness seam: awaited before submission recovery starts so boot
   * ordering is deterministic. Production leaves it undefined.
   */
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
  const [connection, setConnection] = useState<ConnectionSnapshot>({
    profileId: null,
    state: 'idle',
    info: null,
    syncing: false,
    error: null,
  })

  const servicesRef = useRef<WalletServices | null>(null)
  const refreshAccountsRef = useRef<() => Promise<void>>(async () => undefined)
  const checkAbortRef = useRef<AbortController | null>(null)
  const checkProfileIdRef = useRef<string | null>(null)
  const activityPollerRef = useRef<ActivityPoller | null>(null)
  const online = useOnlineStatus()

  const cancelConnectionCheck = useCallback((profileId?: string) => {
    if (
      profileId !== undefined &&
      checkProfileIdRef.current !== profileId
    ) {
      return false
    }
    const controller = checkAbortRef.current
    checkAbortRef.current = null
    checkProfileIdRef.current = null
    controller?.abort()
    return controller !== null
  }, [])

  const refreshAccounts = useCallback(async () => {
    const current = servicesRef.current
    if (current === null) {
      return
    }
    try {
      const list = await current.repos.accounts.list()
      setAccounts(list)
      setSelectedAccountId((previous) => {
        if (previous !== null && list.some((account) => account.id === previous)) {
          return previous
        }
        return list[0]?.id ?? null
      })
      setVaultStatus((previous) =>
        previous === null
          ? previous
          : { ...previous, accountCount: list.length },
      )
    } catch {
      // Keep the last known public account list. A storage failure is surfaced
      // by the operation that needed it rather than by clearing the shell.
    }
  }, [])

  useEffect(() => {
    refreshAccountsRef.current = refreshAccounts
  }, [refreshAccounts])

  const reloadProfiles = useCallback(async () => {
    const current = servicesRef.current
    if (current === null) {
      return
    }
    try {
      const [custom, selected] = await Promise.all([
        loadCustomProfiles(current.repos.settings),
        loadSelectedProfileId(current.repos.settings),
      ])
      const selectedBefore = customProfiles.find(
        (profile) => profile.id === selectedProfileIdState,
      )
      const selectedAfter = custom.find(
        (profile) => profile.id === selected,
      )
      const selectedChanged =
        selected !== selectedProfileIdState ||
        JSON.stringify(selectedBefore) !== JSON.stringify(selectedAfter)
      setCustomProfiles(custom)
      setSelectedProfileIdState(selected)
      setProfileVersion((version) => version + 1)
      if (selectedChanged) {
        cancelConnectionCheck()
        setConnection((previousConnection) =>
          idleConnection(previousConnection.profileId),
        )
      }
    } catch {
      // Keep the last known profile list; the next user action can retry.
    }
  }, [cancelConnectionCheck, customProfiles, selectedProfileIdState])

  const refreshVaultStatus = useCallback(async () => {
    const current = servicesRef.current
    if (current === null) {
      return
    }
    try {
      setVaultStatus(await current.vault.status())
    } catch {
      // Preserve the prior status; the calling view can show its own error.
    }
  }, [])

  const reloadRuntimeConfig = useCallback(async () => {
    setRuntimeConfigLoading(true)
    try {
      const config = await loadRuntimeConfig()
      setRuntimeConfig(config)
      setRuntimeConfigError(null)
    } catch (error) {
      setRuntimeConfigError(runtimeConfigErrorMessage(error))
    } finally {
      setRuntimeConfigLoading(false)
    }
  }, [])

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
        if (cancelled) {
          openedDb.close()
          return
        }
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
          onAccountsChanged: () => {
            void refreshAccountsRef.current()
          },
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

        // One account-store read serves both the vault status count and the
        // rendered list; reading it twice at boot was pure duplication.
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
        if (cancelled) {
          return
        }

        setServices(openedServices)
        setVaultStatus(nextStatus)
        setAccounts(list)
        setCustomProfiles(savedProfiles)
        setSelectedProfileIdState(savedProfileId)
        setAdvancedModeState(savedAdvancedMode)
        setProfileHydrated(true)
        const savedId = typeof savedSelection === 'string' ? savedSelection : null
        setSelectedAccountId(
          savedId !== null && list.some((account) => account.id === savedId)
            ? savedId
            : (list[0]?.id ?? null),
        )
        setSelectionHydrated(true)
        // The shell renders now; recovery continues in parallel and keeps Send
        // disabled until it settles. Recovery still runs exactly once, under its
        // Web Lock, and never retries an ambiguous outcome.
        setReconciliationReady(false)
        setStatus('ready')
        void (async () => {
          try {
            if (recoveryGate !== undefined) {
              await recoveryGate
            }
            const recovered = await recoverAbandonedSubmissions({
              activity: repos.activity,
            })
            if (cancelled) {
              return
            }
            setReconciliationReady(true)
            setReconciliationError(null)
            if (recovered.length > 0) {
              setRecoveredActivityCount(recovered.length)
              setActivityVersion((version) => version + 1)
              setBalanceVersion((version) => version + 1)
              sync.post({ type: 'sync', at: Date.now() })
            }
          } catch {
            if (!cancelled) {
              setReconciliationReady(false)
              setReconciliationError(
                'Interrupted payment recovery could not be completed. Balances remain unknown until the next refresh.',
              )
            }
          }
        })()
      } catch {
        if (!cancelled) {
          setStartupError(
            'The encrypted wallet storage could not be opened. Check that this browser allows IndexedDB for this origin, then reload.',
          )
          setStatus('error')
        }
      }
    }

    void boot()

    return () => {
      cancelled = true
      servicesRef.current = null
      if (vault !== null) {
        void vault.close()
      }
      if (db !== null) {
        db.close()
      }
      syncBus?.close()
      syncBus = null
    }
  }, [databaseName, recoveryGate, reloadRuntimeConfig])

  useEffect(() => {
    if (!selectionHydrated || services === null) {
      return
    }
    void services.repos.settings
      .put(SELECTED_ACCOUNT_KEY, selectedAccountId)
      .catch(() => undefined)
  }, [selectedAccountId, selectionHydrated, services])

  useEffect(() => {
    return () => {
      checkAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    const media =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null
    const apply = () => {
      applyTheme(resolveTheme(theme, media?.matches ?? systemPrefersDark()))
    }
    apply()
    if (media === null || theme !== 'system') {
      return
    }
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

  const setAdvancedMode = useCallback(
    (enabled: boolean) => {
      setAdvancedModeState(enabled)
      const current = servicesRef.current
      if (current !== null) {
        void saveAdvancedMode(current.repos.settings, enabled).catch(
          () => undefined,
        )
      }
    },
    [],
  )

  const selectAccount = useCallback((id: string | null) => {
    setSelectedAccountId(id)
  }, [])

  const retryReconciliation = useCallback(async () => {
    const current = servicesRef.current
    if (current === null) {
      return
    }
    setReconciliationReady(false)
    try {
      const recovered = await recoverAbandonedSubmissions({
        activity: current.repos.activity,
      })
      setReconciliationReady(true)
      setReconciliationError(null)
      setBalanceVersion((version) => version + 1)
      if (recovered.length > 0) {
        setRecoveredActivityCount(recovered.length)
        setActivityVersion((version) => version + 1)
        current.sync.post({ type: 'sync', at: Date.now() })
      }
    } catch {
      setReconciliationReady(false)
      setReconciliationError(
        'Interrupted payment recovery could not be completed. Balances remain unknown until the next refresh.',
      )
    }
  }, [])

  const notifyActivityChanged = useCallback(() => {
    setActivityVersion((version) => version + 1)
    setBalanceVersion((version) => version + 1)
    activityPollerRef.current?.wake()
    servicesRef.current?.sync.post({ type: 'sync', at: Date.now() })
  }, [])

  useEffect(() => {
    if (services === null) {
      return
    }
    return services.sync.subscribe((message) => {
      if (
        message.type === 'balance' ||
        message.type === 'accounts' ||
        message.type === 'sync' ||
        message.type === 'deleted'
      ) {
        setBalanceVersion((version) => version + 1)
      }
      if (
        message.type === 'accounts' ||
        message.type === 'sync' ||
        message.type === 'deleted'
      ) {
        setActivityVersion((version) => version + 1)
      }
      if (
        message.type === 'recipients' ||
        message.type === 'accounts' ||
        message.type === 'deleted'
      ) {
        setRecipientsVersion((version) => version + 1)
      }
      if (message.type === 'accounts' || message.type === 'sync') {
        void reloadProfiles()
      }
    })
  }, [reloadProfiles, services])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return
    }
    // One visible transition fires focus, pageshow, and visibilitychange in
    // quick succession. Coalesce them into a single re-read so returning to the
    // tab does not run the whole balance/activity effect three times.
    let pending: ReturnType<typeof setTimeout> | null = null
    const scheduleRecheck = () => {
      if (pending !== null) {
        return
      }
      pending = setTimeout(() => {
        pending = null
        setBalanceVersion((version) => version + 1)
        if (reconciliationError !== null) {
          void retryReconciliation()
        }
      }, 0)
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        scheduleRecheck()
      }
    }
    window.addEventListener('focus', scheduleRecheck)
    window.addEventListener('pageshow', scheduleRecheck)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      if (pending !== null) {
        clearTimeout(pending)
        pending = null
      }
      window.removeEventListener('focus', scheduleRecheck)
      window.removeEventListener('pageshow', scheduleRecheck)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [reconciliationError, retryReconciliation])

  useEffect(() => {
    if (vaultStatus?.exists === true && vaultStatus.locked === false) {
      setBalanceVersion((version) => version + 1)
      if (reconciliationError !== null) {
        void retryReconciliation()
      }
    }
  }, [
    reconciliationError,
    retryReconciliation,
    vaultStatus?.exists,
    vaultStatus?.locked,
  ])

  const wakeActivityPoller = useCallback(() => {
    activityPollerRef.current?.wake()
  }, [])

  const pollActivityNow = useCallback(async () => {
    const poller = activityPollerRef.current
    if (poller === null) {
      return
    }
    try {
      // An explicit refresh must always read, not wait for the slow tier.
      await poller.pollOnce({ force: true })
    } catch {
      setActivityError(
        'Confirmation polling failed. The node or profile may be unavailable.',
      )
    }
  }, [])

  const dedicatedProfile = useMemo(
    () => dedicatedProfileFromConfig(runtimeConfig),
    [runtimeConfig],
  )

  const profiles = useMemo(() => {
    if (dedicatedProfile === null) {
      return customProfiles
    }
    return [
      dedicatedProfile,
      ...customProfiles.filter((profile) => profile.id !== dedicatedProfile.id),
    ]
  }, [customProfiles, dedicatedProfile])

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
    if (!profileHydrated || services === null) {
      return
    }
    void saveSelectedProfileId(
      services.repos.settings,
      selectedProfileId,
    ).catch(() => undefined)
  }, [profileHydrated, selectedProfileId, services])

  const markProfileStale = useCallback(async (id: string | null) => {
    const current = servicesRef.current
    if (current === null || id === null) {
      return
    }
    try {
      await Promise.all([
        invalidateNodeCaches(current.repos.cache, id),
        current.repos.reconciliation.bumpForNode(
          id,
          'profile',
          Date.now,
        ),
      ])
    } catch {
      // A cache cleanup failure must not hide the profile change. The next
      // refresh marks the data stale through its normal workflow.
    }
  }, [])

  const persistSelectedProfile = useCallback(async (id: string | null) => {
    const current = servicesRef.current
    if (current === null) {
      return
    }
    await saveSelectedProfileId(current.repos.settings, id)
  }, [])

  const selectProfile = useCallback(
    async (id: string | null) => {
      if (
        id !== null &&
        !profiles.some((profile) => profile.id === id)
      ) {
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
      if (!validated.ok) {
        throw new Error(validated.message)
      }
      const client = new HelmClient({ nodeUrl: validated.baseUrl })
      const info = await client.getInfo(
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

  const saveProfile = useCallback(
    async (input: NodeProfileInput): Promise<NodeProfile> => {
      const name = input.name.trim()
      const networkLabel = input.networkLabel.trim()
      if (name.length === 0) {
        throw new Error('Enter a profile name.')
      }
      if (networkLabel.length === 0) {
        throw new Error('Enter a network label.')
      }
      const validated = validateNodeUrl(input.baseUrl)
      if (!validated.ok) {
        throw new Error(validated.message)
      }

      let id: string
      let snapshot: NodeProfile | undefined
      if (input.id === undefined) {
        id = newProfileId()
      } else {
        id = input.id
        if (id === dedicatedProfile?.id) {
          throw new Error('The dedicated profile is built in and cannot be edited.')
        }
        if (!customProfiles.some((profile) => profile.id === id)) {
          throw new Error('That node profile no longer exists. Reload and try again.')
        }
        if (input.expectedProfile === undefined) {
          throw new ProfileStoreError(
            'Reload the node profile before saving it.',
            'CONFLICT',
          )
        }
        try {
          snapshot = normalizeNodeProfile(input.expectedProfile)
        } catch {
          throw new ProfileStoreError(
            'The node profile changed in another tab. Try again.',
            'CONFLICT',
          )
        }
        if (snapshot.id !== id) {
          throw new ProfileStoreError(
            'The node profile target changed. Reload and try again.',
            'CONFLICT',
          )
        }
      }

      let network: NetworkBinding | undefined
      if (snapshot !== undefined) {
        if (snapshot.network !== undefined) {
          if (validated.baseUrl !== snapshot.baseUrl) {
            if (input.network === undefined) {
              throw new ProfileStoreError(
                'Confirm the endpoint network before saving this profile.',
                'INVALID_PROFILE',
              )
            }
            if (!networkBindingsEqual(snapshot.network, input.network)) {
              throw new ProfileStoreError(
                'This endpoint is on a different network. Add a new node profile instead.',
                'NETWORK_CHANGED',
              )
            }
            network = input.network
          } else {
            if (
              input.network !== undefined &&
              !networkBindingsEqual(snapshot.network, input.network)
            ) {
              throw new ProfileStoreError(
                'This endpoint is on a different network. Add a new node profile instead.',
                'NETWORK_CHANGED',
              )
            }
            network = snapshot.network
          }
        } else {
          network = input.network
        }
      } else {
        network = input.network
      }

      if (
        network !== undefined &&
        (input.network !== undefined ||
          snapshot === undefined ||
          snapshot.network === undefined ||
          validated.baseUrl !== snapshot.baseUrl)
      ) {
        const probe = await probeProfile({ baseUrl: validated.baseUrl })
        if (!networkBindingsEqual(network, probe.binding)) {
          throw new ProfileStoreError(
            'This endpoint is on a different network. Add a new node profile instead.',
            'NETWORK_CHANGED',
          )
        }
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
          : await saveCustomProfile(
              current.repos.settings,
              profile,
              snapshot,
            )
      if (shouldSelect && selectedProfileId !== id) {
        await persistSelectedProfile(id)
      }
      cancelConnectionCheck(id)
      if (input.id === undefined && previous !== null) {
        cancelConnectionCheck(previous)
      }
      if (input.id === undefined && previous !== null && previous !== id) {
        await Promise.all([markProfileStale(previous), markProfileStale(id)])
      } else {
        await markProfileStale(id)
      }
      setCustomProfiles(next)
      if (shouldSelect) {
        setSelectedProfileIdState(id)
      }
      setConnection((previousConnection) =>
        previousConnection.profileId === id
          ? idleConnection(id)
          : previousConnection,
      )
      setProfileVersion((version) => version + 1)
      servicesRef.current?.sync.post({ type: 'sync', at: Date.now() })
      return profile
    },
    [
      cancelConnectionCheck,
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
    async (id: string, expectedNetwork: NetworkBinding): Promise<NodeProfile> => {
      if (id === dedicatedProfile?.id) {
        throw new Error(
          'The dedicated profile uses the built-in Helm 0.3 network binding.',
        )
      }
      const snapshot = customProfiles.find((profile) => profile.id === id)
      if (snapshot === undefined) {
        throw new Error('That node profile does not exist.')
      }
      if (snapshot.network !== undefined) {
        throw new Error('This profile already has a confirmed network binding.')
      }
      const probe = await probeProfile({ baseUrl: snapshot.baseUrl })
      if (!networkBindingsEqual(expectedNetwork, probe.binding)) {
        throw new ProfileStoreError(
          'The node now reports a different network than the one you reviewed. Check the node and try again.',
          'NETWORK_CHANGED',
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
      setCustomProfiles(next)
      setConnection((previousConnection) =>
        previousConnection.profileId === id
          ? idleConnection(id)
          : previousConnection,
      )
      setProfileVersion((version) => version + 1)
      servicesRef.current?.sync.post({ type: 'sync', at: Date.now() })
      return profile
    },
    [
      cancelConnectionCheck,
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
      if (wasSelected) {
        await persistSelectedProfile(fallback)
      }
      cancelConnectionCheck(id)
      if (wasSelected) {
        await Promise.all([markProfileStale(id), markProfileStale(fallback)])
      } else {
        await markProfileStale(id)
      }
      setCustomProfiles(next)
      if (wasSelected) {
        setSelectedProfileIdState(null)
      }
      setConnection((previousConnection) =>
        previousConnection.profileId === id
          ? idleConnection(null)
          : previousConnection,
      )
      setProfileVersion((version) => version + 1)
      servicesRef.current?.sync.post({ type: 'sync', at: Date.now() })
    },
    [
      cancelConnectionCheck,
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
        checkAbortRef.current?.abort()
        checkAbortRef.current = null
        checkProfileIdRef.current = null
        setConnection({
          profileId: null,
          state: 'incompatible',
          info: null,
          syncing: false,
          error: 'Select a node profile first.',
        })
        return
      }

      checkAbortRef.current?.abort()
      const controller = new AbortController()
      checkAbortRef.current = controller
      checkProfileIdRef.current = target.id
      setConnection((previous) => ({
        profileId: target.id,
        state: 'checking',
        // Keep the last answer for this profile on screen while the recheck
        // runs. Blanking it here collapsed the diagnostics and shifted the
        // layout on every refresh; the values now update in place.
        info: previous.profileId === target.id ? previous.info : null,
        syncing: previous.profileId === target.id ? previous.syncing : false,
        error: null,
      }))

      const client = new HelmClient({ nodeUrl: target.baseUrl })
      const result = await checkNodeConnection(client, target, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) {
        return
      }
      if (checkAbortRef.current === controller) {
        checkAbortRef.current = null
        checkProfileIdRef.current = null
      }
      setConnection({
        profileId: target.id,
        state: result.state,
        info: result.info,
        syncing: result.syncing,
        error: result.error,
      })
    },
    [selectedProfile],
  )

  const activeConnection = useMemo<ConnectionSnapshot>(() => {
    const expected = selectedProfile?.id ?? null
    if (connection.profileId === expected) {
      return connection
    }
    return {
      profileId: expected,
      state: 'idle',
      info: null,
      syncing: false,
      error: null,
    }
  }, [connection, selectedProfile?.id])

  useEffect(() => {
    if (
      services === null ||
      vaultStatus?.exists !== true ||
      vaultStatus.locked ||
      !online
    ) {
      return
    }

    const fallbackClient = {
      getInfo: async () => {
        throw new HelmTransportError(
          'The node profile for this activity is unavailable.',
        )
      },
      getTransactionStatus: async () => {
        throw new HelmTransportError(
          'The node profile for this activity is unavailable.',
        )
      },
    }
    const poller = new ActivityPoller({
      activity: services.repos.activity,
      client: fallbackClient,
      profiles,
      // Locking mid-session stops polling without waiting for effect teardown.
      isLocked: () => vaultStatus.locked,
      resolveClient: (record) => {
        const profile = resolveConfirmationProfile(record, profiles)
        if (profile === undefined) {
          return null
        }
        return new HelmClient({ nodeUrl: profile.baseUrl })
      },
      onUpdate: (update) => {
        setActivityVersion((version) => version + 1)
        setBalanceVersion((version) => version + 1)
        setActivityError(null)
        services.sync.post({ type: 'sync', at: Date.now() })
        if (update.chainReorgWarning) {
          setReorgWarningIds((ids) =>
            ids.includes(update.id) ? ids : [...ids, update.id],
          )
        }
      },
      onError: () => {
        setActivityError(
          'Confirmation polling failed. The node or profile may be unavailable.',
        )
      },
    })
    activityPollerRef.current = poller
    poller.start()
    return () => {
      poller.stop()
      if (activityPollerRef.current === poller) {
        activityPollerRef.current = null
      }
    }
  }, [
    online,
    profiles,
    services,
    vaultStatus?.exists,
    vaultStatus?.locked,
  ])

  const selectedAccount = useMemo(
    () =>
      accounts.find((account) => account.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId],
  )

  // Each slice gets its own memo with only its own dependencies, so a balance or
  // activity version bump cannot re-render a consumer of another slice.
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
      nodeConnection: activeConnection.state,
      nodeSyncing: activeConnection.syncing,
      nodeInfo: activeConnection.info,
      nodeError: activeConnection.error,
      checkConnection,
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

  // Production deliberately does NOT provide the combined `AppContext`: every
  // narrow hook would then subscribe to it and re-render on any change, which is
  // exactly what the split exists to prevent. `AppContext` remains exported for
  // fixtures and for consumers that genuinely need every field.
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
