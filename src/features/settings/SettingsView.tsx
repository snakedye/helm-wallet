import { useApp } from '../../app/appContext'
import { UnitMark, UnitText } from '../../app/UnitMark'
import { HelpTip } from '../../app/HelpTip'
import { Button, Card } from '../../app/ui'
import { DangerZoneSettings, RecoverySettings } from '../vault/VaultSettings'

const ROW =
  'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5'
const OPTION_BUTTONS =
  'grid min-w-0 w-full grid-flow-col auto-cols-fr gap-1 rounded-[12px] bg-surface-muted p-1 sm:max-w-[17rem]'

function AppearanceSettings() {
  const { theme, setTheme } = useApp()
  return (
    <section className={ROW}>
      <h2 className="text-base font-semibold">Appearance</h2>
      <div role="group" aria-label="Theme" className={OPTION_BUTTONS}>
        {(['system', 'light', 'dark'] as const).map((option) => (
          <Button
            key={option}
            size="compact"
            variant={theme === option ? 'secondary' : 'ghost'}
            aria-pressed={theme === option}
            onClick={() => setTheme(option)}
          >
            {option[0].toUpperCase() + option.slice(1)}
          </Button>
        ))}
      </div>
    </section>
  )
}
function UnitSettings() {
  const { unit, setUnit } = useApp()
  return (
    <section className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-5">
      <div className="flex items-center">
        <h2 className="text-base font-semibold">Base unit</h2>
        <HelpTip label="About base units">
          Sets the unit for balances and payment entry. Helm allows up to six
          decimals; micro-helm uses whole numbers.{' '}
          <UnitText>1 ɛ equals 1,000,000 µɛ.</UnitText>
        </HelpTip>
      </div>
      <div role="group" aria-label="Base unit" className={OPTION_BUTTONS}>
        {(['helm', 'micro'] as const).map((value) => (
          <Button
            key={value}
            size="compact"
            variant={unit === value ? 'secondary' : 'ghost'}
            aria-label={value === 'helm' ? 'Helm' : 'Micro-helm'}
            aria-pressed={unit === value}
            onClick={() => setUnit(value)}
          >
            <span>
              {value === 'helm' ? 'Helm' : 'Micro-helm'} (<UnitMark unit={value} />)
            </span>
          </Button>
        ))}
      </div>
    </section>
  )
}
function AdvancedSettings() {
  const { advancedMode, setAdvancedMode } = useApp()
  return (
    <section className="flex items-center justify-between gap-4 px-4 py-3 sm:px-5">
      <div>
        <h2 className="text-base font-semibold">Advanced mode</h2>
        <p id="advanced-mode-description" className="text-sm text-muted">
          Show the Node tab.
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={advancedMode}
        aria-label="Advanced mode"
        aria-describedby="advanced-mode-description"
        onClick={() => setAdvancedMode(!advancedMode)}
        className="grid min-h-11 shrink-0 place-items-center rounded-full px-1"
      >
        <span
          aria-hidden="true"
          className={`relative inline-flex h-7 w-12 items-center rounded-full border transition-colors ${
            advancedMode
              ? 'border-accent bg-accent'
              : 'border-control-line bg-surface-muted'
          }`}
        >
          <span
            className={`size-5 rounded-full bg-surface shadow-sm transition-transform ${
              advancedMode ? 'translate-x-[22px]' : 'translate-x-[3px]'
            }`}
          />
        </span>
      </button>
    </section>
  )
}
export function SettingsView() {
  return (
    <div className="grid gap-4">
      <h2 className="page-title">Settings</h2>
      <Card padding="none" className="divide-y divide-line">
        <RecoverySettings />
        <UnitSettings />
        <AppearanceSettings />
        <AdvancedSettings />
        <DangerZoneSettings />
      </Card>
    </div>
  )
}
