import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ConnectionStatus } from '../../src/features/settings/ConnectionStatus'
import { REVISED_PILOT_BINDING } from '../../src/lib/helm/schemas'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile } from '../../src/lib/helm/types'

const PROFILE: NodeProfile = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
  network: { ...REVISED_PILOT_BINDING },
}

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 12n,
  profile: 'helm-revised-pilot-v1',
  network_id: REVISED_PILOT_BINDING.networkId,
  genesis_hash: REVISED_PILOT_BINDING.genesisHash,
  initial_supply: 1_000_000n,
  cumulative_work: 12n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 0n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: [],
}

function renderStatus(
  overrides: Partial<Parameters<typeof ConnectionStatus>[0]> = {},
) {
  return render(
    <ConnectionStatus
      profile={PROFILE}
      state="idle"
      info={null}
      error={null}
      online
      {...overrides}
    />,
  )
}

afterEach(() => {
  cleanup()
})

describe('connection status presentation', () => {
  it('shows the idle state without a warning or error', () => {
    renderStatus()

    expect(screen.getByRole('status')).toHaveTextContent('Not checked')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/Expected and reported network/)).not.toBeInTheDocument()
  })

  it('marks the checking state busy while keeping prior info', () => {
    const { container } = renderStatus({
      state: 'checking',
      info: INFO,
    })

    expect(screen.getByRole('status')).toHaveTextContent('Checking…')
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows an unreachable node with a danger notice', () => {
    renderStatus({
      state: 'unreachable',
      error: 'The Helm node could not be reached.',
    })

    expect(screen.getByRole('status')).toHaveTextContent('Unreachable')
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('The Helm node could not be reached.')
    expect(alert).toHaveClass('text-danger')
    expect(screen.queryByText(/The node is syncing/i)).not.toBeInTheDocument()
  })
})
