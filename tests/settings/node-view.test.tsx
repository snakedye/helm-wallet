import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import { NodeView } from '../../src/features/settings/NodeView'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import { makeAppContext } from '../app/appFixture'

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 4n,
  profile: 'helm-revised-pilot-v1',
  network_id: '11'.repeat(32),
  genesis_hash: '22'.repeat(32),
  initial_supply: 1_000_000n,
  cumulative_work: 0n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 1_000n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: ['peer-a'],
}

function renderNode(overrides: Parameters<typeof makeAppContext>[0] = {}) {
  const { app } = makeAppContext(overrides)
  return render(
    <AppContextHarness value={app}>
      <NodeView />
    </AppContextHarness>,
  )
}

afterEach(() => {
  cleanup()
})

describe('node view health', () => {
  it('shows the manual reindex path when quarantined', () => {
    renderNode({
      nodeConnection: 'quarantined',
      nodeInfo: { ...INFO, tip_height: 0n },
    })

    expect(screen.getByText('Manual reindex required')).toBeInTheDocument()
    expect(screen.getByText(/delete only/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Reindex guide' })).toHaveAttribute(
      'href',
      expect.stringContaining('troubleshooting'),
    )
  })

  it('shows syncing as informational detail', () => {
    renderNode({
      nodeConnection: 'ready',
      nodeSyncing: true,
      nodeInfo: { ...INFO, syncing: true },
    })

    expect(screen.getByText(/ok · syncing/i)).toBeInTheDocument()
    expect(screen.queryByText('Manual reindex required')).toBeNull()
  })
})
