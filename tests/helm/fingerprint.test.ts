import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  PaymentError,
  planPayment,
  type PlanPaymentInput,
} from '../../src/lib/helm/payment'
import {
  createFingerprintPayload,
  planFingerprint,
  planFingerprintSync,
  type FingerprintPayload,
} from '../../src/lib/helm/fingerprint'
import { normalizeNodeProfile } from '../../src/lib/helm/profile'
import type { NodeProfile, OutputEntry } from '../../src/lib/helm/types'

const SENDER = '4c90483fcf4168c6b9716a3d4e50745883efaaeb52eef9e33105eac0353f9862'
const RECIPIENT = '3d1a7e2116dd25f2c44fb4bb4845cb016ed53a9c6a90962c59f663dedaa123eb'
const ZERO32 = '00'.repeat(32)
const HASH_A = '11'.repeat(32)
const HASH_B = '22'.repeat(32)
const PILOT_NETWORK = '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296'
const PILOT_GENESIS = 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc'

const PROFILE: NodeProfile = {
  id: 'node-local',
  name: 'Café Node',
  baseUrl: 'https://node.example.test',
  networkLabel: 'Testnet',
  dedicated: true,
  network: {
    networkId: PILOT_NETWORK,
    genesisHash: PILOT_GENESIS,
  },
}

interface FixtureUtxo {
  id: { tx_hash: string; index: number }
  output: {
    version: 1
    amount: string
    data: string
    commitment: string
  }
}

interface FixtureInput {
  accountId: string
  senderAddress: string
  recipient: string
  amount: string
  nodeProfile: NodeProfile
  utxos: FixtureUtxo[]
}

interface FixtureVector {
  name: string
  description: string
  expectFingerprint: string
  input: FixtureInput
}

interface FixtureFile {
  version: string
  description: string
  vectors: FixtureVector[]
}

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), 'tests/fixtures/plan-fingerprints.json'), 'utf8'),
) as FixtureFile

function toPlanInput(value: FixtureInput): PlanPaymentInput {
  const utxos: OutputEntry[] = value.utxos.map((entry) => ({
    id: { tx_hash: entry.id.tx_hash, index: entry.id.index },
    output: {
      version: entry.output.version,
      amount: BigInt(entry.output.amount),
      data: entry.output.data,
      commitment: entry.output.commitment,
    },
  }))

  return {
    accountId: value.accountId,
    nodeProfile: value.nodeProfile,
    senderAddress: value.senderAddress,
    recipient: value.recipient,
    amount: BigInt(value.amount),
    utxos,
  }
}

function baseInput(overrides: Partial<PlanPaymentInput> = {}): PlanPaymentInput {
  return {
    accountId: 'acct-001',
    nodeProfile: PROFILE,
    senderAddress: SENDER,
    recipient: RECIPIENT,
    amount: 100000n,
    utxos: [
      {
        id: { tx_hash: HASH_A, index: 0 },
        output: { version: 1, amount: 60000n, data: ZERO32, commitment: SENDER },
      },
      {
        id: { tx_hash: HASH_B, index: 1 },
        output: { version: 1, amount: 70000n, data: ZERO32, commitment: SENDER },
      },
    ],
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

function payloadFor(value: PlanPaymentInput): FingerprintPayload {
  const plan = planPayment(value)
  return createFingerprintPayload({
    accountId: plan.accountId,
    senderAddress: value.senderAddress,
    nodeProfile: plan.nodeProfile,
    recipient: plan.recipient,
    amount: plan.amount,
    fee: plan.fee,
    selectedUtxos: plan.selectedUtxos,
    outputs: plan.outputs,
    sighash: plan.sighash,
  })
}

describe('node profile normalization', () => {
  it('trims and NFC-normalizes display strings while preserving id, dedicated, and binding', () => {
    const raw = {
      id: ' node-local ',
      name: '  Cafe\u0301 Node  ',
      baseUrl: '  https://e\u0301xample.test///  ',
      networkLabel: '  Re\u0301seau Test  ',
      dedicated: true,
      network: {
        networkId: PILOT_NETWORK,
        genesisHash: PILOT_GENESIS,
      },
    }
    const normalized = normalizeNodeProfile(raw)

    expect(normalized).toEqual({
      id: ' node-local ',
      name: 'Café Node',
      baseUrl: 'https://éxample.test',
      networkLabel: 'Réseau Test',
      dedicated: true,
      network: {
        networkId: PILOT_NETWORK,
        genesisHash: PILOT_GENESIS,
      },
    })
    expect(raw.name).toBe('  Cafe\u0301 Node  ')
    expect(raw.baseUrl).toBe('  https://e\u0301xample.test///  ')

    const first = normalizeNodeProfile(normalized)
    expect(first).toEqual(normalized)
  })

  it('keeps an unbound profile loadable for later network enrollment', () => {
    const unbound = {
      id: PROFILE.id,
      name: PROFILE.name,
      baseUrl: PROFILE.baseUrl,
      networkLabel: PROFILE.networkLabel,
      dedicated: PROFILE.dedicated,
    }
    expect(normalizeNodeProfile(unbound)).toEqual(unbound)
  })

  it.each([
    ['non-object', 1],
    ['missing id', { ...PROFILE, id: undefined }],
    ['blank id', { ...PROFILE, id: '   ' }],
    ['blank name', { ...PROFILE, name: '   ' }],
    ['blank base URL', { ...PROFILE, baseUrl: ' / ' }],
    ['blank label', { ...PROFILE, networkLabel: '' }],
    ['non-boolean dedicated', { ...PROFILE, dedicated: 'true' }],
    ['non-object network', { ...PROFILE, network: 'pilot' }],
    ['missing networkId', { ...PROFILE, network: { genesisHash: PILOT_GENESIS } }],
    ['extra network field', {
      ...PROFILE,
      network: {
        networkId: PILOT_NETWORK,
        genesisHash: PILOT_GENESIS,
        extra: true,
      },
    }],
    ['uppercase networkId', {
      ...PROFILE,
      network: { networkId: PILOT_NETWORK.toUpperCase(), genesisHash: PILOT_GENESIS },
    }],
    ['short genesisHash', {
      ...PROFILE,
      network: { networkId: PILOT_NETWORK, genesisHash: PILOT_GENESIS.slice(2) },
    }],
  ])('rejects %s profiles with INVALID_PROFILE', (_label, value) => {
    expect(
      paymentError(() => normalizeNodeProfile(value as unknown as NodeProfile)).code,
    ).toBe('INVALID_PROFILE')
  })
})

describe('plan fingerprint payload', () => {
  it('matches the exact versioned schema with decimal strings and ordered fields', () => {
    const value = baseInput()
    const plan = planPayment(value)
    const payload = payloadFor(value)

    expect(payload).toEqual({
      version: 'helm-wallet-plan/v2',
      accountId: 'acct-001',
      senderAddress: SENDER,
      nodeProfile: PROFILE,
      recipient: RECIPIENT,
      amount: '100000',
      fee: '0',
      inputs: [
        {
          id: { tx_hash: HASH_A, index: 0 },
          output: { version: 1, amount: '60000', data: ZERO32, commitment: SENDER },
        },
        {
          id: { tx_hash: HASH_B, index: 1 },
          output: { version: 1, amount: '70000', data: ZERO32, commitment: SENDER },
        },
      ],
      outputs: [
        { version: 1, amount: '100000', data: ZERO32, commitment: RECIPIENT },
        { version: 1, amount: '30000', data: ZERO32, commitment: SENDER },
      ],
      sighash: payload.sighash,
    })
    expect(payload.sighash).toMatch(/^[0-9a-f]{64}$/)
    expect(payload).toEqual(
      createFingerprintPayload({
        accountId: plan.accountId,
        senderAddress: SENDER,
        nodeProfile: plan.nodeProfile,
        recipient: plan.recipient,
        amount: plan.amount,
        fee: plan.fee,
        selectedUtxos: plan.selectedUtxos,
        outputs: plan.outputs,
        sighash: plan.sighash,
      }),
    )
  })

  it('computes the same digest synchronously and through WebCrypto', async () => {
    const payload = payloadFor(baseInput())
    const plan = planPayment(baseInput())
    const first = await planFingerprint(payload)
    const second = await planFingerprint(payload)

    expect(first).toBe(planFingerprintSync(payload))
    expect(first).toBe(plan.fingerprint)
    expect(second).toBe(first)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects malformed fingerprint payloads with a typed error', async () => {
    const payload = payloadFor(baseInput())

    expect(
      paymentError(() =>
        planFingerprintSync({ ...payload, version: 'v1' as 'helm-wallet-plan/v2' }),
      ).code,
    ).toBe('INVALID_FINGERPRINT')
    expect(
      paymentError(() => planFingerprintSync({ ...payload, amount: '01' })).code,
    ).toBe('INVALID_FINGERPRINT')
    expect(
      paymentError(() => planFingerprintSync({ ...payload, fee: '01' })).code,
    ).toBe('INVALID_FINGERPRINT')
    expect(
      paymentError(() => planFingerprintSync({ ...payload, fee: '-1' })).code,
    ).toBe('INVALID_FINGERPRINT')
    expect(
      paymentError(() => planFingerprintSync({ ...payload, sighash: 'ab' })).code,
    ).toBe('INVALID_FINGERPRINT')
    expect(
      paymentError(() =>
        planFingerprintSync({
          ...payload,
          nodeProfile: { ...payload.nodeProfile, network: undefined } as never,
        }),
      ).code,
    ).toBe('INVALID_FINGERPRINT')

    await expect(
      planFingerprint({ ...payload, version: 'v1' as 'helm-wallet-plan/v2' }),
    ).rejects.toMatchObject({ code: 'INVALID_FINGERPRINT' })
  })
})

describe('checked-in fingerprint vectors', () => {
  it('validates the fixture version and baseline semantic stability', () => {
    expect(fixture.version).toBe('helm-wallet-plan/v2')

    const baseline = fixture.vectors.find((vector) => vector.name === 'baseline')
    const identical = fixture.vectors.find(
      (vector) => vector.name === 'identical-semantics',
    )
    expect(baseline).toBeDefined()
    expect(identical).toBeDefined()
    expect(identical?.expectFingerprint).toBe(baseline?.expectFingerprint)
  })

  it.each(fixture.vectors.map((vector) => [vector.name, vector] as const))(
    'reproduces the %s vector',
    (_name, vector) => {
      const plan = planPayment(toPlanInput(vector.input))

      expect(plan.fingerprint).toBe(vector.expectFingerprint)
    },
  )

  it('reproduces every vector through the WebCrypto digest', async () => {
    for (const vector of fixture.vectors) {
      const input = toPlanInput(vector.input)

      expect(await planFingerprint(payloadFor(input))).toBe(
        vector.expectFingerprint,
      )
    }
  })

  it('keeps every mutation distinct from the baseline', () => {
    const baseline = fixture.vectors.find((vector) => vector.name === 'baseline')
    expect(baseline).toBeDefined()

    for (const vector of fixture.vectors) {
      if (vector.name === 'baseline' || vector.name === 'identical-semantics') {
        continue
      }
      expect(vector.expectFingerprint).not.toBe(baseline?.expectFingerprint)
      expect(planPayment(toPlanInput(vector.input)).fingerprint).toBe(
        vector.expectFingerprint,
      )
    }
  })

  it('changes the digest when only UTXO ordering changes', () => {
    const forward = planPayment(baseInput())
    const reversed = planPayment(
      baseInput({ utxos: [...baseInput().utxos].reverse() }),
    )

    expect(reversed.selectedUtxos.map((entry) => entry.id.tx_hash)).toEqual([
      HASH_B,
      HASH_A,
    ])
    expect(reversed.outputs).toEqual(forward.outputs)
    expect(reversed.fingerprint).not.toBe(forward.fingerprint)
    expect(reversed.sighash).not.toEqual(forward.sighash)
  })
})
