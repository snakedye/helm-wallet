import { describe, expect, it, vi } from 'vitest'

import {
  HelmAbortError,
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { NodeProfile } from '../../src/lib/helm/types'
import { checkNodeConnection } from '../../src/features/settings/connection'

const PILOT_NETWORK =
  '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296'
const PILOT_GENESIS =
  'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc'

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 42n,
  profile: 'helm-revised-pilot-v1',
  network_id: PILOT_NETWORK,
  genesis_hash: PILOT_GENESIS,
  initial_supply: 1_000_000n,
  cumulative_work: 0n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 1_000_000n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: ['peer-a'],
}

const PROFILE: NodeProfile = {
  id: 'node-1',
  name: 'Pilot',
  baseUrl: 'http://127.0.0.1:3333',
  networkLabel: 'pilot',
  dedicated: true,
  network: {
    networkId: PILOT_NETWORK,
    genesisHash: PILOT_GENESIS,
  },
}

const EXPECTED_BINDING = {
  networkId: PILOT_NETWORK,
  genesisHash: PILOT_GENESIS,
}

function client(info: () => Promise<RevisedNodeInfo> = async () => INFO) {
  return { getNodeInfo: vi.fn(info) }
}

describe('node connection classification', () => {
  it('reports ready with decoded info and matching bindings', async () => {
    await expect(checkNodeConnection(client(), PROFILE)).resolves.toEqual({
      state: 'ready',
      info: INFO,
      syncing: false,
      expectedBinding: EXPECTED_BINDING,
      reportedBinding: EXPECTED_BINDING,
      error: null,
    })
  })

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
    await expect(
      checkNodeConnection(client(), unbound),
    ).resolves.toMatchObject({
      state: 'unbound',
      info: INFO,
      syncing: false,
      expectedBinding: null,
      reportedBinding: EXPECTED_BINDING,
    })
  })

  it('reports mismatch with expected and reported bindings', async () => {
    const report = {
      networkId: 'cc'.repeat(32),
      genesisHash: PILOT_GENESIS,
    }
    await expect(
      checkNodeConnection(
        client(async () => ({ ...INFO, network_id: report.networkId })),
        PROFILE,
      ),
    ).resolves.toMatchObject({
      state: 'mismatch',
      expectedBinding: EXPECTED_BINDING,
      reportedBinding: report,
    })

    const sameGenesisOtherNetwork = 'dd'.repeat(32)
    await expect(
      checkNodeConnection(
        client(async () => ({ ...INFO, network_id: sameGenesisOtherNetwork })),
        PROFILE,
      ),
    ).resolves.toMatchObject({
      state: 'mismatch',
      expectedBinding: EXPECTED_BINDING,
      reportedBinding: {
        networkId: sameGenesisOtherNetwork,
        genesisHash: PILOT_GENESIS,
      },
    })

    const otherGenesis = { networkId: PILOT_NETWORK, genesisHash: 'ee'.repeat(32) }
    await expect(
      checkNodeConnection(
        client(async () => ({ ...INFO, genesis_hash: otherGenesis.genesisHash })),
        PROFILE,
      ),
    ).resolves.toMatchObject({
      state: 'mismatch',
      expectedBinding: EXPECTED_BINDING,
      reportedBinding: otherGenesis,
    })
  })

  it('reports unreachable for transport and abort failures', async () => {
    for (const error of [
      new HelmTransportError('offline'),
      new HelmAbortError('cancelled'),
    ]) {
      await expect(
        checkNodeConnection(
          client(async () => {
            throw error
          }),
          PROFILE,
        ),
      ).resolves.toMatchObject({
        state: 'unreachable',
        info: null,
        expectedBinding: EXPECTED_BINDING,
        reportedBinding: null,
      })
    }
  })

  it('treats a missing /info on an old node as incompatible', async () => {
    const result = await checkNodeConnection(
      client(async () => {
        throw new HelmHttpError(404, 'not found')
      }),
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
      client(async () => {
        throw new HelmIncompatibleResponseError('bad fields')
      }),
      PROFILE,
    )
    expect(result.state).toBe('incompatible')
    expect(result.info).toBeNull()
    expect(result.error).toMatch(/incompatible/i)
  })

  it('passes an abort signal through to getNodeInfo', async () => {
    const controller = new AbortController()
    const fake = client()
    await checkNodeConnection(fake, PROFILE, { signal: controller.signal })
    expect(fake.getNodeInfo).toHaveBeenCalledWith({ signal: controller.signal })
  })
})
