import { describe, it } from 'vitest'
import { hexCodecCases } from '../fixtures/helmCodecScenario'

describe('Helm hexadecimal values and big-endian integers', () => {
  it.each(hexCodecCases)('%s', (_name, run) => run())
})
