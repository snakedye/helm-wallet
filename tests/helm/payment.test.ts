import { describe, expect, it } from 'vitest'

import {
  computeSighash,
  MAX_PAYMENT_INPUTS,
} from '../../src/lib/helm/transaction'
import { planPayment } from '../../src/lib/helm/payment'
import {
  HASH_A,
  HASH_B,
  HASH_C,
  INVALID_PAYMENT_NETWORKS,
  MALFORMED_PAYMENT_INPUTS,
  MALFORMED_UTXOS,
  MAX_U64,
  OTHER,
  PROFILE,
  RECIPIENT,
  SENDER,
  ZERO32,
  paymentError,
  paymentInput as input,
  paymentOutput as out,
  utxo,
} from '../fixtures/helmTransaction'

describe('payment planning', () => {
  it('creates exactly one output for an exact-amount payment', () => {
    const entry = utxo(HASH_A, 0, 50000n)
    const plan = planPayment(input({ amount: 50000n, utxos: [entry] }))
    expect(plan.selectedUtxos).toEqual([entry])
    expect(plan.outputs).toEqual([out(50000n, RECIPIENT)])
    expect(plan.fee).toBe(0n)
    expect(plan.sighash).toEqual(computeSighash([entry.id], plan.outputs))
    expect(plan.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('spends data-tagged sender addresses and pays a data-tagged recipient', () => {
    const addressData = '01'.repeat(32)
    const derivedAddress = 'ab'.repeat(32)
    const recipientData = '02'.repeat(32)
    const entry = utxo(HASH_A, 0, 50000n, derivedAddress, addressData)
    const senderAddresses = [
      { address: SENDER, data: ZERO32 },
      { address: derivedAddress, data: addressData },
    ]
    const plan = planPayment(
      input({ amount: 50000n, utxos: [entry], senderAddresses, recipientData }),
    )
    expect(plan.recipientData).toBe(recipientData)
    expect(plan.outputs).toEqual([out(50000n, RECIPIENT, recipientData)])
  })

  it('reserves an optional fee from change and records it', () => {
    const entry = utxo(HASH_A, 0, 60000n)
    const plan = planPayment(
      input({ amount: 50000n, fee: 1000n, utxos: [entry] }),
    )
    expect(plan.fee).toBe(1000n)
    expect(plan.outputs).toEqual([out(50000n, RECIPIENT), out(9000n, SENDER)])
    const outputTotal = plan.outputs.reduce(
      (total, output) => total + output.amount,
      0n,
    )
    expect(outputTotal + plan.fee).toBe(entry.output.amount)
  })

  it('rejects negative fees, amount-plus-fee overflow, and fee shortfalls', () => {
    expect(paymentError(() => planPayment(input({ fee: -1n }))).code).toBe(
      'INVALID_AMOUNT',
    )
    expect(
      paymentError(() => planPayment(input({ amount: MAX_U64, fee: 1n }))).code,
    ).toBe('AGGREGATE_OVERFLOW')
    expect(
      paymentError(() => planPayment(input({ amount: 130000n, fee: 1n }))).code,
    ).toBe('INSUFFICIENT_FUNDS')
  })

  it('accepts output index 255', () => {
    const valid = utxo(HASH_A, 255, 50000n)
    expect(
      planPayment(input({ amount: 50000n, utxos: [valid] })).selectedUtxos,
    ).toEqual([valid])
  })

  it.each([-1, 1.5, 256])(
    'rejects invalid output index %s as INVALID_UTXO',
    (index) => {
      expect(
        paymentError(() =>
          planPayment(
            input({
              amount: 50000n,
              utxos: [utxo(HASH_A, index, 50000n)],
            }),
          ),
        ).code,
      ).toBe('INVALID_UTXO')
    },
  )

  it('selects only the sufficient prefix in node-returned order', () => {
    const first = utxo(HASH_A, 0, 30000n)
    const second = utxo(HASH_B, 1, 40000n)
    const third = utxo(HASH_C, 2, 10000n)
    const plan = planPayment(
      input({ amount: 65000n, utxos: [first, second, third] }),
    )
    expect(plan.selectedUtxos).toEqual([first, second])
    expect(plan.outputs).toEqual([out(65000n, RECIPIENT), out(5000n, SENDER)])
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
    expect(changing.outputs[1]).toEqual(out(1n, SENDER))
  })

  it('rejects insufficient funds and empty input sets', () => {
    expect(
      paymentError(() => planPayment(input({ amount: 130001n }))).code,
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

  it('rejects unowned data and unsupported-version UTXOs', () => {
    expect(
      paymentError(() =>
        planPayment(input({ utxos: [utxo(HASH_A, 0, 60000n, OTHER)] })),
      ).code,
    ).toBe('NON_OWNED_UTXO')
    const wrongData = '00'.repeat(31) + '01'
    expect(
      paymentError(() =>
        planPayment(
          input({
            utxos: [utxo(HASH_A, 0, 60000n, SENDER, wrongData)],
          }),
        ),
      ).code,
    ).toBe('NON_OWNED_UTXO')
  })

  it.each([2, 4, 255])('rejects unsupported output version %s', (version) => {
    expect(
      paymentError(() =>
        planPayment(
          input({
            utxos: [utxo(HASH_A, 0, 60000n, SENDER, ZERO32, version)],
          }),
        ),
      ).code,
    ).toBe('UNSUPPORTED_OUTPUT_VERSION')
  })

  it.each(MALFORMED_UTXOS)('rejects malformed UTXO with %s', (_name, entry) => {
    expect(
      paymentError(() => planPayment(input({ utxos: [entry] }))).code,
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
        planPayment(
          input({
            amount: BigInt(MAX_PAYMENT_INPUTS + 1),
            utxos: entries,
          }),
        ),
      ).code,
    ).toBe('TOO_MANY_INPUTS')
  })

  it('rejects aggregate u64 overflow but accepts the full u64 amount', () => {
    const maximum = planPayment(
      input({ amount: MAX_U64, utxos: [utxo(HASH_A, 0, MAX_U64)] }),
    )
    expect(maximum.outputs).toEqual([out(MAX_U64, RECIPIENT)])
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
      paymentError(() => planPayment(input({ amount: 1 as unknown as bigint })))
        .code,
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

  it.each(MALFORMED_PAYMENT_INPUTS)('rejects %s', (_name, overrides, code) => {
    expect(paymentError(() => planPayment(input(overrides))).code).toBe(code)
  })

  it.each(INVALID_PAYMENT_NETWORKS)(
    'rejects profile with %s',
    (_name, network) => {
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
    },
  )

  it('keeps planning deterministic for equal semantic inputs', () => {
    const first = planPayment(input())
    const second = planPayment(input())
    expect(second).toEqual(first)
    expect(second.fingerprint).toBe(first.fingerprint)
    expect(second.sighash).toEqual(first.sighash)
  })
})
