import { useCallback, useEffect, useState } from 'react'
import { useApp } from '../../app/appContext'
import { cx } from '../../app/cx'
import { HelpTip } from '../../app/HelpTip'
import { Icon } from '../../app/icons'
import { Button } from '../../app/ui'
import type { Hex32 } from '../../lib/helm/types'
import {
  acknowledgeBackupRevision,
  checkBackupReminder,
  type BackupReminderStatus,
} from './backupReminder'
import { ErrorNotice } from './fields'
import { STORAGE_NOT_READY } from './useVaultAction'
import { vaultErrorMessage } from './vaultErrorMessage'
export function BackupView({ inSettings = false }: { inSettings?: boolean }) {
  const { services } = useApp()
  const [status, setStatus] = useState<BackupReminderStatus | null>(null)
  const [exportedRevision, setExportedRevision] = useState<Hex32 | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<'download' | 'ack' | null>(null)
  const refreshReminder = useCallback(async () => {
    if (services === null) return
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
    if (services === null) return
    return services.sync.subscribe((syncMessage) => {
      if (['accounts', 'deleted', 'sync'].includes(syncMessage.type))
        void refreshReminder()
    })
  }, [refreshReminder, services])
  async function perform(
    kind: 'download' | 'ack',
    task: () => Promise<void>,
    onError?: () => void,
  ) {
    setMessage(null)
    setError(null)
    setPending(kind)
    try {
      await task()
      await refreshReminder()
    } catch (caught) {
      onError?.()
      setError(vaultErrorMessage(caught))
    } finally {
      setPending(null)
    }
  }
  function downloadBackup() {
    if (services === null) {
      setMessage(null)
      return setError(STORAGE_NOT_READY)
    }
    void perform(
      'download',
      async () => {
        const { serialized, revision } =
          await services.vault.exportBackupWithRevision()
        if (typeof URL.createObjectURL !== 'function')
          throw new Error('This browser cannot create a local download.')
        const url = URL.createObjectURL(
          new Blob([serialized], { type: 'application/json' }),
        )
        const anchor = Object.assign(document.createElement('a'), {
          href: url,
          download: 'helm-wallet-backup.helm-wallet.json',
        })
        document.body.append(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 0)
        setExportedRevision(revision)
        setMessage(
          'Backup download started. Check that the file was saved before confirming.',
        )
      },
      () => setExportedRevision(null),
    )
  }
  function acknowledgeBackup() {
    if (services === null || exportedRevision === null) return
    void perform('ack', async () => {
      const result = await acknowledgeBackupRevision(
        services.repos.settings,
        services.vault,
        exportedRevision,
      )
      setExportedRevision(null)
      if (!result.acknowledged)
        setError(
          'The vault changed after you downloaded the backup. Download it again.',
        )
      else setMessage('Backup marked as saved.')
    })
  }
  const Heading = inSettings ? 'h2' : 'h3'
  const busy = pending === 'download'
  const acknowledging = pending === 'ack'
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
            <Heading className="text-base font-semibold">
              Encrypted backup
            </Heading>
            <HelpTip label="About encrypted backups">
              The file contains your encrypted vault. There is no recovery key
              or way to recover a forgotten password from the file.
            </HelpTip>
          </div>
          <p className="-mt-1 text-sm text-muted">
            Keep the file and its password.
          </p>
        </div>
        <Button
          type="button"
          onClick={() => void downloadBackup()}
          disabled={pending !== null}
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
        <p role="status" className="text-sm text-muted">
          {message}
        </p>
      )}
      {exportedRevision === null ? null : (
        <div>
          <Button
            variant="secondary"
            onClick={() => void acknowledgeBackup()}
            disabled={pending !== null}
          >
            <Icon name="check" size={16} />
            {acknowledging ? 'Confirming…' : 'I saved this backup'}
          </Button>
        </div>
      )}
      <ErrorNotice error={error} />
    </div>
  )
}
