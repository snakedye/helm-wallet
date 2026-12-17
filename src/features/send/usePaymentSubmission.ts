import { useRef, useState } from 'react'

import type { AppContextValue } from '../../app/appContext'
import { HelmClient } from '../../lib/helm/client'
import { VaultServiceError } from '../../lib/vault/service'
import {
  SubmissionWorkflowError,
  verifyAndSubmitPayment,
} from '../../lib/workflows/submission'
import type { SubmissionResult } from '../../lib/workflows/submission'
import {
  WalletWorkflowError,
  type PreparedPayment,
} from '../../lib/workflows/wallet'
import { sendErrorMessage } from './useSendDraft'

export function submissionErrorMessage(error: unknown): string {
  if (error instanceof SubmissionWorkflowError) {
    switch (error.code) {
      case 'DUPLICATE_SUBMISSION':
        return 'This payment is already submitting, submitted, or confirmed. Open Sent payments to check it.'
      case 'STORAGE_FAILURE':
        return 'The wallet could not save the payment record. Nothing was broadcast.'
      case 'SIGNING_FAILED':
        if (error.cause instanceof VaultServiceError) {
          if (error.cause.code === 'SIGNER_LOCKED') {
            return 'The wallet locked before signing. Unlock it and review the payment again.'
          }
          if (error.cause.code === 'SIGNER_USED') {
            return 'This signing request was already used. Review the payment again.'
          }
          if (error.cause.code === 'VAULT_LOCKED') {
            return 'Unlock the wallet before signing.'
          }
        }
        return 'The payment could not be signed.'
      case 'INVALID_PLAN':
        return 'The payment plan is invalid. Change the payment and review it again.'
      case 'INVALID_SIGNED_TRANSACTION':
        return 'The signed transaction failed its local integrity check. Nothing was broadcast.'
      case 'CROSS_TAB_LOCK_UNAVAILABLE':
        return 'Secure cross-tab locking is unavailable. Use HTTPS or localhost and try again.'
      case 'ABORTED':
        return 'The submission was cancelled.'
    }
  }
  if (error instanceof WalletWorkflowError) {
    switch (error.code) {
      case 'NODE_UNBOUND':
        return "Confirm this node profile's network before sending."
      case 'NODE_MISMATCH':
        return 'The node reports a different network than this profile. Choose the matching connection and review the payment again.'
      case 'NODE_SYNCING':
        return 'The Helm node is syncing. Wait for it to finish, refresh, and review the payment again.'
      default:
        return sendErrorMessage(error)
    }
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
    if (inFlight.current) {
      return
    }
    if (services === null || selectedAccount === null || selectedProfile === null) {
      setError('Select an account and a connection first.')
      return
    }

    inFlight.current = true
    setSubmitting(true)
    setError(null)
    setResult(null)
    try {
      const reviewedBaseUrl = prepared.plan.nodeProfile.baseUrl
      const client = new HelmClient({ nodeUrl: reviewedBaseUrl })
      const next = await verifyAndSubmitPayment(
        prepared,
        async (plan) => {
          const signer = await services.vault.createAccountSigner(
            selectedAccount.id,
          )
          return signer(plan)
        },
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
          client,
          cache: services.repos.cache,
          reconciliation: services.repos.reconciliation,
          settings: services.repos.settings,
          dedicatedProfile: dedicatedProfile,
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
