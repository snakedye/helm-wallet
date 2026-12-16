import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { useAccountBalance } from '../features/accounts/useAccountBalance'
import { HomeView } from '../features/home/HomeView'
import { AccountsView } from '../features/accounts/AccountsView'
import { ActivityView } from '../features/activity/ActivityView'
import { ReceiveView } from '../features/receive/ReceiveView'
import { SendView } from '../features/send/SendView'
import { NodeView } from '../features/settings/NodeView'
import { SettingsView } from '../features/settings/SettingsView'
import { VaultGate } from '../features/vault/VaultGate'
import { Amount } from './Amount'
import { AddressMark } from './AddressMark'
import { useApp } from './appContext'
import type { AppContextValue } from './appContext'
import { cx } from './cx'
import { HelmMark, Icon } from './icons'
import type { IconName } from './icons'
import { RefreshProvider } from './RefreshProvider'
import { useViewRefreshEntry } from './refresh'
import { viewMeta } from './router'
import type { ViewId } from './router'
import { useHashRoute } from './useHashRoute'
import { shortAddress } from '../lib/helm/units'

const NAV_ICON: Record<ViewId, IconName> = {
  home: 'home',
  send: 'send',
  receive: 'arrow-down-left',
  activity: 'activity',
  accounts: 'wallet',
  settings: 'settings',
  node: 'node',
}

const PRIMARY_TABS: readonly ViewId[] = [
  'home',
  'send',
  'receive',
  'activity',
  'settings',
]

/**
 * Why the node connection cannot be used, in the words the header shows on the
 * refresh control. A healthy connection has no copy: the wallet does not
 * announce that everything is fine.
 */
const CONNECTION_FAILURE: Partial<
  Record<AppContextValue['nodeConnection'], string>
> = {
  syncing: 'The node is syncing',
  unbound: 'Network not confirmed in Settings',
  mismatch: 'Network mismatch: the node reports a different network',
  unreachable: "Can't reach the wallet service",
  incompatible: 'The wallet service is unavailable or incompatible',
}

function connectionFailureLabel(
  connection: AppContextValue['nodeConnection'],
  online: boolean,
): string | null {
  if (!online) {
    return "You're offline"
  }
  return CONNECTION_FAILURE[connection] ?? null
}

function LoadingScreen() {
  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="flex flex-col items-center gap-4">
        <span className="grid size-12 place-items-center rounded-[14px] border border-line bg-surface text-ink shadow-panel">
          <HelmMark size={26} />
        </span>
        <p role="status" className="text-[14px] text-muted">
          Opening encrypted wallet storage…
        </p>
      </div>
    </main>
  )
}

function StartupFailure({ message }: { message: string }) {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md rounded-[14px] border border-line bg-surface p-6 shadow-panel">
        <span className="grid size-10 place-items-center rounded-[11px] border border-danger/30 bg-danger-soft text-danger">
          <Icon name="alert" size={20} />
        </span>
        <h1 className="mt-4 text-[22px] font-semibold tracking-[-0.02em]">
          The wallet could not start
        </h1>
        <p className="mt-2 text-[14px] leading-6 text-muted">{message}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-[10px] bg-accent px-4 py-2 text-[14px] font-semibold text-accent-ink"
        >
          <Icon name="refresh" size={16} />
          Reload wallet
        </button>
      </div>
    </main>
  )
}

function useDismiss(
  open: boolean,
  close: () => void,
  ref: RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    if (!open) {
      return
    }
    const onPointer = (event: PointerEvent) => {
      if (ref.current !== null && !ref.current.contains(event.target as Node)) {
        close()
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close()
      }
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [close, open, ref])
}

function AccountMenuRow({
  account,
  selected,
  onSelect,
}: {
  account: NonNullable<AppContextValue['selectedAccount']>
  selected: boolean
  onSelect: () => void
}) {
  const app = useApp()
  const balance = useAccountBalance(
    account,
    app.selectedProfile,
    app.profileVersion,
  )
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={cx(
        'flex min-h-14 w-full items-center gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors',
        selected ? 'bg-accent-soft/70' : 'hover:bg-surface-muted',
      )}
    >
      <AddressMark address={account.address} size={34} tone="ink" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[14px] font-medium text-ink">
            {account.name}
          </span>
          {selected ? (
            <span className="text-[12px] font-medium text-muted">Current</span>
          ) : null}
        </span>
        <span className="mt-0.5 block text-[12px] text-muted">
          {shortAddress(account.address)}
        </span>
      </span>
      {balance.amount === null ? (
        <span className="text-[12px] text-muted">—</span>
      ) : (
        <Amount micro={balance.amount} size="small" tone="muted" />
      )}
    </button>
  )
}

function AccountSwitcher({ app }: { app: AppContextValue }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const account = app.selectedAccount
  useDismiss(open, () => setOpen(false), ref)

  return (
    <div ref={ref} className="relative order-3 w-full sm:order-none sm:w-auto">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="account-switcher"
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center gap-2.5 rounded-[10px] border border-line bg-surface px-2.5 py-1.5 text-left transition-colors hover:border-control-line/70 hover:bg-surface-muted/40 sm:w-auto"
      >
        {account === null ? (
          <span className="grid size-7 place-items-center rounded-[8px] bg-surface-muted text-muted">
            <Icon name="wallet" size={15} />
          </span>
        ) : (
          <AddressMark address={account.address} size={28} tone="ink" />
        )}
        <span className="min-w-0 flex-1 sm:flex-none">
          <span className="block max-w-[9.5rem] truncate text-[14px] font-medium leading-5 text-ink">
            {account?.name ?? 'Select account'}
          </span>
          {account === null ? null : (
            <span className="hidden text-[12px] leading-4 text-muted sm:block">
              {shortAddress(account.address)}
            </span>
          )}
        </span>
        <Icon
          name="chevron-down"
          size={15}
          className={cx(
            'text-muted transition-transform duration-150',
            open ? 'rotate-180' : '',
          )}
        />
      </button>

      {open ? (
        <div
          id="account-switcher"
          role="dialog"
          aria-label="Accounts"
          className="pop-in absolute left-0 right-0 top-[calc(100%+8px)] z-40 rounded-[14px] border border-line bg-surface p-2 shadow-lift sm:left-0 sm:right-auto sm:w-[320px]"
        >
          {app.accounts.length === 0 ? (
            <div className="px-2 py-3">
              <p className="text-[14px] font-medium">No accounts yet</p>
              <p className="mt-1 text-[13px] leading-5 text-muted">
                Create an account to receive and send ɛ.
              </p>
            </div>
          ) : (
            <div className="grid gap-0.5">
              {app.accounts.map((item) => (
                <AccountMenuRow
                  key={item.id}
                  account={item}
                  selected={item.id === app.selectedAccountId}
                  onSelect={() => {
                    app.selectAccount(item.id)
                    setOpen(false)
                  }}
                />
              ))}
            </div>
          )}
          <div className="mt-2 grid gap-1 border-t border-line pt-2">
            <a
              href="#/accounts"
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center gap-2 rounded-[9px] px-2.5 text-[13px] font-medium text-ink hover:bg-surface-muted"
            >
              <Icon name="plus" size={15} className="text-muted" />
              Add account
            </a>
            <a
              href="#/accounts"
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center gap-2 rounded-[9px] px-2.5 text-[13px] font-medium text-ink hover:bg-surface-muted"
            >
              <Icon name="key" size={15} className="text-muted" />
              Import with private key
            </a>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/**
 * The single refresh control. Each view publishes what it refreshes; a view
 * with nothing to refresh publishes nothing and the control stays out of the
 * header rather than sitting there disabled without a reason.
 *
 * The control also carries the connection state: when the node cannot be
 * reached it switches to a broken-link glyph in the warning colour and its
 * tooltip names the problem, so the header needs no second status button.
 */
export function HeaderRefresh({
  view,
  online,
  connection,
}: {
  view: ViewId
  online: boolean
  connection: AppContextValue['nodeConnection']
}) {
  const entry = useViewRefreshEntry()
  if (entry === null || entry.id !== view) {
    return null
  }
  const failure = connectionFailureLabel(connection, online)
  return (
    <button
      type="button"
      onClick={() => {
        void entry.run()
      }}
      disabled={!online || entry.busy}
      aria-label={entry.label}
      aria-busy={entry.busy}
      title={failure ?? entry.label}
      className={cx(
        'grid size-11 place-items-center rounded-[10px] transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50',
        failure === null ? 'text-muted hover:text-ink' : 'text-warning',
      )}
    >
      <Icon
        name={failure === null ? 'refresh' : 'link-off'}
        size={16}
        className={failure === null && entry.busy ? 'animate-spin' : undefined}
      />
    </button>
  )
}

function Tabs({
  view,
  advanced,
  mobile = false,
}: {
  view: ViewId
  advanced: boolean
  mobile?: boolean
}) {
  const tabs = [...PRIMARY_TABS]
  const tabCount = tabs.length + (advanced ? 1 : 0)
  return (
    <nav
      aria-label="Primary"
      className={
        mobile
          ? 'fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden short:hidden'
          : 'hidden md:block short:block'
      }
    >
      <ul
        className={cx(
          mobile
            ? cx(
                'mx-auto grid max-w-[620px] px-1',
                tabCount === 6
                  ? 'grid-cols-6'
                  : tabCount === 5
                    ? 'grid-cols-5'
                    : 'grid-cols-4',
              )
            : 'flex items-center gap-1',
        )}
      >
        {tabs.map((id) => {
          const meta = viewMeta(id)
          const active = view === id
          return (
            <li key={id} className={mobile ? '' : 'shrink-0'}>
              <a
                href={meta.path}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  mobile
                    ? 'flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-[12px] font-medium'
                    : 'relative inline-flex min-h-11 items-center gap-2 px-3 text-[15px] font-medium transition-colors',
                  active
                    ? mobile
                      ? 'text-accent'
                      : 'text-accent'
                    : 'text-muted hover:text-ink',
                )}
              >
                {mobile ? <Icon name={NAV_ICON[id]} size={19} /> : null}
                {meta.label}
                {!mobile ? (
                  <span
                    aria-hidden="true"
                    className={cx(
                      'absolute inset-x-2 -bottom-[11px] h-0.5 rounded-full bg-accent transition-opacity',
                      active ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                ) : null}
              </a>
            </li>
          )
        })}
        {advanced ? (
          <li className={cx(mobile ? '' : 'ml-2 flex items-center gap-2')}>
            {!mobile ? (
              <span aria-hidden="true" className="h-4 w-px bg-line" />
            ) : null}
            <a
              href="#/node"
              aria-current={view === 'node' ? 'page' : undefined}
              className={cx(
                mobile
                  ? 'flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-[12px] font-medium'
                  : 'relative inline-flex min-h-11 items-center gap-2 px-3 text-[15px] font-medium',
                view === 'node'
                  ? 'text-accent'
                  : 'text-muted hover:text-ink',
              )}
            >
              {mobile ? <Icon name="node" size={19} /> : null}
              Node
              {!mobile ? (
                <span
                  aria-hidden="true"
                  className={cx(
                    'absolute inset-x-2 -bottom-[11px] h-0.5 rounded-full bg-accent transition-opacity',
                    view === 'node' ? 'opacity-100' : 'opacity-0',
                  )}
                />
              ) : null}
            </a>
          </li>
        ) : null}
      </ul>
    </nav>
  )
}

function ViewContent({ view }: { view: ViewId }) {
  switch (view) {
    case 'send':
      return <SendView />
    case 'receive':
      return <ReceiveView />
    case 'activity':
      return <ActivityView />
    case 'accounts':
      return <AccountsView />
    case 'settings':
      return <SettingsView />
    case 'node':
      return <NodeView />
    case 'home':
    default:
      return <HomeView />
  }
}

function ShellBody({ app }: { app: AppContextValue }) {
  const { view } = useHashRoute()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const lastView = useRef<ViewId>(view)
  const advanced = app.advancedMode
  const effectiveView: ViewId =
    view === 'node' && !advanced ? 'home' : view
  const meta = viewMeta(effectiveView)
  const hasVault = app.vaultStatus?.exists ?? false
  const locked = app.vaultStatus?.locked ?? true
  const unlocked = hasVault && !locked

  useEffect(() => {
    if (view === 'node' && !advanced) {
      window.location.hash = '#/'
    }
  }, [advanced, view])

  useEffect(() => {
    if (lastView.current === effectiveView) {
      return
    }
    lastView.current = effectiveView
    headingRef.current?.focus()
    if (typeof document !== 'undefined') {
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    }
  }, [effectiveView])

  if (app.status === 'loading') {
    return <LoadingScreen />
  }

  if (app.status === 'error') {
    return (
      <StartupFailure
        message={
          app.startupError ??
          'The wallet storage could not be opened in this browser.'
        }
      />
    )
  }

  const wide = effectiveView === 'node'
  const medium = effectiveView === 'accounts'

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <header className="sticky top-0 z-30 border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-[1100px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">
          <a
            href="#/"
            className="flex min-h-11 items-center gap-2 rounded-[9px] text-[16px] font-semibold tracking-[-0.02em]"
          >
            <HelmMark size={24} className="text-accent" />
            <span>
              Helm&nbsp;<span className="font-medium text-muted">Wallet</span>
            </span>
          </a>

          {unlocked ? <AccountSwitcher app={app} /> : null}

          <div className="ml-auto flex items-center gap-0.5">
            {unlocked ? (
              <HeaderRefresh
                view={effectiveView}
                online={app.online}
                connection={
                  app.nodeConnection === 'ready' && app.nodeSyncing
                    ? 'syncing'
                    : app.nodeConnection
                }
              />
            ) : null}
            {unlocked ? (
              <button
                type="button"
                onClick={() => app.services?.vault.lock()}
                aria-label="Lock wallet"
                className="ml-1 inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[9px] border border-control-line bg-surface px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-muted"
              >
                <Icon name="lock" size={15} />
                <span className="hidden sm:inline">Lock</span>
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {!unlocked ? (
        <main
          id="main-content"
          tabIndex={-1}
          className={cx(
            'mx-auto w-full flex-1 px-4 py-10 sm:px-6 lg:py-14',
            hasVault ? 'max-w-md' : 'max-w-5xl',
          )}
        >
          <VaultGate hasVault={hasVault} lockReason={app.lockReason} />
        </main>
      ) : (
        <>
          <div
            className={cx(
              'mx-auto w-full px-4 pt-4 sm:px-6',
              wide ? 'max-w-[1100px]' : 'max-w-[540px]',
            )}
          >
            <Tabs view={effectiveView} advanced={advanced} />
          </div>

          <main
            id="main-content"
            tabIndex={-1}
            className={cx(
              'mx-auto w-full flex-1 px-4 pb-24 pt-5 sm:px-6 md:pb-12 short:pb-12',
              wide
                ? 'max-w-[1100px]'
                : medium
                  ? 'max-w-[760px]'
                  : 'max-w-[540px]',
            )}
          >
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="sr-only outline-none"
            >
              {meta.title}
            </h1>
            <div
              key={effectiveView}
              className={effectiveView === 'send' ? undefined : 'view-in'}
            >
              <ViewContent view={effectiveView} />
            </div>
            {app.runtimeConfigError !== null && advanced ? (
              <p className="mt-6 text-[13px] leading-5 text-muted">
                The dedicated-node configuration could not be loaded. {app.runtimeConfigError}
              </p>
            ) : null}
          </main>

          <Tabs view={effectiveView} advanced={advanced} mobile />
        </>
      )}
    </div>
  )
}

export function Shell({ app }: { app: AppContextValue }) {
  return (
    <RefreshProvider>
      <ShellBody app={app} />
    </RefreshProvider>
  )
}

export function AppShell() {
  return <Shell app={useApp()} />
}
