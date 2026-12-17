import type { ComponentPropsWithRef, FormEvent, ReactNode } from 'react'
import { cx } from '../../app/cx'
import { Icon } from '../../app/icons'
import { Button, INPUT_CLASS, InlineNotice } from '../../app/ui'
type FieldProps = {
  id: string
  label: string
  help?: ReactNode
  helpId?: string
}
export function Form({
  onSubmit,
  children,
}: {
  onSubmit: (e: FormEvent<HTMLFormElement>) => void
  children: ReactNode
}) {
  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-4">
      {children}
    </form>
  )
}
export function Field({
  id,
  label,
  help,
  helpId,
  children,
}: FieldProps & { children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {help === undefined ? null : (
        <p id={helpId} className="mt-1 text-sm text-muted">
          {help}
        </p>
      )}
    </div>
  )
}
export function TextInput({
  className,
  ...props
}: ComponentPropsWithRef<'input'>) {
  return <input className={cx(INPUT_CLASS, className)} {...props} />
}
export function InputField({
  id,
  label,
  help,
  helpId,
  className,
  ...input
}: FieldProps & ComponentPropsWithRef<'input'>) {
  return (
    <Field id={id} label={label} help={help} helpId={helpId}>
      <TextInput id={id} className={className} {...input} />
    </Field>
  )
}
export function ErrorNotice({ error }: { error: string | null }) {
  return error === null ? null : (
    <InlineNotice tone="danger">{error}</InlineNotice>
  )
}
type RevealProps = Omit<
  FieldProps & ComponentPropsWithRef<'input'>,
  'value' | 'onChange'
> & {
  value: string
  onChange: (value: string) => void
  show: boolean
  onToggle: () => void
  revealLabel: string
  iconOnly?: boolean
}
export function RevealField({
  id,
  label,
  value,
  onChange,
  show,
  onToggle,
  revealLabel,
  iconOnly = false,
  help,
  helpId,
  className,
  ...input
}: RevealProps) {
  const word = show ? 'Hide' : 'Show'
  return (
    <Field id={id} label={label} help={help} helpId={helpId}>
      <div className="flex gap-2">
        <TextInput
          id={id}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={className}
          {...input}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="mt-1"
          onClick={onToggle}
          aria-label={`${word} ${revealLabel}`}
        >
          {iconOnly ? (
            <>
              <Icon name={show ? 'eye-off' : 'eye'} size={15} />
              <span className="sr-only">{word}</span>
            </>
          ) : (
            word
          )}
        </Button>
      </div>
    </Field>
  )
}
