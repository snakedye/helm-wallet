import { useState } from 'react'
import type { ReactNode } from 'react'
import type { AccountRecord } from '../../lib/storage/db'
import type { LockReason } from '../../lib/vault/lock'
import { Button, Card, InlineNotice } from '../../app/ui'
import { Icon } from '../../app/icons'
import { AddressMark } from '../../app/AddressMark'
import { BackupView } from './BackupView'
import { CreateVaultView } from './CreateVaultView'
import { RestoreView, type RestoreMode } from './RestoreView'
import { UnlockView } from './UnlockView'
import { ResetDialog } from './dialogs'
const LOCK_REASONS: Record<LockReason, string | undefined> = {
  manual: undefined,
  timeout: 'Locked after fifteen minutes of inactivity.',
  remote: 'Locked in another tab.',
  delete: 'The vault was deleted or reset.',
}
const MODES = [
  { mode: 'create', label: 'Create new', icon: 'plus' },
  { mode: 'backup', label: 'Restore backup', icon: 'download' },
  { mode: 'secret', label: 'Restore secret', icon: 'key' },
] as const
const NOOP = () => undefined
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
      <div className="mt-5">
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
      <Card className="plate-in mx-auto w-full max-w-lg" padding="lg">
        <h1 className="page-title">Set up Helm Wallet</h1>
        <p className="mt-1 text-sm text-muted">
          Your keys and password stay in this browser.
        </p>
        <div
          className="mt-5 grid grid-cols-3 gap-1 rounded-[12px] bg-surface-muted p-1"
          aria-label="Wallet setup mode"
          role="group"
        >
          {MODES.map((item) => (
            <Button
              key={item.mode}
              type="button"
              size="compact"
              variant={mode === item.mode ? 'secondary' : 'ghost'}
              className="flex-col sm:flex-row"
              aria-pressed={mode === item.mode}
              onClick={() => setMode(item.mode)}
            >
              <Icon name={item.icon} size={15} />
              {item.label}
            </Button>
          ))}
        </div>
        <div className="mt-5">
          {mode === 'create' ? (
            <CreateVaultView onCreated={setCreated} />
          ) : (
            <RestoreView mode={mode} onRestored={setRestoredMessage} />
          )}
        </div>
      </Card>
    )
  }
  return (
    <Card className="plate-in mx-auto w-full max-w-md" padding="lg">
      <UnlockView
        lockMessage={lockReason === null ? undefined : LOCK_REASONS[lockReason]}
        onUnlocked={NOOP}
        onForgotPassword={openReset}
      />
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
