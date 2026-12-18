import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { NodeView } from '../../src/features/settings/NodeView'
import { HELM_03_BINDING } from '../../src/lib/helm/schemas'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile } from '../../src/lib/helm/types'
import { makeAppContext } from '../app/appFixture'
import { nodeInfo } from '../fixtures/wallet'

const DEDICATED: NodeProfile = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
  network: { ...HELM_03_BINDING },
}
const INFO: RevisedNodeInfo = nodeInfo({
  tip_height: 42n,
  network_id: HELM_03_BINDING.networkId,
  genesis_hash: HELM_03_BINDING.genesisHash,
  cumulative_work: 987654321098765432109876543210n,
  tip_solved_difficulty: 3,
  tip_announced_difficulty: 7,
  locked_supply: 1_000n,
  peers: ['peer-a', 'peer-b'],
})
const renderNode = (overrides: Parameters<typeof makeAppContext>[0] = {}) => {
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
    renderNode({ nodeConnection: 'ready', nodeInfo: INFO, nodeError: null })
    const d = within(screen.getByRole('region', { name: 'Node details' }))
    expect(d.getByText('helm-wallet')).toBeInTheDocument()
    for (const text of [
      HELM_03_BINDING.networkId,
      HELM_03_BINDING.genesisHash,
    ]) {
      const value = d.getByText(text)
      expect(value).toBeInTheDocument()
      expect(value).toHaveClass('break-all')
    }
    for (const text of [
      '987654321098765432109876543210',
      'Tip solved difficulty',
      '3',
      'Tip announced difficulty',
      '7',
      '42',
      'aa'.repeat(32),
      'peer-a, peer-b',
    ])
      expect(d.getByText(text)).toBeInTheDocument()
  })
  it('shows an unset gossip namespace for the default node', () => {
    renderNode({
      nodeConnection: 'ready',
      nodeInfo: { ...INFO, network_name: '' },
    })
    const d = within(screen.getByRole('region', { name: 'Node details' }))
    expect(d.getByText('Gossip namespace')).toBeInTheDocument()
    expect(d.getByText('Not configured')).toBeInTheDocument()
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
    const error = 'The Helm node response is incompatible or returned an error.'
    renderNode({
      nodeConnection: 'incompatible',
      nodeInfo: null,
      nodeError: error,
    })
    expect(screen.getByRole('status')).toHaveTextContent('Incompatible')
    expect(screen.getByText(error)).toBeInTheDocument()
    expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Manual reindex required')).toBeNull()
  })
})
