import { amountUnitName, type AmountUnit } from '../lib/helm/units'

export function UnitMark({ unit }: { unit: AmountUnit }) {
  const micro = unit === 'micro'
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox={micro ? '0 0 37 26' : '0 0 20 24'}
      width={micro ? '1.33em' : '0.72em'}
      height={micro ? '0.93em' : '0.86em'}
      className={
        micro ? 'inline-block align-[-0.12em]' : 'inline-block align-[-0.05em]'
      }
    >
      <use href={micro ? '/micro-helm-unit.svg#mark' : '/helm-unit.svg#mark'} />
    </svg>
  )
}

/** Render unit symbols in wallet copy, including formatted validation messages. */
export function UnitText({ children }: { children: string }) {
  return (
    <span>
      {children.split(/(µ?ɛ)/u).map((part, index) => {
        if (part !== 'ɛ' && part !== 'µɛ') return part
        const unit = part === 'µɛ' ? 'micro' : 'helm'
        return (
          <span key={index}>
            <UnitMark unit={unit} />
            <span className="sr-only">{amountUnitName(unit)}</span>
          </span>
        )
      })}
    </span>
  )
}
