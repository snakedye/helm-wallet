import { describe, it } from 'vitest'
import {
  addressKeyMaterialCases,
  addressValidationCases,
  paymentAddressPayloadCases,
  secretGenerationCases,
} from '../fixtures/helmCodecScenario'

describe('Helm addresses', () => {
  it.each([
    ...addressKeyMaterialCases,
    ...addressValidationCases,
    ...paymentAddressPayloadCases,
    ...secretGenerationCases,
  ])('%s', (_name, run) => run())
})
