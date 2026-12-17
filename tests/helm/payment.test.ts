import { describe, expect, it } from 'vitest'

import { computeSighash, MAX_PAYMENT_INPUTS } from '../../src/lib/helm/transaction'
import { MAX_U64 } from '../../src/lib/helm/hex'
import {
  PaymentError,
  planPayment,
  type PlanPaymentInput,
} from '../../src/lib/helm/payment'
import type { OutputEntry } from '../../src/lib/helm/types'

const SENDER = '4c90483fcf4168c6b9716a3d4e50745883efaaeb52eef9e33105eac0353f9862'
const RECIPIENT = '3d1a7e2116dd25f2c44fb4bb4845cb016ed53a9c6a90962c59f663dedaa123eb'
const OTHER = '9f'.repeat(32)
const ZERO32 = '00'.repeat(32)
const HASH_A = '11'.repeat(32)
const HASH_B = '22'.repeat(32)
const HASH_C = '33'.repeat(32)
const PILOT_NETWORK = '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296'
const PILOT_GENESIS = 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc'

const PROFILE = {
  id: 'node-local',
  name: 'Café Node',
  baseUrl: 'https://node.example.test/',
  networkLabel: 'Testnet',
  dedicated: true,
  network: {
    networkId: PILOT_NETWORK,
    genesisHash: PILOT_GENESIS,
  },
}

function utxo(
  txHash: string,
  index: number,
  amount: bigint,
  commitment = SENDER,
  data = ZERO32,
  version: number = 1,
): OutputEntry {
  return {
    id: { tx_hash: txHash, index },
    output: {
      version: version as 1,
      amount,
      data,
      commitment,
    },
  }
}

function input(overrides: Partial<PlanPaymentInput> = {}): PlanPaymentInput {
  return {
    accountId: 'acct-001',
    nodeProfile: PROFILE,
    senderAddress: SENDER,
    recipient: RECIPIENT,
    amount: 100000n,
    utxos: [utxo(HASH_A, 0, 60000n), utxo(HASH_B, 1, 70000n)],
    ...overrides,
  }
}

function paymentError(run: () => unknown): PaymentError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(PaymentError)
    return error as PaymentError
  }
  throw new Error('expected a PaymentError')
}

describe('payment planning', () => {
  it('creates exactly one output for an exact-amount payment', () => {
    const entry = utxo(HASH_A, 0, 50000n)
    const plan = planPayment(input({ amount: 50000n, utxos: [entry] }))

    expect(plan.selectedUtxos).toEqual([entry])
    expect(plan.outputs).toEqual([
      { version: 1, amount: 50000n, data: ZERO32, commitment: RECIPIENT },
    ])
    expect(plan.fee).toBe(0n)
    expect(plan.sighash).toEqual(computeSighash([entry.id], plan.outputs))
    expect(plan.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('spends data-tagged sender addresses and pays a data-tagged recipient', () => {
    const addressData = '01'.repeat(32)
    const derivedAddress = 'ab'.repeat(32)
    const recipientData = '02'.repeat(32)
    const entry = utxo(HASH_A, 0, 50000n, derivedAddress, addressData)
    const plan = planPayment(
      input({
        amount: 50000n,
        utxos: [entry],
        senderAddresses: [
          { address: SENDER, data: ZERO32 },
          { address: derivedAddress, data: addressData },
        ],
        recipientData,
      }),
    )

    expect(plan.recipientData).toBe(recipientData)
    expect(plan.outputs).toEqual([
      {
        version: 1,
        amount: 50000n,
        data: recipientData,
        commitment: RECIPIENT,
      },
    ])
  })

  it('reserves an optional fee from change and records it', () => {
    const entry = utxo(HASH_A, 0, 60000n)
    const plan = planPayment(
      input({ amount: 50000n, fee: 1000n, utxos: [entry] }),
    )

    expect(plan.fee).toBe(1000n)
    expect(plan.outputs).toEqual([
      { version: 1, amount: 50000n, data: ZERO32, commitment: RECIPIENT },
      { version: 1, amount: 9000n, data: ZERO32, commitment: SENDER },
    ])
    const outputTotal = plan.outputs.reduce(
      (total, output) => total + output.amount,
      0n,
    )
    expect(outputTotal + plan.fee).toBe(entry.output.amount)
  })

  it('rejects negative fees, amount-plus-fee overflow, and fee shortfalls', () => {
    expect(
      paymentError(() => planPayment(input({ fee: -1n }))).code,
    ).toBe('INVALID_AMOUNT')
    expect(
      paymentError(() =>
        planPayment(input({ amount: MAX_U64, fee: 1n })),
      ).code,
    ).toBe('AGGREGATE_OVERFLOW')
    expect(
      paymentError(() =>
        planPayment(input({ amount: 130000n, fee: 1n })),
      ).code,
    ).toBe('INSUFFICIENT_FUNDS')
  })

  it('accepts output index 255 and rejects invalid indexes', () => {
    const valid = utxo(HASH_A, 255, 50000n)
    expect(
      planPayment(input({ amount: 50000n, utxos: [valid] })).selectedUtxos,
    ).toEqual([valid])

    for (const index of [-1, 1.5, 256]) {
      expect(
        paymentError(() =>
          planPayment(
            input({ amount: 50000n, utxos: [utxo(HASH_A, index, 50000n)] }),
          ),
        ).code,
      ).toBe('INVALID_UTXO')
    }
  })

  it('selects only the sufficient prefix in node-returned order', () => {
    const first = utxo(HASH_A, 0, 30000n)
    const second = utxo(HASH_B, 1, 40000n)
    const third = utxo(HASH_C, 2, 10000n)
    const plan = planPayment(
      input({ amount: 65000n, utxos: [first, second, third] }),
    )

    expect(plan.selectedUtxos).toEqual([first, second])
    expect(plan.outputs).toEqual([
      { version: 1, amount: 65000n, data: ZERO32, commitment: RECIPIENT },
      { version: 1, amount: 5000n, data: ZERO32, commitment: SENDER },
    ])
    const selectedTotal = plan.selectedUtxos.reduce(
      (total, selected) => total + selected.output.amount,
      0n,
    )
    const outputTotal = plan.outputs.reduce(
      (total, output) => total + output.amount,
      0n,
    )
    expect(outputTotal).toBe(selectedTotal)
  })

  it('omits a zero change output while keeping nonzero change as output one', () => {
    const exact = planPayment(
      input({ amount: 50000n, utxos: [utxo(HASH_A, 0, 50000n)] }),
    )
    const changing = planPayment(
      input({ amount: 50000n, utxos: [utxo(HASH_A, 0, 50001n)] }),
    )

    expect(exact.outputs).toHaveLength(1)
    expect(changing.outputs).toHaveLength(2)
    expect(changing.outputs[1]).toEqual({
      version: 1,
      amount: 1n,
      data: ZERO32,
      commitment: SENDER,
    })
  })

  it('rejects insufficient funds and empty input sets', () => {
    expect(
      paymentError(() =>
        planPayment(input({ amount: 130001n })),
      ).code,
    ).toBe('INSUFFICIENT_FUNDS')
    expect(paymentError(() => planPayment(input({ utxos: [] }))).code).toBe(
      'INVALID_UTXOS',
    )
  })

  it('rejects duplicate outpoints even when they would not be selected', () => {
    const duplicate = utxo(HASH_A, 0, 1n)
    const error = paymentError(() =>
      planPayment(
        input({
          amount: 100000n,
          utxos: [utxo(HASH_A, 0, 60000n), duplicate, utxo(HASH_B, 1, 70000n)],
        }),
      ),
    )

    expect(error.code).toBe('DUPLICATE_UTXO')
  })

  it('rejects unowned data, unsupported-version, and malformed UTXOs', () => {
    expect(
      paymentError(() =>
        planPayment(input({ utxos: [utxo(HASH_A, 0, 60000n, OTHER)] })),
      ).code,
    ).toBe('NON_OWNED_UTXO')
    expect(
      paymentError(() =>
        planPayment(input({ utxos: [utxo(HASH_A, 0, 60000n, SENDER, '00'.repeat(31) + '01')] })),
      ).code,
    ).toBe('NON_OWNED_UTXO')
    for (const version of [2, 4, 255]) {
      expect(
        paymentError(() =>
          planPayment(input({ utxos: [utxo(HASH_A, 0, 60000n, SENDER, ZERO32, version)] })),
        ).code,
      ).toBe('UNSUPPORTED_OUTPUT_VERSION')
    }
    expect(
      paymentError(() =>
        planPayment(input({ utxos: [utxo('ab', 0, 60000n)] })),
      ).code,
    ).toBe('INVALID_UTXO')
    expect(
      paymentError(() =>
        planPayment(input({ utxos: [utxo(HASH_A, 256, 60000n)] })),
      ).code,
    ).toBe('INVALID_UTXO')
    expect(
      paymentError(() =>
        planPayment(input({ utxos: [utxo(HASH_A, 0, MAX_U64 + 1n)] })),
      ).code,
    ).toBe('INVALID_UTXO')
  })

  it('accepts 255 selected inputs and rejects a selection requiring 256', () => {
    const entries = Array.from({ length: 256 }, (_, index) =>
      utxo(index.toString(16).padStart(64, '0'), 0, 1n),
    )

    const plan = planPayment(
      input({ amount: BigInt(MAX_PAYMENT_INPUTS), utxos: entries }),
    )
    expect(plan.selectedUtxos).toHaveLength(MAX_PAYMENT_INPUTS)

    expect(
      paymentError(() =>
        planPayment(input({ amount: BigInt(MAX_PAYMENT_INPUTS + 1), utxos: entries })),
      ).code,
    ).toBe('TOO_MANY_INPUTS')
  })

  it('rejects aggregate u64 overflow but accepts the full u64 amount', () => {
    const maximum = planPayment(
      input({ amount: MAX_U64, utxos: [utxo(HASH_A, 0, MAX_U64)] }),
    )
    expect(maximum.outputs).toEqual([
      { version: 1, amount: MAX_U64, data: ZERO32, commitment: RECIPIENT },
    ])

    expect(
      paymentError(() =>
        planPayment(
          input({
            amount: MAX_U64,
            utxos: [utxo(HASH_A, 0, MAX_U64 - 5n), utxo(HASH_B, 1, 10n)],
          }),
        ),
      ).code,
    ).toBe('AGGREGATE_OVERFLOW')
  })

  it('rejects non-positive and greater-than-u64 payment amounts', () => {
    for (const amount of [0n, -1n, MAX_U64 + 1n]) {
      expect(paymentError(() => planPayment(input({ amount }))).code).toBe(
        'INVALID_AMOUNT',
      )
    }
    expect(
      paymentError(() => planPayment(input({ amount: 1 as unknown as bigint }))).code,
    ).toBe('INVALID_AMOUNT')
  })

  it('normalizes sender and recipient addresses without mutating the profile', () => {
    const profile = {
      ...PROFILE,
      name: '  Cafe\u0301 Node  ',
      networkLabel: ' Testnet ',
      baseUrl: 'https://node.example.test///',
    }
    const plan = planPayment(
      input({
        nodeProfile: profile,
        senderAddress: `0x${SENDER.toUpperCase()}`,
        recipient: `0X${RECIPIENT.toUpperCase()}`,
      }),
    )

    expect(plan.recipient).toBe(RECIPIENT)
    expect(plan.nodeProfile).toEqual({
      ...PROFILE,
      name: 'Café Node',
      networkLabel: 'Testnet',
      baseUrl: 'https://node.example.test',
    })
    expect(profile.name).toBe('  Cafe\u0301 Node  ')
    expect(profile.baseUrl).toBe('https://node.example.test///')
    expect(plan.selectedUtxos[0].output.commitment).toBe(SENDER)
  })

  it('rejects malformed sender, recipient, account, profile, and amount shapes', () => {
    expect(
      paymentError(() => planPayment(input({ recipient: 'ab' }))).code,
    ).toBe('INVALID_ADDRESS')
    expect(
      paymentError(() => planPayment(input({ senderAddress: 'not-hex' }))).code,
    ).toBe('INVALID_ADDRESS')
    expect(paymentError(() => planPayment(input({ accountId: '   ' }))).code).toBe(
      'INVALID_ACCOUNT_ID',
    )
    expect(
      paymentError(() =>
        planPayment(
          input({
            nodeProfile: { ...PROFILE, networkLabel: '' },
          }),
        ),
      ).code,
    ).toBe('INVALID_PROFILE')
    expect(
      paymentError(() =>
        planPayment(
          input({
            nodeProfile: { ...PROFILE, network: undefined },
          }),
        ),
      ).code,
    ).toBe('INVALID_PROFILE')
    for (const network of [
      { networkId: PILOT_NETWORK.toUpperCase(), genesisHash: PILOT_GENESIS },
      { networkId: PILOT_NETWORK.slice(2), genesisHash: PILOT_GENESIS },
      { networkId: PILOT_NETWORK, genesisHash: `0x${PILOT_GENESIS}` },
      { networkId: PILOT_NETWORK },
      'not-a-binding',
    ]) {
      expect(
        paymentError(() =>
          planPayment(
            input({
              nodeProfile: {
                ...PROFILE,
                network: network as typeof PROFILE.network,
              },
            }),
          ),
        ).code,
      ).toBe('INVALID_PROFILE')
    }
    expect(
      paymentError(() =>
        planPayment(input({ utxos: undefined as unknown as OutputEntry[] })),
      ).code,
    ).toBe('INVALID_UTXOS')
  })

  it('keeps planning deterministic for equal semantic inputs', () => {
    const first = planPayment(input())
    const second = planPayment(input())

    expect(second).toEqual(first)
    expect(second.fingerprint).toBe(first.fingerprint)
    expect(second.sighash).toEqual(first.sighash)
  })
})
