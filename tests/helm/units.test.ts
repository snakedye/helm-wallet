import { describe, it } from 'vitest'
import { unitsDisplayCases } from '../fixtures/helmCodecScenario'

describe('micro-helm units', () => {
  it.each(unitsDisplayCases)('%s', (_name, run) => run())
})
