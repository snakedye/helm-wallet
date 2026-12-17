import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { stringify as stringifyLosslessJson } from 'lossless-json'
import { beforeAll, describe, expect, it } from 'vitest'

import { accountFromSecretKey, deriveAddressData } from '../../src/lib/helm/address'
import { MAX_U64, strip0x, toHex, u64be } from '../../src/lib/helm/hex'
import {
  decodeOrdinaryTransaction,
  parseJson,
  stringifyTransaction,
} from '../../src/lib/helm/json'
import { PaymentError, planPayment } from '../../src/lib/helm/payment'
import {
  computeSighash,
  computeTransactionHash,
  createOutput,
  signPayment,
  signTransaction,
} from '../../src/lib/helm/transaction'
import type {
  NodeProfile,
  OrdinaryOutput,
  OrdinaryTransaction,
  Output,
  OutputEntry,
  OutputId,
  SignedTransaction,
  Transaction,
} from '../../src/lib/helm/types'
import {
  ZERO32,
  buildExactMatchFixtures,
  deterministicHash,
  deterministicSecret,
} from './fixtures'
import {
  HASH_COUNT_WIDTH_BYTES,
  HELM_COMMIT,
  prepareDifferential,
  runCli,
  runFixture,
  type DifferentialBuild,
  type RustFixtureOutputWire,
  type RustFixtureResult,
} from './helm-source'
import { startRecordingStub } from './stub'

const NODE_PROFILE: NodeProfile = {
  id: 'differential-node',
  name: 'Differential Node',
  baseUrl: 'http://127.0.0.1:9',
  networkLabel: 'differential',
  dedicated: true,
  network: {
    networkId: '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296',
    genesisHash: 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc',
  },
}

interface CliSendReport {
  address: string
  spendableBalance: bigint
  hash: string
  amount: bigint
  recipient: string
  change: bigint
  fee: bigint
  transactionHash: string
  status: string
}

const EXACT_MATCH_FIXTURES = await buildExactMatchFixtures(36)
let build: DifferentialBuild

function normalizeHex(value: string): string {
  return strip0x(value.trim()).toLowerCase()
}

/**
 * The pinned commit has no machine-readable flag, so parse the formatted
 * wallet/transaction/broadcast report printed by `send-to`.
 */
function parseCliReport(stdout: string): CliSendReport {
  const values = new Map<string, string>()

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.replace(/^\s*│\s*/, '').trimEnd()
    const match = /^([A-Za-z][A-Za-z ]*):\s+(.+)$/.exec(line)
    if (match === null) {
      continue
    }
    if (values.has(match[1])) {
      throw new Error(`duplicate CLI report field: ${match[1]}`)
    }
    values.set(match[1], match[2])
  }

  const text = (label: string): string => {
    const value = values.get(label)
    if (value === undefined) {
      throw new Error(`CLI report is missing "${label}"\n${stdout}`)
    }
    return value
  }
  const units = (label: string): bigint => {
    const match = /^(\d+) units$/.exec(text(label))
    if (match === null) {
      throw new Error(`CLI report field "${label}" is not a unit amount`)
    }
    return BigInt(match[1])
  }

  return {
    address: text('Address'),
    spendableBalance: units('Spendable Balance'),
    hash: text('Hash'),
    amount: units('Amount'),
    recipient: text('Recipient'),
    change: units('Change'),
    fee: units('Fee'),
    transactionHash: text('Transaction Hash'),
    status: text('Status'),
  }
}

function parseWireTransaction(raw: string): Transaction {
  const transaction = decodeOrdinaryTransaction(parseJson(raw))
  if (transaction.outputs.some((output) => output.version !== 1)) {
    throw new Error('CLI transaction contains a non-V1 output')
  }
  return {
    inputs: transaction.inputs,
    outputs: transaction.outputs.map((output) => ({
      version: 1,
      amount: output.amount,
      data: output.data,
      commitment: output.commitment,
    })),
  }
}

function parseRustOutput(output: RustFixtureOutputWire): OrdinaryOutput {
  if (
    !Number.isInteger(output.version) ||
    output.version < 1 ||
    output.version > 255
  ) {
    throw new Error(`unexpected output version ${output.version}`)
  }
  return {
    version: output.version,
    amount: output.amount,
    data: normalizeHex(output.data),
    commitment: normalizeHex(output.commitment),
  }
}

function parseRustTransaction(result: RustFixtureResult): OrdinaryTransaction {
  return {
    inputs: result.transaction.inputs.map((input) => ({
      output_id: {
        tx_hash: normalizeHex(input.output_id.tx_hash),
        index: input.output_id.index,
      },
      public_key: normalizeHex(input.public_key),
      witness: input.witness,
      signature: normalizeHex(input.signature),
    })),
    outputs: result.transaction.outputs.map(parseRustOutput),
  }
}

function expectRustParity(
  signed: SignedTransaction,
  result: RustFixtureResult,
  outpoints: readonly OutputId[],
  outputs: readonly Output[],
): void {
  const transaction = parseRustTransaction(result)
  const sighash = toHex(computeSighash(outpoints, outputs))

  expect(result.hash_count_width_bytes).toBe(HASH_COUNT_WIDTH_BYTES)
  expect(result.hash_count_width_bytes).toBe(8)
  expect(normalizeHex(result.sighash)).toBe(sighash)
  expect(normalizeHex(result.hash)).toBe(signed.hash)
  expect(transaction).toEqual(signed.payload)
  expect(stringifyTransaction(signed.payload)).toBe(
    stringifyLosslessJson(result.transaction),
  )
  expect(result.signatures.map(normalizeHex)).toEqual(
    signed.payload.inputs.map((input) => input.signature),
  )
  expect(result.public_keys.map(normalizeHex)).toEqual(
    signed.payload.inputs.map((input) => input.public_key),
  )
  for (const input of transaction.inputs) {
    expect(input.witness).toBe('')
  }
  expect(toHex(computeTransactionHash(transaction))).toBe(signed.hash)
}

function secretHex(secret: Uint8Array): string {
  return Buffer.from(secret).toString('hex')
}

beforeAll(async () => {
  build = await prepareDifferential()
}, 900_000)

describe('pinned recording helm-cli exact-match parity', () => {
  it('records the pinned source revision, cache provenance, and fixture coverage', () => {
    expect(build.revision).toBe(HELM_COMMIT)
    expect(build.sourceMode).toMatch(/^(github-clone|env:HELM_SOURCE_DIR)$/)
    for (const name of ['build-info.json', `build-info-${HELM_COMMIT}.json`]) {
      const info = JSON.parse(
        readFileSync(resolve(build.cacheRoot, name), 'utf8'),
      ) as Record<string, unknown>
      expect(info.revision).toBe(HELM_COMMIT)
      expect(info.checkout).toBe(build.checkout)
      expect(info.hashCountWidthBytes).toBe(HASH_COUNT_WIDTH_BYTES)
    }
    expect(EXACT_MATCH_FIXTURES.length).toBeGreaterThanOrEqual(32)
    expect(new Set(EXACT_MATCH_FIXTURES.map((fixture) => fixture.secretKeyHex)).size).toBe(
      EXACT_MATCH_FIXTURES.length,
    )
    expect(EXACT_MATCH_FIXTURES.some((fixture) => fixture.utxos.length === 1)).toBe(true)
    expect(EXACT_MATCH_FIXTURES.some((fixture) => fixture.utxos.length > 1)).toBe(true)

    for (const fixture of EXACT_MATCH_FIXTURES) {
      const prefix = fixture.utxos
        .slice(0, -1)
        .reduce((sum, entry) => sum + entry.output.amount, 0n)
      expect(prefix < fixture.amount).toBe(true)
      expect(fixture.amount < fixture.total).toBe(true)
      expect(fixture.total - fixture.amount > 0n).toBe(true)
    }

    console.log(
      `[differential] helm ${build.revision} (${build.sourceMode}) built with ${build.cargoVersion}; ${EXACT_MATCH_FIXTURES.length} exact-match fixtures`,
    )
  })

  for (const fixture of EXACT_MATCH_FIXTURES) {
    it(`${fixture.name} matches the CLI address, signed bytes, sighash, and hash`, async () => {
      const plan = planPayment({
        accountId: fixture.name,
        nodeProfile: NODE_PROFILE,
        senderAddress: fixture.sender.address,
        recipient: fixture.recipient,
        amount: fixture.amount,
        utxos: [...fixture.utxos],
      })

      expect(plan.selectedUtxos).toHaveLength(fixture.utxos.length)
      expect(plan.outputs).toHaveLength(2)
      expect(plan.outputs[0]).toEqual({
        version: 1,
        amount: fixture.amount,
        data: ZERO32,
        commitment: fixture.recipient,
      })
      expect(plan.outputs[1]).toEqual({
        version: 1,
        amount: fixture.total - fixture.amount,
        data: ZERO32,
        commitment: fixture.sender.address,
      })

      const signed = await signPayment(plan, fixture.sender.secretKey)
      const stub = await startRecordingStub(fixture.utxos)

      try {
        const cli = await runCli({
          peer: stub.url,
          secretKeyHex: fixture.secretKeyHex,
          recipient: fixture.recipient,
          amount: fixture.amount,
        })

        expect(cli.status, cli.stderr).toBe(0)
        expect(stub.outputsRequests).toHaveLength(1)
        expect(stub.transactionRequests).toHaveLength(1)
        expect(stub.outputsRequests[0].json).toEqual({
          Addresses: [fixture.sender.address],
        })

        const report = parseCliReport(cli.stdout)
        expect(normalizeHex(report.address)).toBe(fixture.sender.address)
        expect(report.spendableBalance).toBe(fixture.total)
        expect(normalizeHex(report.hash)).toBe(signed.hash)
        expect(report.amount).toBe(fixture.amount)
        expect(normalizeHex(report.recipient)).toBe(fixture.recipient)
        expect(report.change).toBe(fixture.total - fixture.amount)
        expect(report.status).toContain('Success')
        expect(normalizeHex(report.transactionHash)).toBe(signed.hash)

        const captured = parseWireTransaction(stub.transactionRequests[0].body)
        expect(captured).toEqual(signed.payload)
        expect(stub.transactionRequests[0].body).toBe(
          stringifyTransaction(signed.payload),
        )

        for (const [index, input] of captured.inputs.entries()) {
          expect(input.output_id).toEqual(fixture.utxos[index].id)
          expect(input.public_key).toBe(fixture.sender.publicKeyHex)
          expect(input.witness).toBe('')
          expect(input.signature).toBe(signed.payload.inputs[index].signature)
        }
        expect(captured.outputs).toEqual(plan.outputs)

        expect(
          toHex(
            computeSighash(
              captured.inputs.map((input) => input.output_id),
              captured.outputs,
            ),
          ),
        ).toBe(toHex(plan.sighash))
        expect(toHex(computeSighash(plan.selectedUtxos.map((entry) => entry.id), plan.outputs))).toBe(
          toHex(plan.sighash),
        )
        expect(toHex(computeTransactionHash(captured))).toBe(signed.hash)
      } finally {
        await stub.close()
      }
    })
  }
})

describe('pinned helm-core policy differentials', () => {
  it('matches the core helper when zero change is omitted instead of emitted', async () => {
    const secret = deterministicSecret('policy:zero-change')
    const account = await accountFromSecretKey(secret)
    const recipient = (
      await accountFromSecretKey(deterministicSecret('policy:zero-change:recipient'))
    ).address
    const utxo: OutputEntry = {
      id: { tx_hash: deterministicHash('policy:zero-change:utxo'), index: 9 },
      output: {
        version: 1,
        amount: 50_000n,
        data: ZERO32,
        commitment: account.address,
      },
    }

    const plan = planPayment({
      accountId: 'policy-zero-change',
      nodeProfile: NODE_PROFILE,
      senderAddress: account.address,
      recipient,
      amount: 50_000n,
      utxos: [utxo],
    })
    expect(plan.selectedUtxos).toEqual([utxo])
    expect(plan.outputs).toHaveLength(1)

    const signed = await signPayment(plan, account.secretKey)
    const rust = await runFixture({
      outpoints: [utxo.id],
      outputs: plan.outputs,
      secrets: [secretHex(secret)],
    })
    expectRustParity(signed, rust, [utxo.id], plan.outputs)

    const stub = await startRecordingStub([utxo])
    try {
      const cli = await runCli({
        peer: stub.url,
        secretKeyHex: secretHex(secret),
        recipient,
        amount: plan.amount,
      })
      expect(cli.status, cli.stderr).toBe(0)
      const report = parseCliReport(cli.stdout)
      const captured = parseWireTransaction(stub.transactionRequests[0].body)

      // The CLI always emits the self change output, even when it is zero.
      expect(captured.outputs).toHaveLength(2)
      expect(captured.outputs[1]).toEqual({
        version: 1,
        amount: 0n,
        data: ZERO32,
        commitment: account.address,
      })
      expect(captured.inputs).toHaveLength(1)
      expect(captured).not.toEqual(signed.payload)
      expect(captured.inputs[0].signature).not.toBe(signed.payload.inputs[0].signature)
      expect(normalizeHex(report.hash)).toBe(toHex(computeTransactionHash(captured)))
      expect(normalizeHex(report.hash)).not.toBe(signed.hash)
    } finally {
      await stub.close()
    }
  })

  it('matches sufficient-prefix selection while the CLI spends every UTXO', async () => {
    const secret = deterministicSecret('policy:prefix')
    const account = await accountFromSecretKey(secret)
    const recipient = (
      await accountFromSecretKey(deterministicSecret('policy:prefix:recipient'))
    ).address
    const utxos: OutputEntry[] = [1_000n, 2_000n, 3_000n].map((amount, index) => ({
      id: { tx_hash: deterministicHash(`policy:prefix:utxo:${index}`), index },
      output: {
        version: 1,
        amount,
        data: ZERO32,
        commitment: account.address,
      },
    }))

    const plan = planPayment({
      accountId: 'policy-prefix',
      nodeProfile: NODE_PROFILE,
      senderAddress: account.address,
      recipient,
      amount: 1_500n,
      utxos,
    })
    expect(plan.selectedUtxos).toEqual(utxos.slice(0, 2))
    expect(plan.outputs).toEqual([
      { version: 1, amount: 1_500n, data: ZERO32, commitment: recipient },
      { version: 1, amount: 1_500n, data: ZERO32, commitment: account.address },
    ])

    const signed = await signPayment(plan, account.secretKey)
    const rust = await runFixture({
      outpoints: plan.selectedUtxos.map((entry) => entry.id),
      outputs: plan.outputs,
      secrets: [secretHex(secret)],
    })
    expectRustParity(
      signed,
      rust,
      plan.selectedUtxos.map((entry) => entry.id),
      plan.outputs,
    )

    const stub = await startRecordingStub(utxos)
    try {
      const cli = await runCli({
        peer: stub.url,
        secretKeyHex: secretHex(secret),
        recipient,
        amount: plan.amount,
      })
      expect(cli.status, cli.stderr).toBe(0)
      const report = parseCliReport(cli.stdout)
      const captured = parseWireTransaction(stub.transactionRequests[0].body)

      expect(captured.inputs).toHaveLength(3)
      expect(captured.outputs).toHaveLength(2)
      expect(captured.outputs[1].amount).toBe(4_500n)
      expect(captured).not.toEqual(signed.payload)
      expect(normalizeHex(report.hash)).toBe(toHex(computeTransactionHash(captured)))
      expect(normalizeHex(report.hash)).not.toBe(signed.hash)
    } finally {
      await stub.close()
    }
  })

  it('matches an arbitrary explicit outpoint and output plan through the core helper', async () => {
    const secret = deterministicSecret('policy:arbitrary')
    const account = await accountFromSecretKey(secret)
    const recipient = (
      await accountFromSecretKey(deterministicSecret('policy:arbitrary:recipient'))
    ).address
    const outpoints: OutputId[] = [
      { tx_hash: deterministicHash('policy:arbitrary:outpoint:0'), index: 255 },
      { tx_hash: deterministicHash('policy:arbitrary:outpoint:1'), index: 0 },
    ]
    const outputs: Output[] = [
      createOutput(700n, recipient),
      createOutput(800n, account.address),
      createOutput(900n, deterministicHash('policy:arbitrary:third'), '5a'.repeat(32)),
    ]

    const signed = await signTransaction({
      outpoints,
      outputs,
      secretKey: account.secretKey,
    })
    const rust = await runFixture({
      outpoints,
      outputs,
      secrets: [secretHex(secret)],
    })
    expectRustParity(signed, rust, outpoints, outputs)

    expect(signed.payload.inputs).toHaveLength(2)
    expect(signed.payload.outputs).toEqual(outputs)
    expect(signed.payload.inputs[0].signature).toBe(signed.payload.inputs[1].signature)
  })

  it('matches helm-core V1 address derivation and data-tagged recipient parity at index 255', async () => {
    const secret = deterministicSecret('policy:data-tagged')
    const account = await accountFromSecretKey(secret)
    const recipientAccount = await accountFromSecretKey(
      deterministicSecret('policy:data-tagged:recipient'),
    )
    const data = deterministicHash('policy:data-tagged:data')
    const recipientAddress = deriveAddressData(
      recipientAccount.publicKeyHex,
      data,
    )
    const amount = 123_456_789n

    const derived = await runFixture({
      outpoints: [],
      outputs: [],
      secrets: [secretHex(secret)],
      v1Outputs: [
        {
          publicKey: recipientAccount.publicKeyHex,
          amount,
          data,
        },
      ],
    })
    expect(derived.hash_count_width_bytes).toBe(HASH_COUNT_WIDTH_BYTES)
    expect(derived.v1_outputs).toHaveLength(1)
    expect(parseRustOutput(derived.v1_outputs[0])).toEqual({
      version: 1,
      amount,
      data,
      commitment: recipientAddress,
    })

    const utxo: OutputEntry = {
      id: {
        tx_hash: deterministicHash('policy:data-tagged:utxo'),
        index: 255,
      },
      output: {
        version: 1,
        amount: 200_000_000n,
        data: ZERO32,
        commitment: account.address,
      },
    }
    const plan = planPayment({
      accountId: 'policy-data-tagged',
      nodeProfile: NODE_PROFILE,
      senderAddress: account.address,
      recipient: recipientAddress,
      recipientData: data,
      amount,
      utxos: [utxo],
    })
    expect(plan.outputs).toEqual([
      { version: 1, amount, data, commitment: recipientAddress },
      {
        version: 1,
        amount: 200_000_000n - amount,
        data: ZERO32,
        commitment: account.address,
      },
    ])

    const signed = await signPayment(plan, account.secretKey)
    const rust = await runFixture({
      outpoints: [utxo.id],
      outputs: plan.outputs,
      secrets: [secretHex(secret)],
    })
    expectRustParity(signed, rust, [utxo.id], plan.outputs)
    const parsed = parseRustTransaction(rust)
    expect(parsed.inputs[0].output_id.index).toBe(255)
    expect(parsed.outputs[0].data).toBe(data)
    expect(parsed.outputs[0].commitment).toBe(recipientAddress)
  })

  it('matches helm-core with unsigned 64-bit amounts across the full range', async () => {
    const secret = deterministicSecret('policy:large-u64')
    const account = await accountFromSecretKey(secret)
    const recipient = (
      await accountFromSecretKey(deterministicSecret('policy:large-u64:recipient'))
    ).address
    const outpoint: OutputId = {
      tx_hash: deterministicHash('policy:large-u64:outpoint'),
      index: 255,
    }

    const exactMaxOutputs = [createOutput(MAX_U64, recipient)]
    const exactMaxSigned = await signTransaction({
      outpoints: [outpoint],
      outputs: exactMaxOutputs,
      secretKey: account.secretKey,
    })
    const exactMaxRust = await runFixture({
      outpoints: [outpoint],
      outputs: exactMaxOutputs,
      secrets: [secretHex(secret)],
    })
    expectRustParity(
      exactMaxSigned,
      exactMaxRust,
      [outpoint],
      exactMaxOutputs,
    )
    expect(exactMaxRust.transaction.outputs[0].amount).toBe(MAX_U64)

    const amount = MAX_U64 - 10_000n
    const fee = 37n
    const change = 10_000n - fee
    const utxo: OutputEntry = {
      id: { tx_hash: deterministicHash('policy:large-u64:utxo'), index: 255 },
      output: {
        version: 1,
        amount: MAX_U64,
        data: ZERO32,
        commitment: account.address,
      },
    }
    const plan = planPayment({
      accountId: 'policy-large-u64',
      nodeProfile: NODE_PROFILE,
      senderAddress: account.address,
      recipient,
      amount,
      fee,
      utxos: [utxo],
    })
    expect(plan.outputs[0].amount).toBe(amount)
    expect(plan.outputs[1].amount).toBe(change)

    const signed = await signPayment(plan, account.secretKey)
    const rust = await runFixture({
      outpoints: [utxo.id],
      outputs: plan.outputs,
      secrets: [secretHex(secret)],
    })
    expectRustParity(signed, rust, [utxo.id], plan.outputs)
    expect(rust.transaction.outputs[0].amount).toBe(amount)
    expect(rust.transaction.outputs[1].amount).toBe(change)
    expect(rust.transaction.outputs[0].amount).toBeGreaterThan(
      BigInt(Number.MAX_SAFE_INTEGER),
    )

    const stub = await startRecordingStub([utxo])
    try {
      const cli = await runCli({
        peer: stub.url,
        secretKeyHex: secretHex(secret),
        recipient,
        amount,
        fee,
      })
      expect(cli.status, cli.stderr).toBe(0)
      expect(stub.transactionRequests).toHaveLength(1)
      const report = parseCliReport(cli.stdout)
      expect(report.spendableBalance).toBe(MAX_U64)
      expect(report.amount).toBe(amount)
      expect(report.fee).toBe(fee)
      expect(report.change).toBe(change)
      expect(normalizeHex(report.hash)).toBe(signed.hash)
      const body = stub.transactionRequests[0].body
      expect(parseWireTransaction(body)).toEqual(signed.payload)
      expect(body).toBe(stringifyTransaction(signed.payload))
    } finally {
      await stub.close()
    }
  })

  it('matches the helm-core read-only transaction hash for a V3 output', async () => {
    const secret = deterministicSecret('policy:v3-readonly')
    const account = await accountFromSecretKey(secret)
    const outpoint: OutputId = {
      tx_hash: deterministicHash('policy:v3-readonly:outpoint'),
      index: 255,
    }
    const output: OrdinaryOutput = {
      version: 3,
      amount: MAX_U64,
      data: deterministicHash('policy:v3-readonly:data'),
      commitment: deterministicHash('policy:v3-readonly:commitment'),
    }

    const rust = await runFixture({
      outpoints: [outpoint],
      outputs: [output],
      secrets: [secretHex(secret)],
    })
    expect(rust.hash_count_width_bytes).toBe(HASH_COUNT_WIDTH_BYTES)
    expect(parseRustTransaction(rust).outputs).toEqual([output])
    expect(rust.transaction.outputs[0].version).toBe(3)

    const transaction: OrdinaryTransaction = {
      inputs: [
        {
          output_id: outpoint,
          public_key: account.publicKeyHex,
          witness: '',
          signature: rust.signatures[0]!,
        },
      ],
      outputs: [output],
    }
    expect(toHex(computeTransactionHash(transaction))).toBe(
      normalizeHex(rust.hash),
    )
  })

  it('keeps the wallet at 255 inputs while the CLI takes 256', async () => {
    const secret = deterministicSecret('policy:255-input-cap')
    const account = await accountFromSecretKey(secret)
    const recipient = (
      await accountFromSecretKey(deterministicSecret('policy:255-input-cap:recipient'))
    ).address
    const utxos: OutputEntry[] = Array.from({ length: 256 }, (_, index) => ({
      id: {
        tx_hash: deterministicHash(`policy:255-input-cap:utxo:${index}`),
        index: index % 256,
      },
      output: {
        version: 1,
        amount: index < 255 ? 10n : 1_000n,
        data: ZERO32,
        commitment: account.address,
      },
    }))
    const amount = 2_541n

    const plan = planPayment({
      accountId: 'policy-255-input-cap',
      nodeProfile: NODE_PROFILE,
      senderAddress: account.address,
      recipient,
      amount,
      utxos,
    })
    expect(plan.selectedUtxos).toHaveLength(255)
    expect(plan.selectedUtxos).toEqual(utxos.slice(0, 255))
    expect(plan.outputs).toEqual([
      { version: 1, amount, data: ZERO32, commitment: recipient },
      { version: 1, amount: 9n, data: ZERO32, commitment: account.address },
    ])

    const signed = await signPayment(plan, account.secretKey)
    const rust = await runFixture({
      outpoints: plan.selectedUtxos.map((entry) => entry.id),
      outputs: plan.outputs,
      secrets: [secretHex(secret)],
    })
    expectRustParity(
      signed,
      rust,
      plan.selectedUtxos.map((entry) => entry.id),
      plan.outputs,
    )

    const stub = await startRecordingStub(utxos)
    try {
      const cli = await runCli({
        peer: stub.url,
        secretKeyHex: secretHex(secret),
        recipient,
        amount,
      })
      expect(cli.status, cli.stderr).toBe(0)
      const report = parseCliReport(cli.stdout)
      expect(report.spendableBalance).toBe(3_550n)
      expect(report.change).toBe(1_009n)
      const captured = parseWireTransaction(stub.transactionRequests[0].body)
      expect(captured.inputs.map((input) => input.output_id)).toEqual(
        utxos.map((entry) => entry.id),
      )
      const cliRust = await runFixture({
        outpoints: utxos.map((entry) => entry.id),
        outputs: captured.outputs,
        secrets: [secretHex(secret)],
      })
      expect(captured).toEqual(parseRustTransaction(cliRust))
      expect(normalizeHex(report.hash)).toBe(normalizeHex(cliRust.hash))
    } finally {
      await stub.close()
    }

    expect(() =>
      planPayment({
        accountId: 'policy-256-inputs',
        nodeProfile: NODE_PROFILE,
        senderAddress: account.address,
        recipient,
        amount: 3_000n,
        utxos,
      }),
    ).toThrow(PaymentError)
  })

  it('uses fixed-width 8-byte u64 count vectors for 0, 1, 2, and 255 inputs and outputs', async () => {
    expect(u64be(0n)).toHaveLength(8)
    expect(u64be(1n)).toHaveLength(8)
    expect(toHex(u64be(1n))).toBe('0000000000000001')
    expect(toHex(u64be(256n))).toBe('0000000000000100')

    for (const inputCount of [0, 1, 2, 255]) {
      const secret = deterministicSecret(`u64-input:${inputCount}`)
      const account = await accountFromSecretKey(secret)
      const recipient = (
        await accountFromSecretKey(deterministicSecret(`u64-input:${inputCount}:recipient`))
      ).address
      const outpoints: OutputId[] = Array.from({ length: inputCount }, (_, index) => ({
        tx_hash: deterministicHash(`u64-input:${inputCount}:outpoint:${index}`),
        index: index % 256,
      }))
      const outputs = [createOutput(BigInt(100 * Math.max(inputCount, 1)), recipient)]
      const signed = await signTransaction({
        outpoints,
        outputs,
        secretKey: account.secretKey,
      })
      const rust = await runFixture({
        outpoints,
        outputs,
        secrets: [secretHex(secret)],
      })

      expect(rust.hash_count_width_bytes).toBe(8)
      expectRustParity(signed, rust, outpoints, outputs)
      expect(toHex(computeTransactionHash(signed.payload))).toBe(signed.hash)
    }

    for (const outputCount of [0, 1, 2, 255]) {
      const secret = deterministicSecret(`u64-output:${outputCount}`)
      const account = await accountFromSecretKey(secret)
      const recipient = (
        await accountFromSecretKey(deterministicSecret(`u64-output:${outputCount}:recipient`))
      ).address
      const outpoint: OutputId = {
        tx_hash: deterministicHash(`u64-output:${outputCount}:outpoint`),
        index: 255,
      }
      const outputs = Array.from({ length: outputCount }, (_, index) =>
        createOutput(BigInt(index + 1) * 100n, index === 0 ? recipient : account.address),
      )
      const signed = await signTransaction({
        outpoints: [outpoint],
        outputs,
        secretKey: account.secretKey,
      })
      const rust = await runFixture({
        outpoints: [outpoint],
        outputs,
        secrets: [secretHex(secret)],
      })

      expect(rust.hash_count_width_bytes).toBe(8)
      expectRustParity(signed, rust, [outpoint], outputs)
      expect(toHex(computeTransactionHash(signed.payload))).toBe(signed.hash)
    }

    const secret = deterministicSecret('u64-input:256')
    const account = await accountFromSecretKey(secret)
    const tooManyOutpoints: OutputId[] = Array.from({ length: 256 }, (_, index) => ({
      tx_hash: deterministicHash(`u64-input:256:outpoint:${index}`),
      index: 0,
    }))
    await expect(
      signTransaction({
        outpoints: tooManyOutpoints,
        outputs: [createOutput(100n, account.address)],
        secretKey: account.secretKey,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
