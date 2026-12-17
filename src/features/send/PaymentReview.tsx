import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

import { Amount } from '../../app/Amount'
import { cx } from '../../app/cx'
import { Icon } from '../../app/icons'
import { formatPaymentAddress } from '../../lib/helm/address'
import { shortAddress } from '../../lib/helm/units'
import type { PreparedPayment } from '../../lib/workflows/wallet'

function Row({
  label,
  children,
  emphasis = false,
}: {
  label: string
  children: ReactNode
  emphasis?: boolean
}) {
  return (
    <div
      className={cx(
        'flex items-baseline justify-between gap-4 py-3',
        emphasis && 'border-t border-line',
      )}
    >
      <dt className="text-[14px] text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-[16px] text-ink tabular-nums">
        {children}
      </dd>
    </div>
  )
}

export function PaymentReview({
  prepared,
  recipientLabel,
  onBack,
  actions,
}: {
  prepared: PreparedPayment
  recipientLabel: string | null
  onBack: () => void
  actions?: ReactNode
}) {
  const { review } = prepared
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  const total = BigInt(review.amount) + BigInt(review.fee)
  const recipientPayload = formatPaymentAddress({
    data: review.recipientData,
    address: review.recipient,
  })

  return (
    <div className="view-in">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-11 items-center gap-1 rounded-[8px] pr-2 text-[14px] font-medium text-muted hover:text-ink"
      >
        <Icon name="chevron-right" size={16} className="rotate-180" />
        Back
      </button>

      <h2
        ref={headingRef}
        tabIndex={-1}
        className="mt-2 text-[13px] font-medium text-muted outline-none"
      >
        You send
      </h2>
      <div className="mt-1">
        <Amount micro={review.amount} size="review" tone="accent" />
      </div>

      <dl className="mt-5 divide-y divide-line border-y border-line">
        <Row label="To">
          <details className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-end gap-1.5 text-right">
              <span className="min-w-0">
                <span
                  className="block truncate text-[15px] font-medium text-ink"
                  title={recipientLabel ?? shortAddress(review.recipient)}
                >
                  {recipientLabel ?? shortAddress(review.recipient)}
                </span>
                {recipientLabel === null ? null : (
                  <span className="block text-[12px] text-muted">
                    {shortAddress(review.recipient)}
                  </span>
                )}
              </span>
              <Icon
                name="chevron-down"
                size={14}
                className="text-muted transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="mt-2 max-w-[19rem] text-right">
              <p className="font-mono text-[13px] leading-5 break-all text-muted">
                {recipientPayload}
              </p>
            </div>
          </details>
        </Row>
        <Row label="Network">
          <span className="text-[15px] font-medium break-words">
            {review.networkLabel}
          </span>
        </Row>
        <Row label="Fee">
          <Amount micro={review.fee} size="small" />
        </Row>
        <Row label="Total" emphasis>
          <Amount micro={total} size="body" />
        </Row>
      </dl>

      <p className="mt-3 flex items-start gap-2 text-[13px] leading-5 text-warning">
        <Icon name="alert" size={15} className="mt-0.5 shrink-0" />
        <span>
          Payments can&rsquo;t be undone. Check the address and amount before
          you send.
        </span>
      </p>

      <div className="mt-4 grid gap-2">{actions}</div>

      <p className="mt-3 flex items-center gap-2 text-[13px] text-muted">
        <Icon name="lock" size={14} />
        Signed on this device
      </p>
    </div>
  )
}
