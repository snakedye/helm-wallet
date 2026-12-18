import { formatExactTime, formatRelativeTime, useSharedNow } from './time'

/** Local relative time with the exact timestamp in the title attribute. */
export function RelativeTime({
  value,
  now,
  className,
}: {
  value: string
  now?: number
  className?: string
}) {
  const ticking = useSharedNow()
  return (
    <time dateTime={value} title={formatExactTime(value)} className={className}>
      {formatRelativeTime(value, now ?? ticking)}
    </time>
  )
}
