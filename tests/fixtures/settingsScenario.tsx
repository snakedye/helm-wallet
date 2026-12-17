import { render, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { expect } from 'vitest'

import { nodeInfo } from './wallet'
import { AppContextHarness } from '../../src/app/appContext'
import type {
  AppContextValue,
  NodeProfileProbe,
} from '../../src/app/appContext'
import { NodeSettings } from '../../src/features/settings/NodeSettings'
import { HELM_03_BINDING } from '../../src/lib/helm/schemas'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../../src/lib/helm/types'
import { makeAppContext } from '../app/appFixture'

export const PILOT_BINDING: NetworkBinding = { ...HELM_03_BINDING }
export const OTHER_BINDING: NetworkBinding = {
  networkId: 'cc'.repeat(32),
  genesisHash: 'dd'.repeat(32),
}
export const DEDICATED: NodeProfile = {
  id: 'dedicated',
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
  dedicated: true,
  network: PILOT_BINDING,
}
export const CUSTOM: NodeProfile = {
  id: 'custom-1',
  name: 'Custom node',
  baseUrl: 'http://127.0.0.1:4444',
  networkLabel: 'local',
  dedicated: false,
}
export const BOUND_CUSTOM: NodeProfile = {
  id: 'custom-bound',
  name: 'Bound node',
  baseUrl: 'http://127.0.0.1:4444',
  networkLabel: 'local',
  dedicated: false,
  network: OTHER_BINDING,
}
export const INFO: RevisedNodeInfo = nodeInfo({
  tip_height: 123n,
  network_id: PILOT_BINDING.networkId,
  genesis_hash: PILOT_BINDING.genesisHash,
  cumulative_work: 123456789012345678901234567890n,
  tip_solved_difficulty: 2,
  tip_announced_difficulty: 5,
  locked_supply: 456n,
  peers: ['peer'],
})
export const NEW_PROFILE = {
  name: 'New node',
  url: 'http://127.0.0.1:5555',
  networkLabel: 'local',
}
export const NEW_PROFILE_SAVED = {
  name: 'New node',
  baseUrl: 'http://127.0.0.1:5555',
  networkLabel: 'local',
}

export function makeProbe(
  binding: NetworkBinding = PILOT_BINDING,
  overrides: Partial<RevisedNodeInfo> = {},
): NodeProfileProbe {
  return {
    baseUrl: 'http://127.0.0.1:5555',
    info: {
      ...INFO,
      ...overrides,
      network_id: binding.networkId,
      genesis_hash: binding.genesisHash,
    },
    binding,
  }
}

export function renderSettings(overrides: Partial<AppContextValue> = {}) {
  const fixture = makeAppContext({
    profiles: [DEDICATED, CUSTOM],
    dedicatedProfile: DEDICATED,
    selectedProfileId: DEDICATED.id,
    selectedProfile: DEDICATED,
    ...overrides,
  })
  const view = render(
    <AppContextHarness value={fixture.app}>
      <NodeSettings />
    </AppContextHarness>,
  )
  return { ...fixture, view }
}

export function renderBoundSettings(overrides: Partial<AppContextValue> = {}) {
  return renderSettings({ profiles: [DEDICATED, BOUND_CUSTOM], ...overrides })
}

export function profileItem(name: RegExp | string): HTMLElement {
  const item = screen.getByRole('radio', { name }).closest('li')
  expect(item).not.toBeNull()
  return item!
}

export async function submitAddProfile(
  user: UserEvent,
  values = NEW_PROFILE,
): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Add node profile' }))
  await user.type(screen.getByLabelText('Profile name'), values.name)
  await user.type(screen.getByLabelText('Node URL'), values.url)
  await user.type(screen.getByLabelText('Network label'), values.networkLabel)
  await user.click(screen.getByRole('button', { name: 'Add profile' }))
}

export async function editProfileUrl(
  user: UserEvent,
  url = 'http://127.0.0.1:5555',
): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Edit' }))
  const input = screen.getByLabelText('Node URL')
  await user.clear(input)
  await user.type(input, url)
  await user.click(screen.getByRole('button', { name: 'Save profile' }))
}

export async function expectReviewIdentities(
  review: HTMLElement,
  networkName: string,
  headingName: string,
): Promise<void> {
  expect(within(review).getByText(networkName)).toBeInTheDocument()
  expect(within(review).getByText(PILOT_BINDING.networkId)).toHaveClass(
    'break-all',
  )
  expect(within(review).getByText(PILOT_BINDING.genesisHash)).toHaveClass(
    'break-all',
  )
  const heading = within(review).getByRole('heading', { name: headingName })
  await waitFor(() => expect(heading).toHaveFocus())
}
