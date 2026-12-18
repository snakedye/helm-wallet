import { blake2s } from '@noble/hashes/blake2.js'
import * as ed from '@noble/ed25519'
import { describe, expect, it } from 'vitest'

import {
  TransactionError,
  computeSighash,
  computeTransactionHash,
  createOutput,
  signPayment,
  signTransaction,
} from '../../src/lib/helm/transaction'
import { toHex } from '../../src/lib/helm/hex'
import type {
  OrdinaryTransaction,
  Output,
  OutputId,
  Transaction,
} from '../../src/lib/helm/types'
import {
  ADDRESS_A,
  HASH_11,
  MAX_U64,
  OUTPOINT_1,
  OUTPOINT_2,
  OUTPUT_1,
  OUTPUT_2,
  OUTPUT_3,
  OUTPUT_MAX,
  PUBLIC_A,
  PUBLIC_B,
  SECRET_A_BYTES,
  SIGHASH_1,
  SIGHASH_2,
  SIGHASH_3,
  SIGNATURE_1,
  TXHASH_1,
  TXHASH_1_ONE_BYTE_COUNT,
  TXHASH_2,
  TXHASH_2_ONE_BYTE_COUNT,
  TXHASH_3,
  TXHASH_SIGNED_MULTI,
  concat,
  hexBytes,
  independentSighash,
  independentTransactionHash,
  outpointBytes,
  outputBytes,
  paymentPlan,
  signArgs,
  signedTransaction,
  txInput,
} from '../fixtures/helmTransaction'

describe('V1 output construction', () => {
  it('builds a version 1 output with 32-byte zero data and normalized commitment', () => {
    expect(createOutput(50000n, `0X${ADDRESS_A.toUpperCase()}`)).toEqual(
      OUTPUT_1,
    )
    expect(createOutput(50000n, ADDRESS_A, `0x${'00'.repeat(32)}`)).toEqual(
      OUTPUT_1,
    )
  })

  it('rejects amounts outside unsigned 64-bit range and malformed fields', () => {
    for (const amount of [-1n, MAX_U64 + 1n]) {
      expect(() => createOutput(amount, ADDRESS_A)).toThrow(TransactionError)
    }
    expect(() => createOutput(1 as unknown as bigint, ADDRESS_A)).toThrow(
      TransactionError,
    )
    expect(() => createOutput(1n, 'ab')).toThrow(TransactionError)
    expect(() => createOutput(1n, ADDRESS_A, '00')).toThrow(TransactionError)
  })
})

describe('Helm sighash', () => {
  it('hashes only ordered outpoints and ordered V1 outputs', () => {
    const actual = computeSighash([OUTPOINT_1], [OUTPUT_1])
    expect(toHex(actual)).toBe(SIGHASH_1)
    expect(actual).toEqual(independentSighash([OUTPOINT_1], [OUTPUT_1]))
  })

  it('contains no input/output counts, public keys, witness, or signatures', () => {
    const preimage = concat([outpointBytes(OUTPOINT_1), outputBytes(OUTPUT_1)])
    // 32-byte tx hash + 1-byte index + one 73-byte output, with no count prefixes.
    expect(preimage).toHaveLength(33 + 73)
    expect(blake2s(preimage, { dkLen: 32 })).toEqual(
      computeSighash([OUTPOINT_1], [OUTPUT_1]),
    )
  })

  it('is sensitive to multi-input ordering', () => {
    const forward = computeSighash(
      [OUTPOINT_1, OUTPOINT_2],
      [OUTPUT_2, OUTPUT_3],
    )
    const reversed = computeSighash(
      [OUTPOINT_2, OUTPOINT_1],
      [OUTPUT_2, OUTPUT_3],
    )
    expect(toHex(forward)).toBe(SIGHASH_2)
    expect(forward).toEqual(
      independentSighash([OUTPOINT_1, OUTPOINT_2], [OUTPUT_2, OUTPUT_3]),
    )
    expect(reversed).not.toEqual(forward)
  })

  it('is sensitive to output ordering and encodes the complete u64 amount', () => {
    const forward = computeSighash(
      [OUTPOINT_1, OUTPOINT_2],
      [OUTPUT_2, OUTPUT_3],
    )
    const reversed = computeSighash(
      [OUTPOINT_1, OUTPOINT_2],
      [OUTPUT_3, OUTPUT_2],
    )
    const maximum = computeSighash([OUTPOINT_1], [OUTPUT_MAX])
    expect(reversed).not.toEqual(forward)
    expect(toHex(maximum)).toBe(SIGHASH_3)
    expect(maximum).toEqual(independentSighash([OUTPOINT_1], [OUTPUT_MAX]))
  })

  it('hashes the empty transaction preimage when there are no inputs or outputs', () => {
    expect(computeSighash([], [])).toEqual(
      blake2s(new Uint8Array(), { dkLen: 32 }),
    )
  })

  it.each([-1, 256, 1.5])(
    'rejects malformed outpoint index %s with a typed error',
    (index) => {
      expect(() =>
        computeSighash([{ tx_hash: HASH_11, index }], [OUTPUT_1]),
      ).toThrow(TransactionError)
    },
  )

  it('rejects malformed outpoints and outputs with typed errors', () => {
    expect(() =>
      computeSighash([{ tx_hash: 'ab', index: 0 }], [OUTPUT_1]),
    ).toThrow(TransactionError)
    expect(() =>
      computeSighash(
        [OUTPOINT_1],
        [{ ...OUTPUT_1, version: 2 as unknown as 1 }],
      ),
    ).toThrow(TransactionError)
    expect(() =>
      computeSighash([OUTPOINT_1], [{ ...OUTPUT_1, amount: -1n }]),
    ).toThrow(TransactionError)
    expect(() =>
      computeSighash([OUTPOINT_1], [{ ...OUTPUT_1, data: '00' }]),
    ).toThrow(TransactionError)
    expect(() =>
      computeSighash([OUTPOINT_1], [{ ...OUTPUT_1, commitment: '0x' }]),
    ).toThrow(TransactionError)
  })
})

describe('Helm transaction hash', () => {
  it('matches the frozen eight-byte-count vector and excludes signatures', () => {
    const tx = signedTransaction()
    const first = computeTransactionHash(tx)
    const second = computeTransactionHash({
      ...tx,
      inputs: [txInput({ signature: 'cd'.repeat(64) })],
    })
    expect(toHex(first)).toBe(TXHASH_1)
    expect(second).toEqual(first)
    expect(first).toEqual(independentTransactionHash(tx))
  })

  it('differs from a one-byte count encoding', () => {
    const tx = signedTransaction()
    expect(toHex(computeTransactionHash(tx))).not.toBe(TXHASH_1_ONE_BYTE_COUNT)
    expect(toHex(independentTransactionHash(tx, 1))).toBe(
      TXHASH_1_ONE_BYTE_COUNT,
    )
  })

  it('includes witness bytes and public keys without signing them', () => {
    const base = signedTransaction()
    const withWitness = signedTransaction({
      inputs: [txInput({ witness: '00ff' })],
    })
    const withOtherKey = signedTransaction({
      inputs: [txInput({ public_key: PUBLIC_B })],
    })
    expect(computeTransactionHash(base)).not.toEqual(
      computeTransactionHash(withWitness),
    )
    expect(computeTransactionHash(base)).not.toEqual(
      computeTransactionHash(withOtherKey),
    )
    expect(computeTransactionHash(withWitness)).toEqual(
      independentTransactionHash(withWitness),
    )
  })

  it('preserves multi-input order and uses eight-byte counts', () => {
    const tx: Transaction = signedTransaction({
      inputs: [txInput(), txInput({ output_id: OUTPOINT_2, witness: '00ff' })],
      outputs: [OUTPUT_2, OUTPUT_3],
    })
    const reversed: Transaction = {
      ...tx,
      inputs: [tx.inputs[1], tx.inputs[0]],
    }
    expect(toHex(computeTransactionHash(tx))).toBe(TXHASH_2)
    expect(toHex(independentTransactionHash(tx, 1))).toBe(
      TXHASH_2_ONE_BYTE_COUNT,
    )
    expect(computeTransactionHash(tx)).toEqual(independentTransactionHash(tx))
    expect(computeTransactionHash(reversed)).not.toEqual(
      computeTransactionHash(tx),
    )
  })

  it('is sensitive to output order and encodes full-u64 amounts', () => {
    const tx = signedTransaction({ outputs: [OUTPUT_2, OUTPUT_3] })
    const reversed = { ...tx, outputs: [OUTPUT_3, OUTPUT_2] }
    const maximum = { ...tx, outputs: [OUTPUT_MAX] }
    expect(computeTransactionHash(reversed)).not.toEqual(
      computeTransactionHash(tx),
    )
    expect(toHex(computeTransactionHash(maximum))).toBe(TXHASH_3)
    expect(computeTransactionHash(maximum)).toEqual(
      independentTransactionHash(maximum),
    )
  })

  it.each([2, 3, 4, 255])(
    'hashes read-only ordinary outputs with version %s',
    (version) => {
      const tx: OrdinaryTransaction = {
        ...signedTransaction(),
        outputs: [{ ...OUTPUT_1, version }],
      }
      expect(computeTransactionHash(tx)).toEqual(independentTransactionHash(tx))
    },
  )

  it('hashes an empty transaction as two zero counts', () => {
    expect(computeTransactionHash({ inputs: [], outputs: [] })).toEqual(
      blake2s(new Uint8Array(16), { dkLen: 32 }),
    )
  })

  it.each([0, 256, -1, 1.5])(
    'rejects invalid output version %s with a typed error',
    (version) => {
      const tx = signedTransaction({
        outputs: [{ ...OUTPUT_1, version: version as unknown as 1 }],
      })
      expect(() => computeTransactionHash(tx)).toThrow(TransactionError)
    },
  )

  it('rejects malformed witnesses and output fields with typed errors', () => {
    const tx = signedTransaction()
    expect(() =>
      computeTransactionHash({ ...tx, inputs: [txInput({ witness: '0' })] }),
    ).toThrow(TransactionError)
    expect(() =>
      computeTransactionHash({
        ...tx,
        inputs: [txInput({ public_key: 'ab' })],
      }),
    ).toThrow(TransactionError)
    expect(() =>
      computeTransactionHash({
        ...tx,
        outputs: [{ ...OUTPUT_1, amount: MAX_U64 + 1n }],
      }),
    ).toThrow(TransactionError)
  })
})

describe('Ed25519 transaction signing', () => {
  it('signs the raw 32-byte sighash with the frozen deterministic signature', async () => {
    const signed = await signTransaction(signArgs())
    expect(signed.payload.inputs).toHaveLength(1)
    expect(signed.payload.inputs[0]).toEqual({
      output_id: OUTPOINT_1,
      public_key: PUBLIC_A,
      witness: '',
      signature: SIGNATURE_1,
    })
    expect(signed.payload.inputs[0].signature).toMatch(/^[0-9a-f]{128}$/)
    expect(signed.hash).toBe(TXHASH_1)
    expect(signed.hash).toBe(toHex(computeTransactionHash(signed.payload)))
    const signature = hexBytes(signed.payload.inputs[0].signature)
    const verified = await ed.verifyAsync(
      signature,
      computeSighash([OUTPOINT_1], [OUTPUT_1]),
      hexBytes(PUBLIC_A),
    )
    expect(verified).toBe(true)
  })

  it('produces identical signatures for repeated signing', async () => {
    const args = signArgs()
    const first = await signTransaction(args)
    const second = await signTransaction(args)
    expect(second).toEqual(first)
  })

  it('signs every input with the same key, empty witness, and identical digest', async () => {
    const outpoints = [OUTPOINT_1, OUTPOINT_2]
    const outputs = [OUTPUT_2, OUTPUT_3]
    const signed = await signTransaction(signArgs(outpoints, outputs))
    expect(signed.payload.inputs).toHaveLength(2)
    expect(signed.payload.inputs.map((input) => input.public_key)).toEqual([
      PUBLIC_A,
      PUBLIC_A,
    ])
    expect(signed.payload.inputs.map((input) => input.witness)).toEqual([
      '',
      '',
    ])
    expect(signed.payload.inputs[0].signature).toBe(
      signed.payload.inputs[1].signature,
    )
    expect(signed.hash).toBe(TXHASH_SIGNED_MULTI)
    const sighash = computeSighash(outpoints, outputs)
    for (const input of signed.payload.inputs) {
      expect(
        await ed.verifyAsync(
          hexBytes(input.signature),
          sighash,
          hexBytes(PUBLIC_A),
        ),
      ).toBe(true)
    }
  })

  it('detects tampering through sighash and signature verification', async () => {
    const signed = await signTransaction(signArgs())
    const signature = hexBytes(signed.payload.inputs[0].signature)
    const tamperedOutput: Output = { ...OUTPUT_1, amount: OUTPUT_1.amount + 1n }
    expect(computeSighash([OUTPOINT_1], [tamperedOutput])).not.toEqual(
      computeSighash([OUTPOINT_1], [OUTPUT_1]),
    )
    expect(
      await ed.verifyAsync(
        signature,
        computeSighash([OUTPOINT_1], [tamperedOutput]),
        hexBytes(PUBLIC_A),
      ),
    ).toBe(false)
  })

  it('signs an AW-005-style plan and rejects a mismatched frozen sighash', async () => {
    const outputs = [OUTPUT_2, OUTPUT_3]
    const plan = paymentPlan({
      selectedUtxos: [
        { id: OUTPOINT_1, output: OUTPUT_1 },
        { id: OUTPOINT_2, output: OUTPUT_2 },
      ],
      outputs,
      sighash: computeSighash([OUTPOINT_1, OUTPOINT_2], outputs),
    })
    const signed = await signPayment(plan, SECRET_A_BYTES)
    expect(signed.payload.inputs.map((input) => input.output_id)).toEqual([
      OUTPOINT_1,
      OUTPOINT_2,
    ])
    expect(signed.hash).toBe(TXHASH_SIGNED_MULTI)
    await expect(
      signPayment(
        { ...plan, sighash: computeSighash([OUTPOINT_1], [OUTPUT_1]) },
        SECRET_A_BYTES,
      ),
    ).rejects.toBeInstanceOf(TransactionError)
    await expect(
      signPayment(
        { ...plan, sighash: undefined as unknown as Uint8Array },
        SECRET_A_BYTES,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_SIGHASH' })
    const duplicateSelection = [
      { id: OUTPOINT_1, output: OUTPUT_1 },
      { id: OUTPOINT_1, output: OUTPUT_1 },
    ]
    await expect(
      signPayment(
        { ...plan, selectedUtxos: duplicateSelection },
        SECRET_A_BYTES,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      signPayment(
        {
          ...plan,
          selectedUtxos: [
            { id: OUTPOINT_1, output: { ...OUTPUT_1, amount: -1n } },
          ],
        },
        SECRET_A_BYTES,
      ),
    ).rejects.toBeInstanceOf(TransactionError)
  })

  it('accepts 255 inputs and rejects 256 before signing', async () => {
    const outpoints = Array.from({ length: 256 }, (_, index) => ({
      tx_hash: index.toString(16).padStart(64, '0'),
      index: 0,
    }))
    await expect(
      signTransaction(signArgs(outpoints.slice(0, 255))),
    ).resolves.toMatchObject({ payload: { inputs: expect.any(Array) } })
    await expect(signTransaction(signArgs(outpoints))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects malformed array arguments with typed errors', async () => {
    expect(() =>
      computeSighash(undefined as unknown as OutputId[], []),
    ).toThrow(TransactionError)
    await expect(
      signTransaction({
        outpoints: undefined as unknown as OutputId[],
        outputs: [],
        secretKey: SECRET_A_BYTES,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      signTransaction({
        outpoints: [OUTPOINT_1],
        outputs: undefined as unknown as Output[],
        secretKey: SECRET_A_BYTES,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it.each([0, 31, 33, 64])(
    'rejects a malformed %s-byte secret with a typed error',
    async (length) => {
      await expect(
        signTransaction({
          outpoints: [OUTPOINT_1],
          outputs: [OUTPUT_1],
          secretKey: new Uint8Array(length),
        }),
      ).rejects.toBeInstanceOf(TransactionError)
    },
  )

  it.each([-1, 256, 1.5])(
    'rejects outpoint index %s before signing',
    async (index) => {
      await expect(
        signTransaction({
          outpoints: [{ tx_hash: HASH_11, index }],
          outputs: [OUTPUT_1],
          secretKey: SECRET_A_BYTES,
        }),
      ).rejects.toBeInstanceOf(TransactionError)
    },
  )

  it('rejects invalid output amounts before signing', async () => {
    await expect(
      signTransaction({
        outpoints: [OUTPOINT_1],
        outputs: [{ ...OUTPUT_1, amount: MAX_U64 + 1n }],
        secretKey: SECRET_A_BYTES,
      }),
    ).rejects.toBeInstanceOf(TransactionError)
  })

  it.each([2, 4, 255])(
    'rejects unsupported output version %s in transaction and payment signing',
    async (version) => {
      const invalid = { ...OUTPUT_1, version: version as unknown as 1 }
      await expect(
        signTransaction(signArgs([OUTPOINT_1], [invalid])),
      ).rejects.toMatchObject({ code: 'INVALID_OUTPUT' })
      const plan = paymentPlan()
      await expect(
        signPayment({ ...plan, outputs: [invalid] }, SECRET_A_BYTES),
      ).rejects.toMatchObject({ code: 'INVALID_OUTPUT' })
    },
  )

  it('does not log secret material while rejecting malformed secrets', async () => {
    const secret = new Uint8Array(33).fill(0xab)
    const writes: unknown[][] = []
    const original = {
      log: console.log,
      warn: console.warn,
      error: console.error,
    }
    console.log = (...args: unknown[]) => writes.push(args)
    console.warn = (...args: unknown[]) => writes.push(args)
    console.error = (...args: unknown[]) => writes.push(args)
    try {
      await expect(
        signTransaction({
          outpoints: [OUTPOINT_1],
          outputs: [OUTPUT_1],
          secretKey: secret,
        }),
      ).rejects.toBeInstanceOf(TransactionError)
    } finally {
      console.log = original.log
      console.warn = original.warn
      console.error = original.error
    }
    expect(writes).toHaveLength(0)
  })
})
