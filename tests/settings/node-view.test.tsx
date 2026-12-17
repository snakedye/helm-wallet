import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { NodeView } from '../../src/features/settings/NodeView'
import { HELM_03_BINDING } from '../../src/lib/helm/schemas'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile } from '../../src/lib/helm/types'
import { makeAppContext } from '../app/appFixture'

const DEDICATED: NodeProfile = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
  network: { ...HELM_03_BINDING },
}

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 42n,
  network_name: 'helm-wallet',
  network_id: HELM_03_BINDING.networkId,
  genesis_hash: HELM_03_BINDING.genesisHash,
  initial_supply: 1_000_000n,
  cumulative_work: 987654321098765432109876543210n,
  tip_solved_difficulty: 3,
  tip_announced_difficulty: 7,
  locked_supply: 1_000n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: ['peer-a', 'peer-b'],
}

function renderNode(overrides: Parameters<typeof makeAppContext>[0] = {}) {
  const { app } = makeAppContext({
    profiles: [DEDICATED],
    dedicatedProfile: DEDICATED,
    selectedProfileId: DEDICATED.id,
    selectedProfile: DEDICATED,
    ...overrides,
  })
  return render(
    <AppContextHarness value={app}>
      <NodeView />
    </AppContextHarness>,
  )
}

afterEach(() => {
  cleanup()
})

describe('node view diagnostics', () => {
  it('shows the gossip namespace, full IDs, work, difficulty, tip, and peers', () => {
    renderNode({
      nodeConnection: 'ready',
      nodeInfo: INFO,
      nodeError: null,
    })

    const diagnostics = screen.getByRole('region', {
      name: 'Node technical details',
    })
    expect(
      within(diagnostics).getByText('helm-wallet'),
    ).toBeInTheDocument()

    const networkId = within(diagnostics).getByText(
      HELM_03_BINDING.networkId,
    )
    expect(networkId).toBeInTheDocument()
    expect(networkId).toHaveClass('break-all')
    const genesis = within(diagnostics).getByText(
      HELM_03_BINDING.genesisHash,
    )
    expect(genesis).toBeInTheDocument()
    expect(genesis).toHaveClass('break-all')

    expect(
      within(diagnostics).getByText('987654321098765432109876543210'),
    ).toBeInTheDocument()
    expect(
      within(diagnostics).getByText('Tip solved difficulty'),
    ).toBeInTheDocument()
    expect(within(diagnostics).getByText('3')).toBeInTheDocument()
    expect(
      within(diagnostics).getByText('Tip announced difficulty'),
    ).toBeInTheDocument()
    expect(within(diagnostics).getByText('7')).toBeInTheDocument()
    expect(within(diagnostics).getByText('42')).toBeInTheDocument()
    expect(
      within(diagnostics).getByText('aa'.repeat(32)),
    ).toBeInTheDocument()
    expect(
      within(diagnostics).getByText('peer-a, peer-b'),
    ).toBeInTheDocument()
  })

  it('shows an unset gossip namespace for the default node', () => {
    renderNode({ nodeConnection: 'ready', nodeInfo: { ...INFO, network_name: '' } })

    const diagnostics = screen.getByRole('region', { name: 'Node technical details' })
    expect(within(diagnostics).getByText('Gossip namespace')).toBeInTheDocument()
    expect(within(diagnostics).getByText('Not configured')).toBeInTheDocument()
  })

  it('shows syncing as a distinct state without quarantine or reindex copy', () => {
    renderNode({
      nodeConnection: 'syncing',
      nodeSyncing: true,
      nodeInfo: { ...INFO, syncing: true },
      nodeError: null,
    })

    expect(screen.getByRole('status')).toHaveTextContent('Syncing')
    expect(screen.getByText(/The node is syncing/i)).toBeInTheDocument()
    expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Reindex guide' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /check connection|refresh/i }),
    ).not.toBeInTheDocument()
  })

  it('shows a legacy node as incompatible without quarantine or reindex copy', () => {
    renderNode({
      nodeConnection: 'incompatible',
      nodeInfo: null,
      nodeError: 'The Helm node response is incompatible or returned an error.',
    })

    expect(screen.getByRole('status')).toHaveTextContent('Incompatible')
    expect(
      screen.getByText(
        'The Helm node response is incompatible or returned an error.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Manual reindex required')).toBeNull()
  })
})
