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
  OrdinaryOutput,
  OrdinaryTransaction,
  Output,
  OutputId,
  Transaction,
} from '../../src/lib/helm/types'

// Frozen with Python hashlib.blake2s; signatures frozen with OpenSSL Ed25519.
const SECRET_A = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
const PUBLIC_A = '03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8'
const PUBLIC_B = '76a1592044a6e4f511265bca73a604d90b0529d1df602be30a19a9257660d1f5'
const ADDRESS_A = '4c90483fcf4168c6b9716a3d4e50745883efaaeb52eef9e33105eac0353f9862'
const ADDRESS_B = '3d1a7e2116dd25f2c44fb4bb4845cb016ed53a9c6a90962c59f663dedaa123eb'
const HASH_11 = '11'.repeat(32)
const HASH_22 = '22'.repeat(32)
const ZERO32 = '00'.repeat(32)
const SIGNATURE_A = 'ab'.repeat(64)
const SIGHASH_1 = '42a93636d9f7b1a7c02df281a2bcfb14d800fb9882c3d75417e5d2c45430c412'
const SIGHASH_2 = '8672fb0d39526c084dcecb0e9804375a0095239b27e2bb85fc13f639658f5b29'
const SIGHASH_3 = '009d60ca5b9ae5008df886d581cc7cfbcac60aca4d22ff95bfbb8dd34fe58e89'
const SIGNATURE_1 =
  'fccb74ea074b4b79942a44dc00f1525b3aaa82441b62a418004a71ed3069be5fa29a256b494485a9484099ced33632ea477335b8760029ffaacc072de8283c01'
const TXHASH_1 = 'e65586fa4d27463f3433f35c3a50005f5fccc0e8861bbc15ec0646722d41593b'
const TXHASH_1_ONE_BYTE_COUNT = 'a721caccb33aca0cf61050557d542ce63d56bcf8870954f8f0a2419ac00fc995'
const TXHASH_2 = '1ee7a0d1931250c3f2a6f8db4b325b92ed68dd4321925c860fd3f9c846b972d4'
const TXHASH_2_ONE_BYTE_COUNT = '6b28fff5424b29f53252365dcc6a1bb9acbff75bf397ce25c9a0b4e2c0c30d77'
const TXHASH_SIGNED_MULTI =
  '2c63623fddc5b7f72aed97d4f1f48dc7cf92f781f3c06eaf7324372fd3db2973'
const TXHASH_3 = '0906071cb33b1b146b5e36a5b6a1f879c6f934258f199bfbcd817823c4318463'
const MAX_U64 = 18446744073709551615n

const OUTPOINT_1: OutputId = { tx_hash: HASH_11, index: 3 }
const OUTPOINT_2: OutputId = { tx_hash: HASH_22, index: 255 }
const OUTPUT_1: Output = { version: 1, amount: 50000n, data: ZERO32, commitment: ADDRESS_A }
const OUTPUT_2: Output = { version: 1, amount: 70000n, data: ZERO32, commitment: ADDRESS_B }
const OUTPUT_3: Output = { version: 1, amount: 12345n, data: ZERO32, commitment: ADDRESS_A }
const OUTPUT_MAX: Output = {
  version: 1,
  amount: MAX_U64,
  data: ZERO32,
  commitment: ADDRESS_B,
}

function hexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

function be64(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8)
  let remaining = value
  for (let index = 7; index >= 0; index -= 1) {
    bytes[index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return bytes
}

function countBytes(value: number, width = 8): Uint8Array {
  const bytes = new Uint8Array(width)
  let remaining = value
  for (let index = width - 1; index >= 0; index -= 1) {
    bytes[index] = remaining & 0xff
    remaining = Math.floor(remaining / 256)
  }
  return bytes
}

function outpointBytes(id: OutputId): Uint8Array {
  return concat([hexBytes(id.tx_hash), Uint8Array.of(id.index)])
}

function outputBytes(output: Output | OrdinaryOutput): Uint8Array {
  return concat([
    Uint8Array.of(output.version),
    be64(output.amount),
    hexBytes(output.data),
    hexBytes(output.commitment),
  ])
}

function independentSighash(outpoints: OutputId[], outputs: Output[]): Uint8Array {
  const parts: Uint8Array[] = []
  for (const outpoint of outpoints) {
    parts.push(outpointBytes(outpoint))
  }
  for (const output of outputs) {
    parts.push(outputBytes(output))
  }
  return blake2s(concat(parts), { dkLen: 32 })
}

function independentTransactionHash(
  tx: Transaction | OrdinaryTransaction,
  countWidth = 8,
): Uint8Array {
  const parts: Uint8Array[] = [countBytes(tx.inputs.length, countWidth)]
  for (const input of tx.inputs) {
    parts.push(outpointBytes(input.output_id))
    parts.push(hexBytes(input.witness))
    parts.push(hexBytes(input.public_key))
  }
  parts.push(countBytes(tx.outputs.length, countWidth))
  for (const output of tx.outputs) {
    parts.push(outputBytes(output))
  }
  return blake2s(concat(parts), { dkLen: 32 })
}

function signedTransaction(): Transaction {
  return {
    inputs: [
      {
        output_id: OUTPOINT_1,
        public_key: PUBLIC_A,
        witness: '',
        signature: SIGNATURE_A,
      },
    ],
    outputs: [OUTPUT_1],
  }
}

describe('V1 output construction', () => {
  it('builds a version 1 output with 32-byte zero data and normalized commitment', () => {
    const output = createOutput(50000n, `0X${ADDRESS_A.toUpperCase()}`)

    expect(output).toEqual(OUTPUT_1)
    expect(createOutput(50000n, ADDRESS_A, `0x${'00'.repeat(32)}`)).toEqual(OUTPUT_1)
  })

  it('rejects amounts outside unsigned 64-bit range and malformed fields', () => {
    for (const amount of [-1n, MAX_U64 + 1n]) {
      expect(() => createOutput(amount, ADDRESS_A)).toThrow(TransactionError)
    }
    expect(() => createOutput(1 as unknown as bigint, ADDRESS_A)).toThrow(TransactionError)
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
    const preimage = concat([
      outpointBytes(OUTPOINT_1),
      outputBytes(OUTPUT_1),
    ])

    // 32-byte tx hash + 1-byte index + one 73-byte output, with no count prefixes.
    expect(preimage).toHaveLength(33 + 73)
    expect(blake2s(preimage, { dkLen: 32 })).toEqual(computeSighash([OUTPOINT_1], [OUTPUT_1]))
  })

  it('is sensitive to multi-input ordering', () => {
    const forward = computeSighash([OUTPOINT_1, OUTPOINT_2], [OUTPUT_2, OUTPUT_3])
    const reversed = computeSighash([OUTPOINT_2, OUTPOINT_1], [OUTPUT_2, OUTPUT_3])

    expect(toHex(forward)).toBe(SIGHASH_2)
    expect(forward).toEqual(independentSighash([OUTPOINT_1, OUTPOINT_2], [OUTPUT_2, OUTPUT_3]))
    expect(reversed).not.toEqual(forward)
  })

  it('is sensitive to output ordering and encodes the complete u64 amount', () => {
    const forward = computeSighash([OUTPOINT_1, OUTPOINT_2], [OUTPUT_2, OUTPUT_3])
    const reversed = computeSighash([OUTPOINT_1, OUTPOINT_2], [OUTPUT_3, OUTPUT_2])
    const maximum = computeSighash([OUTPOINT_1], [OUTPUT_MAX])

    expect(reversed).not.toEqual(forward)
    expect(toHex(maximum)).toBe(SIGHASH_3)
    expect(maximum).toEqual(independentSighash([OUTPOINT_1], [OUTPUT_MAX]))
  })

  it('hashes the empty transaction preimage when there are no inputs or outputs', () => {
    expect(computeSighash([], [])).toEqual(blake2s(new Uint8Array(), { dkLen: 32 }))
  })

  it('rejects malformed outpoints and outputs with typed errors', () => {
    expect(() => computeSighash([{ tx_hash: 'ab', index: 0 }], [OUTPUT_1])).toThrow(TransactionError)
    for (const index of [-1, 256, 1.5]) {
      expect(() => computeSighash([{ tx_hash: HASH_11, index }], [OUTPUT_1])).toThrow(
        TransactionError,
      )
    }
    expect(() =>
      computeSighash([OUTPOINT_1], [{ ...OUTPUT_1, version: 2 as unknown as 1 }]),
    ).toThrow(TransactionError)
    expect(() => computeSighash([OUTPOINT_1], [{ ...OUTPUT_1, amount: -1n }])).toThrow(
      TransactionError,
    )
    expect(() => computeSighash([OUTPOINT_1], [{ ...OUTPUT_1, data: '00' }])).toThrow(
      TransactionError,
    )
    expect(() => computeSighash([OUTPOINT_1], [{ ...OUTPUT_1, commitment: '0x' }])).toThrow(
      TransactionError,
    )
  })
})

describe('Helm transaction hash', () => {
  it('matches the frozen eight-byte-count vector and excludes signatures', () => {
    const tx = signedTransaction()
    const first = computeTransactionHash(tx)
    const second = computeTransactionHash({
      ...tx,
      inputs: [{ ...tx.inputs[0], signature: 'cd'.repeat(64) }],
    })

    expect(toHex(first)).toBe(TXHASH_1)
    expect(second).toEqual(first)
    expect(first).toEqual(independentTransactionHash(tx))
  })

  it('differs from a one-byte count encoding', () => {
    const tx = signedTransaction()

    expect(toHex(computeTransactionHash(tx))).not.toBe(TXHASH_1_ONE_BYTE_COUNT)
    expect(toHex(independentTransactionHash(tx, 1))).toBe(TXHASH_1_ONE_BYTE_COUNT)
  })

  it('includes witness bytes and public keys without signing them', () => {
    const base = signedTransaction()
    const withWitness: Transaction = {
      ...base,
      inputs: [{ ...base.inputs[0], witness: '00ff' }],
    }
    const withOtherKey: Transaction = {
      ...base,
      inputs: [{ ...base.inputs[0], public_key: PUBLIC_B }],
    }

    expect(computeTransactionHash(base)).not.toEqual(computeTransactionHash(withWitness))
    expect(computeTransactionHash(base)).not.toEqual(computeTransactionHash(withOtherKey))
    expect(computeTransactionHash(withWitness)).toEqual(independentTransactionHash(withWitness))
  })

  it('preserves multi-input order and uses eight-byte counts', () => {
    const tx: Transaction = {
      inputs: [
        {
          output_id: OUTPOINT_1,
          public_key: PUBLIC_A,
          witness: '',
          signature: SIGNATURE_A,
        },
        {
          output_id: OUTPOINT_2,
          public_key: PUBLIC_A,
          witness: '00ff',
          signature: SIGNATURE_A,
        },
      ],
      outputs: [OUTPUT_2, OUTPUT_3],
    }
    const reversed: Transaction = { ...tx, inputs: [tx.inputs[1], tx.inputs[0]] }

    expect(toHex(computeTransactionHash(tx))).toBe(TXHASH_2)
    expect(toHex(independentTransactionHash(tx, 1))).toBe(TXHASH_2_ONE_BYTE_COUNT)
    expect(computeTransactionHash(tx)).toEqual(independentTransactionHash(tx))
    expect(computeTransactionHash(reversed)).not.toEqual(computeTransactionHash(tx))
  })

  it('is sensitive to output order and encodes full-u64 amounts', () => {
    const tx: Transaction = {
      inputs: [
        { output_id: OUTPOINT_1, public_key: PUBLIC_A, witness: '', signature: SIGNATURE_A },
      ],
      outputs: [OUTPUT_2, OUTPUT_3],
    }
    const reversed: Transaction = { ...tx, outputs: [OUTPUT_3, OUTPUT_2] }
    const maximum: Transaction = { ...tx, outputs: [OUTPUT_MAX] }

    expect(computeTransactionHash(reversed)).not.toEqual(computeTransactionHash(tx))
    expect(toHex(computeTransactionHash(maximum))).toBe(TXHASH_3)
    expect(computeTransactionHash(maximum)).toEqual(independentTransactionHash(maximum))
  })

  it('hashes read-only ordinary outputs with versions above V1', () => {
    for (const version of [2, 3, 4, 255]) {
      const tx: OrdinaryTransaction = {
        ...signedTransaction(),
        outputs: [{ ...OUTPUT_1, version }],
      }
      expect(computeTransactionHash(tx)).toEqual(independentTransactionHash(tx))
    }
  })

  it('hashes an empty transaction as two zero counts', () => {
    const hash = computeTransactionHash({ inputs: [], outputs: [] })

    expect(hash).toEqual(blake2s(new Uint8Array(16), { dkLen: 32 }))
  })

  it('rejects malformed witnesses and output fields with typed errors', () => {
    const tx = signedTransaction()

    expect(() =>
      computeTransactionHash({
        ...tx,
        inputs: [{ ...tx.inputs[0], witness: '0' }],
      }),
    ).toThrow(TransactionError)
    expect(() =>
      computeTransactionHash({
        ...tx,
        inputs: [{ ...tx.inputs[0], public_key: 'ab' }],
      }),
    ).toThrow(TransactionError)
    expect(() =>
      computeTransactionHash({
        ...tx,
        outputs: [{ ...tx.outputs[0], amount: MAX_U64 + 1n }],
      }),
    ).toThrow(TransactionError)
    for (const version of [0, 256, -1, 1.5]) {
      expect(() =>
        computeTransactionHash({
          ...tx,
          outputs: [{ ...tx.outputs[0], version }],
        }),
      ).toThrow(TransactionError)
    }
  })
})

describe('Ed25519 transaction signing', () => {
  it('signs the raw 32-byte sighash with the frozen deterministic signature', async () => {
    const signed = await signTransaction({
      outpoints: [OUTPOINT_1],
      outputs: [OUTPUT_1],
      secretKey: hexBytes(SECRET_A),
    })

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
    const verified = await ed.verifyAsync(signature, computeSighash([OUTPOINT_1], [OUTPUT_1]), hexBytes(PUBLIC_A))
    expect(verified).toBe(true)
  })

  it('produces identical signatures for repeated signing', async () => {
    const first = await signTransaction({
      outpoints: [OUTPOINT_1],
      outputs: [OUTPUT_1],
      secretKey: hexBytes(SECRET_A),
    })
    const second = await signTransaction({
      outpoints: [OUTPOINT_1],
      outputs: [OUTPUT_1],
      secretKey: hexBytes(SECRET_A),
    })

    expect(second).toEqual(first)
  })

  it('signs every input with the same key, empty witness, and identical digest', async () => {
    const outpoints = [OUTPOINT_1, OUTPOINT_2]
    const outputs = [OUTPUT_2, OUTPUT_3]
    const signed = await signTransaction({
      outpoints,
      outputs,
      secretKey: hexBytes(SECRET_A),
    })

    expect(signed.payload.inputs).toHaveLength(2)
    expect(signed.payload.inputs.map((input) => input.public_key)).toEqual([PUBLIC_A, PUBLIC_A])
    expect(signed.payload.inputs.map((input) => input.witness)).toEqual(['', ''])
    expect(signed.payload.inputs[0].signature).toBe(signed.payload.inputs[1].signature)
    expect(signed.hash).toBe(TXHASH_SIGNED_MULTI)

    const sighash = computeSighash(outpoints, outputs)
    for (const input of signed.payload.inputs) {
      expect(await ed.verifyAsync(hexBytes(input.signature), sighash, hexBytes(PUBLIC_A))).toBe(
        true,
      )
    }
  })

  it('detects tampering through sighash and signature verification', async () => {
    const signed = await signTransaction({
      outpoints: [OUTPOINT_1],
      outputs: [OUTPUT_1],
      secretKey: hexBytes(SECRET_A),
    })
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
    const plan = {
      selectedUtxos: [
        { id: OUTPOINT_1, output: OUTPUT_1 },
        { id: OUTPOINT_2, output: OUTPUT_2 },
      ],
      outputs,
      sighash: computeSighash([OUTPOINT_1, OUTPOINT_2], outputs),
    }

    const signed = await signPayment(plan, hexBytes(SECRET_A))
    expect(signed.payload.inputs.map((input) => input.output_id)).toEqual([
      OUTPOINT_1,
      OUTPOINT_2,
    ])
    expect(signed.hash).toBe(TXHASH_SIGNED_MULTI)

    await expect(
      signPayment({ ...plan, sighash: computeSighash([OUTPOINT_1], [OUTPUT_1]) }, hexBytes(SECRET_A)),
    ).rejects.toBeInstanceOf(TransactionError)

    await expect(
      signPayment({ ...plan, sighash: undefined as unknown as Uint8Array }, hexBytes(SECRET_A)),
    ).rejects.toMatchObject({ code: 'INVALID_SIGHASH' })

    await expect(
      signPayment(
        {
          ...plan,
          selectedUtxos: [
            { id: OUTPOINT_1, output: OUTPUT_1 },
            { id: OUTPOINT_1, output: OUTPUT_1 },
          ],
        },
        hexBytes(SECRET_A),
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
        hexBytes(SECRET_A),
      ),
    ).rejects.toBeInstanceOf(TransactionError)
  })

  it('accepts 255 inputs and rejects 256 before signing', async () => {
    const outpoints = Array.from({ length: 256 }, (_, index) => ({
      tx_hash: index.toString(16).padStart(64, '0'),
      index: 0,
    }))

    await expect(
      signTransaction({
        outpoints: outpoints.slice(0, 255),
        outputs: [OUTPUT_1],
        secretKey: hexBytes(SECRET_A),
      }),
    ).resolves.toMatchObject({ payload: { inputs: expect.any(Array) } })

    await expect(
      signTransaction({
        outpoints,
        outputs: [OUTPUT_1],
        secretKey: hexBytes(SECRET_A),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('rejects malformed array arguments with typed errors', async () => {
    expect(() =>
      computeSighash(undefined as unknown as OutputId[], []),
    ).toThrow(TransactionError)
    await expect(
      signTransaction({
        outpoints: undefined as unknown as OutputId[],
        outputs: [],
        secretKey: hexBytes(SECRET_A),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      signTransaction({
        outpoints: [OUTPOINT_1],
        outputs: undefined as unknown as Output[],
        secretKey: hexBytes(SECRET_A),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('rejects malformed secrets and invalid output fields with typed errors', async () => {
    for (const length of [0, 31, 33, 64]) {
      await expect(
        signTransaction({
          outpoints: [OUTPOINT_1],
          outputs: [OUTPUT_1],
          secretKey: new Uint8Array(length),
        }),
      ).rejects.toBeInstanceOf(TransactionError)
    }

    for (const index of [-1, 256, 1.5]) {
      await expect(
        signTransaction({
          outpoints: [{ tx_hash: HASH_11, index }],
          outputs: [OUTPUT_1],
          secretKey: hexBytes(SECRET_A),
        }),
      ).rejects.toBeInstanceOf(TransactionError)
    }

    await expect(
      signTransaction({
        outpoints: [OUTPOINT_1],
        outputs: [{ ...OUTPUT_1, amount: MAX_U64 + 1n }],
        secretKey: hexBytes(SECRET_A),
      }),
    ).rejects.toBeInstanceOf(TransactionError)

    for (const version of [2, 4, 255]) {
      await expect(
        signTransaction({
          outpoints: [OUTPOINT_1],
          outputs: [{ ...OUTPUT_1, version: version as unknown as 1 }],
          secretKey: hexBytes(SECRET_A),
        }),
      ).rejects.toMatchObject({ code: 'INVALID_OUTPUT' })
    }

    const plan = {
      selectedUtxos: [{ id: OUTPOINT_1, output: OUTPUT_1 }],
      outputs: [OUTPUT_1],
      sighash: computeSighash([OUTPOINT_1], [OUTPUT_1]),
    }
    for (const version of [2, 4, 255]) {
      await expect(
        signPayment(
          {
            ...plan,
            outputs: [{ ...OUTPUT_1, version: version as unknown as 1 }],
          },
          hexBytes(SECRET_A),
        ),
      ).rejects.toMatchObject({ code: 'INVALID_OUTPUT' })
    }
  })

  it('does not log secret material while rejecting malformed secrets', async () => {
    const secret = new Uint8Array(33).fill(0xab)
    const writes: unknown[][] = []
    const original = { log: console.log, warn: console.warn, error: console.error }
    console.log = (...args: unknown[]) => writes.push(args)
    console.warn = (...args: unknown[]) => writes.push(args)
    console.error = (...args: unknown[]) => writes.push(args)

    try {
      await expect(
        signTransaction({ outpoints: [OUTPOINT_1], outputs: [OUTPUT_1], secretKey: secret }),
      ).rejects.toBeInstanceOf(TransactionError)
    } finally {
      console.log = original.log
      console.warn = original.warn
      console.error = original.error
    }

    expect(writes).toHaveLength(0)
  })
})
