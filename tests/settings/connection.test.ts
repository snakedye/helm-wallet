import { nodeInfo } from '../fixtures/wallet'
import { describe, expect, it, vi } from 'vitest'

import {
  HelmAbortError,
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../../src/lib/helm/types'
import { checkNodeConnection } from '../../src/features/settings/connection'

const HELM_03_NETWORK =
  '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253'
const HELM_03_GENESIS =
  '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f'

const INFO: RevisedNodeInfo = nodeInfo({
  tip_height: 42n,
  network_id: HELM_03_NETWORK,
  genesis_hash: HELM_03_GENESIS,
  peers: ['peer-a'],
})

const PROFILE: NodeProfile = {
  id: 'node-1',
  name: 'Helm 0.3',
  baseUrl: 'http://127.0.0.1:3333',
  networkLabel: 'Helm 0.3',
  dedicated: true,
  network: { networkId: HELM_03_NETWORK, genesisHash: HELM_03_GENESIS },
}

const EXPECTED_BINDING: NetworkBinding = {
  networkId: HELM_03_NETWORK,
  genesisHash: HELM_03_GENESIS,
}

function client(info: () => Promise<RevisedNodeInfo> = async () => INFO) {
  return { getInfo: vi.fn(info) }
}

function failing(error: Error) {
  return client(async () => {
    throw error
  })
}

describe('node connection classification', () => {
  it.each(['', 'another-gossip-namespace'])(
    'reports ready with matching identities and gossip namespace "%s"',
    async (namespace) => {
      const info = { ...INFO, network_name: namespace }
      await expect(
        checkNodeConnection(
          client(async () => info),
          PROFILE,
        ),
      ).resolves.toEqual({
        state: 'ready',
        info,
        syncing: false,
        expectedBinding: EXPECTED_BINDING,
        reportedBinding: EXPECTED_BINDING,
        error: null,
      })
    },
  )

  it('reports syncing as a distinct blocking state', async () => {
    const result = await checkNodeConnection(
      client(async () => ({ ...INFO, syncing: true })),
      PROFILE,
    )
    expect(result).toMatchObject({
      state: 'syncing',
      syncing: true,
      expectedBinding: EXPECTED_BINDING,
      reportedBinding: EXPECTED_BINDING,
    })
  })

  it('reports an unbound profile without claiming identity is confirmed', async () => {
    const unbound: NodeProfile = { ...PROFILE, network: undefined }
    await expect(checkNodeConnection(client(), unbound)).resolves.toMatchObject(
      {
        state: 'unbound',
        info: INFO,
        syncing: false,
        expectedBinding: null,
        reportedBinding: EXPECTED_BINDING,
      },
    )
  })

  it.each([
    [
      'a different network id',
      { network_id: 'cc'.repeat(32) },
      { networkId: 'cc'.repeat(32), genesisHash: HELM_03_GENESIS },
    ],
    [
      'a same-genesis other network',
      { network_id: 'dd'.repeat(32) },
      { networkId: 'dd'.repeat(32), genesisHash: HELM_03_GENESIS },
    ],
    [
      'a different genesis hash',
      { genesis_hash: 'ee'.repeat(32) },
      { networkId: HELM_03_NETWORK, genesisHash: 'ee'.repeat(32) },
    ],
  ])(
    'reports mismatch with expected and reported bindings for %s',
    async (_label, overrides, reported) => {
      await expect(
        checkNodeConnection(
          client(async () => ({ ...INFO, ...overrides })),
          PROFILE,
        ),
      ).resolves.toMatchObject({
        state: 'mismatch',
        expectedBinding: EXPECTED_BINDING,
        reportedBinding: reported,
      })
    },
  )

  it.each([
    ['transport', new HelmTransportError('offline')],
    ['abort', new HelmAbortError('cancelled')],
  ])('reports unreachable for %s failures', async (_label, error) => {
    await expect(
      checkNodeConnection(failing(error), PROFILE),
    ).resolves.toMatchObject({
      state: 'unreachable',
      info: null,
      expectedBinding: EXPECTED_BINDING,
      reportedBinding: null,
    })
  })

  it('treats a missing /info on an old node as incompatible', async () => {
    const result = await checkNodeConnection(
      failing(new HelmHttpError(404, 'not found')),
      PROFILE,
    )
    expect(result).toMatchObject({
      state: 'incompatible',
      info: null,
      reportedBinding: null,
    })
  })

  it('reports incompatible for malformed or failed info responses', async () => {
    const result = await checkNodeConnection(
      failing(new HelmIncompatibleResponseError('bad fields')),
      PROFILE,
    )
    expect(result.state).toBe('incompatible')
    expect(result.info).toBeNull()
    expect(result.error).toMatch(/incompatible/i)
  })

  it('passes an abort signal through to getInfo', async () => {
    const controller = new AbortController()
    const fake = client()
    await checkNodeConnection(fake, PROFILE, { signal: controller.signal })
    expect(fake.getInfo).toHaveBeenCalledWith({ signal: controller.signal })
  })
})
