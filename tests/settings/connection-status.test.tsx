import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ConnectionStatus } from '../../src/features/settings/ConnectionStatus'
import { HELM_03_BINDING } from '../../src/lib/helm/schemas'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile } from '../../src/lib/helm/types'
import { nodeInfo } from '../fixtures/wallet'

const PROFILE: NodeProfile = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
  network: { ...HELM_03_BINDING },
}
const INFO: RevisedNodeInfo = nodeInfo({
  tip_height: 12n,
  network_id: HELM_03_BINDING.networkId,
  genesis_hash: HELM_03_BINDING.genesisHash,
  cumulative_work: 12n,
  locked_supply: 0n,
})
const renderStatus = (
  overrides: Partial<Parameters<typeof ConnectionStatus>[0]> = {},
) =>
  render(
    <ConnectionStatus
      profile={PROFILE}
      state="idle"
      info={null}
      error={null}
      online
      {...overrides}
    />,
  )
afterEach(() => {
  cleanup()
})

describe('connection status presentation', () => {
  it('shows the idle state without a warning or error', () => {
    renderStatus()
    expect(screen.getByRole('status')).toHaveTextContent('Not checked')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.queryByText(/Expected and reported network/),
    ).not.toBeInTheDocument()
  })
  it('marks the checking state busy while keeping prior info', () => {
    const { container } = renderStatus({ state: 'checking', info: INFO })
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
