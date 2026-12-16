import 'fake-indexeddb/auto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { accountFromSecretKey } from '../../src/lib/helm/address'
import { HelmNodeRejectedError } from '../../src/lib/helm/errors'
import type { NodeInfo } from '../../src/lib/helm/schemas'
import { planPayment } from '../../src/lib/helm/payment'
import { signPayment } from '../../src/lib/helm/transaction'
import type {
  Hex32,
  NodeProfile,
  OutputEntry,
  TransactionPlan,
} from '../../src/lib/helm/types'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
  type ActivityRecord,
} from '../../src/lib/storage/db'
import { refreshConfirmations } from '../../src/lib/workflows/activity'
import {
  SubmissionWorkflowError,
  createSecretKeySigner,
  submitPayment,
  type WorkflowLockManager,
} from '../../src/lib/workflows/submission'
import {
  INTERNAL_NODE_URL,
  MINER_SECRET,
  RECIPIENT_SECRET,
  ComposeStack,
  addressOutputs,
  broadcastZeroSelfSend,
  createGatewayClient,
  totalAmount,
  waitFor,
  waitForConfirmation,
  waitForGatewayInfo,
} from './funded-node'

interface FundedFlowState {
  infoBefore: NodeInfo
  minerAddress: Hex32
  minerBalance: bigint
  recipientAddress: Hex32
  paymentHash: Hex32
  paymentConfirmations: bigint
  fundedUtxo: OutputEntry
  activityRecord: ActivityRecord
  fileSizesBefore: string
}

let stack: ComposeStack | undefined
let state: FundedFlowState | undefined
let cleanedUp = false

function sharedLockManager(): WorkflowLockManager {
  const tails = new Map<string, Promise<unknown>>()
  return {
    request<T>(
      name: string,
      _options: { mode: 'exclusive'; signal?: AbortSignal },
      callback: () => Promise<T>,
    ): Promise<T> {
      const previous = tails.get(name) ?? Promise.resolve()
      const run = previous.then(callback, callback)
      tails.set(
        name,
        run.then(
          () => undefined,
          () => undefined,
        ),
      )
      return run
    },
  }
}

function requireStack(): ComposeStack {
  if (stack === undefined) {
    throw new Error('The Compose stack was not created.')
  }
  return stack
}

function requireState(): FundedFlowState {
  if (state === undefined) {
    throw new Error('The funded flow did not complete.')
  }
  return state
}

function statDataFiles(target: ComposeStack): string {
  return target.execNode([
    'sh',
    '-c',
    'stat -c "%n %s" /var/lib/helm/blocks.dat /var/lib/helm/index.db',
  ])
}

function fileSize(output: string, path: string): number {
  const line = output
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${path} `))
  return Number(line?.split(/\s+/u)[1])
}

function expectDataFiles(output: string): void {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const blocks = lines.find((line) =>
    line.startsWith('/var/lib/helm/blocks.dat '),
  )
  const index = lines.find((line) =>
    line.startsWith('/var/lib/helm/index.db '),
  )
  expect(blocks, output).toBeDefined()
  expect(index, output).toBeDefined()
  const blocksSize = Number(blocks?.split(/\s+/u)[1])
  const indexSize = Number(index?.split(/\s+/u)[1])
  expect(blocksSize).toBeGreaterThan(0)
  expect(indexSize).toBeGreaterThan(0)
}

beforeAll(async () => {
  stack = await ComposeStack.create()
  stack.up()
  const { client } = createGatewayClient(stack.walletOrigin)
  await waitForGatewayInfo(client, 180_000)
}, 30 * 60_000)

afterAll(async () => {
  const target = stack
  if (target !== undefined) {
    try {
      if (!cleanedUp) {
        target.down()
      }
      target.assertNoLeftovers()
    } finally {
      target.dispose()
    }
  }
}, 180_000)

// Tests share one real Compose stack and rely on Vitest's sequential file order.
describe('funded real-node flow over the Compose gateway', () => {
  it('funds the miner, submits one persisted payment, and blocks a duplicate', async () => {
    const target = requireStack()
    const { client, responses } = createGatewayClient(target.walletOrigin)
    const miner = await accountFromSecretKey(
      Uint8Array.from(Buffer.from(MINER_SECRET, 'hex')),
    )
    const recipient = await accountFromSecretKey(
      Uint8Array.from(Buffer.from(RECIPIENT_SECRET, 'hex')),
    )

    const info = await waitForGatewayInfo(client)
    expect(info.tip_height).toBeGreaterThanOrEqual(0n)
    expect(info.public_key).toBe(miner.publicKeyHex)

    // Two zero self-sends are required: the node skips mining an empty mempool.
    const bootstrapHashes: Hex32[] = []
    for (let round = 0; round < 2; round += 1) {
      const hash = await broadcastZeroSelfSend(client, miner.secretKey)
      const confirmations = await waitForConfirmation(client, hash)
      bootstrapHashes.push(hash)
      const roundInfo = await client.getInfo()
      const roundUtxos = await addressOutputs(client, miner.address)
      console.info(
        `[AW-012 bootstrap ${round}] ${JSON.stringify({
          hash,
          confirmations: confirmations.toString(),
          tipHeight: roundInfo.tip_height.toString(),
          tipHash: roundInfo.tip_hash,
          utxos: roundUtxos.map((entry) => ({
            id: entry.id,
            amount: entry.output.amount.toString(),
            commitment: entry.output.commitment,
          })),
        })}`,
      )
      expect(confirmations).toBeGreaterThanOrEqual(1n)
    }

    const minerUtxos = await addressOutputs(client, miner.address)
    const minerBalance = totalAmount(minerUtxos)
    expect(minerBalance).toBeGreaterThanOrEqual(100_000n)

    const nodeProfile: NodeProfile = {
      id: 'aw012-dedicated-node',
      name: 'AW-012 dedicated node',
      baseUrl: INTERNAL_NODE_URL,
      networkLabel: target.networkName,
      dedicated: true,
      network: {
        networkId: '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296',
        genesisHash: 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc',
      },
    }

    const plan: TransactionPlan = planPayment({
      accountId: 'miner-account',
      nodeProfile,
      senderAddress: miner.address,
      recipient: recipient.address,
      amount: 10_000n,
      utxos: minerUtxos,
    })
    expect(plan.outputs[0]?.amount).toBe(10_000n)
    expect(plan.outputs[0]?.commitment).toBe(recipient.address)

    const evidenceSignature = await signPayment(plan, miner.secretKey)
    expect(evidenceSignature.payload.inputs.length).toBeGreaterThan(0)
    const signature = evidenceSignature.payload.inputs[0]?.signature
    expect(signature).toBeDefined()
    expect(signature).toMatch(/^[0-9a-f]{128}$/u)

    const databaseName = `aw012-${target.projectName}`
    const database = await openWalletDatabase({ name: databaseName })
    const repositories = createRepositories(database)
    const locks = sharedLockManager()
    let broadcastCalls = 0

    try {
      const result = await submitPayment(
        plan,
        createSecretKeySigner(MINER_SECRET),
        {
          activity: repositories.activity,
          locks,
          createId: () => 'activity-aw012-payment',
          broadcast: async (transaction, expectedHash) => {
            broadcastCalls += 1
            return client.broadcastTransaction(transaction, expectedHash)
          },
        },
      )

      const broadcasts = responses.filter(
        (entry) =>
          entry.method === 'POST' &&
          entry.path === '/api/helm/transactions',
      )
      expect(broadcasts).toHaveLength(3)
      expect(broadcasts.at(-1)?.status).toBe(201)
      expect(result.outcome).toBe('submitted')
      expect(result.transactionHash).toBe(evidenceSignature.hash)
      expect(result.record.status).toBe('submitted')

      // Rebroadcasting the identical transaction while pending is a success.
      await expect(
        client.broadcastTransaction(
          evidenceSignature.payload,
          evidenceSignature.hash,
        ),
      ).resolves.toEqual({
        hash: evidenceSignature.hash,
        duplicate: true,
      })

      // Proves the gateway query allowlist on the fee route.
      const feeEstimate = await client.getFeeEstimate(250n)
      expect(feeEstimate.suggested_fee_rate).toBeGreaterThanOrEqual(0)

      const paymentConfirmations = await waitForConfirmation(
        client,
        result.transactionHash,
      )
      expect(paymentConfirmations).toBeGreaterThanOrEqual(1n)

      // After mining, the same rebroadcast is a definitive 422 rejection.
      const postConfirmation = await client
        .broadcastTransaction(
          evidenceSignature.payload,
          evidenceSignature.hash,
        )
        .catch((error: unknown) => error)
      expect(postConfirmation).toBeInstanceOf(HelmNodeRejectedError)
      expect(postConfirmation).toMatchObject({
        status: 422,
        apiCode: 'invalid_transaction',
      })

      const { updates } = await refreshConfirmations({
        activity: repositories.activity,
        client,
      })
      expect(updates).toHaveLength(1)
      expect(updates[0]?.status).toBe('confirmed')
      expect(BigInt(updates[0]?.confirmations ?? '0')).toBeGreaterThanOrEqual(
        1n,
      )

      const recipientUtxos = await addressOutputs(client, recipient.address)
      const fundedUtxo = recipientUtxos.find(
        (entry) =>
          entry.id.tx_hash === result.transactionHash &&
          entry.output.amount === 10_000n,
      )
      expect(fundedUtxo).toBeDefined()
      expect(totalAmount(recipientUtxos)).toBe(10_000n)

      const persisted = await repositories.activity.list()
      expect(persisted).toHaveLength(1)
      const record = persisted[0] as ActivityRecord
      expect(record.status).toBe('confirmed')
      expect(BigInt(record.confirmations)).toBeGreaterThanOrEqual(1n)
      expect(record.transactionHash).toBe(result.transactionHash)
      expect(record.planFingerprint).toBe(plan.fingerprint)

      // No signed payload, signature, or key material may cross storage.
      const storedKeys = Object.keys(record)
      for (const forbidden of [
        'payload',
        'signature',
        'public_key',
        'publicKeyHex',
        'secretKey',
        'inputs',
      ]) {
        expect(storedKeys).not.toContain(forbidden)
      }
      expect(JSON.stringify(persisted)).not.toContain(signature)

      // Close and reopen the fake IndexedDB to prove the guard is persisted.
      database.close()
      const reopened = await openWalletDatabase({ name: databaseName })
      try {
        const reopenedRepositories = createRepositories(reopened)
        const reopenedRecords = await reopenedRepositories.activity.list()
        expect(reopenedRecords).toHaveLength(1)
        expect(reopenedRecords[0]?.status).toBe('confirmed')

        let duplicateSignCalls = 0
        const duplicateSigner = async (): Promise<never> => {
          duplicateSignCalls += 1
          throw new Error('A duplicate must be blocked before signing.')
        }

        await expect(
          submitPayment(plan, duplicateSigner, {
            activity: reopenedRepositories.activity,
            locks,
            createId: () => 'activity-aw012-duplicate',
            broadcast: async () => {
              throw new Error('A duplicate must never broadcast.')
            },
          }),
        ).rejects.toMatchObject({
          code: 'DUPLICATE_SUBMISSION',
        } satisfies Partial<SubmissionWorkflowError>)
        expect(duplicateSignCalls).toBe(0)
        expect(broadcastCalls).toBe(1)
        expect(await reopenedRepositories.activity.list()).toHaveLength(1)
      } finally {
        reopened.close()
      }

      const fileSizesBefore = statDataFiles(target)
      const infoBefore = await client.getInfo()
      state = {
        infoBefore,
        minerAddress: miner.address,
        minerBalance,
        recipientAddress: recipient.address,
        paymentHash: result.transactionHash,
        paymentConfirmations,
        fundedUtxo: fundedUtxo as OutputEntry,
        activityRecord: record,
        fileSizesBefore,
      }

      console.info(
        `[AW-012 evidence] ${JSON.stringify({
          project: target.projectName,
          walletPort: target.walletPort,
          p2pPort: target.p2pPort,
          publicKey: infoBefore.public_key,
          tipHeightBeforeRecreation: infoBefore.tip_height.toString(),
          tipHashBeforeRecreation: infoBefore.tip_hash,
          bootstrapHashes,
          minerBalance: minerBalance.toString(),
          minerUtxoCount: minerUtxos.length,
          paymentHash: result.transactionHash,
          paymentConfirmations: paymentConfirmations.toString(),
          recipientAddress: recipient.address,
          recipientAmount: fundedUtxo?.output.amount.toString(),
          activityStatus: record.status,
          activityConfirmations: record.confirmations,
          broadcastStatusCode: broadcasts.at(-1)?.status,
          broadcastCalls,
          fileSizes: fileSizesBefore.trim(),
        })}`,
      )
    } finally {
      database.close()
      await deleteWalletDatabase(databaseName)
    }
  }, 420_000)

  it('preserves node identity, chain files, and funded UTXOs across node recreation', async () => {
    const target = requireStack()
    const before = requireState()
    const nodeInspectBefore = target.inspect('helm-node')
    const dataMount = nodeInspectBefore.Mounts.find(
      (mount) => mount.Destination === '/var/lib/helm',
    )
    expect(dataMount?.Type).toBe('volume')
    expect(dataMount?.Name?.startsWith(`${target.projectName}_`)).toBe(true)
    expectDataFiles(before.fileSizesBefore)

    target.recreateNode()

    const { client } = createGatewayClient(target.walletOrigin)
    const after = await waitFor(
      'restored tip and funded UTXO',
      180_000,
      async () => {
        try {
          const info = await client.getInfo({
            signal: AbortSignal.timeout(10_000),
          })
          if (info.tip_height < before.infoBefore.tip_height) {
            return undefined
          }
          const utxos = await addressOutputs(
            client,
            before.recipientAddress,
            AbortSignal.timeout(10_000),
          )
          const preserved = utxos.some(
            (entry) =>
              entry.id.tx_hash === before.fundedUtxo.id.tx_hash &&
              entry.id.index === before.fundedUtxo.id.index,
          )
          return preserved ? info : undefined
        } catch {
          return undefined
        }
      },
    )
    expect(after.public_key).toBe(before.infoBefore.public_key)
    expect(after.public_key).toBe(
      (
        await accountFromSecretKey(
          Uint8Array.from(Buffer.from(MINER_SECRET, 'hex')),
        )
      ).publicKeyHex,
    )
    expect(after.tip_height).toBeGreaterThanOrEqual(
      before.infoBefore.tip_height,
    )

    const fileSizesAfter = statDataFiles(target)
    expectDataFiles(fileSizesAfter)
    expect(fileSize(fileSizesAfter, '/var/lib/helm/blocks.dat')).toBe(
      fileSize(before.fileSizesBefore, '/var/lib/helm/blocks.dat'),
    )
    const nodeInspectAfter = target.inspect('helm-node')
    const dataMountAfter = nodeInspectAfter.Mounts.find(
      (mount) => mount.Destination === '/var/lib/helm',
    )
    expect(dataMountAfter?.Name).toBe(dataMount?.Name)

    const recipientUtxos = await addressOutputs(client, before.recipientAddress)
    const preserved = recipientUtxos.find(
      (entry) =>
        entry.id.tx_hash === before.fundedUtxo.id.tx_hash &&
        entry.id.index === before.fundedUtxo.id.index &&
        entry.output.amount === 10_000n,
    )
    expect(preserved).toBeDefined()

    const afterInfo = await client.getInfo()
    const confirmations = await client.getTransactionStatus(before.paymentHash)
    expect(confirmations.confirmations).toBeGreaterThanOrEqual(1n)

    console.info(
      `[AW-012 persistence evidence] ${JSON.stringify({
        publicKeyBefore: before.infoBefore.public_key,
        publicKeyAfter: afterInfo.public_key,
        tipHeightBefore: before.infoBefore.tip_height.toString(),
        tipHeightAfter: afterInfo.tip_height.toString(),
        volume: dataMount?.Name,
        filesBefore: before.fileSizesBefore.trim(),
        filesAfter: fileSizesAfter.trim(),
        preservedUtxo: {
          id: preserved?.id,
          amount: preserved?.output.amount.toString(),
        },
        confirmationsAfter: confirmations.confirmations.toString(),
      })}`,
    )
  }, 240_000)

  it('keeps the node API private, the wallet on loopback, and leaves no resources', async () => {
    const target = requireStack()
    const node = target.inspect('helm-node')
    const wallet = target.inspect('wallet')

    expect(node.NetworkSettings.Ports['3333/tcp'] ?? null).toBeNull()
    const p2p = node.NetworkSettings.Ports['9000/tcp']
    expect(p2p?.length).toBeGreaterThanOrEqual(1)
    expect(
      p2p?.some((entry) => entry.HostPort === String(target.p2pPort)),
    ).toBe(true)
    expect(
      p2p?.every(
        (entry) => entry.HostIp === '0.0.0.0' || entry.HostIp === '::',
      ),
    ).toBe(true)

    const walletPublish = wallet.NetworkSettings.Ports['8080/tcp']
    expect(walletPublish).toHaveLength(1)
    expect(walletPublish?.[0]?.HostIp).toBe('127.0.0.1')
    expect(walletPublish?.[0]?.HostPort).toBe(String(target.walletPort))

    const health = await fetch(`${target.walletOrigin}/healthz`)
    expect(health.status).toBe(200)

    target.down()
    target.assertNoLeftovers()
    cleanedUp = true

    console.info(
      `[AW-012 exposure evidence] ${JSON.stringify({
        nodeApiPorts: node.NetworkSettings.Ports['3333/tcp'] ?? null,
        nodeP2PPorts: p2p,
        walletPorts: walletPublish,
        healthzStatus: health.status,
        containersAndVolumesRemaining: 0,
      })}`,
    )
  }, 120_000)
})
