import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { Shell } from '../../src/app/AppShell'
import { makeAppContext } from './appFixture'

beforeEach(() => {
  window.location.hash = '#/'
})
afterEach(() => cleanup())

const renderApp = (overrides: Parameters<typeof makeAppContext>[0] = {}) => {
  const { app, lock } = makeAppContext(overrides)
  const result = render(
    <AppContextHarness value={app}>
      <Shell app={app} />
    </AppContextHarness>,
  )
  return { ...result, lock }
}

describe('application shell', () => {
  it('shows a loading state while storage opens', () => {
    renderApp({ status: 'loading' })
    expect(screen.getByRole('status')).toHaveTextContent(
      'Opening encrypted wallet storage',
    )
  })
  it('shows a startup failure without leaking details', () => {
    renderApp({ status: 'error', startupError: 'IndexedDB is unavailable.' })
    expect(
      screen.getByRole('heading', { name: 'The wallet could not start' }),
    ).toBeInTheDocument()
    expect(screen.getByText('IndexedDB is unavailable.')).toBeInTheDocument()
    expect(screen.queryByText(/secret/i)).not.toBeInTheDocument()
  })
  it('offers a skip link and a main landmark when no vault exists', () => {
    renderApp({ vaultStatus: { exists: false, locked: true, accountCount: 0 } })
    expect(
      screen.getByRole('heading', { name: 'Set up Helm Wallet' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Skip to content' }),
    ).toHaveAttribute('href', '#main-content')
    expect(document.getElementById('main-content')).not.toBeNull()
  })
  it('explains why a locked wallet is locked', () => {
    renderApp({
      vaultStatus: { exists: true, locked: true, accountCount: 1 },
      lockReason: 'timeout',
    })
    expect(
      screen.getByRole('heading', { name: 'Unlock your wallet' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/locked after fifteen minutes/i),
    ).toBeInTheDocument()
  })
  it('navigates by hash, marks the active tab, and exposes lock and settings', async () => {
    const user = userEvent.setup()
    window.location.hash = '#/send'
    const { lock } = renderApp()
    expect(screen.getAllByRole('link', { name: 'Send' })[0]).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(
      screen.getByRole('heading', { level: 1, name: 'Send' }),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('link', { name: 'Settings' })[0],
    ).toHaveAttribute('href', '#/settings')
    await user.click(screen.getByRole('button', { name: /Lock/ }))
    expect(lock).toHaveBeenCalledTimes(1)
  })
  it('names the activity tab Activity without changing its hash route', () => {
    window.location.hash = '#/activity'
    renderApp()
    expect(
      screen.getAllByRole('link', { name: 'Activity' })[0],
    ).toHaveAttribute('href', '#/activity')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Activity' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Sent payments' }),
    ).not.toBeInTheDocument()
  })
  it('keeps node tabs out of wallet mode and adds them in Advanced mode', () => {
    const first = renderApp({ advancedMode: false })
    expect(screen.queryAllByRole('link', { name: 'Node' })).toHaveLength(0)
    first.unmount()
    renderApp({ advancedMode: true })
    expect(screen.getAllByRole('link', { name: 'Node' })[0]).toHaveAttribute(
      'href',
      '#/node',
    )
  })
  it('keeps the connection state out of the header as a separate button', () => {
    renderApp({ nodeConnection: 'unreachable' })
    expect(
      screen.queryByRole('button', { name: /Connection:/i }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Connected')).not.toBeInTheDocument()
    expect(screen.queryByText('Offline')).not.toBeInTheDocument()
    expect(screen.queryByText(/Network hint/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/node settings/i)).not.toBeInTheDocument()
  })
  it('moves focus to the new view heading after hash navigation', async () => {
    const user = userEvent.setup()
    renderApp()
    await user.click(screen.getAllByRole('link', { name: 'Send' })[0]!)
    await waitFor(() => expect(window.location.hash).toBe('#/send'))
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { level: 1, name: 'Send' }),
      ).toHaveFocus(),
    )
  })
  it('keeps runtime configuration detail out of Wallet mode', () => {
    const first = renderApp({ runtimeConfigError: 'config unavailable' })
    expect(screen.queryByText(/config unavailable/)).not.toBeInTheDocument()
    first.unmount()
    renderApp({ runtimeConfigError: 'config unavailable', advancedMode: true })
    expect(screen.getByText(/config unavailable/)).toBeInTheDocument()
  })
})
