import { describe, expect, it } from 'vitest'
import { PaymentError, planPayment } from '../../src/lib/helm/payment'
import {
  createFingerprintPayload,
  planFingerprint,
  planFingerprintSync,
} from '../../src/lib/helm/fingerprint'
import { normalizeNodeProfile } from '../../src/lib/helm/profile'
import type { NodeProfile } from '../../src/lib/helm/types'
import {
  HASH_A,
  HASH_B,
  PILOT_GENESIS,
  PILOT_NETWORK,
  PROFILE,
  RECIPIENT,
  SENDER,
  ZERO32,
  baseFingerprintPayload,
  basePlanInput,
  baselineFingerprintVector,
  distinctFingerprintVectors,
  fingerprintFixture,
  fingerprintPayloadFor,
  identicalFingerprintVector,
  invalidProfileCases,
  malformedFingerprintPayloadCases,
  toPlanInput,
} from '../fixtures/helmCodecScenario'

function planErrorCode(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(PaymentError)
    return (error as PaymentError).code
  }
  throw new Error('expected a PaymentError')
}

describe('node profile normalization', () => {
  it('trims and NFC-normalizes display strings while preserving id, dedicated, and binding', () => {
    const raw = {
      id: ' node-local ',
      name: '  Cafe\u0301 Node  ',
      baseUrl: '  https://e\u0301xample.test///  ',
      networkLabel: '  Re\u0301seau Test  ',
      dedicated: true,
      network: { networkId: PILOT_NETWORK, genesisHash: PILOT_GENESIS },
    }
    const normalized = normalizeNodeProfile(raw)
    expect(normalized).toEqual({
      id: ' node-local ',
      name: 'Café Node',
      baseUrl: 'https://éxample.test',
      networkLabel: 'Réseau Test',
      dedicated: true,
      network: { networkId: PILOT_NETWORK, genesisHash: PILOT_GENESIS },
    })
    expect([raw.name, raw.baseUrl, normalizeNodeProfile(normalized)]).toEqual([
      '  Cafe\u0301 Node  ',
      '  https://e\u0301xample.test///  ',
      normalized,
    ])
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
  it.each(invalidProfileCases)(
    'rejects %s profiles with INVALID_PROFILE',
    (_label, value) => {
      expect(
        planErrorCode(() => normalizeNodeProfile(value as NodeProfile)),
      ).toBe('INVALID_PROFILE')
    },
  )
})

describe('plan fingerprint payload', () => {
  it('matches the exact versioned schema with decimal strings and ordered fields', () => {
    const value = basePlanInput(),
      plan = planPayment(value),
      payload = fingerprintPayloadFor(value)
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
          output: {
            version: 1,
            amount: '60000',
            data: ZERO32,
            commitment: SENDER,
          },
        },
        {
          id: { tx_hash: HASH_B, index: 1 },
          output: {
            version: 1,
            amount: '70000',
            data: ZERO32,
            commitment: SENDER,
          },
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
    const payload = fingerprintPayloadFor(basePlanInput()),
      plan = planPayment(basePlanInput())
    const first = await planFingerprint(payload),
      second = await planFingerprint(payload)
    expect([
      first,
      second,
      plan.fingerprint,
      /^[0-9a-f]{64}$/.test(first),
    ]).toEqual([
      planFingerprintSync(payload),
      planFingerprintSync(payload),
      planFingerprintSync(payload),
      true,
    ])
  })
  it.each(malformedFingerprintPayloadCases)(
    'rejects malformed fingerprint payload with %s',
    (_name, bad) => {
      expect(planErrorCode(() => planFingerprintSync(bad))).toBe(
        'INVALID_FINGERPRINT',
      )
    },
  )
  it('rejects malformed fingerprint payloads asynchronously with a typed error', async () => {
    await expect(
      planFingerprint({
        ...baseFingerprintPayload,
        version: 'v1' as 'helm-wallet-plan/v2',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_FINGERPRINT' })
  })
})

describe('checked-in fingerprint vectors', () => {
  it('validates the fixture version and baseline semantic stability', () => {
    expect([
      fingerprintFixture.version,
      baselineFingerprintVector !== undefined,
      identicalFingerprintVector !== undefined,
      identicalFingerprintVector?.expectFingerprint,
    ]).toEqual([
      'helm-wallet-plan/v2',
      true,
      true,
      baselineFingerprintVector?.expectFingerprint,
    ])
  })
  it.each(
    fingerprintFixture.vectors.map((vector) => [vector.name, vector] as const),
  )('reproduces the %s vector', (_name, vector) => {
    expect(planPayment(toPlanInput(vector.input)).fingerprint).toBe(
      vector.expectFingerprint,
    )
  })
  it.each(fingerprintFixture.vectors)(
    'reproduces the $name vector through the WebCrypto digest',
    async (vector) => {
      expect(
        await planFingerprint(fingerprintPayloadFor(toPlanInput(vector.input))),
      ).toBe(vector.expectFingerprint)
    },
  )
  it.each(distinctFingerprintVectors)(
    'keeps $name distinct from the baseline',
    (vector) => {
      expect([
        vector.expectFingerprint !==
          baselineFingerprintVector?.expectFingerprint,
        planPayment(toPlanInput(vector.input)).fingerprint,
      ]).toEqual([true, vector.expectFingerprint])
    },
  )
  it('changes the digest when only UTXO ordering changes', () => {
    const forward = planPayment(basePlanInput())
    const reversed = planPayment(
      basePlanInput({ utxos: [...basePlanInput().utxos].reverse() }),
    )
    expect([
      reversed.selectedUtxos.map((entry) => entry.id.tx_hash),
      reversed.outputs,
      reversed.fingerprint !== forward.fingerprint,
      reversed.sighash !== forward.sighash,
    ]).toEqual([[HASH_B, HASH_A], forward.outputs, true, true])
  })
})
