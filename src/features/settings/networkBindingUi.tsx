import type { ReactNode, Ref } from 'react'
import type { NetworkBinding } from '../../lib/helm/types'

export function BindingDetails({ binding }: { binding: NetworkBinding }) {
  const rows = [
    ['Network ID', binding.networkId],
    ['Genesis hash', binding.genesisHash],
  ] as const
  return (
    <dl className="@container mt-3 grid gap-3 text-[13px] leading-5">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="grid gap-1 @min-[39rem]:grid-cols-[6rem_minmax(0,1fr)] @min-[39rem]:gap-4"
        >
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 font-mono break-all text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
export function NetworkReviewCard({
  title,
  titleId,
  headingRef,
  description,
  networkName,
  binding,
  syncing,
  className,
  children,
}: {
  title: string
  titleId: string
  headingRef?: Ref<HTMLHeadingElement>
  description: string
  networkName: string
  binding: NetworkBinding
  syncing: boolean
  className?: string
  children: ReactNode
}) {
  const rows = [
    ['Gossip namespace', networkName || 'Not configured'],
    ['Network ID', binding.networkId],
    ['Genesis hash', binding.genesisHash],
  ] as const
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={`min-w-0 rounded-[10px] border border-line bg-surface p-4 ${className ?? ''}`}
    >
      <h4
        id={titleId}
        ref={headingRef}
        tabIndex={-1}
        className="text-sm font-semibold"
      >
        {title}
      </h4>
      <p className="mt-1 text-sm leading-5 text-muted">{description}</p>
      {syncing ? (
        <p className="mt-2 text-sm leading-5 text-warning">
          The node reports it is syncing. Network identity can be confirmed, but
          balances and payments stay blocked until sync finishes.
        </p>
      ) : null}
      <dl className="mt-3 grid gap-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="mt-0.5 font-mono text-xs break-all">{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </div>
  )
}
