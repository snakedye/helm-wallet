import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { NodeSettings } from '../../src/features/settings/NodeSettings'
import {
  BOUND_CUSTOM,
  CUSTOM,
  DEDICATED,
  INFO,
  NEW_PROFILE,
  NEW_PROFILE_SAVED,
  OTHER_BINDING,
  PILOT_BINDING,
  editProfileUrl,
  expectReviewIdentities,
  makeProbe,
  profileItem,
  renderBoundSettings,
  renderSettings,
  submitAddProfile,
} from '../fixtures/settingsScenario'

afterEach(() => {
  cleanup()
})

describe('node settings view', () => {
  it('lists dedicated and custom profiles with selection, binding state, and protected actions', () => {
    renderSettings()
    expect(screen.getByRole('radio', { name: /Dedicated Node/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Custom node/ })).not.toBeChecked()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(1)
    expect(screen.getAllByText(/user-assigned/).length).toBeGreaterThan(0)

    const dedicatedItem = profileItem(/Dedicated Node/)
    expect(
      within(dedicatedItem).getByText('Built-in network binding (read-only)'),
    ).toBeInTheDocument()
    expect(
      within(dedicatedItem).getByText(PILOT_BINDING.networkId),
    ).toBeInTheDocument()
    expect(
      within(dedicatedItem).getByText(PILOT_BINDING.genesisHash),
    ).toBeInTheDocument()
    expect(
      within(dedicatedItem).queryByRole('button', { name: 'Edit' }),
    ).not.toBeInTheDocument()
    expect(
      within(dedicatedItem).queryByRole('button', { name: 'Confirm network' }),
    ).not.toBeInTheDocument()

    const customItem = profileItem(/Custom node/)
    expect(
      within(customItem).getByText('Network not confirmed'),
    ).toBeInTheDocument()
    expect(
      within(customItem).getByRole('button', { name: 'Confirm network' }),
    ).toBeInTheDocument()
  })

  it('shows a confirmed binding for bound custom profiles without a confirm action', () => {
    renderBoundSettings()
    const boundItem = profileItem(/Bound node/)
    expect(
      within(boundItem).getByText('Confirmed network binding'),
    ).toBeInTheDocument()
    expect(
      within(boundItem).getByText(OTHER_BINDING.networkId),
    ).toBeInTheDocument()
    expect(
      within(boundItem).getByText(OTHER_BINDING.genesisHash),
    ).toBeInTheDocument()
    expect(
      within(boundItem).queryByRole('button', { name: 'Confirm network' }),
    ).not.toBeInTheDocument()
  })

  it('selects a profile and reports the switch', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings()
    await user.click(screen.getByRole('radio', { name: /Custom node/ }))
    await waitFor(() =>
      expect(app.selectProfile).toHaveBeenCalledWith('custom-1'),
    )
  })

  it('probes a fresh /info response and requires explicit confirmation before saving a binding', async () => {
    const user = userEvent.setup()
    const probe = makeProbe(PILOT_BINDING, {
      network_name: 'custom-revised-node',
    })
    const { app } = renderSettings({ probeProfile: vi.fn(async () => probe) })
    await submitAddProfile(user, {
      ...NEW_PROFILE,
      url: 'http://127.0.0.1:5555/',
    })
    await waitFor(() =>
      expect(app.probeProfile).toHaveBeenCalledWith({
        baseUrl: 'http://127.0.0.1:5555',
      }),
    )
    const review = await screen.findByRole('group', { name: 'Review network' })
    await expectReviewIdentities(
      review,
      'custom-revised-node',
      'Review network',
    )
    expect(app.saveProfile).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirm and save' }))
    await waitFor(() =>
      expect(app.saveProfile).toHaveBeenCalledWith({
        ...NEW_PROFILE_SAVED,
        network: PILOT_BINDING,
      }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Review network' }),
      ).not.toBeInTheDocument(),
    )
  })

  it('cancels the review without saving when the network confirmation is declined', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings({
      probeProfile: vi.fn(async () => makeProbe()),
    })
    await submitAddProfile(user)
    await screen.findByRole('group', { name: 'Review network' })
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Review network' }),
      ).not.toBeInTheDocument(),
    )
    expect(app.saveProfile).not.toHaveBeenCalled()
  })

  it('defers confirmation from a successful review and saves the profile unbound', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings({
      probeProfile: vi.fn(async () => makeProbe()),
    })
    await submitAddProfile(user)
    await screen.findByRole('group', { name: 'Review network' })
    await user.click(
      screen.getByRole('button', { name: 'Save without network' }),
    )
    await waitFor(() =>
      expect(app.saveProfile).toHaveBeenCalledWith(NEW_PROFILE_SAVED),
    )
  })

  it('allows saving an unbound profile with a warning when the fresh probe fails', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings({
      probeProfile: vi.fn(async () => {
        throw new Error('The Helm node could not be reached.')
      }),
    })
    await submitAddProfile(user)
    const warning = await screen.findByRole('group', {
      name: 'Network not confirmed',
    })
    await waitFor(() => expect(warning).toHaveFocus())
    expect(
      within(warning).getByText(/You can fix the URL and check again/i),
    ).toBeInTheDocument()
    expect(
      within(warning).getByText(/The Helm node could not be reached\./),
    ).toBeInTheDocument()
    expect(warning.firstElementChild).toHaveClass('text-warning')
    expect(warning.firstElementChild).toHaveClass('bg-warning-soft')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Save without network' }),
    )
    await waitFor(() =>
      expect(app.saveProfile).toHaveBeenCalledWith(NEW_PROFILE_SAVED),
    )
    expect(app.saveProfile).toHaveBeenCalledTimes(1)
  })

  it('probes fresh /info and shows the reported identity before binding an unbound profile', async () => {
    const user = userEvent.setup()
    const probe = makeProbe(PILOT_BINDING, {
      network_name: 'unbound-revised-node',
    })
    const { app } = renderSettings({ probeProfile: vi.fn(async () => probe) })
    await user.click(screen.getByRole('button', { name: 'Confirm network' }))
    await waitFor(() =>
      expect(app.probeProfile).toHaveBeenCalledWith({
        baseUrl: CUSTOM.baseUrl,
      }),
    )
    const review = await screen.findByRole('group', {
      name: 'Review network binding',
    })
    await expectReviewIdentities(
      review,
      'unbound-revised-node',
      'Review network binding',
    )
    expect(app.confirmProfileNetwork).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirm and bind' }))
    await waitFor(() =>
      expect(app.confirmProfileNetwork).toHaveBeenCalledWith(
        'custom-1',
        PILOT_BINDING,
      ),
    )
  })

  it('cancels a network binding review without persisting', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings({
      probeProfile: vi.fn(async () => makeProbe()),
    })
    await user.click(screen.getByRole('button', { name: 'Confirm network' }))
    await screen.findByRole('group', { name: 'Review network binding' })
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Review network binding' }),
      ).not.toBeInTheDocument(),
    )
    expect(app.confirmProfileNetwork).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Confirm network' }),
      ).toHaveFocus(),
    )
  })

  it('reports a probe failure from Confirm network cleanly and allows retry', async () => {
    const user = userEvent.setup()
    const probeProfile = vi
      .fn()
      .mockRejectedValueOnce(new Error('The Helm node could not be reached.'))
      .mockResolvedValueOnce(makeProbe())
    const { app } = renderSettings({ probeProfile })
    await user.click(screen.getByRole('button', { name: 'Confirm network' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The Helm node could not be reached.')
    expect(
      screen.queryByRole('group', { name: 'Review network binding' }),
    ).not.toBeInTheDocument()
    expect(app.confirmProfileNetwork).not.toHaveBeenCalled()
    const retry = screen.getByRole('button', { name: 'Confirm network' })
    expect(retry).toBeEnabled()
    await user.click(retry)
    await screen.findByRole('group', { name: 'Review network binding' })
    expect(probeProfile).toHaveBeenCalledTimes(2)
    expect(app.confirmProfileNetwork).not.toHaveBeenCalled()
  })

  it('reports a failed network confirmation after the review without binding', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings({
      probeProfile: vi.fn(async () => makeProbe()),
      confirmProfileNetwork: vi.fn(async () => {
        throw new Error('The Helm node could not be reached.')
      }),
    })
    await user.click(screen.getByRole('button', { name: 'Confirm network' }))
    await screen.findByRole('group', { name: 'Review network binding' })
    await user.click(screen.getByRole('button', { name: 'Confirm and bind' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The Helm node could not be reached.')
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Review network binding' }),
      ).not.toBeInTheDocument(),
    )
    expect(
      screen.getByRole('button', { name: 'Confirm network' }),
    ).toBeEnabled()
    expect(app.confirmProfileNetwork).toHaveBeenCalledWith(
      'custom-1',
      PILOT_BINDING,
    )
  })

  it('rejects an invalid URL before probing or saving', async () => {
    const user = userEvent.setup()
    const { app } = renderSettings()
    await submitAddProfile(user, {
      name: 'Bad node',
      url: 'ftp://node.example',
      networkLabel: 'local',
    })
    expect(
      screen.getByText(/Only http:\/\/ and https:\/\//),
    ).toBeInTheDocument()
    const url = screen.getByLabelText('Node URL')
    expect(url).toHaveAttribute('aria-invalid', 'true')
    expect(url).toHaveFocus()
    expect(url.getAttribute('aria-describedby')).toContain('url-error')
    expect(app.probeProfile).not.toHaveBeenCalled()
    expect(app.saveProfile).not.toHaveBeenCalled()
  })

  it('edits a custom profile with its id without re-probing when the URL is unchanged', async () => {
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
    expect(app.probeProfile).not.toHaveBeenCalled()
  })

  it('keeps the edit snapshot when the profile changes elsewhere before saving', async () => {
    const user = userEvent.setup()
    const { app, view } = renderSettings()
    await user.click(screen.getByRole('button', { name: 'Edit' }))
    const changed = { ...CUSTOM, name: 'Changed elsewhere' }
    view.rerender(
      <AppContextHarness value={{ ...app, profiles: [DEDICATED, changed] }}>
        <NodeSettings />
      </AppContextHarness>,
    )
    const name = screen.getByLabelText('Profile name')
    await user.clear(name)
    await user.type(name, 'Local rename')
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    await waitFor(() =>
      expect(app.saveProfile).toHaveBeenCalledWith({
        id: 'custom-1',
        name: 'Local rename',
        baseUrl: CUSTOM.baseUrl,
        networkLabel: CUSTOM.networkLabel,
        expectedProfile: CUSTOM,
      }),
    )
  })

  it('requires a fresh same-network probe and confirmation before saving a bound URL edit', async () => {
    const user = userEvent.setup()
    const { app } = renderBoundSettings({
      probeProfile: vi.fn(async () => makeProbe(OTHER_BINDING)),
    })
    await editProfileUrl(user, 'http://127.0.0.1:5555/')
    await waitFor(() =>
      expect(app.probeProfile).toHaveBeenCalledWith({
        baseUrl: 'http://127.0.0.1:5555',
      }),
    )
    const review = await screen.findByRole('group', { name: 'Review network' })
    expect(
      within(review).getByText(/same network as the saved profile/i),
    ).toBeInTheDocument()
    expect(app.saveProfile).not.toHaveBeenCalled()
    expect(
      screen.queryByRole('button', { name: 'Save without network' }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirm and save' }))
    await waitFor(() =>
      expect(app.saveProfile).toHaveBeenCalledWith({
        id: 'custom-bound',
        name: 'Bound node',
        baseUrl: 'http://127.0.0.1:5555',
        networkLabel: 'local',
        network: OTHER_BINDING,
        expectedProfile: BOUND_CUSTOM,
      }),
    )
  })

  it('rejects a bound URL edit that reports a different network with new-profile guidance', async () => {
    const user = userEvent.setup()
    const differentNetwork = {
      networkId: 'ee'.repeat(32),
      genesisHash: OTHER_BINDING.genesisHash,
    }
    const { app } = renderBoundSettings({
      probeProfile: vi.fn(async () => makeProbe(differentNetwork)),
    })
    await editProfileUrl(user)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(
      'This endpoint is on a different network. Add a new node profile instead.',
    )
    expect(alert).toHaveClass('text-danger')
    expect(
      screen.queryByRole('group', { name: 'Review network' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Confirm and save' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Save without network' }),
    ).not.toBeInTheDocument()
    expect(app.saveProfile).not.toHaveBeenCalled()
  })

  it('blocks saving a bound URL edit when the fresh probe fails', async () => {
    const user = userEvent.setup()
    const { app } = renderBoundSettings({
      probeProfile: vi.fn(async () => {
        throw new Error('The Helm node could not be reached.')
      }),
    })
    await editProfileUrl(user)
    const warning = await screen.findByRole('group', {
      name: 'Network not confirmed',
    })
    expect(
      within(warning).getByText(/keeps its saved URL/i),
    ).toBeInTheDocument()
    expect(warning.firstElementChild).toHaveClass('text-warning')
    expect(warning.firstElementChild).toHaveClass('bg-warning-soft')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Save without network' }),
    ).not.toBeInTheDocument()
    expect(app.saveProfile).not.toHaveBeenCalled()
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

  it('shows ready status and an insecure HTTP warning without adding refresh controls', () => {
    renderSettings({ nodeConnection: 'ready', nodeInfo: INFO, nodeError: null })
    expect(screen.getByText('Ready')).toBeInTheDocument()
    expect(screen.getByText(/unencrypted HTTP/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /check connection/i }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /refresh/i }),
    ).not.toBeInTheDocument()
  })

  it('leaves the connection check to the header while offline', () => {
    renderSettings({ online: false })
    expect(
      screen.queryByRole('button', { name: /check connection|refresh/i }),
    ).not.toBeInTheDocument()
    expect(screen.getByText(/no network connection/i)).toBeInTheDocument()
  })

  it('shows expected and reported network identities on a mismatch', () => {
    renderSettings({
      nodeConnection: 'mismatch',
      nodeInfo: {
        ...INFO,
        network_id: OTHER_BINDING.networkId,
        genesis_hash: OTHER_BINDING.genesisHash,
      },
      nodeError: null,
    })
    expect(screen.getByText('Network mismatch')).toBeInTheDocument()
    const details = screen.getByRole('group', {
      name: 'Expected and reported network',
    })
    for (const [label, value] of [
      ['Expected network ID', PILOT_BINDING.networkId],
      ['Reported network ID', OTHER_BINDING.networkId],
      ['Expected genesis hash', PILOT_BINDING.genesisHash],
      ['Reported genesis hash', OTHER_BINDING.genesisHash],
    ]) {
      expect(within(details).getByText(label)).toBeInTheDocument()
      expect(within(details).getByText(value)).toHaveClass('break-all')
    }
    expect(
      within(details).getByText(
        /Reconnect to the expected network or add a separate profile/,
      ),
    ).toBeInTheDocument()
  })

  it('shows syncing as a distinct warning state with its own copy', () => {
    renderSettings({
      nodeConnection: 'syncing',
      nodeSyncing: true,
      nodeInfo: { ...INFO, syncing: true },
      nodeError: null,
    })
    expect(screen.getByText('Syncing')).toBeInTheDocument()
    expect(screen.getByText(/The node is syncing/i)).toBeInTheDocument()
    expect(screen.queryByText('Unreachable')).not.toBeInTheDocument()
    expect(screen.queryByText('Incompatible')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a legacy node as incompatible without quarantine or reindex copy', () => {
    renderSettings({
      nodeConnection: 'incompatible',
      nodeInfo: null,
      nodeError: 'The Helm node response is incompatible or returned an error.',
    })
    expect(screen.getByText('Incompatible')).toBeInTheDocument()
    expect(
      screen.getByText(
        /The Helm node response is incompatible or returned an error\./,
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
  })
})
