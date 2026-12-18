import { useEffect, useRef, useState } from 'react'
import { Amount } from '../../app/Amount'
import { useApp } from '../../app/appContext'
import { Icon } from '../../app/icons'
import { Button, ButtonLink, INPUT_CLASS } from '../../app/ui'
import { shortAddress } from '../../lib/helm/units'
import type { ActivityRecord, ActivityStatus } from '../../lib/storage/db'
import type { SubmissionResult } from '../../lib/workflows/submission'

const isPending = (status: ActivityStatus) =>
  status === 'submitting' ||
  status === 'submitted' ||
  status === 'submission_unknown'
const STATUS_SENTENCES: Partial<Record<ActivityStatus, string>> = {
  confirmed: 'Payment confirmed.',
  orphaned: 'The payment is no longer on the canonical chain.',
  rejected: 'The payment was not sent.',
  submission_unknown: 'The payment outcome is unknown.',
}
function statusTitle(status: ActivityStatus): string {
  if (status === 'rejected') return 'Payment not sent'
  if (status === 'orphaned') return 'Payment orphaned'
  if (status === 'submission_unknown') return 'Outcome unknown'
  return status === 'confirmed' ? 'Payment confirmed' : 'Payment sent'
}

export function SubmissionResultView({
  result,
  recipientLabel = null,
  onReset,
  onEdit,
  onSaveRecipient,
}: {
  result: SubmissionResult
  recipientLabel?: string | null
  onReset: () => void
  onEdit?: () => void
  onSaveRecipient?: (label: string) => Promise<void>
}) {
  const { services, activityVersion } = useApp()
  const [record, setRecord] = useState<ActivityRecord>(result.record)
  const [savedLabel, setSavedLabel] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [dismissedSave, setDismissedSave] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    headingRef.current?.focus()
  }, [])
  useEffect(() => {
    if (services === null) return
    let cancelled = false
    void services.repos.activity
      .get(result.record.id)
      .then((current) => {
        if (!cancelled && current !== undefined) setRecord(current)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [activityVersion, result.record.id, services])

  const { status } = record
  const pending = isPending(status)
  const rejected = status === 'rejected'
  const orphaned = status === 'orphaned'
  const unknown = status === 'submission_unknown'
  async function saveRecipient() {
    const label = name.trim()
    if (label.length === 0) {
      setSaveError('Enter a name.')
      return
    }
    if (onSaveRecipient === undefined) return
    setSaving(true)
    setSaveError(null)
    try {
      await onSaveRecipient(label)
      setSavedLabel(label)
      setDismissedSave(true)
    } catch (caught) {
      setSaveError(
        caught instanceof Error
          ? caught.message
          : 'The name could not be saved.',
      )
    } finally {
      setSaving(false)
    }
  }
  const showSavePrompt =
    !dismissedSave &&
    onSaveRecipient !== undefined &&
    recipientLabel === null &&
    savedLabel === null &&
    !rejected &&
    !unknown
  const recipientTitle = recipientLabel ?? shortAddress(record.recipient)
  const statusLine =
    status === 'confirmed' ? (
      <span className="inline-flex items-center gap-1.5 text-success">
        <Icon name="check" size={14} />
        Confirmed
      </span>
    ) : pending && !unknown ? (
      <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-warning">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
        Pending
      </span>
    ) : orphaned ? (
      <span className="text-warning">
        This payment is not on the canonical chain. Review Activity before
        sending again.
      </span>
    ) : unknown ? (
      <span className="text-warning">
        The wallet could not confirm whether the payment was accepted.
      </span>
    ) : (
      <span className="text-warning">
        {record.failureMessage ??
          'The service rejected this payment. Nothing was accepted.'}
      </span>
    )

  return (
    <div className="view-in pt-2">
      <p role="status" aria-live="polite" className="sr-only">
        {STATUS_SENTENCES[status] ?? 'Payment sent. Pending.'}
      </p>
      {!rejected && !orphaned ? (
        <span
          aria-hidden="true"
          className={
            status === 'confirmed'
              ? 'grid size-14 place-items-center rounded-full border border-success/30 bg-success-soft text-success'
              : 'grid size-14 place-items-center rounded-full border border-accent/25 bg-accent-soft text-accent'
          }
        >
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
            <path
              className="draw-check"
              d="m4.5 12.5 4.5 4.5 10-10.5"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      ) : (
        <span className="grid size-14 place-items-center rounded-full border border-warning/30 bg-warning-soft text-warning">
          <Icon name="alert" size={24} />
        </span>
      )}
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="mt-4 text-[24px] leading-8 font-semibold tracking-[-0.02em] outline-none"
      >
        {statusTitle(status)}
      </h2>
      <div className="mt-3 flex flex-wrap items-baseline gap-2 border-b border-line pb-4 text-[14px]">
        <Amount micro={record.amount} size="review" />
        <span className="text-muted">to</span>
        <span className="font-medium" title={recipientTitle}>
          {recipientTitle}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
        <div>{statusLine}</div>
        {showSavePrompt && !saveOpen ? (
          <button
            type="button"
            onClick={() => setSaveOpen(true)}
            className="inline-flex min-h-11 items-center rounded-[8px] px-1 text-[13px] font-medium text-ink underline underline-offset-2 hover:text-accent"
          >
            Save recipient
          </button>
        ) : null}
      </div>
      {showSavePrompt && saveOpen ? (
        <form
          className="mt-3 border-y border-line py-4"
          onSubmit={(event) => {
            event.preventDefault()
            void saveRecipient()
          }}
        >
          <label
            htmlFor="save-recipient-name"
            className="text-[13px] font-medium text-ink"
          >
            Save this recipient?
          </label>
          <p className="mt-0.5 text-[12px] leading-5 text-muted">
            Give {shortAddress(record.recipient)} a name for next time.
          </p>
          <div className="mt-2 flex flex-wrap items-start gap-2">
            <input
              id="save-recipient-name"
              value={name}
              placeholder="Name"
              autoComplete="off"
              autoFocus
              maxLength={80}
              onChange={(event) => {
                setName(event.target.value)
                setSaveError(null)
              }}
              className={`${INPUT_CLASS} mt-0 min-w-0 flex-1`}
              aria-invalid={saveError !== null}
              aria-describedby={
                saveError === null ? undefined : 'save-name-error'
              }
            />
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setDismissedSave(true)}
            >
              Not now
            </Button>
          </div>
          {saveError === null ? null : (
            <p
              id="save-name-error"
              role="alert"
              className="mt-1 text-[13px] text-warning"
            >
              {saveError}
            </p>
          )}
        </form>
      ) : null}
      {pending && !unknown ? (
        <p className="mt-2 text-[13px] leading-5 text-muted">
          Accepted by the wallet service, not confirmed yet. This screen updates
          while it stays open.
        </p>
      ) : null}
      {unknown ? (
        <p className="mt-3 rounded-[10px] border border-warning/30 bg-warning-soft px-3.5 py-3 text-[13px] leading-5 text-warning">
          It may have been accepted. Don&apos;t retry this payment. Check
          Activity for confirmations before sending again.
        </p>
      ) : null}
      {result.persistenceWarning == null ? null : (
        <p className="mt-3 text-[13px] leading-5 text-warning">
          {result.persistenceWarning}
        </p>
      )}
      {savedLabel === null ? null : (
        <p className="mt-3 text-[13px] text-muted">
          Saved as <span className="font-medium text-ink">{savedLabel}</span>.
        </p>
      )}
      <div className="mt-6 grid gap-2">
        {rejected && onEdit !== undefined ? (
          <Button
            type="button"
            variant="primary"
            size="lg"
            onClick={onEdit}
            className="w-full"
          >
            Edit payment
          </Button>
        ) : (
          <ButtonLink
            href="#/activity"
            variant="primary"
            className="w-full"
            size="lg"
          >
            View activity
          </ButtonLink>
        )}
        <Button
          type="button"
          variant="secondary"
          size="lg"
          onClick={onReset}
          className="w-full"
        >
          Send another
        </Button>
      </div>
    </div>
  )
}
