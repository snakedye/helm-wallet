import 'fake-indexeddb/auto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  accountFromSecretKey,
  deriveAddressData,
} from '../../src/lib/helm/address'
import { HelmNodeRejectedError } from '../../src/lib/helm/errors'
import { planPayment } from '../../src/lib/helm/payment'
import {
  REVISED_PILOT_BINDING,
  type RevisedNodeInfo,
} from '../../src/lib/helm/schemas'
import {
  signPayment,
  ZERO32_HEX,
} from '../../src/lib/helm/transaction'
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
  PILOT_BOOTSTRAP_DIFFICULTY,
  PILOT_BOOTSTRAP_REWARD,
  PILOT_INITIAL_SUPPLY,
  PILOT_WORK_PER_BLOCK,
  RECIPIENT_SECRET,
  REVISED_PILOT_PROFILE,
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
  databaseName: string
  infoBefore: RevisedNodeInfo
  nodeProfile: NodeProfile
  minerAddress: Hex32
  minerBalance: bigint
  recipientAddress: Hex32
  recipientCommitment: Hex32
  recipientData: Hex32
  paymentHash: Hex32
  paymentConfirmations: bigint
  settlementCreditedWork: bigint
  fundedUtxo: OutputEntry
  activityRecord: ActivityRecord
  planFingerprint: Hex32
  fileSizesBefore: string
}

let stack: ComposeStack | undefined
let state: FundedFlowState | undefined
let databaseName: string | undefined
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

function assertPilotIdentity(info: RevisedNodeInfo): void {
  expect(info.status).toBe('ok')
  expect(info.syncing).toBe(false)
  expect(info.profile).toBe(REVISED_PILOT_PROFILE)
  expect(info.network_id).toBe(REVISED_PILOT_BINDING.networkId)
  expect(info.genesis_hash).toBe(REVISED_PILOT_BINDING.genesisHash)
  expect(info.initial_supply).toBe(PILOT_INITIAL_SUPPLY)
}

beforeAll(async () => {
  stack = await ComposeStack.create()
  stack.up()
  const { client } = createGatewayClient(stack.walletOrigin)
  await waitForGatewayInfo(client, 180_000)
}, 30 * 60_000)

afterAll(async () => {
  try {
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
  } finally {
    if (databaseName !== undefined) {
      await deleteWalletDatabase(databaseName).catch(() => undefined)
    }
  }
}, 180_000)

// Tests share one real Compose stack and rely on Vitest's sequential file order.
describe('funded real-node flow over the Compose gateway', () => {
  it('funds the miner with lazy-miner bootstrap, submits one data-tagged payment, and blocks a duplicate', async () => {
    const target = requireStack()
    const { client, responses } = createGatewayClient(target.walletOrigin)
    const miner = await accountFromSecretKey(
      Uint8Array.from(Buffer.from(MINER_SECRET, 'hex')),
    )
    const recipient = await accountFromSecretKey(
      Uint8Array.from(Buffer.from(RECIPIENT_SECRET, 'hex')),
    )

    const info = await waitForGatewayInfo(client)
    assertPilotIdentity(info)
    expect(info.tip_height).toBe(0n)
    expect(info.cumulative_work).toBe(0n)
    expect(info.locked_supply).toBe(PILOT_INITIAL_SUPPLY)
    expect(info.outside_pool).toBe(0n)
    expect(info.historical_available_supply).toBe(0n)
    expect(info.tip_solved_difficulty).toBe(0)
    expect(info.tip_announced_difficulty).toBe(PILOT_BOOTSTRAP_DIFFICULTY)
    expect(info.public_key).toBe(miner.publicKeyHex)

    const nodeProfile: NodeProfile = {
      id: 'aw012-dedicated-node',
      name: 'AW-012 dedicated node',
      baseUrl: INTERNAL_NODE_URL,
      networkLabel: target.networkName,
      dedicated: true,
      network: {
        networkId: REVISED_PILOT_BINDING.networkId,
        genesisHash: REVISED_PILOT_BINDING.genesisHash,
      },
    }
    const recipientData: Hex32 = 'c3'.repeat(32)
    const recipientCommitment = deriveAddressData(
      recipient.publicKeyHex,
      recipientData,
    )
    expect(recipientCommitment).not.toBe(recipient.address)

    // Match upstream's lazy-miner bootstrap: two distinct zero-value V1
    // self-sends with no inputs. The relay fee floor is zero in Compose.
    const firstBootstrap = await broadcastZeroSelfSend(
      client,
      miner.secretKey,
      1,
    )
    expect(firstBootstrap.signed.payload.inputs).toEqual([])
    expect(firstBootstrap.signed.payload.outputs).toEqual([
      {
        version: 1,
        amount: 0n,
        data: firstBootstrap.data,
        commitment: miner.address,
      },
    ])
    expect(firstBootstrap.hash).toBe(firstBootstrap.signed.hash)
    const bootstrapHashes: Hex32[] = [firstBootstrap.hash]
    const firstConfirmations = await waitForConfirmation(
      client,
      firstBootstrap.hash,
      90_000,
      100,
    )
    expect(firstConfirmations).toBeGreaterThanOrEqual(1n)
    const roundOneInfo = await client.getNodeInfo()
    expect(roundOneInfo.tip_height).toBe(1n)
    const roundOneUtxos = await addressOutputs(client, miner.address, {
      data: ZERO32_HEX,
    })
    expect(
      roundOneUtxos.filter(
        (entry) => entry.output.amount === PILOT_BOOTSTRAP_REWARD,
      ),
    ).toHaveLength(1)
    console.info(
      `[AW-012 bootstrap 0] ${JSON.stringify({
        hash: firstBootstrap.hash,
        inputCount: firstBootstrap.signed.payload.inputs.length,
        data: firstBootstrap.data,
        confirmations: firstConfirmations.toString(),
        tipHeight: roundOneInfo.tip_height.toString(),
        cumulativeWork: roundOneInfo.cumulative_work.toString(),
        tipSolvedDifficulty: roundOneInfo.tip_solved_difficulty,
        utxos: roundOneUtxos.map((entry) => ({
          id: entry.id,
          amount: entry.output.amount.toString(),
          commitment: entry.output.commitment,
        })),
      })}`,
    )

    // Prepare the payment while the mempool is empty between bootstrap rounds.
    // The pinned node's mining loop sleeps five seconds between iterations and
    // exposes no in-process pause switch, so leaving only the submission and
    // pending reads until after the final bootstrap block keeps the pending
    // phase inside the sleep window before the next lazy-mining tick.
    const plan: TransactionPlan = planPayment({
      accountId: 'miner-account',
      nodeProfile,
      senderAddress: miner.address,
      recipient: recipientCommitment,
      recipientData,
      amount: 10_000n,
      utxos: roundOneUtxos,
    })
    expect(plan.recipient).toBe(recipientCommitment)
    expect(plan.recipientData).toBe(recipientData)
    expect(plan.outputs[0]).toEqual({
      version: 1,
      amount: 10_000n,
      data: recipientData,
      commitment: recipientCommitment,
    })

    const evidenceSignature = await signPayment(plan, miner.secretKey)
    expect(evidenceSignature.payload.inputs.length).toBeGreaterThan(0)
    const signature = evidenceSignature.payload.inputs[0]?.signature
    expect(signature).toBeDefined()
    expect(signature).toMatch(/^[0-9a-f]{128}$/u)

    // Proves the gateway query allowlist on the fee route.
    const feeEstimate = await client.getFeeEstimate(250n)
    expect(feeEstimate.suggested_fee_rate).toBeGreaterThanOrEqual(0)

    const name = `aw012-${target.projectName}`
    databaseName = name
    const database = await openWalletDatabase({ name })
    const repositories = createRepositories(database)
    const locks = sharedLockManager()
    let broadcastCalls = 0
    let broadcastNodeUrl: string | undefined
    const transactionPosts = () =>
      responses.filter(
        (entry) =>
          entry.method === 'POST' &&
          entry.path === '/api/helm/transactions',
      )

    try {
      const secondBootstrap = await broadcastZeroSelfSend(
        client,
        miner.secretKey,
        2,
      )
      expect(secondBootstrap.signed.payload.inputs).toEqual([])
      expect(secondBootstrap.signed.payload.outputs).toEqual([
        {
          version: 1,
          amount: 0n,
          data: secondBootstrap.data,
          commitment: miner.address,
        },
      ])
      expect(secondBootstrap.hash).toBe(secondBootstrap.signed.hash)
      expect(bootstrapHashes).not.toContain(secondBootstrap.hash)
      bootstrapHashes.push(secondBootstrap.hash)
      const secondConfirmations = await waitForConfirmation(
        client,
        secondBootstrap.hash,
        90_000,
        100,
      )
      expect(secondConfirmations).toBeGreaterThanOrEqual(1n)
      const roundTwoInfo = await client.getNodeInfo()
      expect(roundTwoInfo.tip_height).toBe(2n)
      const minerUtxos = await addressOutputs(client, miner.address, {
        data: ZERO32_HEX,
      })
      const minerPayouts = minerUtxos.filter(
        (entry) => entry.output.amount === PILOT_BOOTSTRAP_REWARD,
      )
      expect(minerPayouts).toHaveLength(2)
      const minerBalance = totalAmount(minerUtxos)
      expect(minerBalance).toBeGreaterThanOrEqual(2n * PILOT_BOOTSTRAP_REWARD)
      console.info(
        `[AW-012 bootstrap 1] ${JSON.stringify({
          hash: secondBootstrap.hash,
          inputCount: secondBootstrap.signed.payload.inputs.length,
          data: secondBootstrap.data,
          confirmations: secondConfirmations.toString(),
          tipHeight: roundTwoInfo.tip_height.toString(),
          cumulativeWork: roundTwoInfo.cumulative_work.toString(),
          tipSolvedDifficulty: roundTwoInfo.tip_solved_difficulty,
          utxos: minerUtxos.map((entry) => ({
            id: entry.id,
            amount: entry.output.amount.toString(),
            commitment: entry.output.commitment,
          })),
        })}`,
      )
      expect(new Set(bootstrapHashes).size).toBe(2)

      const fundedInfo = await client.getNodeInfo()
      assertPilotIdentity(fundedInfo)
      expect(fundedInfo.tip_height).toBe(2n)
      expect(fundedInfo.cumulative_work).toBe(2n * PILOT_WORK_PER_BLOCK)
      expect(fundedInfo.tip_solved_difficulty).toBe(PILOT_BOOTSTRAP_DIFFICULTY)
      expect(fundedInfo.tip_announced_difficulty).toBe(
        PILOT_BOOTSTRAP_DIFFICULTY,
      )
      expect(fundedInfo.locked_supply).toBe(
        PILOT_INITIAL_SUPPLY - 2n * PILOT_BOOTSTRAP_REWARD,
      )
      expect(fundedInfo.outside_pool).toBe(2n * PILOT_BOOTSTRAP_REWARD)

      const result = await submitPayment(
        plan,
        createSecretKeySigner(MINER_SECRET),
        {
          activity: repositories.activity,
          locks,
          createId: () => 'activity-aw012-payment',
          broadcast: async (transaction, expectedHash, options) => {
            broadcastCalls += 1
            broadcastNodeUrl = options?.nodeUrl
            return client.broadcastTransaction(
              transaction,
              expectedHash,
              options,
            )
          },
        },
      )

      expect(broadcastCalls).toBe(1)
      expect(broadcastNodeUrl).toBe(INTERNAL_NODE_URL)
      expect(transactionPosts()).toHaveLength(3)
      expect(transactionPosts().at(-1)?.status).toBe(201)
      expect(result.outcome).toBe('submitted')
      expect(result.transactionHash).toBe(evidenceSignature.hash)
      expect(result.record.status).toBe('submitted')
      expect(result.record.networkId).toBe(REVISED_PILOT_BINDING.networkId)
      expect(result.record.recipient).toBe(recipientCommitment)
      expect(result.record.recipientData).toBe(recipientData)

      // The duplicate and pending reads run concurrently immediately after
      // the accepted POST, still inside the post-bootstrap mining sleep.
      const [duplicateResult, pendingStatus, pendingSettlement] =
        await Promise.all([
          client.broadcastTransaction(
            evidenceSignature.payload,
            evidenceSignature.hash,
          ),
          client.getTransactionStatus(result.transactionHash),
          client.getTransactionSettlement(result.transactionHash),
        ])
      expect(duplicateResult).toEqual({
        hash: evidenceSignature.hash,
        duplicate: true,
      })
      expect(transactionPosts()).toHaveLength(4)
      expect(transactionPosts().at(-1)?.status).toBe(409)
      expect(pendingStatus.status).toBe('pending')
      expect(pendingStatus.confirmations).toBe(0n)
      expect(pendingSettlement).toEqual({
        tx_hash: result.transactionHash,
        canonical: false,
        block_hash: null,
        confirmations: 0n,
        credited_work: 0n,
        included_height: null,
      })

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
      expect(transactionPosts()).toHaveLength(5)
      expect(transactionPosts().at(-1)?.status).toBe(422)

      const { updates } = await refreshConfirmations({
        activity: repositories.activity,
        client,
        profiles: [nodeProfile],
      })
      expect(updates).toHaveLength(1)
      expect(updates[0]?.status).toBe('confirmed')
      expect(updates[0]?.error).toBeUndefined()
      expect(BigInt(updates[0]?.confirmations ?? '0')).toBeGreaterThanOrEqual(
        1n,
      )

      const status = await client.getTransactionStatus(
        result.transactionHash,
      )
      expect(status.status).toBe('confirmed')
      expect(status.confirmations).toBeGreaterThanOrEqual(1n)
      expect(status.block_hash).not.toBeNull()
      expect(status.height).toBe(3)

      const settlement = await client.getTransactionSettlement(
        result.transactionHash,
      )
      expect(settlement.tx_hash).toBe(result.transactionHash)
      expect(settlement.canonical).toBe(true)
      expect(settlement.block_hash).toBe(status.block_hash)
      expect(settlement.confirmations).toBe(status.confirmations)
      expect(settlement.included_height).toBe(status.height)
      expect(settlement.credited_work).toBe(
        PILOT_WORK_PER_BLOCK * settlement.confirmations,
      )
      expect(settlement.credited_work).toBe(PILOT_WORK_PER_BLOCK)
      expect(
        responses.some(
          (entry) =>
            entry.method === 'GET' &&
            entry.path ===
              `/api/helm/transactions/${result.transactionHash}/settlement` &&
            entry.status === 200,
        ),
      ).toBe(true)

      // The recipient owns the exact data-tagged V1 output, and its primary
      // untagged address does not receive the payment.
      expect(
        deriveAddressData(recipient.publicKeyHex, recipientData),
      ).toBe(recipientCommitment)
      const recipientPage = await client.getAddressUtxos(
        recipientCommitment,
        { limit: 1000 },
      )
      expect(recipientPage.items).toHaveLength(1)
      const fundedEntry = recipientPage.items[0]
      if (fundedEntry === undefined) {
        throw new Error('Expected one funded recipient UTXO.')
      }
      expect(fundedEntry.id.tx_hash).toBe(result.transactionHash)
      expect(fundedEntry.id.index).toBe(0)
      expect(fundedEntry.output).toEqual({
        version: 1,
        amount: 10_000n,
        data: recipientData,
        commitment: recipientCommitment,
      })
      expect(fundedEntry.spent_in_mempool).toBe(false)
      expect(fundedEntry.pending).toBe(false)
      const fundedUtxo: OutputEntry = {
        id: fundedEntry.id,
        output: {
          version: 1,
          amount: fundedEntry.output.amount,
          data: fundedEntry.output.data,
          commitment: fundedEntry.output.commitment,
        },
      }
      expect(
        await addressOutputs(client, recipient.address, {
          data: ZERO32_HEX,
        }),
      ).toEqual([])

      const persisted = await repositories.activity.list()
      expect(persisted).toHaveLength(1)
      const record = persisted[0] as ActivityRecord
      expect(record.status).toBe('confirmed')
      expect(BigInt(record.confirmations)).toBeGreaterThanOrEqual(1n)
      expect(record.transactionHash).toBe(result.transactionHash)
      expect(record.planFingerprint).toBe(plan.fingerprint)
      expect(record.networkId).toBe(REVISED_PILOT_BINDING.networkId)
      expect(record.recipient).toBe(recipientCommitment)
      expect(record.recipientData).toBe(recipientData)
      expect(record.amount).toBe('10000')
      expect(record.fee).toBe('0')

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
      const reopened = await openWalletDatabase({ name })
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
      const infoBefore = await client.getNodeInfo()
      state = {
        databaseName: name,
        infoBefore,
        nodeProfile,
        minerAddress: miner.address,
        minerBalance,
        recipientAddress: recipient.address,
        recipientCommitment,
        recipientData,
        paymentHash: result.transactionHash,
        paymentConfirmations,
        settlementCreditedWork: settlement.credited_work,
        fundedUtxo,
        activityRecord: record,
        planFingerprint: plan.fingerprint,
        fileSizesBefore,
      }

      console.info(
        `[AW-012 evidence] ${JSON.stringify({
          project: target.projectName,
          walletPort: target.walletPort,
          p2pPort: target.p2pPort,
          profile: infoBefore.profile,
          networkId: infoBefore.network_id,
          genesisHash: infoBefore.genesis_hash,
          publicKey: infoBefore.public_key,
          tipHeightBeforeRecreation: infoBefore.tip_height.toString(),
          tipHashBeforeRecreation: infoBefore.tip_hash,
          bootstrapHashes,
          minerBalance: minerBalance.toString(),
          minerPayouts: minerPayouts.map((entry) => entry.output.amount.toString()),
          recipientAddress: recipient.address,
          recipientCommitment,
          recipientData,
          recipientAmount: fundedUtxo.output.amount.toString(),
          paymentHash: result.transactionHash,
          paymentConfirmations: paymentConfirmations.toString(),
          settlementCreditedWork: settlement.credited_work.toString(),
          settlementConfirmations: settlement.confirmations.toString(),
          settlementHeight: settlement.included_height,
          activityStatus: record.status,
          activityConfirmations: record.confirmations,
          broadcastStatusCode: transactionPosts().at(-1)?.status,
          broadcastCalls,
          fileSizes: fileSizesBefore.trim(),
        })}`,
      )
    } finally {
      database.close()
    }
  }, 420_000)

  it('preserves pilot identity, chain files, funded UTXOs, and persisted activity across node recreation', async () => {
    const target = requireStack()
    const before = requireState()
    const nodeInspectBefore = target.inspect('helm-node')
    const dataMount = nodeInspectBefore.Mounts.find(
      (mount) => mount.Destination === '/var/lib/helm',
    )
    expect(dataMount?.Type).toBe('volume')
    expect(dataMount?.Name).toBe(`${target.projectName}_helm-revised-data`)
    expectDataFiles(before.fileSizesBefore)

    target.recreateNode()

    const { client } = createGatewayClient(target.walletOrigin)
    const after = await waitFor(
      'restored revised pilot tip and funded data-tagged UTXO',
      180_000,
      async () => {
        try {
          const info = await client.getNodeInfo({
            signal: AbortSignal.timeout(10_000),
          })
          if (info.tip_height < before.infoBefore.tip_height) {
            return undefined
          }
          const page = await client.getAddressUtxos(
            before.recipientCommitment,
            { limit: 1000 },
            { signal: AbortSignal.timeout(10_000) },
          )
          const preserved = page.items.some(
            (entry) =>
              entry.id.tx_hash === before.fundedUtxo.id.tx_hash &&
              entry.id.index === before.fundedUtxo.id.index &&
              entry.output.version === 1 &&
              entry.output.amount === 10_000n &&
              entry.output.data === before.recipientData &&
              entry.output.commitment === before.recipientCommitment,
          )
          return preserved ? info : undefined
        } catch {
          return undefined
        }
      },
    )
    assertPilotIdentity(after)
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
    expect(after.tip_hash).toBe(before.infoBefore.tip_hash)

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

    const recipientPage = await client.getAddressUtxos(
      before.recipientCommitment,
      { limit: 1000 },
    )
    const preserved = recipientPage.items.find(
      (entry) =>
        entry.id.tx_hash === before.fundedUtxo.id.tx_hash &&
        entry.id.index === before.fundedUtxo.id.index,
    )
    expect(preserved?.output).toEqual({
      version: 1,
      amount: 10_000n,
      data: before.recipientData,
      commitment: before.recipientCommitment,
    })
    expect(preserved?.pending).toBe(false)
    expect(preserved?.spent_in_mempool).toBe(false)

    const confirmations = await client.getTransactionStatus(before.paymentHash)
    expect(confirmations.status).toBe('confirmed')
    expect(confirmations.confirmations).toBeGreaterThanOrEqual(1n)
    const settlement = await client.getTransactionSettlement(before.paymentHash)
    expect(settlement.canonical).toBe(true)
    expect(settlement.credited_work).toBe(before.settlementCreditedWork)

    // The locally persisted wallet activity survives node recreation and still
    // reconciles against the restored bound profile.
    const database = await openWalletDatabase({ name: before.databaseName })
    try {
      const repositories = createRepositories(database)
      const records = await repositories.activity.list()
      expect(records).toHaveLength(1)
      expect(records[0]?.status).toBe('confirmed')
      expect(records[0]?.transactionHash).toBe(before.paymentHash)
      expect(records[0]?.planFingerprint).toBe(before.planFingerprint)
      expect(records[0]?.networkId).toBe(REVISED_PILOT_BINDING.networkId)
      expect(records[0]?.recipientData).toBe(before.recipientData)
      expect(records[0]?.confirmations).toBe(
        before.activityRecord.confirmations,
      )

      const refreshed = await refreshConfirmations({
        activity: repositories.activity,
        client,
        profiles: [before.nodeProfile],
      })
      expect(refreshed.updates).toHaveLength(1)
      expect(refreshed.updates[0]?.status).toBe('confirmed')
      expect(refreshed.updates[0]?.error).toBeUndefined()
    } finally {
      database.close()
    }

    console.info(
      `[AW-012 persistence evidence] ${JSON.stringify({
        profileBefore: before.infoBefore.profile,
        profileAfter: after.profile,
        networkIdBefore: before.infoBefore.network_id,
        networkIdAfter: after.network_id,
        genesisBefore: before.infoBefore.genesis_hash,
        genesisAfter: after.genesis_hash,
        publicKeyBefore: before.infoBefore.public_key,
        publicKeyAfter: after.public_key,
        tipHeightBefore: before.infoBefore.tip_height.toString(),
        tipHeightAfter: after.tip_height.toString(),
        volume: dataMount?.Name,
        filesBefore: before.fileSizesBefore.trim(),
        filesAfter: fileSizesAfter.trim(),
        preservedUtxo: {
          id: preserved?.id,
          amount: preserved?.output.amount.toString(),
          data: preserved?.output.data,
          commitment: preserved?.output.commitment,
        },
        confirmationsAfter: confirmations.confirmations.toString(),
        creditedWorkAfter: settlement.credited_work.toString(),
        persistedActivityStatus: before.activityRecord.status,
      })}`,
    )
  }, 240_000)

  it('publishes only P2P and loopback wallet ports and leaves no resources', async () => {
    const target = requireStack()
    const node = target.inspect('helm-node')
    const wallet = target.inspect('wallet')

    expect(node.NetworkSettings.Ports['3333/tcp'] ?? null).toBeNull()
    const publishedNodePorts = Object.entries(node.NetworkSettings.Ports)
      .filter(([, entries]) => entries !== null && entries.length > 0)
      .map(([port]) => port)
    expect(publishedNodePorts).toEqual(['9000/tcp'])
    const p2p = node.NetworkSettings.Ports['9000/tcp'] ?? []
    expect(p2p?.length).toBeGreaterThanOrEqual(1)
    expect(
      p2p?.some((entry) => entry.HostPort === String(target.p2pPort)),
    ).toBe(true)
    expect(
      p2p?.every(
        (entry) => entry.HostIp === '0.0.0.0' || entry.HostIp === '::',
      ),
    ).toBe(true)

    const publishedWalletPorts = Object.entries(wallet.NetworkSettings.Ports)
      .filter(([, entries]) => entries !== null && entries.length > 0)
      .map(([port]) => port)
    expect(publishedWalletPorts).toEqual(['8080/tcp'])
    const walletPublish = wallet.NetworkSettings.Ports['8080/tcp']
    expect(walletPublish).toHaveLength(1)
    expect(walletPublish?.[0]?.HostIp).toBe('127.0.0.1')
    expect(walletPublish?.[0]?.HostPort).toBe(String(target.walletPort))

    const dataMount = node.Mounts.find(
      (mount) => mount.Destination === '/var/lib/helm',
    )
    expect(dataMount?.Type).toBe('volume')
    expect(dataMount?.Name).toBe(`${target.projectName}_helm-revised-data`)
    expect(node.Mounts.filter((mount) => mount.Type === 'volume')).toHaveLength(
      1,
    )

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
        dataVolume: dataMount?.Name,
        healthzStatus: health.status,
        containersAndVolumesRemaining: 0,
      })}`,
    )
  }, 120_000)
})
