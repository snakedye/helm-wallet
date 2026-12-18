import 'fake-indexeddb/auto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  accountFromSecretKey,
  deriveAddressData,
  type AccountKeyMaterial,
} from '../../src/lib/helm/address'
import { HelmNodeRejectedError } from '../../src/lib/helm/errors'
import { planPayment } from '../../src/lib/helm/payment'
import {
  HELM_03_BINDING,
  type RevisedNodeInfo,
} from '../../src/lib/helm/schemas'
import { signPayment, ZERO32_HEX } from '../../src/lib/helm/transaction'
import type {
  Hex32,
  NodeProfile,
  OutputEntry,
  SignedTransaction,
  TransactionPlan,
} from '../../src/lib/helm/types'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
  type ActivityRecord,
  type WalletRepositories,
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
  HELM_03_BOOTSTRAP_DIFFICULTY,
  HELM_03_BOOTSTRAP_REWARD,
  HELM_03_INITIAL_SUPPLY,
  HELM_03_WORK_PER_BLOCK,
  RECIPIENT_SECRET,
  ComposeStack,
  addressOutputs,
  broadcastZeroSelfSend,
  createGatewayClient,
  totalAmount,
  waitFor,
  waitForConfirmation,
  waitForGatewayInfo,
  type RecordedGatewayResponse,
  type ZeroSelfSendResult,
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
interface FlowContext {
  target: ComposeStack
  client: ReturnType<typeof createGatewayClient>['client']
  responses: RecordedGatewayResponse[]
  miner: AccountKeyMaterial
  recipient: AccountKeyMaterial
  nodeProfile: NodeProfile
  recipientData: Hex32
  recipientCommitment: Hex32
  bootstrapHashes: Hex32[]
  name: string
  database: IDBDatabase
  repositories: WalletRepositories
  locks: WorkflowLockManager
  broadcastCalls: number
  broadcastNodeUrl: string | undefined
  transactionPosts: () => RecordedGatewayResponse[]
  minerBalance: bigint
  minerPayouts: OutputEntry[]
}
interface PaymentContext {
  plan: TransactionPlan
  signed: SignedTransaction
  signature: Hex32 | undefined
}
interface BootstrapScenario {
  name: string
  markerByte: number
  round: number
  expectedHeight: bigint
  expectedPayouts: number
  verifyBalance: boolean
}
const BOOTSTRAP_SCENARIOS: BootstrapScenario[] = [
  {
    name: 'genesis bootstrap',
    markerByte: 1,
    round: 0,
    expectedHeight: 1n,
    expectedPayouts: 1,
    verifyBalance: false,
  },
  {
    name: 'funding bootstrap',
    markerByte: 2,
    round: 1,
    expectedHeight: 2n,
    expectedPayouts: 2,
    verifyBalance: true,
  },
]
let stack: ComposeStack | undefined
let flow: FlowContext | undefined
let payment: PaymentContext | undefined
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
function requireValue<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message)
  return value
}
const requireStack = (): ComposeStack =>
  requireValue(stack, 'The Compose stack was not created.')
const requireFlow = (): FlowContext =>
  requireValue(flow, 'The funded flow was not initialized.')
const requirePayment = (): PaymentContext =>
  requireValue(payment, 'The payment was not prepared.')
const requireState = (): FundedFlowState =>
  requireValue(state, 'The funded flow did not complete.')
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
  const index = lines.find((line) => line.startsWith('/var/lib/helm/index.db '))
  expect(blocks, output).toBeDefined()
  expect(index, output).toBeDefined()
  expect(Number(blocks?.split(/\s+/u)[1])).toBeGreaterThan(0)
  expect(Number(index?.split(/\s+/u)[1])).toBeGreaterThan(0)
}
function assertHelm03Identity(info: RevisedNodeInfo): void {
  expect(info.status).toBe('ok')
  expect(info.syncing).toBe(false)
  expect(info.network_id).toBe(HELM_03_BINDING.networkId)
  expect(info.genesis_hash).toBe(HELM_03_BINDING.genesisHash)
  expect(info.initial_supply).toBe(HELM_03_INITIAL_SUPPLY)
}
function logBootstrapEvidence(
  index: number,
  outcome: ZeroSelfSendResult,
  confirmations: bigint,
  info: RevisedNodeInfo,
  utxos: OutputEntry[],
): void {
  console.info(
    `[AW-012 bootstrap ${index}] ${JSON.stringify({
      hash: outcome.hash,
      inputCount: outcome.signed.payload.inputs.length,
      data: outcome.data,
      confirmations: confirmations.toString(),
      tipHeight: info.tip_height.toString(),
      cumulativeWork: info.cumulative_work.toString(),
      tipSolvedDifficulty: info.tip_solved_difficulty,
      utxos: utxos.map((entry) => ({
        id: entry.id,
        amount: entry.output.amount.toString(),
        commitment: entry.output.commitment,
      })),
    })}`,
  )
}
beforeAll(async () => {
  stack = await ComposeStack.create()
  stack.up()
  const { client, responses } = createGatewayClient(stack.walletOrigin)
  await waitForGatewayInfo(client, 180_000)
  await waitFor('the mining node to connect to its test peer', 30_000, async () => {
    const info = await client.getInfo({ signal: AbortSignal.timeout(5_000) })
    return info.peers.length > 0 ? info : undefined
  })
  const miner = await accountFromSecretKey(
    Uint8Array.from(Buffer.from(MINER_SECRET, 'hex')),
  )
  const recipient = await accountFromSecretKey(
    Uint8Array.from(Buffer.from(RECIPIENT_SECRET, 'hex')),
  )
  const recipientData: Hex32 = 'c3'.repeat(32)
  const recipientCommitment = deriveAddressData(
    recipient.publicKeyHex,
    recipientData,
  )
  const nodeProfile: NodeProfile = {
    id: 'aw012-dedicated-node',
    name: 'AW-012 dedicated node',
    baseUrl: INTERNAL_NODE_URL,
    networkLabel: stack.networkName,
    dedicated: true,
    network: {
      networkId: HELM_03_BINDING.networkId,
      genesisHash: HELM_03_BINDING.genesisHash,
    },
  }
  databaseName = `aw012-${stack.projectName}`
  const database = await openWalletDatabase({ name: databaseName })
  flow = {
    target: stack,
    client,
    responses,
    miner,
    recipient,
    nodeProfile,
    recipientData,
    recipientCommitment,
    bootstrapHashes: [],
    name: databaseName,
    database,
    repositories: createRepositories(database),
    locks: sharedLockManager(),
    broadcastCalls: 0,
    broadcastNodeUrl: undefined,
    minerBalance: 0n,
    minerPayouts: [],
    transactionPosts: () =>
      responses.filter(
        (entry) =>
          entry.method === 'POST' && entry.path === '/api/helm/transactions',
      ),
  }
}, 30 * 60_000)
afterAll(async () => {
  const target = stack
  try {
    if (target !== undefined) {
      try {
        if (!cleanedUp) target.down()
        target.assertNoLeftovers()
      } finally {
        target.dispose()
      }
    }
  } finally {
    if (databaseName !== undefined)
      await deleteWalletDatabase(databaseName).catch(() => undefined)
  }
}, 180_000)
async function runBootstrapScenario(
  ctx: FlowContext,
  scenario: BootstrapScenario,
): Promise<OutputEntry[]> {
  const bootstrap = await broadcastZeroSelfSend(
    ctx.client,
    ctx.miner.secretKey,
    scenario.markerByte,
  )
  expect(bootstrap.signed.payload.inputs).toEqual([])
  expect(bootstrap.signed.payload.outputs).toEqual([
    {
      version: 1,
      amount: 0n,
      data: bootstrap.data,
      commitment: ctx.miner.address,
    },
  ])
  expect(bootstrap.hash).toBe(bootstrap.signed.hash)
  if (scenario.round > 0) {
    expect(ctx.bootstrapHashes).not.toContain(bootstrap.hash)
    expect(new Set([...ctx.bootstrapHashes, bootstrap.hash]).size).toBe(2)
  }
  ctx.bootstrapHashes.push(bootstrap.hash)
  const confirmations = await waitForConfirmation(
    ctx.client,
    bootstrap.hash,
    90_000,
    100,
  )
  expect(confirmations).toBeGreaterThanOrEqual(1n)
  const info = await ctx.client.getInfo()
  expect(info.tip_height).toBe(scenario.expectedHeight)
  const utxos = await addressOutputs(ctx.client, ctx.miner.address, {
    data: ZERO32_HEX,
  })
  const payouts = utxos.filter(
    (entry) => entry.output.amount === HELM_03_BOOTSTRAP_REWARD,
  )
  expect(payouts).toHaveLength(scenario.expectedPayouts)
  if (scenario.verifyBalance)
    expect(totalAmount(utxos)).toBeGreaterThanOrEqual(
      2n * HELM_03_BOOTSTRAP_REWARD,
    )
  ctx.minerBalance = totalAmount(utxos)
  ctx.minerPayouts = payouts
  logBootstrapEvidence(scenario.round, bootstrap, confirmations, info, utxos)
  return utxos
}
async function preparePayment(
  ctx: FlowContext,
  utxos: OutputEntry[],
): Promise<void> {
  const plan = planPayment({
    accountId: 'miner-account',
    nodeProfile: ctx.nodeProfile,
    senderAddress: ctx.miner.address,
    recipient: ctx.recipientCommitment,
    recipientData: ctx.recipientData,
    amount: 10_000n,
    utxos,
  })
  expect(plan.recipient).toBe(ctx.recipientCommitment)
  expect(plan.recipientData).toBe(ctx.recipientData)
  expect(plan.outputs[0]).toEqual({
    version: 1,
    amount: 10_000n,
    data: ctx.recipientData,
    commitment: ctx.recipientCommitment,
  })
  const signed = await signPayment(plan, ctx.miner.secretKey)
  expect(signed.payload.inputs.length).toBeGreaterThan(0)
  const signature = signed.payload.inputs[0]?.signature
  expect(signature).toBeDefined()
  expect(signature).toMatch(/^[0-9a-f]{128}$/u)
  const feeEstimate = await ctx.client.getFeeEstimate(250n) // gateway query allowlist on the fee route
  expect(feeEstimate.suggested_fee_rate).toBeGreaterThanOrEqual(0)
  payment = { plan, signed, signature }
}
describe('funded real-node flow over the Compose gateway', () => {
  it('reports the Helm 0.3 genesis identity and data-tagged recipient commitment', async () => {
    const ctx = requireFlow()
    const info = await waitForGatewayInfo(ctx.client)
    assertHelm03Identity(info)
    expect(info.tip_height).toBe(0n)
    expect(info.cumulative_work).toBe(0n)
    expect(info.locked_supply).toBe(HELM_03_INITIAL_SUPPLY)
    expect(info.outside_pool).toBe(0n)
    expect(info.historical_available_supply).toBe(0n)
    expect(info.tip_solved_difficulty).toBe(0)
    expect(info.tip_announced_difficulty).toBe(HELM_03_BOOTSTRAP_DIFFICULTY)
    expect(info.public_key).toBe(ctx.miner.publicKeyHex)
    expect(ctx.recipientCommitment).not.toBe(ctx.recipient.address)
  }, 60_000)
  describe.each(BOOTSTRAP_SCENARIOS)('$name', (scenario) => {
    it(`broadcasts zero-value V1 self-send ${scenario.markerByte} and verifies lazy-miner payouts`, async () => {
      const ctx = requireFlow()
      const utxos = await runBootstrapScenario(ctx, scenario)
      // Prepare the payment while the mempool is empty between bootstrap rounds.
      if (scenario.round === 0) await preparePayment(ctx, utxos)
      else {
        const fundedInfo = await ctx.client.getInfo()
        assertHelm03Identity(fundedInfo)
        expect(fundedInfo.tip_height).toBe(2n)
        expect(fundedInfo.cumulative_work).toBe(2n * HELM_03_WORK_PER_BLOCK)
        expect(fundedInfo.tip_solved_difficulty).toBe(
          HELM_03_BOOTSTRAP_DIFFICULTY,
        )
        expect(fundedInfo.tip_announced_difficulty).toBe(
          HELM_03_BOOTSTRAP_DIFFICULTY,
        )
        expect(fundedInfo.locked_supply).toBe(
          HELM_03_INITIAL_SUPPLY - 2n * HELM_03_BOOTSTRAP_REWARD,
        )
        expect(fundedInfo.outside_pool).toBe(2n * HELM_03_BOOTSTRAP_REWARD)
      }
    }, 180_000)
  })
  it('submits one payment, verifies pending duplicate, settlement, recipient ownership, and persisted storage guard', async () => {
    const ctx = requireFlow()
    const { plan, signed, signature } = requirePayment()
    const result = await submitPayment(
      plan,
      createSecretKeySigner(MINER_SECRET),
      {
        activity: ctx.repositories.activity,
        locks: ctx.locks,
        createId: () => 'activity-aw012-payment',
        broadcast: async (transaction, expectedHash, options) => {
          ctx.broadcastCalls += 1
          ctx.broadcastNodeUrl = options?.nodeUrl
          return ctx.client.broadcastTransaction(
            transaction,
            expectedHash,
            options,
          )
        },
      },
    )
    expect(ctx.broadcastCalls).toBe(1)
    expect(ctx.broadcastNodeUrl).toBe(INTERNAL_NODE_URL)
    expect(ctx.transactionPosts()).toHaveLength(3)
    expect(ctx.transactionPosts().at(-1)?.status).toBe(201)
    expect(result.outcome).toBe('submitted')
    expect(result.transactionHash).toBe(signed.hash)
    expect(result.record.status).toBe('submitted')
    expect(result.record.networkId).toBe(HELM_03_BINDING.networkId)
    expect(result.record.recipient).toBe(ctx.recipientCommitment)
    expect(result.record.recipientData).toBe(ctx.recipientData)
    // The duplicate and pending reads run concurrently immediately after the accepted POST.
    const [duplicateResult, pendingStatus, pendingSettlement] =
      await Promise.all([
        ctx.client.broadcastTransaction(signed.payload, signed.hash),
        ctx.client.getTransactionStatus(result.transactionHash),
        ctx.client.getTransactionSettlement(result.transactionHash),
      ])
    expect(duplicateResult).toEqual({ hash: signed.hash, duplicate: true })
    expect(ctx.transactionPosts()).toHaveLength(4)
    expect(ctx.transactionPosts().at(-1)?.status).toBe(409)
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
      ctx.client,
      result.transactionHash,
    )
    expect(paymentConfirmations).toBeGreaterThanOrEqual(1n)
    // After mining, the same rebroadcast is a definitive 422 rejection.
    const postConfirmation = await ctx.client
      .broadcastTransaction(signed.payload, signed.hash)
      .catch((error: unknown) => error)
    expect(postConfirmation).toBeInstanceOf(HelmNodeRejectedError)
    expect(postConfirmation).toMatchObject({
      status: 422,
      apiCode: 'invalid_transaction',
    })
    expect(ctx.transactionPosts()).toHaveLength(5)
    expect(ctx.transactionPosts().at(-1)?.status).toBe(422)
    const { updates } = await refreshConfirmations({
      activity: ctx.repositories.activity,
      client: ctx.client,
      profiles: [ctx.nodeProfile],
    })
    expect(updates).toHaveLength(1)
    expect(updates[0]?.status).toBe('confirmed')
    expect(updates[0]?.error).toBeUndefined()
    expect(BigInt(updates[0]?.confirmations ?? '0')).toBeGreaterThanOrEqual(1n)
    const status = await ctx.client.getTransactionStatus(result.transactionHash)
    expect(status.status).toBe('confirmed')
    expect(status.confirmations).toBeGreaterThanOrEqual(1n)
    expect(status.block_hash).not.toBeNull()
    expect(status.height).toBe(3)
    const settlement = await ctx.client.getTransactionSettlement(
      result.transactionHash,
    )
    expect(settlement.tx_hash).toBe(result.transactionHash)
    expect(settlement.canonical).toBe(true)
    expect(settlement.block_hash).toBe(status.block_hash)
    expect(settlement.confirmations).toBe(status.confirmations)
    expect(settlement.included_height).toBe(status.height)
    expect(settlement.credited_work).toBe(
      HELM_03_WORK_PER_BLOCK * settlement.confirmations,
    )
    expect(settlement.credited_work).toBe(HELM_03_WORK_PER_BLOCK)
    expect(
      ctx.responses.some(
        (entry) =>
          entry.method === 'GET' &&
          entry.path ===
            `/api/helm/transactions/${result.transactionHash}/settlement` &&
          entry.status === 200,
      ),
    ).toBe(true)
    // The recipient owns the exact data-tagged V1 output, not its primary untagged address.
    expect(
      deriveAddressData(ctx.recipient.publicKeyHex, ctx.recipientData),
    ).toBe(ctx.recipientCommitment)
    const recipientPage = await ctx.client.getAddressUtxos(
      ctx.recipientCommitment,
      { limit: 1000 },
    )
    expect(recipientPage.items).toHaveLength(1)
    const fundedEntry = recipientPage.items[0]
    if (fundedEntry === undefined)
      throw new Error('Expected one funded recipient UTXO.')
    expect(fundedEntry.id.tx_hash).toBe(result.transactionHash)
    expect(fundedEntry.id.index).toBe(0)
    expect(fundedEntry.output).toEqual({
      version: 1,
      amount: 10_000n,
      data: ctx.recipientData,
      commitment: ctx.recipientCommitment,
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
      await addressOutputs(ctx.client, ctx.recipient.address, {
        data: ZERO32_HEX,
      }),
    ).toEqual([])
    const persisted = await ctx.repositories.activity.list()
    expect(persisted).toHaveLength(1)
    const record = persisted[0] as ActivityRecord
    expect(record.status).toBe('confirmed')
    expect(BigInt(record.confirmations)).toBeGreaterThanOrEqual(1n)
    expect(record.transactionHash).toBe(result.transactionHash)
    expect(record.planFingerprint).toBe(plan.fingerprint)
    expect(record.networkId).toBe(HELM_03_BINDING.networkId)
    expect(record.recipient).toBe(ctx.recipientCommitment)
    expect(record.recipientData).toBe(ctx.recipientData)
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
    ])
      expect(storedKeys).not.toContain(forbidden)
    expect(JSON.stringify(persisted)).not.toContain(signature)
    // Close and reopen the fake IndexedDB to prove the guard is persisted.
    ctx.database.close()
    const reopened = await openWalletDatabase({ name: ctx.name })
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
          locks: ctx.locks,
          createId: () => 'activity-aw012-duplicate',
          broadcast: async () => {
            throw new Error('A duplicate must never broadcast.')
          },
        }),
      ).rejects.toMatchObject({
        code: 'DUPLICATE_SUBMISSION',
      } satisfies Partial<SubmissionWorkflowError>)
      expect(duplicateSignCalls).toBe(0)
      expect(ctx.broadcastCalls).toBe(1)
      expect(await reopenedRepositories.activity.list()).toHaveLength(1)
    } finally {
      reopened.close()
    }
    const fileSizesBefore = statDataFiles(ctx.target)
    const infoBefore = await ctx.client.getInfo()
    state = {
      databaseName: ctx.name,
      infoBefore,
      nodeProfile: ctx.nodeProfile,
      minerAddress: ctx.miner.address,
      minerBalance: ctx.minerBalance,
      recipientAddress: ctx.recipient.address,
      recipientCommitment: ctx.recipientCommitment,
      recipientData: ctx.recipientData,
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
        project: ctx.target.projectName,
        walletPort: ctx.target.walletPort,
        p2pPort: ctx.target.p2pPort,
        gossipNamespace: infoBefore.network_name,
        networkId: infoBefore.network_id,
        genesisHash: infoBefore.genesis_hash,
        publicKey: infoBefore.public_key,
        tipHeightBeforeRecreation: infoBefore.tip_height.toString(),
        tipHashBeforeRecreation: infoBefore.tip_hash,
        bootstrapHashes: ctx.bootstrapHashes,
        minerBalance: ctx.minerBalance.toString(),
        minerPayouts: ctx.minerPayouts.map((entry) =>
          entry.output.amount.toString(),
        ),
        recipientAddress: ctx.recipient.address,
        recipientCommitment: ctx.recipientCommitment,
        recipientData: ctx.recipientData,
        recipientAmount: fundedUtxo.output.amount.toString(),
        paymentHash: result.transactionHash,
        paymentConfirmations: paymentConfirmations.toString(),
        settlementCreditedWork: settlement.credited_work.toString(),
        settlementConfirmations: settlement.confirmations.toString(),
        settlementHeight: settlement.included_height,
        activityStatus: record.status,
        activityConfirmations: record.confirmations,
        broadcastStatusCode: ctx.transactionPosts().at(-1)?.status,
        broadcastCalls: ctx.broadcastCalls,
        fileSizes: fileSizesBefore.trim(),
      })}`,
    )
  }, 420_000)
  it('preserves Helm 0.3 identity, chain files, funded UTXOs, and persisted activity across node recreation', async () => {
    const target = requireStack()
    const before = requireState()
    const nodeInspectBefore = target.inspect('helm-node')
    const dataMount = nodeInspectBefore.Mounts.find(
      (mount) => mount.Destination === '/var/lib/helm',
    )
    expect(dataMount?.Type).toBe('volume')
    expect(dataMount?.Name).toBe(`${target.projectName}_helm-v03-data`)
    expectDataFiles(before.fileSizesBefore)
    target.recreateNode()
    const { client } = createGatewayClient(target.walletOrigin)
    const after = await waitFor(
      'restored Helm 0.3 tip and funded data-tagged UTXO',
      180_000,
      async () => {
        try {
          const info = await client.getInfo({
            signal: AbortSignal.timeout(10_000),
          })
          if (info.tip_height < before.infoBefore.tip_height) return undefined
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
    assertHelm03Identity(after)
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
    const dataMountAfter = target
      .inspect('helm-node')
      .Mounts.find((mount) => mount.Destination === '/var/lib/helm')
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
    // The locally persisted wallet activity survives recreation and reconciles against the restored profile.
    const database = await openWalletDatabase({ name: before.databaseName })
    try {
      const repositories = createRepositories(database)
      const records = await repositories.activity.list()
      expect(records).toHaveLength(1)
      expect(records[0]?.status).toBe('confirmed')
      expect(records[0]?.transactionHash).toBe(before.paymentHash)
      expect(records[0]?.planFingerprint).toBe(before.planFingerprint)
      expect(records[0]?.networkId).toBe(HELM_03_BINDING.networkId)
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
        gossipNamespaceBefore: before.infoBefore.network_name,
        gossipNamespaceAfter: after.network_name,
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
  it('uses host networking without published ports and leaves no resources', async () => {
    const target = requireStack()
    const node = target.inspect('helm-node')
    const wallet = target.inspect('wallet')
    expect(node.HostConfig?.NetworkMode).toBe('host')
    expect(wallet.HostConfig?.NetworkMode).toBe('host')
    const published = (inspect: typeof node) =>
      Object.entries(inspect.NetworkSettings?.Ports ?? {}).filter(
        ([, entries]) => entries !== null && entries.length > 0,
      )
    expect(published(node)).toEqual([])
    expect(published(wallet)).toEqual([])
    const dataMount = node.Mounts.find(
      (mount) => mount.Destination === '/var/lib/helm',
    )
    expect(dataMount?.Type).toBe('volume')
    expect(dataMount?.Name).toBe(`${target.projectName}_helm-v03-data`)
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
        hostNetworking: {
          node: node.HostConfig?.NetworkMode,
          wallet: wallet.HostConfig?.NetworkMode,
        },
        dataVolume: dataMount?.Name,
        healthzStatus: health.status,
        containersAndVolumesRemaining: 0,
      })}`,
    )
  }, 120_000)
})
