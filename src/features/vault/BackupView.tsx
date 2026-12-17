import { useCallback, useEffect, useState } from 'react'

import { useApp } from '../../app/appContext'
import { cx } from '../../app/cx'
import { HelpTip } from '../../app/HelpTip'
import { Icon } from '../../app/icons'
import { Button, InlineNotice } from '../../app/ui'
import type { Hex32 } from '../../lib/helm/types'
import {
  acknowledgeBackupRevision,
  checkBackupReminder,
  type BackupReminderStatus,
} from './backupReminder'
import { vaultErrorMessage } from './vaultErrorMessage'

export function BackupView({ inSettings = false }: { inSettings?: boolean }) {
  const { services } = useApp()
  const [status, setStatus] = useState<BackupReminderStatus | null>(null)
  const [exportedRevision, setExportedRevision] = useState<Hex32 | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acknowledging, setAcknowledging] = useState(false)

  const refreshReminder = useCallback(async () => {
    if (services === null) {
      return
    }
    try {
      setStatus(
        await checkBackupReminder(services.repos.settings, services.vault),
      )
    } catch {
      // Reminder state is best-effort; the download action reports its own errors.
    }
  }, [services])

  useEffect(() => {
    void refreshReminder()
  }, [refreshReminder])

  useEffect(() => {
    if (services === null) {
      return
    }
    return services.sync.subscribe((syncMessage) => {
      if (
        syncMessage.type === 'accounts' ||
        syncMessage.type === 'deleted' ||
        syncMessage.type === 'sync'
      ) {
        void refreshReminder()
      }
    })
  }, [refreshReminder, services])

  async function downloadBackup() {
    setMessage(null)
    setError(null)
    if (services === null) {
      setError('The encrypted wallet storage is not ready yet.')
      return
    }
    setBusy(true)
    try {
      const { serialized, revision } =
        await services.vault.exportBackupWithRevision()
      if (typeof URL.createObjectURL !== 'function') {
        throw new Error('This browser cannot create a local download.')
      }
      const blob = new Blob([serialized], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'helm-wallet-backup.helm-wallet.json'
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
      setExportedRevision(revision)
      setMessage(
        'Backup download started. Check that the file was saved before confirming.',
      )
      await refreshReminder()
    } catch (caught) {
      setExportedRevision(null)
      setError(vaultErrorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  async function acknowledgeBackup() {
    if (services === null || exportedRevision === null) {
      return
    }
    setMessage(null)
    setError(null)
    setAcknowledging(true)
    try {
      const result = await acknowledgeBackupRevision(
        services.repos.settings,
        services.vault,
        exportedRevision,
      )
      setExportedRevision(null)
      if (!result.acknowledged) {
        setError(
          'The vault changed after you downloaded the backup. Download it again.',
        )
      } else {
        setMessage('Backup marked as saved.')
      }
      await refreshReminder()
    } catch (caught) {
      setError(vaultErrorMessage(caught))
    } finally {
      setAcknowledging(false)
    }
  }

  const Heading = inSettings ? 'h2' : 'h3'

  return (
    <div className="grid gap-3">
      <div
        className={cx(
          'relative grid gap-3',
          inSettings && 'sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center',
        )}
      >
        <div>
          <div className="flex items-center">
            <Heading className="text-base font-semibold">Encrypted backup</Heading>
            <HelpTip label="About encrypted backups">
              The file contains your encrypted vault. There is no recovery key
              or way to recover a forgotten password from the file.
            </HelpTip>
          </div>
          <p className="-mt-1 text-sm text-muted">Keep the file and its password.</p>
        </div>
        <Button
          type="button"
          onClick={() => void downloadBackup()}
          disabled={busy || acknowledging}
        >
          <Icon name="download" size={16} />
          {busy ? 'Preparing…' : 'Download backup'}
        </Button>
      </div>
      {status?.active === true ? (
        <p className="flex items-start gap-2 text-sm text-warning">
          <Icon name="alert" size={15} className="mt-0.5 shrink-0" />
          Vault changes need a backup.
        </p>
      ) : null}
      {message === null ? null : (
        <p role="status" className="text-sm text-muted">{message}</p>
      )}
      {exportedRevision === null ? null : (
        <div>
          <Button
            variant="secondary"
            onClick={() => void acknowledgeBackup()}
            disabled={busy || acknowledging}
          >
            <Icon name="check" size={16} />
            {acknowledging ? 'Confirming…' : 'I saved this backup'}
          </Button>
        </div>
      )}
      {error === null ? null : <InlineNotice tone="danger">{error}</InlineNotice>}
    </div>
  )
}
