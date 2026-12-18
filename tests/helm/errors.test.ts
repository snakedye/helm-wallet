import { describe, it } from 'vitest'
import { errorClassCases } from '../fixtures/helmCodecScenario'

describe('node error classes', () => {
  it.each(errorClassCases)('%s', (_name, run) => run())
})
