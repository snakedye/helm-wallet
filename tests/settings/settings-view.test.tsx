import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { SettingsView } from '../../src/features/settings/SettingsView'
import { makeAppContext } from '../app/appFixture'

const PROFILE = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
}

afterEach(() => {
  cleanup()
})

function renderSettings(overrides: Parameters<typeof makeAppContext>[0] = {}) {
  const { app } = makeAppContext({
    profiles: [PROFILE],
    dedicatedProfile: PROFILE,
    selectedProfileId: PROFILE.id,
    selectedProfile: PROFILE,
    ...overrides,
  })
  render(
    <AppContextHarness value={app}>
      <SettingsView />
    </AppContextHarness>,
  )
  return app
}

describe('settings view', () => {
  it('orders recovery, appearance, connection details, then danger', () => {
    renderSettings()

    const headings = screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent?.trim())

    expect(headings).toEqual([
      'Settings',
      'Encrypted backup',
      'Base unit',
      'Appearance',
      'Advanced mode',
      'Danger zone',
    ])
  })

  it('keeps Advanced mode off by default and toggles it', async () => {
    const user = userEvent.setup()
    const app = renderSettings({ advancedMode: false })
    const toggle = screen.getByRole('switch', { name: 'Advanced mode' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')

    await user.click(toggle)
    expect(app.setAdvancedMode).toHaveBeenCalledWith(true)
  })

  it('keeps diagnostics out of the danger zone', () => {
    renderSettings()

    const danger = screen.getByTestId('danger-zone')
    expect(
      within(danger).getByRole('heading', { name: 'Danger zone' }),
    ).toBeInTheDocument()
    expect(within(danger).getByRole('button', { name: 'Delete vault' })).toBeVisible()
    expect(
      within(danger).getByRole('button', { name: 'Reset local wallet' }),
    ).toBeVisible()
    expect(within(danger).queryByText(/tip height|node profiles|connection status/i)).toBeNull()

    expect(screen.queryByText(/malicious node can lie/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/network label/i)).not.toBeInTheDocument()
  })

  it('lets the person choose helm or micro-helm as the base unit', async () => {
    const user = userEvent.setup()
    const app = renderSettings({ unit: 'helm' })

    expect(
      screen.getByRole('button', { name: 'Helm (ɛ)' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      screen.getByRole('button', { name: 'Micro-helm (µɛ)' }),
    ).toHaveAttribute('aria-pressed', 'false')

    await user.click(
      screen.getByRole('button', {
        name: 'Micro-helm (µɛ)',
      }),
    )
    expect(app.setUnit).toHaveBeenCalledWith('micro')
  })

  it('offers the existing theme preference in appearance', async () => {
    const user = userEvent.setup()
    const app = renderSettings({ theme: 'system' })

    await user.click(screen.getByRole('button', { name: 'Dark' }))
    expect(app.setTheme).toHaveBeenCalledWith('dark')

    await user.click(screen.getByRole('button', { name: 'Light' }))
    expect(app.setTheme).toHaveBeenCalledWith('light')

    await user.click(screen.getByRole('button', { name: 'System' }))
    expect(app.setTheme).toHaveBeenCalledWith('system')
  })

  it('marks the selected theme with aria-pressed', () => {
    renderSettings({ theme: 'dark' })
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: 'System' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('exposes at most one polite live region', () => {
    const { container } = render(
      <AppContextHarness value={makeAppContext().app}>
        <SettingsView />
      </AppContextHarness>,
    )
    expect(
      container.querySelectorAll('[aria-live="polite"], [role="status"]').length,
    ).toBeLessThanOrEqual(1)
  })
})
