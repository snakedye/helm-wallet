import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HeaderRefresh } from '../../src/app/AppShell'
import type { AppContextValue } from '../../src/app/appContext'
import { RefreshProvider } from '../../src/app/RefreshProvider'
import { useViewRefresh } from '../../src/app/refresh'
import type { ViewId } from '../../src/app/router'

afterEach(() => {
  cleanup()
})

function View({
  id,
  label,
  run,
  busy = false,
}: {
  id: ViewId
  label: string
  run: () => Promise<void>
  busy?: boolean
}) {
  useViewRefresh(id, { label, run, busy })
  return <p>{id} view</p>
}

function renderHeader(
  view: ViewId,
  online: boolean,
  children: React.ReactNode,
  connection: AppContextValue['nodeConnection'] = 'ready',
) {
  return render(
    <RefreshProvider>
      <HeaderRefresh view={view} online={online} connection={connection} />
      {children}
    </RefreshProvider>,
  )
}

describe('header refresh control', () => {
  it('runs the action published by the mounted view', async () => {
    const user = userEvent.setup()
    const run = vi.fn(async () => undefined)
    renderHeader('home', true, <View id="home" label="Refresh balance" run={run} />)

    const control = await screen.findByRole('button', {
      name: 'Refresh balance',
    })
    expect(control).toBeEnabled()
    await user.click(control)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('stays out of the header for a view that publishes nothing', async () => {
    renderHeader(
      'settings',
      true,
      <View id="home" label="Refresh balance" run={async () => undefined} />,
    )

    await waitFor(() =>
      expect(screen.getByText('home view')).toBeInTheDocument(),
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('withdraws the control when the view stops publishing', async () => {
    const { rerender } = renderHeader(
      'send',
      true,
      <View id="send" label="Refresh balance" run={async () => undefined} />,
    )

    await screen.findByRole('button', { name: 'Refresh balance' })

    rerender(
      <RefreshProvider>
        <HeaderRefresh view="send" online connection="ready" />
        <WithdrawnView />
      </RefreshProvider>,
    )

    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Refresh balance' }),
      ).not.toBeInTheDocument(),
    )
  })

  it('disables the control while a refresh runs and while offline', async () => {
    const { rerender } = renderHeader(
      'activity',
      true,
      <View
        id="activity"
        label="Refresh activity"
        run={async () => undefined}
        busy
      />,
    )

    const busy = await screen.findByRole('button', { name: 'Refresh activity' })
    expect(busy).toBeDisabled()
    expect(busy).toHaveAttribute('aria-busy', 'true')

    rerender(
      <RefreshProvider>
        <HeaderRefresh view="activity" online={false} connection="ready" />
        <View
          id="activity"
          label="Refresh activity"
          run={async () => undefined}
        />
      </RefreshProvider>,
    )

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Refresh activity' }),
      ).toBeDisabled(),
    )
  })

  it('keeps the sync glyph and action label while the connection is healthy', async () => {
    renderHeader(
      'home',
      true,
      <View id="home" label="Refresh balance" run={async () => undefined} />,
    )

    const control = await screen.findByRole('button', {
      name: 'Refresh balance',
    })
    expect(control).toHaveAttribute('title', 'Refresh balance')
    expect(control.querySelector('svg')).toHaveAttribute(
      'data-icon',
      'refresh',
    )
  })

  it.each([
    ['unreachable', /can.t reach/i],
    ['incompatible', /incompatible/i],
    ['syncing', /syncing/i],
    ['unbound', /not confirmed/i],
    ['mismatch', /different network/i],
  ] as const)(
    'swaps the sync glyph for a broken link and names %s',
    async (connection, titlePattern) => {
      renderHeader(
        'home',
        true,
        <View id="home" label="Refresh balance" run={async () => undefined} />,
        connection,
      )

      const control = await screen.findByRole('button', {
        name: 'Refresh balance',
      })
      expect(control.querySelector('svg')).toHaveAttribute(
        'data-icon',
        'link-off',
      )
      expect(control).toHaveAttribute('title', expect.stringMatching(titlePattern))
      expect(control).not.toHaveAttribute('title', 'Refresh balance')
      expect(control).toBeEnabled()
      expect(screen.getAllByRole('button')).toHaveLength(1)
    },
  )

  it('names the offline state on the sync control', async () => {
    renderHeader(
      'home',
      false,
      <View id="home" label="Refresh balance" run={async () => undefined} />,
    )

    const control = await screen.findByRole('button', {
      name: 'Refresh balance',
    })
    expect(control.querySelector('svg')).toHaveAttribute(
      'data-icon',
      'link-off',
    )
    expect(control).toHaveAttribute('title', "You're offline")
    expect(control).toBeDisabled()
  })

  it('does not loop when a view re-publishes the same action', async () => {
    const run = vi.fn(async () => undefined)
    let renders = 0
    function CountingView() {
      renders += 1
      useViewRefresh('home', { label: 'Refresh balance', run, busy: false })
      return <p>counting view</p>
    }

    renderHeader('home', true, <CountingView />)
    await screen.findByRole('button', { name: 'Refresh balance' })
    const settled = renders
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(renders).toBe(settled)
  })
})

function WithdrawnView() {
  useViewRefresh('send', null)
  return <p>withdrawn view</p>
}
