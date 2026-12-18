import { useState } from 'react'
import { useApp } from '../../app/appContext'
import type { WalletServices } from '../../app/appContext'
import { MIN_VAULT_PASSWORD_LENGTH } from '../../lib/vault/crypto'
import { vaultErrorMessage } from './vaultErrorMessage'
export const STORAGE_NOT_READY =
  'The encrypted wallet storage is not ready yet.'
export const PASSWORD_TOO_SHORT = `Use a password of at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`
export function useVaultAction() {
  const { services, refreshAccounts, refreshVaultStatus } = useApp()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function run<T>(
    validate: (services: WalletServices | null) => string | null,
    action: (services: WalletServices) => Promise<T>,
    onSuccess?: (result: T) => void | Promise<void>,
  ) {
    setError(null)
    const validation = validate(services)
    if (validation !== null) return setError(validation)
    if (services === null) return setError(STORAGE_NOT_READY)
    setBusy(true)
    try {
      const result = await action(services)
      await refreshVaultStatus()
      await refreshAccounts()
      await onSuccess?.(result)
    } catch (caught) {
      setError(vaultErrorMessage(caught))
    } finally {
      setBusy(false)
    }
  }
  return { error, setError, busy, run }
}
