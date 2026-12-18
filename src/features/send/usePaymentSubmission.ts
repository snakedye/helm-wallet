import { useRef, useState } from 'react'
import type { AppContextValue } from '../../app/appContext'
import { HelmClient } from '../../lib/helm/client'
import { VaultServiceError } from '../../lib/vault/service'
import {
  SubmissionWorkflowError,
  verifyAndSubmitPayment,
  type SubmissionResult,
} from '../../lib/workflows/submission'
import {
  WalletWorkflowError,
  type PreparedPayment,
} from '../../lib/workflows/wallet'
import { sendErrorMessage } from './useSendDraft'

const SUBMISSION_ERRORS: Record<string, string> = {
  DUPLICATE_SUBMISSION:
    'This payment is already submitting, submitted, or confirmed. Open Sent payments to check it.',
  STORAGE_FAILURE:
    'The wallet could not save the payment record. Nothing was broadcast.',
  INVALID_PLAN:
    'The payment plan is invalid. Change the payment and review it again.',
  INVALID_SIGNED_TRANSACTION:
    'The signed transaction failed its local integrity check. Nothing was broadcast.',
  CROSS_TAB_LOCK_UNAVAILABLE:
    'Secure cross-tab locking is unavailable. Use HTTPS or localhost and try again.',
  ABORTED: 'The submission was cancelled.',
}
const SIGNING_ERRORS: Record<string, string> = {
  SIGNER_LOCKED:
    'The wallet locked before signing. Unlock it and review the payment again.',
  SIGNER_USED:
    'This signing request was already used. Review the payment again.',
  VAULT_LOCKED: 'Unlock the wallet before signing.',
}
export function submissionErrorMessage(error: unknown): string {
  if (error instanceof SubmissionWorkflowError) {
    if (error.code === 'SIGNING_FAILED') {
      return error.cause instanceof VaultServiceError
        ? (SIGNING_ERRORS[error.cause.code] ??
            'The payment could not be signed.')
        : 'The payment could not be signed.'
    }
    return (
      SUBMISSION_ERRORS[error.code] ?? 'The payment could not be submitted.'
    )
  }
  if (error instanceof WalletWorkflowError) {
    if (error.code === 'NODE_UNBOUND')
      return "Confirm this node profile's network before sending."
    if (error.code === 'NODE_MISMATCH')
      return 'The node reports a different network than this profile. Choose the matching connection and review the payment again.'
    if (error.code === 'NODE_SYNCING')
      return 'The Helm node is syncing. Wait for it to finish, refresh, and review the payment again.'
    return sendErrorMessage(error)
  }
  if (error instanceof VaultServiceError) {
    return error.code === 'SIGNER_LOCKED' || error.code === 'VAULT_LOCKED'
      ? 'Unlock the wallet before signing.'
      : 'The wallet could not sign the payment.'
  }
  return 'The payment could not be submitted.'
}

export interface PaymentSubmission {
  submitting: boolean
  result: SubmissionResult | null
  error: string | null
  submit: (prepared: PreparedPayment) => Promise<void>
  reset: () => void
}
export function usePaymentSubmission(app: AppContextValue): PaymentSubmission {
  const {
    services,
    selectedAccount,
    selectedProfile,
    selectedProfileId,
    dedicatedProfile,
    notifyActivityChanged,
  } = app
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<SubmissionResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const latestApp = useRef(app)
  latestApp.current = app

  async function submit(prepared: PreparedPayment): Promise<void> {
    if (inFlight.current) return
    if (
      services === null ||
      selectedAccount === null ||
      selectedProfile === null
    ) {
      setError('Select an account and a connection first.')
      return
    }
    inFlight.current = true
    setSubmitting(true)
    setError(null)
    setResult(null)
    try {
      const reviewedBaseUrl = prepared.plan.nodeProfile.baseUrl
      const next = await verifyAndSubmitPayment(
        prepared,
        async (plan) =>
          (await services.vault.createAccountSigner(selectedAccount.id))(plan),
        {
          activity: services.repos.activity,
          broadcast: (transaction, expectedHash, options) => {
            const nodeUrl = options?.nodeUrl ?? reviewedBaseUrl
            return new HelmClient({ nodeUrl }).broadcastTransaction(
              transaction,
              expectedHash,
              { ...options, nodeUrl },
            )
          },
          client: new HelmClient({ nodeUrl: reviewedBaseUrl }),
          cache: services.repos.cache,
          reconciliation: services.repos.reconciliation,
          settings: services.repos.settings,
          dedicatedProfile,
          currentProfile: selectedProfile,
          selectedProfileId,
          getCurrentProfile: () => latestApp.current.selectedProfile,
          getSelectedProfileId: () => latestApp.current.selectedProfileId,
          onSubmissionStarted: notifyActivityChanged,
        },
      )
      setResult(next)
      notifyActivityChanged()
    } catch (caught) {
      setError(submissionErrorMessage(caught))
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }
  function reset(): void {
    setResult(null)
    setError(null)
  }
  return { submitting, result, error, submit, reset }
}
