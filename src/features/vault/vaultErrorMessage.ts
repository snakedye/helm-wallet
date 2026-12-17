import { AddressError } from '../../lib/helm/address'
import { VaultError } from '../../lib/vault/crypto'
import type { VaultErrorCode } from '../../lib/vault/crypto'
import { VaultServiceError } from '../../lib/vault/service'
import type { VaultServiceErrorCode } from '../../lib/vault/service'
const SERVICE_MESSAGES: Record<VaultServiceErrorCode, string> = {
  NO_VAULT: 'No wallet exists in this browser.',
  VAULT_EXISTS:
    'A wallet already exists. Delete or reset it before restoring another.',
  VAULT_LOCKED: 'Unlock the wallet first.',
  CONFIRMATION_MISMATCH: '',
  ACCOUNT_NOT_FOUND: 'That account no longer exists.',
  ACCOUNT_EXISTS: 'An account with that ID already exists.',
  ACCOUNT_MISMATCH: 'The account metadata does not match its secret key.',
  INVALID_ACCOUNT: 'The account record is invalid.',
  INVALID_NAME: 'Enter an account name.',
  STORAGE_CONFLICT:
    'The wallet changed in another tab. Unlock again and retry.',
  SIGNER_USED:
    'This signing request was already used. Review the payment again.',
  SIGNER_LOCKED:
    'The wallet locked before signing. Unlock it and review the payment again.',
}
const VAULT_MESSAGES: Record<VaultErrorCode, string> = {
  DECRYPT_FAILED:
    'The password is incorrect or the vault could not be decrypted.',
  PASSWORD_TOO_SHORT: '',
  TOO_LARGE: 'The backup is larger than the supported vault size.',
  CRYPTO_UNAVAILABLE:
    'This browser does not provide the cryptography needed for the vault.',
  INVALID_ENVELOPE: 'The backup file is not a valid Helm wallet envelope.',
  INVALID_PLAINTEXT: 'The backup does not contain a valid wallet.',
}
/** Maps vault/address failures to bounded UI text without ciphertext or keys. */
export function vaultErrorMessage(error: unknown): string {
  if (error instanceof VaultServiceError) {
    if (error.code === 'CONFIRMATION_MISMATCH') return error.message
    return (
      SERVICE_MESSAGES[error.code] ??
      'The wallet operation could not be completed.'
    )
  }
  if (error instanceof VaultError) {
    if (error.code === 'PASSWORD_TOO_SHORT') return error.message
    return (
      VAULT_MESSAGES[error.code] ??
      'The wallet operation could not be completed.'
    )
  }
  if (error instanceof AddressError)
    return 'The secret key or derived address is invalid.'
  if (error instanceof Error && error.message.length > 0) return error.message
  return 'The wallet operation could not be completed.'
}
