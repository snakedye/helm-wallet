import { useApp } from '../../app/appContext'
import { HelpTip } from '../../app/HelpTip'
import { Card, Button } from '../../app/ui'
import { amountUnitSymbol } from '../../lib/helm/units'
import {
  DangerZoneSettings,
  RecoverySettings,
} from '../vault/VaultSettings'

function AppearanceSettings() {
  const { theme, setTheme } = useApp()

  return (
    <section className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
      <h2 className="text-base font-semibold">Appearance</h2>
      <div role="group" aria-label="Theme" className="flex flex-wrap gap-1">
        {(['system', 'light', 'dark'] as const).map((option) => (
          <Button
            key={option}
            size="sm"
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
          This sets the unit for balances and payment entry. Helm supports up to
          six decimals. Micro-helm uses whole numbers. 1 ɛ equals 1,000,000 µɛ.
        </HelpTip>
      </div>
      <div role="group" aria-label="Base unit" className="flex flex-wrap gap-1">
        <Button
          size="sm"
          variant={unit === 'helm' ? 'secondary' : 'ghost'}
          aria-pressed={unit === 'helm'}
          onClick={() => setUnit('helm')}
        >
          Helm ({amountUnitSymbol('helm')})
        </Button>
        <Button
          size="sm"
          variant={unit === 'micro' ? 'secondary' : 'ghost'}
          aria-pressed={unit === 'micro'}
          onClick={() => setUnit('micro')}
        >
          Micro-helm ({amountUnitSymbol('micro')})
        </Button>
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
      <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Settings</h2>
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
