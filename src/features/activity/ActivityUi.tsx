import type { ReactNode } from 'react'
export function Dot({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden="true" className={className}>
      ·
    </span>
  )
}
export function PendingPill({ roomy = false }: { roomy?: boolean }) {
  const padding = roomy ? 'px-2' : 'px-1.5'
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full bg-warning-soft ${padding} py-0.5 text-[12px] font-semibold text-warning`}
    >
      <span aria-hidden="true" className="size-1 rounded-full bg-current" />
      Pending
    </span>
  )
}
export function Notice({
  children,
  tone = 'warning',
  variant = 'box',
}: {
  children: ReactNode
  tone?: 'warning' | 'danger'
  variant?: 'box' | 'row'
}) {
  const color = tone === 'danger' ? 'text-danger' : 'text-warning'
  const box =
    tone === 'danger'
      ? 'border-danger/30 bg-danger-soft'
      : 'border-warning/30 bg-warning-soft'
  const className =
    variant === 'row'
      ? `mt-2 text-[12px] leading-5 ${color}`
      : `mt-4 rounded-[10px] border px-3.5 py-3 text-[13px] leading-5 ${color} ${box}`
  return <p className={className}>{children}</p>
}
export function DetailRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="grid gap-1 border-b border-line py-3 last:border-b-0 sm:grid-cols-[8.5rem_1fr] sm:gap-4">
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd className="min-w-0 text-[13px] leading-5 text-ink sm:text-right">
        {children}
      </dd>
    </div>
  )
}
export function MonoValue({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[12px] break-all">{children}</span>
}
