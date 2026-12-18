import type { ComponentPropsWithRef, ReactNode } from 'react'

import { cx } from './cx'
import { Icon } from './icons'
import type { IconName } from './icons'

export const INPUT_CLASS =
  'mt-1 min-h-11 w-full rounded-[10px] border border-control-line bg-surface px-3 py-2 text-base text-ink transition-[border-color,box-shadow] duration-150 placeholder:text-muted hover:border-ink/50 focus:border-focus'
const BUTTON_BASE =
  'group inline-flex items-center justify-center rounded-[10px] font-semibold tracking-[-0.01em] transition-[background-color,border-color,color,box-shadow,transform] duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 disabled:active:translate-y-0'

const BUTTON_VARIANTS: Record<string, string> = {
  primary:
    'bg-accent text-accent-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_1px_2px_rgb(9_20_18/0.12)] hover:bg-accent/90',
  secondary:
    'border border-control-line bg-surface text-ink hover:border-ink/55 hover:bg-surface-muted',
  danger:
    'bg-danger text-danger-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.14),0_1px_2px_rgb(9_20_18/0.12)] hover:bg-danger/90',
  ghost: 'text-muted hover:bg-surface-muted hover:text-ink',
  inverse:
    'bg-on-deep text-panel-deep shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] hover:bg-on-deep/90',
}
const BUTTON_SIZES = {
  compact: 'min-h-11 gap-1 px-1 py-1.5 text-sm text-balance',
  sm: 'min-h-11 gap-2 px-3 py-1.5 text-sm',
  md: 'min-h-11 gap-2 px-4 py-2 text-sm',
  lg: 'min-h-12 gap-2 px-5 py-3 text-base',
}
const buttonClass = (
  variant: string,
  size: keyof typeof BUTTON_SIZES,
  className?: string,
) =>
  cx(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], className)

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'inverse'
  size?: keyof typeof BUTTON_SIZES
}

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClass(variant, size, className)}
      {...props}
    />
  )
}

export interface ButtonLinkProps extends ComponentPropsWithRef<'a'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'inverse'
  size?: keyof typeof BUTTON_SIZES
}

export function ButtonLink({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonLinkProps) {
  return <a className={buttonClass(variant, size, className)} {...props} />
}

const CARD_PADDING = { none: '', sm: 'p-4', md: 'p-5', lg: 'p-6' } as const

export function Card({
  className,
  children,
  padding = 'md',
  ...props
}: ComponentPropsWithRef<'div'> & {
  children: ReactNode
  padding?: keyof typeof CARD_PADDING
}) {
  return (
    <div
      className={cx(
        'rounded-[14px] border border-line/90 bg-surface shadow-panel',
        CARD_PADDING[padding],
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}

const BADGE_TONES: Record<string, string> = {
  neutral: 'border-line bg-surface-muted text-ink',
  success: 'border-success/25 bg-success-soft text-success',
  warning: 'border-warning/25 bg-warning-soft text-warning',
  danger: 'border-danger/25 bg-danger-soft text-danger',
  accent: 'border-accent/20 bg-accent-soft text-accent',
}

export function Badge({
  tone = 'neutral',
  children,
  className,
  dot = false,
  title,
  role,
  description,
}: {
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'accent'
  children: ReactNode
  className?: string
  dot?: boolean
  title?: string
  role?: 'status' | 'img'
  description?: string
}) {
  return (
    <span
      title={title}
      role={role}
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold',
        BADGE_TONES[tone],
        className,
      )}
    >
      {dot ? (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      ) : null}
      {children}
      {description === undefined ? null : (
        <span className="sr-only"> {description}</span>
      )}
    </span>
  )
}

const NOTICE_ICON: Record<'info' | 'warning' | 'danger' | 'success', IconName> =
  {
    info: 'info',
    warning: 'alert',
    danger: 'alert',
    success: 'check',
  }
const NOTICE_TONES: Record<string, string> = {
  info: 'border-line bg-surface-muted text-ink',
  warning: 'border-warning/40 bg-warning-soft text-warning',
  danger: 'border-danger/40 bg-danger-soft text-danger',
  success: 'border-success/35 bg-success-soft text-success',
}

export function InlineNotice({
  tone = 'info',
  children,
  className,
  live = false,
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success'
  children: ReactNode
  className?: string
  /** Opt in only when this notice itself is the single dynamic announcement. */
  live?: boolean
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : live ? 'status' : undefined}
      className={cx(
        'flex items-start gap-2.5 rounded-[10px] border px-3.5 py-3 text-sm',
        NOTICE_TONES[tone],
        className,
      )}
    >
      <Icon name={NOTICE_ICON[tone]} size={16} className="mt-0.5 opacity-90" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
