import { useState } from 'react'
import type { ReactNode } from 'react'
import type { AccountRecord } from '../../lib/storage/db'
import type { LockReason } from '../../lib/vault/lock'
import { Button, Card, InlineNotice } from '../../app/ui'
import { HelmMark, Icon } from '../../app/icons'
import { AddressMark } from '../../app/AddressMark'
import { BackupView } from './BackupView'
import { CreateVaultView } from './CreateVaultView'
import { RestoreView, type RestoreMode } from './RestoreView'
import { UnlockView } from './UnlockView'
import { ResetDialog } from './dialogs'
const LOCK_REASONS: Record<LockReason, string> = {
  manual: 'The wallet was locked manually.',
  timeout: 'The wallet locked after fifteen minutes without user activity.',
  remote: 'The wallet was locked in another tab.',
  delete: 'The vault was deleted or reset.',
}
const MODES = [
  { mode: 'create', label: 'Create new', icon: 'plus' },
  { mode: 'backup', label: 'Restore backup', icon: 'download' },
  { mode: 'secret', label: 'Restore secret', icon: 'key' },
] as const
const VALUE_POINTS = [
  {
    icon: 'shield' as const,
    title: 'Keys never leave',
    body: 'Accounts are generated and signed in this browser. The node only sees finished transactions.',
  },
  {
    icon: 'download' as const,
    title: 'Encrypted backup',
    body: 'The whole vault exports as an encrypted envelope that still needs your password.',
  },
  {
    icon: 'clock' as const,
    title: 'Locks itself',
    body: 'Fifteen minutes without activity clears decrypted key references from the app.',
  },
]
const NOOP = () => undefined
function VaultWheel() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 240"
      fill="none"
      stroke="currentColor"
      className="pointer-events-none absolute -top-16 -right-24 size-[360px] text-accent-line opacity-[0.13]"
    >
      <circle cx="120" cy="120" r="106" strokeWidth="0.7" />
      <circle cx="120" cy="120" r="78" strokeWidth="0.5" opacity="0.85" />
      <circle cx="120" cy="120" r="34" strokeWidth="0.5" />
      <circle cx="120" cy="120" r="10" strokeWidth="0.8" />
      {Array.from({ length: 32 }, (_, index) => {
        const angle = (index * Math.PI * 2) / 32
        return (
          <line
            key={`tick-${index}`}
            strokeWidth="0.55"
            opacity="0.55"
            x1={120 + Math.cos(angle) * 98}
            y1={120 + Math.sin(angle) * 98}
            x2={120 + Math.cos(angle) * 106}
            y2={120 + Math.sin(angle) * 106}
          />
        )
      })}
    </svg>
  )
}
function SetupIntro() {
  return (
    <aside className="plate-in relative hidden overflow-hidden rounded-[18px] border border-panel-deep/50 bg-panel-deep p-8 text-on-deep shadow-lift lg:flex lg:flex-col">
      <div
        aria-hidden="true"
        className="plate-lines pointer-events-none absolute inset-0"
      />
      <VaultWheel />
      <div className="relative flex h-full flex-col">
        <div className="flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-[10px] border border-on-deep/20 bg-on-deep/10 text-accent-line">
            <HelmMark size={20} />
          </span>
          <span className="text-sm font-semibold tracking-[-0.01em]">
            Helm&nbsp;Wallet
          </span>
        </div>
        <div className="my-auto py-10">
          <p className="text-[12px] font-semibold tracking-[0.16em] text-on-deep-muted uppercase">
            Non-custodial
          </p>
          <h2 className="mt-2 max-w-xs text-[30px] leading-[1.1] font-semibold tracking-[-0.03em] text-balance">
            Keys stay in this browser. Always.
          </h2>
          <ul className="mt-7 grid gap-4">
            {VALUE_POINTS.map((point) => (
              <li key={point.title} className="flex gap-3">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[9px] border border-on-deep/15 bg-on-deep/[0.06] text-accent-line">
                  <Icon name={point.icon} size={16} />
                </span>
                <span>
                  <span className="block text-sm font-semibold">
                    {point.title}
                  </span>
                  <span className="mt-0.5 block text-sm leading-relaxed text-on-deep-muted">
                    {point.body}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="border-t border-on-deep/10 pt-4 text-[12px] leading-5 text-on-deep-muted">
          Nothing leaves this device unless you send a payment.
        </p>
      </div>
    </aside>
  )
}
function ResultCard({
  title,
  resetOpen,
  onOpenReset,
  onResetClose,
  children,
}: {
  title: string
  resetOpen: boolean
  onOpenReset: () => void
  onResetClose: () => void
  children: ReactNode
}) {
  return (
    <Card className="plate-in mx-auto w-full max-w-xl" padding="lg">
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-[12px] border border-success/30 bg-success-soft text-success">
          <Icon name="check" size={22} />
        </span>
        <h1 className="text-2xl font-semibold tracking-[-0.02em]">{title}</h1>
      </div>
      {children}
      <div className="mt-5 border-t border-line pt-5">
        <UnlockView onUnlocked={NOOP} onForgotPassword={onOpenReset} />
      </div>
      <ResetDialog open={resetOpen} onClose={onResetClose} />
    </Card>
  )
}
export function VaultGate({
  hasVault,
  lockReason,
}: {
  hasVault: boolean
  lockReason: LockReason | null
}) {
  const [mode, setMode] = useState<RestoreMode | 'create'>('create')
  const [created, setCreated] = useState<AccountRecord | null>(null)
  const [restoredMessage, setRestoredMessage] = useState<string | null>(null)
  const [deferredAccountId, setDeferredAccountId] = useState<string | null>(
    null,
  )
  const [resetOpen, setResetOpen] = useState(false)
  const openReset = () => setResetOpen(true)
  const closeResultReset = () => {
    setResetOpen(false)
    setCreated(null)
    setRestoredMessage(null)
  }
  if (created !== null || restoredMessage !== null) {
    const deferred = created !== null && deferredAccountId === created.id
    return (
      <ResultCard
        title={created === null ? 'Wallet restored' : 'Wallet created'}
        resetOpen={resetOpen}
        onOpenReset={openReset}
        onResetClose={closeResultReset}
      >
        {created === null ? (
          <p className="mt-3 text-sm text-muted">{restoredMessage}</p>
        ) : (
          <>
            <p className="mt-3 text-sm text-muted">
              The first account is encrypted and stored only in this browser.
            </p>
            <div className="mt-4 flex items-center gap-3 rounded-[12px] border border-line bg-surface-muted p-3">
              <AddressMark address={created.address} size={40} />
              <div className="min-w-0">
                <p className="text-sm font-medium">{created.name}</p>
                <p className="mt-0.5 font-mono text-xs break-all">
                  {created.address}
                </p>
              </div>
            </div>
            <div className="mt-4 rounded-[12px] border border-line bg-surface-muted p-4">
              {deferred ? (
                <InlineNotice tone="warning">
                  Backup reminder remains active. Download the encrypted backup
                  from Settings after unlocking.
                </InlineNotice>
              ) : (
                <>
                  <BackupView />
                  <Button
                    type="button"
                    variant="secondary"
                    className="mt-3"
                    onClick={() => setDeferredAccountId(created.id)}
                  >
                    <Icon name="clock" size={15} />
                    I&rsquo;ll do this later
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </ResultCard>
    )
  }
  if (!hasVault) {
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:items-stretch">
        <SetupIntro />
        <Card className="plate-in" padding="lg">
          <p className="text-[12px] font-semibold tracking-[0.16em] text-muted uppercase">
            Get started
          </p>
          <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.03em]">
            Set up Helm Wallet
          </h1>
          <p className="mt-2 text-sm text-muted">
            Keys are generated and encrypted in this browser. The node never
            receives a private key or password.
          </p>
          <div
            className="mt-5 flex flex-wrap gap-2"
            aria-label="Wallet setup mode"
            role="group"
          >
            {MODES.map((item) => (
              <Button
                key={item.mode}
                type="button"
                size="sm"
                variant={mode === item.mode ? 'primary' : 'secondary'}
                aria-pressed={mode === item.mode}
                onClick={() => setMode(item.mode)}
              >
                <Icon name={item.icon} size={15} />
                {item.label}
              </Button>
            ))}
          </div>
          <div className="mt-5 border-t border-line pt-5">
            {mode === 'create' ? (
              <CreateVaultView onCreated={setCreated} />
            ) : (
              <RestoreView mode={mode} onRestored={setRestoredMessage} />
            )}
          </div>
        </Card>
      </div>
    )
  }
  return (
    <Card className="plate-in mx-auto w-full max-w-md" padding="lg">
      {lockReason === null ? null : (
        <InlineNotice tone="info" className="mb-4">
          {LOCK_REASONS[lockReason]}
        </InlineNotice>
      )}
      <UnlockView onUnlocked={NOOP} onForgotPassword={openReset} />
      <div className="mt-5 border-t border-line pt-4">
        <p className="flex gap-2 text-sm text-muted">
          <Icon name="info" size={14} className="mt-0.5" />
          <span>
            A forgotten password cannot be recovered. Reset removes this
            browser&apos;s local vault and cache without revealing secrets.
          </span>
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-2"
          onClick={openReset}
        >
          Reset local wallet
        </Button>
      </div>
      <ResetDialog
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        onReset={() => {
          setCreated(null)
          setRestoredMessage(null)
          setDeferredAccountId(null)
        }}
      />
    </Card>
  )
}
