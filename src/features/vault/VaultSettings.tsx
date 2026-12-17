import { useState } from 'react'

import { Icon } from '../../app/icons'
import { Button, Card } from '../../app/ui'
import { BackupView } from './BackupView'
import { DeleteVaultDialog, ResetDialog } from './dialogs'

export function RecoverySettings() {
  return (
    <section className="px-4 py-3 sm:px-5">
      <BackupView inSettings />
    </section>
  )
}

export function DangerZoneSettings() {
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)

  return (
    <section data-testid="danger-zone" className="grid gap-3 px-4 py-4 sm:px-5">
      <div>
        <h2 className="text-base font-semibold text-danger">Danger zone</h2>
        <p className="text-sm text-muted">Both actions erase the wallet from this browser.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          className="hover:border-danger"
          onClick={() => setDeleteOpen(true)}
        >
          <Icon name="trash" size={15} />
          Delete vault
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setResetOpen(true)}
        >
          Reset local wallet
        </Button>
      </div>

      <DeleteVaultDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
      />
      <ResetDialog open={resetOpen} onClose={() => setResetOpen(false)} />
    </section>
  )
}

/**
 * Compatibility composition for callers that render the vault section as a
 * unit. SettingsView uses the two exports separately so recovery stays first
 * and the danger zone stays last.
 */
export function VaultSettings() {
  return (
    <Card padding="none" className="divide-y divide-line">
      <RecoverySettings />
      <DangerZoneSettings />
    </Card>
  )
}
