import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { NodeSettings } from '../../src/features/settings/NodeSettings'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile } from '../../src/lib/helm/types'
import { makeAppContext } from '../app/appFixture'

const DEDICATED: NodeProfile = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
}

const CUSTOM: NodeProfile = {
  id: 'custom-1',
  name: 'Custom node',
  baseUrl: 'http://127.0.0.1:4444',
  networkLabel: 'local',
  dedicated: false,
}

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 123n,
  profile: 'helm-revised-pilot-v1',
  network_id: '11'.repeat(32),
  genesis_hash: '22'.repeat(32),
  initial_supply: 1_000_000n,
  cumulative_work: 0n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 456n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: ['peer'],
}

function renderSettings(
  overrides: Parameters<typeof makeAppContext>[0] = {},
): ReturnType<typeof makeAppContext> {
  const fixture = makeAppContext({
    profiles: [DEDICATED, CUSTOM],
    dedicatedProfile: DEDICATED,
    selectedProfileId: DEDICATED.id,
    selectedProfile: DEDICATED,
    ...overrides,
  })
  render(
    <AppContextHarness value={fixture.app}>
      <NodeSettings />
    </AppContextHarness>,
  )
  return fixture
}

afterEach(() => {
  cleanup()
})

describe('node settings view', () => {
  it('lists dedicated and custom profiles with selection and protected actions', () => {
    renderSettings()

    expect(
      screen.getByRole('radio', { name: /Dedicated Node/ }),
    ).toBeChecked()
    expect(screen.getByRole('radio', { name: /Custom node/ })).not.toBeChecked()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(1)
    expect(screen.getAllByText(/user-assigned/).length).toBeGreaterThan(0)
  })

  it('selects a profile and reports the switch', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings()

    await user.click(screen.getByRole('radio', { name: /Custom node/ }))
    await waitFor(() =>
      expect(app.selectProfile).toHaveBeenCalledWith('custom-1'),
    )
  })

  it('validates and adds a custom profile', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings()

    await user.click(screen.getByRole('button', { name: 'Add node profile' }))
    await user.type(screen.getByLabelText('Profile name'), 'New node')
    await user.type(screen.getByLabelText('Node URL'), 'http://127.0.0.1:5555/')
    await user.type(screen.getByLabelText('Network label'), 'local')
    await user.click(screen.getByRole('button', { name: 'Add profile' }))

    await waitFor(() =>
      expect(app.saveProfile).toHaveBeenCalledWith({
        name: 'New node',
        baseUrl: 'http://127.0.0.1:5555',
        networkLabel: 'local',
      }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Add profile' }),
      ).not.toBeInTheDocument(),
    )
  })

  it('rejects an invalid URL before saving', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings()

    await user.click(screen.getByRole('button', { name: 'Add node profile' }))
    await user.type(screen.getByLabelText('Profile name'), 'Bad node')
    await user.type(screen.getByLabelText('Node URL'), 'ftp://node.example')
    await user.type(screen.getByLabelText('Network label'), 'local')
    await user.click(screen.getByRole('button', { name: 'Add profile' }))

    expect(
      screen.getByText(/Only http:\/\/ and https:\/\//),
    ).toBeInTheDocument()
    const url = screen.getByLabelText('Node URL')
    expect(url).toHaveAttribute('aria-invalid', 'true')
    expect(url).toHaveFocus()
    expect(url.getAttribute('aria-describedby')).toContain('url-error')
    expect(app.saveProfile).not.toHaveBeenCalled()
  })

  it('edits a custom profile with its id', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings()

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    const name = screen.getByLabelText('Profile name')
    expect(name).toHaveValue('Custom node')
    await user.clear(name)
    await user.type(name, 'Renamed node')
    await user.click(screen.getByRole('button', { name: 'Save profile' }))

    await waitFor(() =>
      expect(app.saveProfile).toHaveBeenCalledWith({
        id: 'custom-1',
        name: 'Renamed node',
        baseUrl: CUSTOM.baseUrl,
        networkLabel: CUSTOM.networkLabel,
        expectedProfile: CUSTOM,
      }),
    )
  })

  it('deletes a custom profile after inline confirmation', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings()

    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByText(/Delete the node profile/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete profile' }))

    await waitFor(() =>
      expect(app.deleteProfile).toHaveBeenCalledWith('custom-1'),
    )
  })

  it('shows checked node data and an insecure HTTP warning', async () => {
    renderSettings({
      nodeConnection: 'ready',
      nodeInfo: INFO,
      nodeError: null,
    })

    expect(screen.getByText('123')).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
    expect(screen.getByText(/unencrypted HTTP/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Check connection' }),
    ).not.toBeInTheDocument()
  })

  it('leaves the connection check to the header while offline', () => {
    renderSettings({ online: false })
    expect(
      screen.queryByRole('button', { name: 'Check connection' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText(/no network connection/i)).toBeInTheDocument()
  })
})
